import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTransaction, type Db } from '../db/index.ts';
import { applyCoinDelta } from '../lib/coins.ts';
import { AppError } from '../lib/errors.ts';
import { EventBus } from '../lib/events.ts';
import {
  createAuthenticateHook,
  isInstitutionStaff,
  loadWorkspaceContext,
} from '../plugins/auth.ts';

const adjustSchema = z.object({
  memberId: z.string().min(1),
  amount: z.number().int().refine((n) => n !== 0, 'Amount must be non-zero'),
  description: z.string().trim().min(2).max(200),
});

export function registerWalletRoutes(app: FastifyInstance, db: Db, eventBus?: EventBus): void {
  const authenticate = createAuthenticateHook(db);

  app.get(
    '/api/v1/workspaces/:wid/wallet',
    { preHandler: authenticate, schema: { tags: ['Wallet'] } },
    async (request) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid, { requireActiveWorkspace: false });
      const member = ctx.member!;

      const totals = db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) as total_earned,
             COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END), 0) as total_spent
           FROM coin_transactions
           WHERE workspace_id = ? AND member_id = ?`,
        )
        .get(wid, member.id) as { total_earned: number; total_spent: number };

      return {
        data: {
          workspaceId: wid,
          memberId: member.id,
          coinBalance: member.coin_balance,
          totalEarned: totals.total_earned,
          totalSpent: totals.total_spent,
        },
      };
    },
  );

  app.get(
    '/api/v1/workspaces/:wid/transactions',
    { preHandler: authenticate, schema: { tags: ['Wallet'] } },
    async (request) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid, {
        requireActiveWorkspace: false,
        allowSuperAdmin: true,
      });

      const query = request.query as { memberId?: string; limit?: string; offset?: string };
      const limit = Math.min(Math.max(Number(query.limit ?? 50), 1), 100);
      const offset = Math.max(Number(query.offset ?? 0), 0);

      const canSeeOthers =
        ctx.isSuperAdmin || ctx.workspace.type === 'COUPLE' || isInstitutionStaff(ctx.member);
      const targetMemberId = query.memberId && canSeeOthers ? query.memberId : ctx.member?.id ?? null;

      const conditions = ['ct.workspace_id = ?'];
      const params: Array<string | number> = [wid];

      if (targetMemberId && !(canSeeOthers && !query.memberId && ctx.workspace.type === 'INSTITUTION')) {
        conditions.push('ct.member_id = ?');
        params.push(targetMemberId);
      }

      const rows = db
        .prepare(
          `SELECT ct.*, u.name as member_name
           FROM coin_transactions ct
           JOIN workspace_members wm ON wm.id = ct.member_id
           JOIN users u ON u.id = wm.user_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY ct.created_at DESC, ct.rowid DESC
           LIMIT ? OFFSET ?`,
        )
        .all(...params, limit, offset) as Array<{
        id: string;
        workspace_id: string;
        member_id: string;
        member_name: string;
        amount: number;
        balance_after: number;
        type: string;
        reference_type: string | null;
        reference_id: string | null;
        description: string;
        created_at: string;
      }>;

      return {
        data: rows.map((t) => ({
          id: t.id,
          workspaceId: t.workspace_id,
          memberId: t.member_id,
          memberName: t.member_name,
          amount: t.amount,
          balanceAfter: t.balance_after,
          type: t.type,
          referenceType: t.reference_type,
          referenceId: t.reference_id,
          description: t.description,
          createdAt: t.created_at,
        })),
        meta: { limit, offset },
      };
    },
  );

  app.post(
    '/api/v1/workspaces/:wid/transactions/adjust',
    { preHandler: authenticate, schema: { tags: ['Wallet'] } },
    async (request, reply) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const actor = ctx.member!;
      const body = adjustSchema.parse(request.body);

      if (ctx.workspace.type === 'COUPLE') {
        if (body.memberId === actor.id) {
          throw new AppError(403, 'CANNOT_ADJUST_SELF', 'You cannot adjust your own GoldyCoin balance');
        }
      } else if (!isInstitutionStaff(actor)) {
        throw new AppError(403, 'FORBIDDEN', 'Only teachers or institution admins can adjust balances');
      }

      const txRes = withTransaction(db, () =>
        applyCoinDelta(db, {
          workspaceId: wid,
          memberId: body.memberId,
          amount: body.amount,
          type: 'MANUAL_ADJUSTMENT',
          referenceType: 'MANUAL',
          referenceId: null,
          description: body.description,
          createdByMemberId: actor.id,
        }),
      );

      if (eventBus && body.amount > 0) {
        const target = db
          .prepare('SELECT user_id FROM workspace_members WHERE id = ?')
          .get(body.memberId) as { user_id: string } | undefined;
        if (target) {
          eventBus.notifyUser(db, {
            userId: target.user_id,
            workspaceId: wid,
            type: 'COINS_RECEIVED',
            title: 'Recibiste GoldyCoins',
            body: `+${body.amount} GoldyCoins: ${body.description}`,
            payload: { amount: body.amount, balanceAfter: txRes.balanceAfter },
          });
        }
      }

      return reply.status(201).send({ data: txRes });
    },
  );
}

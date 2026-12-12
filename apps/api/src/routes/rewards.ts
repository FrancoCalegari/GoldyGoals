import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTransaction, type Db } from '../db/index.ts';
import { applyCoinDelta } from '../lib/coins.ts';
import { newId } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { EventBus } from '../lib/events.ts';
import {
  createAuthenticateHook,
  isInstitutionStaff,
  loadWorkspaceContext,
  type WorkspaceContext,
} from '../plugins/auth.ts';
import { safeMediaUrlSchema } from './users.ts';

const RARITY_VALUES = ['COMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC'] as const;
const PARTICLE_VALUES = ['NONE', 'SPARKLES', 'CONFETTI', 'GOLD_RAIN', 'FIREWORKS', 'AURA'] as const;

const createRewardSchema = z.object({
  groupId: z.string().min(1).nullable().optional(),
  title: z.string().trim().min(2).max(140),
  description: z.string().trim().max(1000).default(''),
  costCoins: z.number().int().positive().max(1_000_000),
  stock: z.number().int().min(0).max(100_000).nullable().optional(),
  rarity: z.enum(RARITY_VALUES).default('COMMON'),
  logoUrl: safeMediaUrlSchema.nullable().optional(),
  bannerUrl: safeMediaUrlSchema.nullable().optional(),
  particleEffect: z.enum(PARTICLE_VALUES).default('NONE'),
});

const updateRewardSchema = z.object({
  groupId: z.string().min(1).nullable().optional(),
  title: z.string().trim().min(2).max(140).optional(),
  description: z.string().trim().max(1000).optional(),
  costCoins: z.number().int().positive().max(1_000_000).optional(),
  stock: z.number().int().min(0).max(100_000).nullable().optional(),
  rarity: z.enum(RARITY_VALUES).optional(),
  logoUrl: safeMediaUrlSchema.nullable().optional(),
  bannerUrl: safeMediaUrlSchema.nullable().optional(),
  particleEffect: z.enum(PARTICLE_VALUES).optional(),
  isActive: z.boolean().optional(),
});

const redeemSchema = z.object({
  note: z.string().trim().max(500).optional(),
});

const updateRedemptionSchema = z.object({
  status: z.enum(['DELIVERED', 'CANCELLED']),
  note: z.string().trim().max(500).optional(),
});

interface RewardRow {
  id: string;
  workspace_id: string;
  group_id: string | null;
  created_by_member_id: string;
  title: string;
  description: string;
  cost_coins: number;
  stock: number | null;
  rarity: (typeof RARITY_VALUES)[number];
  logo_url: string | null;
  banner_url: string | null;
  particle_effect: (typeof PARTICLE_VALUES)[number];
  is_active: number;
  created_at: string;
}

type RewardWithMetaRow = RewardRow & { creator_name: string; group_name: string | null };

function serializeReward(r: RewardWithMetaRow) {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    groupId: r.group_id,
    groupName: r.group_name,
    createdByMemberId: r.created_by_member_id,
    creatorName: r.creator_name,
    title: r.title,
    description: r.description,
    costCoins: r.cost_coins,
    stock: r.stock,
    rarity: r.rarity,
    logoUrl: r.logo_url,
    bannerUrl: r.banner_url,
    particleEffect: r.particle_effect,
    isActive: r.is_active === 1,
    createdAt: r.created_at,
  };
}

function assertRewardEditable(ctx: WorkspaceContext, reward: RewardRow, actionLabel: string): void {
  const canEdit =
    (ctx.workspace.type === 'COUPLE' && reward.created_by_member_id === ctx.member?.id) ||
    (ctx.workspace.type === 'INSTITUTION' && isInstitutionStaff(ctx.member));

  if (!canEdit) {
    throw new AppError(403, 'FORBIDDEN', `You cannot ${actionLabel} this reward`);
  }
}

export function registerRewardRoutes(app: FastifyInstance, db: Db, eventBus?: EventBus): void {
  const authenticate = createAuthenticateHook(db);

  app.post(
    '/api/v1/workspaces/:wid/rewards',
    { preHandler: authenticate, schema: { tags: ['Rewards'] } },
    async (request, reply) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid);

      if (ctx.workspace.type === 'INSTITUTION' && !isInstitutionStaff(ctx.member)) {
        throw new AppError(403, 'FORBIDDEN', 'Only institution admins or teachers can create rewards');
      }

      const body = createRewardSchema.parse(request.body);
      const groupId = body.groupId ?? null;
      if (groupId) {
        if (ctx.workspace.type !== 'INSTITUTION') {
          throw new AppError(400, 'INSTITUTION_ONLY', 'groupId is only supported in institution workspaces');
        }
        const group = db.prepare('SELECT id FROM groups WHERE id = ? AND workspace_id = ?').get(groupId, wid);
        if (!group) {
          throw new AppError(404, 'GROUP_NOT_FOUND', 'Group not found in this institution');
        }
      }

      const rewardId = newId();
      const logoUrl = body.logoUrl ? body.logoUrl : null;
      const bannerUrl = body.bannerUrl ? body.bannerUrl : null;
      db.prepare(
        `INSERT INTO rewards (
           id, workspace_id, group_id, created_by_member_id, title, description,
           cost_coins, stock, rarity, logo_url, banner_url, particle_effect
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        rewardId,
        wid,
        groupId,
        ctx.member!.id,
        body.title,
        body.description,
        body.costCoins,
        body.stock ?? null,
        body.rarity,
        logoUrl,
        bannerUrl,
        body.particleEffect,
      );

      if (eventBus) {
        eventBus.notifyWorkspaceMembers(db, {
          workspaceId: wid,
          excludeUserId: ctx.user.id,
          groupId,
          type: 'REWARD_CREATED',
          title: 'Nuevo premio disponible',
          body: `${ctx.user.name} publicó "${body.title}" (${body.costCoins} GoldyCoins · ${body.rarity}).`,
          payload: { rewardId, rarity: body.rarity, costCoins: body.costCoins },
        });
      }

      return reply.status(201).send({
        data: {
          id: rewardId,
          workspaceId: wid,
          groupId,
          createdByMemberId: ctx.member!.id,
          title: body.title,
          description: body.description,
          costCoins: body.costCoins,
          stock: body.stock ?? null,
          rarity: body.rarity,
          logoUrl,
          bannerUrl,
          particleEffect: body.particleEffect,
          isActive: true,
        },
      });
    },
  );

  app.get(
    '/api/v1/workspaces/:wid/rewards',
    { preHandler: authenticate, schema: { tags: ['Rewards'] } },
    async (request) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });
      const query = request.query as { groupId?: string; includeInactive?: string; rarity?: string };

      const conditions = ['r.workspace_id = ?'];
      const params: Array<string> = [wid];

      if (query.groupId) {
        conditions.push('r.group_id = ?');
        params.push(query.groupId);
      }
      if (query.rarity) {
        conditions.push('r.rarity = ?');
        params.push(query.rarity);
      }
      if (query.includeInactive !== 'true') {
        conditions.push('r.is_active = 1');
      }
      if (ctx.workspace.type === 'INSTITUTION' && ctx.member?.role === 'STUDENT') {
        conditions.push(
          `(r.group_id IS NULL OR r.group_id IN (SELECT group_id FROM group_members WHERE member_id = ?))`,
        );
        params.push(ctx.member.id);
      }

      const rows = db
        .prepare(
          `SELECT r.*, u.name as creator_name, grp.name as group_name
           FROM rewards r
           JOIN workspace_members wm ON wm.id = r.created_by_member_id
           JOIN users u ON u.id = wm.user_id
           LEFT JOIN groups grp ON grp.id = r.group_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY r.created_at DESC`,
        )
        .all(...params) as unknown as RewardWithMetaRow[];

      return {
        data: rows.map(serializeReward),
      };
    },
  );

  app.get(
    '/api/v1/workspaces/:wid/rewards/:rid',
    { preHandler: authenticate, schema: { tags: ['Rewards'] } },
    async (request) => {
      const { wid, rid } = request.params as { wid: string; rid: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });

      const reward = db
        .prepare(
          `SELECT r.*, u.name as creator_name, grp.name as group_name
           FROM rewards r
           JOIN workspace_members wm ON wm.id = r.created_by_member_id
           JOIN users u ON u.id = wm.user_id
           LEFT JOIN groups grp ON grp.id = r.group_id
           WHERE r.id = ? AND r.workspace_id = ?`,
        )
        .get(rid, wid) as unknown as RewardWithMetaRow | undefined;

      if (!reward) {
        throw new AppError(404, 'REWARD_NOT_FOUND', 'Reward not found');
      }

      if (ctx.workspace.type === 'INSTITUTION' && ctx.member?.role === 'STUDENT' && reward.group_id) {
        const enrolled = db
          .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND member_id = ?')
          .get(reward.group_id, ctx.member.id);
        if (!enrolled) {
          throw new AppError(403, 'NOT_ENROLLED_IN_GROUP', 'You are not enrolled in this group');
        }
      }

      return { data: serializeReward(reward) };
    },
  );

  app.patch(
    '/api/v1/workspaces/:wid/rewards/:rid',
    { preHandler: authenticate, schema: { tags: ['Rewards'] } },
    async (request) => {
      const { wid, rid } = request.params as { wid: string; rid: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const reward = db
        .prepare('SELECT * FROM rewards WHERE id = ? AND workspace_id = ?')
        .get(rid, wid) as RewardRow | undefined;

      if (!reward) {
        throw new AppError(404, 'REWARD_NOT_FOUND', 'Reward not found');
      }

      assertRewardEditable(ctx, reward, 'edit');

      const body = updateRewardSchema.parse(request.body);
      const nextGroupId = body.groupId === undefined ? reward.group_id : body.groupId;

      if (nextGroupId) {
        if (ctx.workspace.type !== 'INSTITUTION') {
          throw new AppError(400, 'INSTITUTION_ONLY', 'groupId is only supported in institution workspaces');
        }
        const group = db.prepare('SELECT id FROM groups WHERE id = ? AND workspace_id = ?').get(nextGroupId, wid);
        if (!group) {
          throw new AppError(404, 'GROUP_NOT_FOUND', 'Group not found in this institution');
        }
      }

      const nextTitle = body.title ?? reward.title;
      const nextDescription = body.description ?? reward.description;
      const nextCost = body.costCoins ?? reward.cost_coins;
      const nextStock = body.stock === undefined ? reward.stock : body.stock;
      const nextRarity = body.rarity ?? reward.rarity;
      const nextLogoUrl = body.logoUrl === undefined ? reward.logo_url : body.logoUrl || null;
      const nextBannerUrl = body.bannerUrl === undefined ? reward.banner_url : body.bannerUrl || null;
      const nextParticleEffect = body.particleEffect ?? reward.particle_effect;
      const nextIsActive = body.isActive === undefined ? reward.is_active : body.isActive ? 1 : 0;

      db.prepare(
        `UPDATE rewards
         SET group_id = ?, title = ?, description = ?, cost_coins = ?, stock = ?,
             rarity = ?, logo_url = ?, banner_url = ?, particle_effect = ?, is_active = ?
         WHERE id = ?`,
      ).run(
        nextGroupId,
        nextTitle,
        nextDescription,
        nextCost,
        nextStock,
        nextRarity,
        nextLogoUrl,
        nextBannerUrl,
        nextParticleEffect,
        nextIsActive,
        rid,
      );

      const updated = db
        .prepare(
          `SELECT r.*, u.name as creator_name, grp.name as group_name
           FROM rewards r
           JOIN workspace_members wm ON wm.id = r.created_by_member_id
           JOIN users u ON u.id = wm.user_id
           LEFT JOIN groups grp ON grp.id = r.group_id
           WHERE r.id = ?`,
        )
        .get(rid) as unknown as RewardWithMetaRow;

      return { data: serializeReward(updated) };
    },
  );

  app.delete(
    '/api/v1/workspaces/:wid/rewards/:rid',
    { preHandler: authenticate, schema: { tags: ['Rewards'] } },
    async (request) => {
      const { wid, rid } = request.params as { wid: string; rid: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const reward = db
        .prepare('SELECT * FROM rewards WHERE id = ? AND workspace_id = ?')
        .get(rid, wid) as RewardRow | undefined;

      if (!reward) {
        throw new AppError(404, 'REWARD_NOT_FOUND', 'Reward not found');
      }

      assertRewardEditable(ctx, reward, 'delete');

      const pendingRed = db
        .prepare(`SELECT 1 FROM redemptions WHERE reward_id = ? AND status = 'PENDING_DELIVERY' LIMIT 1`)
        .get(rid);
      if (pendingRed) {
        throw new AppError(
          409,
          'REWARD_HAS_PENDING_REDEMPTIONS',
          'Deliver or cancel pending redemptions before deleting this reward (or pause it instead)',
        );
      }

      db.prepare('DELETE FROM rewards WHERE id = ? AND workspace_id = ?').run(rid, wid);
      return { data: { id: rid, deleted: true } };
    },
  );

  app.post(
    '/api/v1/workspaces/:wid/rewards/:rid/redeem',
    { preHandler: authenticate, schema: { tags: ['Rewards'] } },
    async (request, reply) => {
      const { wid, rid } = request.params as { wid: string; rid: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const member = ctx.member!;
      const body = redeemSchema.parse(request.body ?? {});

      const result = withTransaction(db, () => {
        const reward = db
          .prepare('SELECT * FROM rewards WHERE id = ? AND workspace_id = ?')
          .get(rid, wid) as RewardRow | undefined;

        if (!reward) {
          throw new AppError(404, 'REWARD_NOT_FOUND', 'Reward not found');
        }
        if (reward.is_active !== 1) {
          throw new AppError(409, 'REWARD_INACTIVE', 'This reward is not active');
        }

        if (ctx.workspace.type === 'COUPLE') {
          if (reward.created_by_member_id === member.id) {
            throw new AppError(403, 'CANNOT_REDEEM_OWN_REWARD', 'You cannot redeem a reward you created');
          }
        } else {
          if (member.role !== 'STUDENT') {
            throw new AppError(403, 'STUDENTS_ONLY_REDEEM', 'Only students can redeem rewards in an institution');
          }
          if (reward.group_id) {
            const enrolled = db
              .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND member_id = ?')
              .get(reward.group_id, member.id);
            if (!enrolled) {
              throw new AppError(403, 'NOT_ENROLLED_IN_GROUP', 'You are not enrolled in this group');
            }
          }
        }

        const stockRes = db
          .prepare(
            `UPDATE rewards
             SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock - 1 END
             WHERE id = ? AND is_active = 1 AND (stock IS NULL OR stock > 0)`,
          )
          .run(rid);

        if (stockRes.changes !== 1) {
          throw new AppError(409, 'OUT_OF_STOCK', 'This reward is out of stock');
        }

        const redemptionId = newId();
        const delta = applyCoinDelta(db, {
          workspaceId: wid,
          memberId: member.id,
          amount: -reward.cost_coins,
          type: 'REDEMPTION_SPEND',
          referenceType: 'REDEMPTION',
          referenceId: redemptionId,
          description: `Canje de premio: ${reward.title}`,
          createdByMemberId: member.id,
        });

        db.prepare(
          `INSERT INTO redemptions (id, reward_id, workspace_id, member_id, cost_coins_snapshot, status, note)
           VALUES (?, ?, ?, ?, ?, 'PENDING_DELIVERY', ?)`,
        ).run(redemptionId, rid, wid, member.id, reward.cost_coins, body.note ?? null);

        return {
          id: redemptionId,
          rewardId: rid,
          rewardTitle: reward.title,
          costCoins: reward.cost_coins,
          status: 'PENDING_DELIVERY',
          balanceAfter: delta.balanceAfter,
          rarity: reward.rarity,
          particleEffect: reward.particle_effect,
          creatorMemberId: reward.created_by_member_id,
        };
      });

      if (eventBus) {
        if (ctx.workspace.type === 'COUPLE') {
          const creator = db
            .prepare('SELECT user_id FROM workspace_members WHERE id = ?')
            .get(result.creatorMemberId) as { user_id: string } | undefined;
          if (creator) {
            eventBus.notifyUser(db, {
              userId: creator.user_id,
              workspaceId: wid,
              type: 'REDEMPTION_CREATED',
              title: 'Nuevo canje de premio',
              body: `${ctx.user.name} canjeó "${result.rewardTitle}" (${result.costCoins} GoldyCoins).`,
              payload: { redemptionId: result.id, rewardId: rid },
            });
          }
        } else {
          eventBus.notifyWorkspaceMembers(db, {
            workspaceId: wid,
            roles: ['INSTITUTION_ADMIN', 'TEACHER'],
            type: 'REDEMPTION_CREATED',
            title: 'Nuevo canje de premio',
            body: `${ctx.user.name} canjeó "${result.rewardTitle}".`,
            payload: { redemptionId: result.id, rewardId: rid },
          });
        }
      }

      return reply.status(201).send({
        data: {
          id: result.id,
          rewardId: result.rewardId,
          rewardTitle: result.rewardTitle,
          costCoins: result.costCoins,
          status: result.status,
          balanceAfter: result.balanceAfter,
          rarity: result.rarity,
          particleEffect: result.particleEffect,
        },
      });
    },
  );

  app.get(
    '/api/v1/workspaces/:wid/redemptions',
    { preHandler: authenticate, schema: { tags: ['Rewards'] } },
    async (request) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });

      const conditions = ['red.workspace_id = ?'];
      const params: Array<string> = [wid];

      if (ctx.workspace.type === 'INSTITUTION' && ctx.member?.role === 'STUDENT') {
        conditions.push('red.member_id = ?');
        params.push(ctx.member.id);
      }

      const rows = db
        .prepare(
          `SELECT
             red.*,
             r.title as reward_title, r.created_by_member_id as reward_creator_id,
             u.name as redeemer_name, u.email as redeemer_email
           FROM redemptions red
           JOIN rewards r ON r.id = red.reward_id
           JOIN workspace_members wm ON wm.id = red.member_id
           JOIN users u ON u.id = wm.user_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY red.redeemed_at DESC`,
        )
        .all(...params) as Array<{
        id: string;
        reward_id: string;
        workspace_id: string;
        member_id: string;
        cost_coins_snapshot: number;
        status: string;
        note: string | null;
        redeemed_at: string;
        resolved_at: string | null;
        reward_title: string;
        reward_creator_id: string;
        redeemer_name: string;
        redeemer_email: string;
      }>;

      return {
        data: rows.map((r) => {
          const canManage =
            r.status === 'PENDING_DELIVERY' &&
            r.member_id !== ctx.member?.id &&
            (ctx.isSuperAdmin ||
              isInstitutionStaff(ctx.member) ||
              (ctx.workspace.type === 'COUPLE' && r.reward_creator_id === ctx.member?.id));

          return {
            id: r.id,
            rewardId: r.reward_id,
            rewardTitle: r.reward_title,
            memberId: r.member_id,
            redeemerName: r.redeemer_name,
            redeemerEmail: r.redeemer_email,
            costCoinsSnapshot: r.cost_coins_snapshot,
            status: r.status,
            note: r.note,
            redeemedAt: r.redeemed_at,
            resolvedAt: r.resolved_at,
            canManage,
          };
        }),
      };
    },
  );

  app.patch(
    '/api/v1/workspaces/:wid/redemptions/:redId',
    { preHandler: authenticate, schema: { tags: ['Rewards'] } },
    async (request) => {
      const { wid, redId } = request.params as { wid: string; redId: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const actor = ctx.member!;
      const body = updateRedemptionSchema.parse(request.body);

      const updated = withTransaction(db, () => {
        const red = db
          .prepare(
            `SELECT red.*, r.title as reward_title, r.created_by_member_id as reward_creator_id
             FROM redemptions red
             JOIN rewards r ON r.id = red.reward_id
             WHERE red.id = ? AND red.workspace_id = ?`,
          )
          .get(redId, wid) as
          | {
              id: string;
              reward_id: string;
              member_id: string;
              cost_coins_snapshot: number;
              status: string;
              reward_title: string;
              reward_creator_id: string;
            }
          | undefined;

        if (!red) {
          throw new AppError(404, 'REDEMPTION_NOT_FOUND', 'Redemption not found');
        }
        if (red.member_id === actor.id) {
          throw new AppError(403, 'FORBIDDEN', 'You cannot resolve your own redemption');
        }
        if (ctx.workspace.type === 'COUPLE') {
          if (red.reward_creator_id !== actor.id) {
            throw new AppError(403, 'FORBIDDEN', 'Only the reward creator can deliver or cancel this redemption');
          }
        } else if (!isInstitutionStaff(actor)) {
          throw new AppError(403, 'FORBIDDEN', 'Only teachers or institution admins can manage redemptions');
        }

        const updateRes = db
          .prepare(
            `UPDATE redemptions
             SET status = ?, note = COALESCE(?, note), resolved_at = datetime('now')
             WHERE id = ? AND status = 'PENDING_DELIVERY'`,
          )
          .run(body.status, body.note ?? null, redId);

        if (updateRes.changes !== 1) {
          throw new AppError(409, 'REDEMPTION_ALREADY_RESOLVED', 'Redemption has already been delivered or cancelled');
        }

        let balanceAfter: number | null = null;
        if (body.status === 'CANCELLED') {
          db.prepare(
            `UPDATE rewards
             SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock + 1 END
             WHERE id = ?`,
          ).run(red.reward_id);

          const refund = applyCoinDelta(db, {
            workspaceId: wid,
            memberId: red.member_id,
            amount: red.cost_coins_snapshot,
            type: 'REDEMPTION_REFUND',
            referenceType: 'REDEMPTION',
            referenceId: redId,
            description: `Reembolso por canje cancelado: ${red.reward_title}`,
            createdByMemberId: actor.id,
          });
          balanceAfter = refund.balanceAfter;
        }

        return {
          id: redId,
          status: body.status,
          balanceAfter,
          redeemerMemberId: red.member_id,
          rewardTitle: red.reward_title,
          refundCoins: body.status === 'CANCELLED' ? red.cost_coins_snapshot : 0,
        };
      });

      if (eventBus) {
        const targetUser = db
          .prepare('SELECT user_id FROM workspace_members WHERE id = ?')
          .get(updated.redeemerMemberId) as { user_id: string } | undefined;
        if (targetUser) {
          eventBus.notifyUser(db, {
            userId: targetUser.user_id,
            workspaceId: wid,
            type: 'REDEMPTION_UPDATED',
            title: body.status === 'DELIVERED' ? 'Premio entregado' : 'Canje cancelado',
            body:
              body.status === 'DELIVERED'
                ? `Tu premio "${updated.rewardTitle}" fue marcado como entregado.`
                : `Se canceló "${updated.rewardTitle}" y se reembolsaron ${updated.refundCoins} GoldyCoins.`,
            payload: { redemptionId: redId, status: body.status },
          });
          if (body.status === 'CANCELLED') {
            eventBus.notifyUser(db, {
              userId: targetUser.user_id,
              workspaceId: wid,
              type: 'COINS_RECEIVED',
              title: 'GoldyCoins reembolsadas',
              body: `Recibiste +${updated.refundCoins} GoldyCoins por reembolso de "${updated.rewardTitle}".`,
              payload: { amount: updated.refundCoins, balanceAfter: updated.balanceAfter },
            });
          }
        }
      }

      return {
        data: {
          id: updated.id,
          status: updated.status,
          balanceAfter: updated.balanceAfter,
        },
      };
    },
  );
}

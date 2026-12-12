import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTransaction, type Db } from '../db/index.ts';
import { hashPassword, newId } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { EventBus } from '../lib/events.ts';
import {
  createAuthenticateHook,
  generateUniqueCode,
  loadWorkspaceContext,
  type WorkspaceMemberRow,
} from '../plugins/auth.ts';
import { joinWorkspaceByCode, listUserWorkspaces } from './auth.ts';
import { parseContactLinks } from './users.ts';

const createCoupleSchema = z.object({
  name: z.string().trim().min(2).max(120),
});

const joinSchema = z.object({
  inviteCode: z.string().trim().min(4).max(32),
});

const provisionMembersSchema = z.object({
  members: z
    .array(
      z.object({
        name: z.string().trim().min(2).max(100),
        email: z.string().trim().email().max(200),
        password: z.string().min(6).max(200).optional(),
        role: z.enum(['STUDENT', 'TEACHER', 'INSTITUTION_ADMIN']).default('STUDENT'),
        groupIds: z.array(z.string().min(1)).optional(),
      }),
    )
    .min(1)
    .max(100),
});

const updateMemberStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'REJECTED', 'SUSPENDED']),
  role: z.enum(['STUDENT', 'TEACHER', 'INSTITUTION_ADMIN']).optional(),
});

export function registerWorkspaceRoutes(app: FastifyInstance, db: Db, eventBus?: EventBus): void {
  const authenticate = createAuthenticateHook(db);

  app.get('/api/v1/workspaces', { preHandler: authenticate, schema: { tags: ['Workspaces'] } }, async (request) => {
    return { data: listUserWorkspaces(db, request.authUser!.id) };
  });

  app.post(
    '/api/v1/workspaces/couple',
    { preHandler: authenticate, schema: { tags: ['Workspaces'] } },
    async (request, reply) => {
      const body = createCoupleSchema.parse(request.body);
      const userId = request.authUser!.id;

      const ws = withTransaction(db, () => {
        const wsId = newId();
        const inviteCode = generateUniqueCode(db, 'workspaces', 'invite_code');
        db.prepare(
          `INSERT INTO workspaces (id, type, name, status, invite_code, created_by_user_id)
           VALUES (?, 'COUPLE', ?, 'PENDING_PAIRING', ?, ?)`,
        ).run(wsId, body.name, inviteCode, userId);

        db.prepare(
          `INSERT INTO workspace_members (id, workspace_id, user_id, role, status)
           VALUES (?, ?, ?, 'COUPLE_PARTNER', 'ACTIVE')`,
        ).run(newId(), wsId, userId);

        return db.prepare('SELECT * FROM workspaces WHERE id = ?').get(wsId) as {
          id: string;
          type: string;
          name: string;
          status: string;
          invite_code: string;
          created_at: string;
        };
      });

      return reply.status(201).send({
        data: {
          id: ws.id,
          type: ws.type,
          name: ws.name,
          status: ws.status,
          inviteCode: ws.invite_code,
          createdAt: ws.created_at,
        },
      });
    },
  );

  app.post('/api/v1/workspaces/join', { preHandler: authenticate, schema: { tags: ['Workspaces'] } }, async (request) => {
    const body = joinSchema.parse(request.body);
    const result = withTransaction(db, () => joinWorkspaceByCode(db, request.authUser!.id, body.inviteCode));

    if (eventBus && result.workspace.type === 'COUPLE' && result.workspace.status === 'ACTIVE') {
      eventBus.notifyWorkspaceMembers(db, {
        workspaceId: result.workspace.id,
        excludeUserId: request.authUser!.id,
        type: 'MEMBERSHIP_UPDATED',
        title: 'Pareja vinculada',
        body: `${request.authUser!.name} se unió a ${result.workspace.name}. ¡Ya pueden crear metas y premios!`,
        payload: { workspaceId: result.workspace.id },
      });
    }

    return {
      data: {
        workspace: {
          id: result.workspace.id,
          type: result.workspace.type,
          name: result.workspace.name,
          status: result.workspace.status,
          inviteCode: result.workspace.invite_code,
        },
        membership: {
          id: result.member.id,
          role: result.member.role,
          status: result.member.status,
          coinBalance: result.member.coin_balance,
        },
      },
    };
  });

  app.get(
    '/api/v1/workspaces/:wid',
    { preHandler: authenticate, schema: { tags: ['Workspaces'] } },
    async (request) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid, {
        requireActiveWorkspace: false,
        requireActiveMembership: false,
        allowSuperAdmin: true,
      });

      const canSeeAllMembers =
        ctx.isSuperAdmin ||
        ctx.workspace.type === 'COUPLE' ||
        ctx.member?.role === 'INSTITUTION_ADMIN' ||
        ctx.member?.role === 'TEACHER';

      const members = canSeeAllMembers
        ? (db
            .prepare(
              `SELECT wm.id, wm.user_id, u.name, u.email, u.avatar_url, u.contact_links, wm.role, wm.status, wm.coin_balance, wm.created_at
               FROM workspace_members wm
               JOIN users u ON u.id = wm.user_id
               WHERE wm.workspace_id = ?
               ORDER BY wm.created_at ASC`,
            )
            .all(wid) as unknown as Array<{
            id: string;
            user_id: string;
            name: string;
            email: string;
            avatar_url: string | null;
            contact_links: string;
            role: string;
            status: string;
            coin_balance: number;
            created_at: string;
          }>)
        : [];

      const groups =
        ctx.workspace.type === 'INSTITUTION' && (ctx.isSuperAdmin || ctx.member?.status === 'ACTIVE')
          ? (db
              .prepare(
                `SELECT id, kind, name, description, join_code, is_active, created_at
                 FROM groups
                 WHERE workspace_id = ?
                 ORDER BY created_at DESC`,
              )
              .all(wid) as Array<{
              id: string;
              kind: string;
              name: string;
              description: string;
              join_code: string;
              is_active: number;
              created_at: string;
            }>)
          : [];

      return {
        data: {
          id: ctx.workspace.id,
          type: ctx.workspace.type,
          name: ctx.workspace.name,
          status: ctx.workspace.status,
          inviteCode: ctx.workspace.invite_code,
          createdAt: ctx.workspace.created_at,
          myMembership: ctx.member
            ? {
                id: ctx.member.id,
                role: ctx.member.role,
                status: ctx.member.status,
                coinBalance: ctx.member.coin_balance,
              }
            : null,
          members: members.map((m) => ({
            id: m.id,
            userId: m.user_id,
            name: m.name,
            email: m.email,
            avatarUrl: m.avatar_url,
            contactLinks: parseContactLinks(m.contact_links),
            role: m.role,
            status: m.status,
            coinBalance: m.coin_balance,
            createdAt: m.created_at,
          })),
          groups: groups.map((g) => ({
            id: g.id,
            kind: g.kind,
            name: g.name,
            description: g.description,
            joinCode: g.join_code,
            isActive: g.is_active === 1,
            createdAt: g.created_at,
          })),
        },
      };
    },
  );

  // Direct provisioning of institution students/teachers/admins (already linked and ACTIVE)
  app.post(
    '/api/v1/workspaces/:wid/members/provision',
    { preHandler: authenticate, schema: { tags: ['Workspaces'] } },
    async (request, reply) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });
      if (ctx.workspace.type !== 'INSTITUTION') {
        throw new AppError(400, 'INSTITUTION_ONLY', 'Member provisioning is only available for institution workspaces');
      }
      if (!ctx.isSuperAdmin && ctx.member?.role !== 'INSTITUTION_ADMIN') {
        throw new AppError(403, 'FORBIDDEN', 'Only institution admins or platform admins can provision members');
      }

      const body = provisionMembersSchema.parse(request.body);

      const provisioned = withTransaction(db, () => {
        const results: Array<{ memberId: string; userId: string; email: string; name: string; role: string; status: string }> =
          [];

        for (const item of body.members) {
          const email = item.email.toLowerCase();
          let user = db
            .prepare('SELECT id, email, name FROM users WHERE email = ?')
            .get(email) as { id: string; email: string; name: string } | undefined;

          if (!user) {
            if (!item.password) {
              throw new AppError(
                400,
                'PASSWORD_REQUIRED',
                `Password is required when creating new user ${email}`,
              );
            }
            const userId = newId();
            db.prepare(
              `INSERT INTO users (id, email, password_hash, name, platform_role)
               VALUES (?, ?, ?, ?, 'USER')`,
            ).run(userId, email, hashPassword(item.password), item.name);
            user = { id: userId, email, name: item.name };
          }

          let member = db
            .prepare('SELECT id, role, status FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
            .get(wid, user.id) as { id: string; role: string; status: string } | undefined;

          if (!member) {
            const memberId = newId();
            db.prepare(
              `INSERT INTO workspace_members (id, workspace_id, user_id, role, status)
               VALUES (?, ?, ?, ?, 'ACTIVE')`,
            ).run(memberId, wid, user.id, item.role);
            member = { id: memberId, role: item.role, status: 'ACTIVE' };
          } else if (member.status !== 'ACTIVE') {
            db.prepare(`UPDATE workspace_members SET status = 'ACTIVE', role = ? WHERE id = ?`).run(item.role, member.id);
            member = { id: member.id, role: item.role, status: 'ACTIVE' };
          }

          if (item.groupIds?.length) {
            const groupRole = item.role === 'STUDENT' ? 'STUDENT' : 'TEACHER';
            for (const groupId of item.groupIds) {
              const group = db
                .prepare('SELECT id FROM groups WHERE id = ? AND workspace_id = ?')
                .get(groupId, wid);
              if (!group) {
                throw new AppError(404, 'GROUP_NOT_FOUND', `Group ${groupId} not found in this institution`);
              }
              db.prepare(
                `INSERT OR IGNORE INTO group_members (id, group_id, member_id, role)
                 VALUES (?, ?, ?, ?)`,
              ).run(newId(), groupId, member.id, groupRole);
            }
          }

          results.push({
            memberId: member.id,
            userId: user.id,
            email: user.email,
            name: user.name,
            role: member.role,
            status: member.status,
          });
        }

        return results;
      });

      return reply.status(201).send({ data: provisioned });
    },
  );

  // Approve / reject / suspend student join requests
  app.patch(
    '/api/v1/workspaces/:wid/members/:memberId/status',
    { preHandler: authenticate, schema: { tags: ['Workspaces'] } },
    async (request) => {
      const { wid, memberId } = request.params as { wid: string; memberId: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });
      if (ctx.workspace.type !== 'INSTITUTION') {
        throw new AppError(400, 'INSTITUTION_ONLY', 'Membership status management is only for institutions');
      }
      if (!ctx.isSuperAdmin && ctx.member?.role !== 'INSTITUTION_ADMIN') {
        throw new AppError(403, 'FORBIDDEN', 'Only institution admins or platform admins can approve or update members');
      }

      const body = updateMemberStatusSchema.parse(request.body);
      const target = db
        .prepare('SELECT * FROM workspace_members WHERE id = ? AND workspace_id = ?')
        .get(memberId, wid) as WorkspaceMemberRow | undefined;

      if (!target) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found');
      }

      const nextRole = body.role ?? target.role;
      db.prepare('UPDATE workspace_members SET status = ?, role = ? WHERE id = ?').run(body.status, nextRole, memberId);

      if (eventBus && body.status === 'ACTIVE') {
        eventBus.notifyUser(db, {
          userId: target.user_id,
          workspaceId: wid,
          type: 'MEMBERSHIP_UPDATED',
          title: 'Solicitud aprobada',
          body: `Tu ingreso a ${ctx.workspace.name} fue aprobado.`,
          payload: { workspaceId: wid, status: body.status },
        });
      }

      return {
        data: {
          id: target.id,
          workspaceId: wid,
          role: nextRole,
          status: body.status,
        },
      };
    },
  );
}

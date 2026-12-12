import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTransaction, type Db } from '../db/index.ts';
import { hashPassword, newId } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { createAuthenticateHook, generateUniqueCode, requireSuperAdmin } from '../plugins/auth.ts';

const createInstitutionSchema = z.object({
  name: z.string().trim().min(2).max(140),
  adminName: z.string().trim().min(2).max(100),
  adminEmail: z.string().trim().email().max(200),
  adminPassword: z.string().min(6).max(200).optional(),
});

const updateStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED']),
});

export function registerAdminRoutes(app: FastifyInstance, db: Db): void {
  const authenticate = createAuthenticateHook(db);

  app.post(
    '/api/v1/admin/institutions',
    { preHandler: authenticate, schema: { tags: ['Admin'] } },
    async (request, reply) => {
      const superAdmin = requireSuperAdmin(request);
      const body = createInstitutionSchema.parse(request.body);
      const adminEmail = body.adminEmail.toLowerCase();

      const created = withTransaction(db, () => {
        let adminUser = db
          .prepare('SELECT id, email, name FROM users WHERE email = ?')
          .get(adminEmail) as { id: string; email: string; name: string } | undefined;

        if (!adminUser) {
          if (!body.adminPassword) {
            throw new AppError(400, 'PASSWORD_REQUIRED', 'adminPassword is required when creating a new admin account');
          }
          const userId = newId();
          db.prepare(
            `INSERT INTO users (id, email, password_hash, name, platform_role)
             VALUES (?, ?, ?, ?, 'USER')`,
          ).run(userId, adminEmail, hashPassword(body.adminPassword), body.adminName);
          adminUser = { id: userId, email: adminEmail, name: body.adminName };
        }

        const wsId = newId();
        const inviteCode = generateUniqueCode(db, 'workspaces', 'invite_code');
        db.prepare(
          `INSERT INTO workspaces (id, type, name, status, invite_code, created_by_user_id)
           VALUES (?, 'INSTITUTION', ?, 'ACTIVE', ?, ?)`,
        ).run(wsId, body.name, inviteCode, superAdmin.id);

        const memberId = newId();
        db.prepare(
          `INSERT INTO workspace_members (id, workspace_id, user_id, role, status)
           VALUES (?, ?, ?, 'INSTITUTION_ADMIN', 'ACTIVE')`,
        ).run(memberId, wsId, adminUser.id);

        return {
          id: wsId,
          type: 'INSTITUTION' as const,
          name: body.name,
          status: 'ACTIVE' as const,
          inviteCode,
          admin: {
            memberId,
            userId: adminUser.id,
            name: adminUser.name,
            email: adminUser.email,
          },
        };
      });

      return reply.status(201).send({ data: created });
    },
  );

  app.get(
    '/api/v1/admin/institutions',
    { preHandler: authenticate, schema: { tags: ['Admin'] } },
    async (request) => {
      requireSuperAdmin(request);
      const rows = db
        .prepare(
          `SELECT
             w.id, w.name, w.status, w.invite_code, w.created_at,
             (SELECT COUNT(*) FROM workspace_members wm WHERE wm.workspace_id = w.id AND wm.status = 'ACTIVE') as active_members,
             (SELECT COUNT(*) FROM workspace_members wm WHERE wm.workspace_id = w.id AND wm.status = 'PENDING_APPROVAL') as pending_approvals,
             (SELECT COUNT(*) FROM groups g WHERE g.workspace_id = w.id) as groups_count
           FROM workspaces w
           WHERE w.type = 'INSTITUTION'
           ORDER BY w.created_at DESC`,
        )
        .all() as Array<{
        id: string;
        name: string;
        status: string;
        invite_code: string;
        created_at: string;
        active_members: number;
        pending_approvals: number;
        groups_count: number;
      }>;

      return {
        data: rows.map((r) => ({
          id: r.id,
          name: r.name,
          status: r.status,
          inviteCode: r.invite_code,
          createdAt: r.created_at,
          activeMembers: r.active_members,
          pendingApprovals: r.pending_approvals,
          groupsCount: r.groups_count,
        })),
      };
    },
  );

  app.patch(
    '/api/v1/admin/institutions/:wid/status',
    { preHandler: authenticate, schema: { tags: ['Admin'] } },
    async (request) => {
      requireSuperAdmin(request);
      const { wid } = request.params as { wid: string };
      const body = updateStatusSchema.parse(request.body);

      const res = db
        .prepare(`UPDATE workspaces SET status = ? WHERE id = ? AND type = 'INSTITUTION'`)
        .run(body.status, wid);

      if (res.changes !== 1) {
        throw new AppError(404, 'INSTITUTION_NOT_FOUND', 'Institution workspace not found');
      }

      return { data: { id: wid, status: body.status } };
    },
  );
}

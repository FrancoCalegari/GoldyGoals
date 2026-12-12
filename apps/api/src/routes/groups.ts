import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type Db } from '../db/index.ts';
import { newId } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import {
  createAuthenticateHook,
  generateUniqueCode,
  isInstitutionStaff,
  loadWorkspaceContext,
} from '../plugins/auth.ts';

const createGroupSchema = z.object({
  kind: z.enum(['COURSE', 'WORKSHOP', 'SUBJECT', 'EVENT']),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).default(''),
});

const enrollMemberSchema = z.object({
  memberId: z.string().min(1),
  role: z.enum(['TEACHER', 'STUDENT']).optional(),
});

export function registerGroupRoutes(app: FastifyInstance, db: Db): void {
  const authenticate = createAuthenticateHook(db);

  app.post(
    '/api/v1/workspaces/:wid/groups',
    { preHandler: authenticate, schema: { tags: ['Groups'] } },
    async (request, reply) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });
      if (ctx.workspace.type !== 'INSTITUTION') {
        throw new AppError(400, 'INSTITUTION_ONLY', 'Groups are only available for institution workspaces');
      }
      if (!ctx.isSuperAdmin && !isInstitutionStaff(ctx.member)) {
        throw new AppError(403, 'FORBIDDEN', 'Only institution admins or teachers can create groups');
      }

      const body = createGroupSchema.parse(request.body);
      const id = newId();
      const joinCode = generateUniqueCode(db, 'groups', 'join_code');
      db.prepare(
        `INSERT INTO groups (id, workspace_id, kind, name, description, join_code)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(id, wid, body.kind, body.name, body.description, joinCode);

      if (ctx.member && ctx.member.role === 'TEACHER') {
        db.prepare(
          `INSERT OR IGNORE INTO group_members (id, group_id, member_id, role)
           VALUES (?, ?, ?, 'TEACHER')`,
        ).run(newId(), id, ctx.member.id);
      }

      return reply.status(201).send({
        data: {
          id,
          workspaceId: wid,
          kind: body.kind,
          name: body.name,
          description: body.description,
          joinCode,
          isActive: true,
        },
      });
    },
  );

  app.get(
    '/api/v1/workspaces/:wid/groups',
    { preHandler: authenticate, schema: { tags: ['Groups'] } },
    async (request) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });
      if (ctx.workspace.type !== 'INSTITUTION') {
        return { data: [] };
      }

      const isStaff = ctx.isSuperAdmin || isInstitutionStaff(ctx.member);
      const rows = isStaff
        ? (db
            .prepare(
              `SELECT g.*,
                 (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id AND gm.role = 'STUDENT') as students_count
               FROM groups g
               WHERE g.workspace_id = ?
               ORDER BY g.created_at DESC`,
            )
            .all(wid) as Array<{
            id: string;
            kind: string;
            name: string;
            description: string;
            join_code: string;
            is_active: number;
            created_at: string;
            students_count: number;
          }>)
        : (db
            .prepare(
              `SELECT g.*,
                 (SELECT COUNT(*) FROM group_members gm2 WHERE gm2.group_id = g.id AND gm2.role = 'STUDENT') as students_count
               FROM groups g
               JOIN group_members gm ON gm.group_id = g.id
               WHERE g.workspace_id = ? AND gm.member_id = ?
               ORDER BY g.created_at DESC`,
            )
            .all(wid, ctx.member!.id) as Array<{
            id: string;
            kind: string;
            name: string;
            description: string;
            join_code: string;
            is_active: number;
            created_at: string;
            students_count: number;
          }>);

      return {
        data: rows.map((g) => ({
          id: g.id,
          kind: g.kind,
          name: g.name,
          description: g.description,
          joinCode: g.join_code,
          isActive: g.is_active === 1,
          studentsCount: g.students_count,
          createdAt: g.created_at,
        })),
      };
    },
  );

  app.post(
    '/api/v1/workspaces/:wid/groups/:gid/members',
    { preHandler: authenticate, schema: { tags: ['Groups'] } },
    async (request, reply) => {
      const { wid, gid } = request.params as { wid: string; gid: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });
      if (ctx.workspace.type !== 'INSTITUTION') {
        throw new AppError(400, 'INSTITUTION_ONLY', 'Groups are only available for institution workspaces');
      }
      if (!ctx.isSuperAdmin && !isInstitutionStaff(ctx.member)) {
        throw new AppError(403, 'FORBIDDEN', 'Only institution admins or teachers can enroll members');
      }

      const body = enrollMemberSchema.parse(request.body);
      const group = db.prepare('SELECT id FROM groups WHERE id = ? AND workspace_id = ?').get(gid, wid);
      if (!group) {
        throw new AppError(404, 'GROUP_NOT_FOUND', 'Group not found');
      }

      const targetMember = db
        .prepare(`SELECT id, role, status FROM workspace_members WHERE id = ? AND workspace_id = ?`)
        .get(body.memberId, wid) as { id: string; role: string; status: string } | undefined;

      if (!targetMember) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found in this institution');
      }
      if (targetMember.status !== 'ACTIVE') {
        throw new AppError(409, 'MEMBER_NOT_ACTIVE', 'Cannot enroll a pending or inactive member');
      }

      const groupRole = body.role ?? (targetMember.role === 'STUDENT' ? 'STUDENT' : 'TEACHER');
      const id = newId();
      db.prepare(
        `INSERT INTO group_members (id, group_id, member_id, role)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(group_id, member_id) DO UPDATE SET role = excluded.role`,
      ).run(id, gid, targetMember.id, groupRole);

      return reply.status(201).send({
        data: {
          groupId: gid,
          memberId: targetMember.id,
          role: groupRole,
        },
      });
    },
  );

  app.get(
    '/api/v1/workspaces/:wid/groups/:gid/members',
    { preHandler: authenticate, schema: { tags: ['Groups'] } },
    async (request) => {
      const { wid, gid } = request.params as { wid: string; gid: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });
      if (ctx.workspace.type !== 'INSTITUTION') {
        throw new AppError(400, 'INSTITUTION_ONLY', 'Groups are only available for institution workspaces');
      }
      if (!ctx.isSuperAdmin && !isInstitutionStaff(ctx.member)) {
        const enrolled = db
          .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND member_id = ?')
          .get(gid, ctx.member!.id);
        if (!enrolled) {
          throw new AppError(403, 'FORBIDDEN', 'You are not enrolled in this group');
        }
      }

      const rows = db
        .prepare(
          `SELECT wm.id as member_id, u.name, u.email, gm.role as group_role, wm.coin_balance
           FROM group_members gm
           JOIN workspace_members wm ON wm.id = gm.member_id
           JOIN users u ON u.id = wm.user_id
           WHERE gm.group_id = ? AND wm.workspace_id = ?
           ORDER BY u.name ASC`,
        )
        .all(gid, wid) as Array<{
        member_id: string;
        name: string;
        email: string;
        group_role: string;
        coin_balance: number;
      }>;

      return {
        data: rows.map((r) => ({
          memberId: r.member_id,
          name: r.name,
          email: r.email,
          role: r.group_role,
          coinBalance: r.coin_balance,
        })),
      };
    },
  );
}

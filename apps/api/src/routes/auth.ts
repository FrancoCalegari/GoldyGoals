import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.ts';
import { withTransaction, type Db } from '../db/index.ts';
import { generateOpaqueToken, hashPassword, hashToken, newId, verifyPassword } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { signAccessToken } from '../lib/jwt.ts';
import {
  createAuthenticateHook,
  generateUniqueCode,
  type WorkspaceMemberRow,
  type WorkspaceRow,
} from '../plugins/auth.ts';
import { parseContactLinks } from './users.ts';

const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(200),
  password: z.string().min(6).max(200),
  inviteCode: z.string().trim().min(4).max(32).optional(),
  workspaceName: z.string().trim().min(2).max(120).optional(),
  deviceLabel: z.string().trim().max(100).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
  deviceLabel: z.string().trim().max(100).optional(),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10),
  deviceLabel: z.string().trim().max(100).optional(),
});

export function joinWorkspaceByCode(
  db: Db,
  userId: string,
  rawInviteCode: string,
): { workspace: WorkspaceRow; member: WorkspaceMemberRow } {
  const code = rawInviteCode.trim().toUpperCase();
  const workspace = db
    .prepare('SELECT * FROM workspaces WHERE invite_code = ?')
    .get(code) as WorkspaceRow | undefined;

  if (!workspace) {
    throw new AppError(404, 'INVALID_INVITE_CODE', 'Invite code not found');
  }
  if (workspace.status === 'SUSPENDED') {
    throw new AppError(403, 'WORKSPACE_SUSPENDED', 'This workspace is suspended');
  }

  const existing = db
    .prepare('SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
    .get(workspace.id, userId) as WorkspaceMemberRow | undefined;

  if (existing) {
    if (existing.status === 'ACTIVE') {
      throw new AppError(409, 'ALREADY_MEMBER', 'You are already an active member of this workspace');
    }
    if (existing.status === 'PENDING_APPROVAL') {
      throw new AppError(409, 'MEMBERSHIP_ALREADY_PENDING', 'Your join request is already pending approval');
    }
    throw new AppError(403, 'MEMBERSHIP_INACTIVE', 'Your previous membership in this workspace is inactive');
  }

  if (workspace.type === 'COUPLE') {
    const countRow = db
      .prepare('SELECT COUNT(*) as total FROM workspace_members WHERE workspace_id = ?')
      .get(workspace.id) as { total: number };

    if (countRow.total >= 2) {
      throw new AppError(409, 'COUPLE_FULL', 'This couple workspace already has 2 linked accounts');
    }

    const memberId = newId();
    db.prepare(
      `INSERT INTO workspace_members (id, workspace_id, user_id, role, status)
       VALUES (?, ?, ?, 'COUPLE_PARTNER', 'ACTIVE')`,
    ).run(memberId, workspace.id, userId);

    if (countRow.total + 1 === 2) {
      db.prepare(`UPDATE workspaces SET status = 'ACTIVE' WHERE id = ?`).run(workspace.id);
    }

    const updatedWs = db
      .prepare('SELECT * FROM workspaces WHERE id = ?')
      .get(workspace.id) as unknown as WorkspaceRow;
    const member = db
      .prepare('SELECT * FROM workspace_members WHERE id = ?')
      .get(memberId) as unknown as WorkspaceMemberRow;
    return { workspace: updatedWs, member };
  }

  // INSTITUTION: student self-joins with inviteCode -> PENDING_APPROVAL until admin approves
  const instMemberId = newId();
  db.prepare(
    `INSERT INTO workspace_members (id, workspace_id, user_id, role, status)
     VALUES (?, ?, ?, 'STUDENT', 'PENDING_APPROVAL')`,
  ).run(instMemberId, workspace.id, userId);

  const member = db
    .prepare('SELECT * FROM workspace_members WHERE id = ?')
    .get(instMemberId) as unknown as WorkspaceMemberRow;
  return { workspace, member };
}

function issueRefreshToken(db: Db, userId: string, deviceLabel?: string): string {
  const raw = generateOpaqueToken();
  const tokenHash = hashToken(raw);
  const expiresAt = new Date(Date.now() + config.refreshTokenDays * 86_400_000).toISOString();
  db.prepare(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, device_label, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(newId(), userId, tokenHash, deviceLabel ?? null, expiresAt);
  return raw;
}

export function listUserWorkspaces(db: Db, userId: string) {
  const rows = db
    .prepare(
      `SELECT
         w.id, w.type, w.name, w.status, w.invite_code, w.created_at,
         wm.id as member_id, wm.role as member_role, wm.status as member_status, wm.coin_balance,
         (SELECT COUNT(*) FROM workspace_members wm2 WHERE wm2.workspace_id = w.id AND wm2.status = 'ACTIVE') as active_members_count
       FROM workspace_members wm
       JOIN workspaces w ON w.id = wm.workspace_id
       WHERE wm.user_id = ?
       ORDER BY w.created_at DESC`,
    )
    .all(userId) as Array<{
    id: string;
    type: 'COUPLE' | 'INSTITUTION';
    name: string;
    status: 'PENDING_PAIRING' | 'ACTIVE' | 'SUSPENDED';
    invite_code: string;
    created_at: string;
    member_id: string;
    member_role: string;
    member_status: string;
    coin_balance: number;
    active_members_count: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    name: r.name,
    status: r.status,
    inviteCode: r.invite_code,
    createdAt: r.created_at,
    activeMembersCount: r.active_members_count,
    membership: {
      id: r.member_id,
      role: r.member_role,
      status: r.member_status,
      coinBalance: r.coin_balance,
    },
  }));
}

export function registerAuthRoutes(app: FastifyInstance, db: Db): void {
  const authenticate = createAuthenticateHook(db);

  const authRateLimit = {
    rateLimit: {
      max: config.rateLimitMax,
      timeWindow: '1 minute',
    },
  };

  app.post(
    '/api/v1/auth/register',
    { config: authRateLimit, schema: { tags: ['Auth'] } },
    async (request, reply) => {
    const body = registerSchema.parse(request.body);
    const email = body.email.toLowerCase();

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }

    const result = withTransaction(db, () => {
      const userId = newId();
      db.prepare(
        `INSERT INTO users (id, email, password_hash, name, platform_role)
         VALUES (?, ?, ?, ?, 'USER')`,
      ).run(userId, email, hashPassword(body.password), body.name);

      let joined: { workspace: WorkspaceRow; member: WorkspaceMemberRow };
      if (body.inviteCode) {
        joined = joinWorkspaceByCode(db, userId, body.inviteCode);
      } else {
        const wsId = newId();
        const inviteCode = generateUniqueCode(db, 'workspaces', 'invite_code');
        const wsName = body.workspaceName ?? `Pareja de ${body.name}`;
        db.prepare(
          `INSERT INTO workspaces (id, type, name, status, invite_code, created_by_user_id)
           VALUES (?, 'COUPLE', ?, 'PENDING_PAIRING', ?, ?)`,
        ).run(wsId, wsName, inviteCode, userId);

        const memberId = newId();
        db.prepare(
          `INSERT INTO workspace_members (id, workspace_id, user_id, role, status)
           VALUES (?, ?, ?, 'COUPLE_PARTNER', 'ACTIVE')`,
        ).run(memberId, wsId, userId);

        const workspace = db
          .prepare('SELECT * FROM workspaces WHERE id = ?')
          .get(wsId) as unknown as WorkspaceRow;
        const member = db
          .prepare('SELECT * FROM workspace_members WHERE id = ?')
          .get(memberId) as unknown as WorkspaceMemberRow;
        joined = { workspace, member };
      }

      const refreshToken = issueRefreshToken(db, userId, body.deviceLabel);
      return {
        user: {
          id: userId,
          email,
          name: body.name,
          platformRole: 'USER' as const,
          avatarUrl: null,
          contactLinks: {},
          soundEnabled: true,
        },
        workspace: joined.workspace,
        member: joined.member,
        refreshToken,
      };
    });

    const accessToken = await signAccessToken({
      sub: result.user.id,
      email: result.user.email,
      platformRole: result.user.platformRole,
    });

    return reply.status(201).send({
      data: {
        user: result.user,
        workspaces: listUserWorkspaces(db, result.user.id),
        accessToken,
        refreshToken: result.refreshToken,
      },
    });
  });

  app.post('/api/v1/auth/login', { config: authRateLimit, schema: { tags: ['Auth'] } }, async (request) => {
    const body = loginSchema.parse(request.body);
    const email = body.email.toLowerCase();

    const user = db
      .prepare(
        'SELECT id, email, name, password_hash, platform_role, avatar_url, contact_links, sound_enabled FROM users WHERE email = ?',
      )
      .get(email) as
      | {
          id: string;
          email: string;
          name: string;
          password_hash: string;
          platform_role: 'USER' | 'SUPER_ADMIN';
          avatar_url: string | null;
          contact_links: string;
          sound_enabled: number;
        }
      | undefined;

    if (!user || !verifyPassword(body.password, user.password_hash)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const refreshToken = issueRefreshToken(db, user.id, body.deviceLabel);
    const accessToken = await signAccessToken({
      sub: user.id,
      email: user.email,
      platformRole: user.platform_role,
    });

    return {
      data: {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          platformRole: user.platform_role,
          avatarUrl: user.avatar_url,
          contactLinks: parseContactLinks(user.contact_links),
          soundEnabled: user.sound_enabled === 1,
        },
        workspaces: listUserWorkspaces(db, user.id),
        accessToken,
        refreshToken,
      },
    };
  });

  app.post('/api/v1/auth/refresh', { config: authRateLimit, schema: { tags: ['Auth'] } }, async (request) => {
    const body = refreshSchema.parse(request.body);
    const tokenHash = hashToken(body.refreshToken);

    const row = db
      .prepare(
        `SELECT rt.id, rt.user_id, rt.expires_at, rt.revoked_at, u.email, u.name, u.platform_role
         FROM refresh_tokens rt
         JOIN users u ON u.id = rt.user_id
         WHERE rt.token_hash = ?`,
      )
      .get(tokenHash) as
      | {
          id: string;
          user_id: string;
          expires_at: string;
          revoked_at: string | null;
          email: string;
          name: string;
          platform_role: 'USER' | 'SUPER_ADMIN';
        }
      | undefined;

    if (!row || row.revoked_at !== null || new Date(row.expires_at).getTime() <= Date.now()) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired');
    }

    const nextRefreshToken = withTransaction(db, () => {
      db.prepare(`UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE id = ?`).run(row.id);
      return issueRefreshToken(db, row.user_id, body.deviceLabel);
    });

    const accessToken = await signAccessToken({
      sub: row.user_id,
      email: row.email,
      platformRole: row.platform_role,
    });

    return {
      data: {
        accessToken,
        refreshToken: nextRefreshToken,
      },
    };
  });

  app.post('/api/v1/auth/logout', { schema: { tags: ['Auth'] } }, async (request) => {
    const body = z.object({ refreshToken: z.string().min(10) }).parse(request.body);
    const tokenHash = hashToken(body.refreshToken);
    db.prepare(`UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE token_hash = ? AND revoked_at IS NULL`).run(
      tokenHash,
    );
    return { data: { loggedOut: true } };
  });

  app.get('/api/v1/auth/me', { preHandler: authenticate, schema: { tags: ['Auth'] } }, async (request) => {
    const user = request.authUser!;
    return {
      data: {
        user,
        workspaces: listUserWorkspaces(db, user.id),
      },
    };
  });
}

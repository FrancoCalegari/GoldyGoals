import type { FastifyRequest } from 'fastify';
import type { Db } from '../db/index.ts';
import { AppError } from '../lib/errors.ts';
import { verifyAccessToken } from '../lib/jwt.ts';
import { generateCode } from '../lib/crypto.ts';
import { parseContactLinks, type ContactLinks } from '../routes/users.ts';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  platformRole: 'USER' | 'SUPER_ADMIN';
  avatarUrl: string | null;
  contactLinks: ContactLinks;
  soundEnabled: boolean;
}

export interface WorkspaceRow {
  id: string;
  type: 'COUPLE' | 'INSTITUTION';
  name: string;
  status: 'PENDING_PAIRING' | 'ACTIVE' | 'SUSPENDED';
  invite_code: string;
  created_by_user_id: string;
  created_at: string;
}

export interface WorkspaceMemberRow {
  id: string;
  workspace_id: string;
  user_id: string;
  role: 'COUPLE_PARTNER' | 'INSTITUTION_ADMIN' | 'TEACHER' | 'STUDENT';
  status: 'PENDING_APPROVAL' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED';
  coin_balance: number;
  created_at: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthUser;
  }
}

export function createAuthenticateHook(db: Db) {
  return async function authenticate(request: FastifyRequest): Promise<void> {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AppError(401, 'UNAUTHORIZED', 'Missing Bearer authorization token');
    }
    const token = authHeader.slice('Bearer '.length).trim();
    const claims = await verifyAccessToken(token);
    const user = db
      .prepare('SELECT id, email, name, platform_role, avatar_url, contact_links, sound_enabled FROM users WHERE id = ?')
      .get(claims.sub) as
      | {
          id: string;
          email: string;
          name: string;
          platform_role: 'USER' | 'SUPER_ADMIN';
          avatar_url: string | null;
          contact_links: string;
          sound_enabled: number;
        }
      | undefined;

    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'User account no longer exists');
    }

    request.authUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      platformRole: user.platform_role,
      avatarUrl: user.avatar_url,
      contactLinks: parseContactLinks(user.contact_links),
      soundEnabled: user.sound_enabled === 1,
    };
  };
}

export function requireSuperAdmin(request: FastifyRequest): AuthUser {
  if (!request.authUser) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
  }
  if (request.authUser.platformRole !== 'SUPER_ADMIN') {
    throw new AppError(403, 'FORBIDDEN', 'Super admin privileges required');
  }
  return request.authUser;
}

export interface WorkspaceContext {
  user: AuthUser;
  workspace: WorkspaceRow;
  member: WorkspaceMemberRow | null;
  isSuperAdmin: boolean;
}

export function loadWorkspaceContext(
  db: Db,
  request: FastifyRequest,
  workspaceId: string,
  options?: {
    requireActiveWorkspace?: boolean;
    requireActiveMembership?: boolean;
    allowSuperAdmin?: boolean;
  },
): WorkspaceContext {
  const user = request.authUser;
  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
  }

  const workspace = db
    .prepare('SELECT * FROM workspaces WHERE id = ?')
    .get(workspaceId) as WorkspaceRow | undefined;

  if (!workspace) {
    throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found');
  }

  const member = db
    .prepare('SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
    .get(workspaceId, user.id) as WorkspaceMemberRow | undefined;

  const isSuperAdmin = user.platformRole === 'SUPER_ADMIN';
  if (!member && !(options?.allowSuperAdmin && isSuperAdmin)) {
    throw new AppError(403, 'WORKSPACE_ACCESS_DENIED', 'You do not belong to this workspace');
  }

  const requireActiveMembership = options?.requireActiveMembership ?? true;
  if (member && requireActiveMembership) {
    if (member.status === 'PENDING_APPROVAL') {
      throw new AppError(403, 'MEMBERSHIP_PENDING_APPROVAL', 'Your membership is awaiting administrator approval');
    }
    if (member.status !== 'ACTIVE') {
      throw new AppError(403, 'MEMBERSHIP_INACTIVE', 'Your membership in this workspace is not active');
    }
  }

  const requireActiveWorkspace = options?.requireActiveWorkspace ?? true;
  if (requireActiveWorkspace) {
    if (workspace.type === 'COUPLE' && workspace.status === 'PENDING_PAIRING') {
      throw new AppError(
        409,
        'WORKSPACE_PAIRING_REQUIRED',
        'A couple workspace requires 2 linked accounts before creating or completing goals and rewards',
      );
    }
    if (workspace.status === 'SUSPENDED') {
      throw new AppError(403, 'WORKSPACE_SUSPENDED', 'This workspace is suspended');
    }
  }

  return {
    user,
    workspace,
    member: member ?? null,
    isSuperAdmin,
  };
}

export function generateUniqueCode(db: Db, table: 'workspaces' | 'groups', column: 'invite_code' | 'join_code'): string {
  for (let i = 0; i < 10; i += 1) {
    const code = generateCode(8);
    const existing = db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).get(code);
    if (!existing) return code;
  }
  return generateCode(12);
}

export function isInstitutionStaff(member: WorkspaceMemberRow | null): boolean {
  return member?.role === 'INSTITUTION_ADMIN' || member?.role === 'TEACHER';
}

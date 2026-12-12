import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTransaction, type Db } from '../db/index.ts';
import { hashPassword, verifyPassword } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { createAuthenticateHook } from '../plugins/auth.ts';

export const safeMediaUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine(
    (v) => v === '' || v.startsWith('/api/v1/uploads/') || v.startsWith('https://') || v.startsWith('http://'),
    'Must be an uploaded image path or http(s) URL',
  );

const contactLinksSchema = z.object({
  instagram: z.string().trim().max(200).optional(),
  facebook: z.string().trim().max(200).optional(),
  website: z
    .string()
    .trim()
    .max(300)
    .refine(
      (v) => v === '' || v.startsWith('https://') || v.startsWith('http://'),
      'Website must start with http:// or https://',
    )
    .optional(),
  whatsapp: z.string().trim().max(100).optional(),
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  avatarUrl: safeMediaUrlSchema.nullable().optional(),
  contactLinks: contactLinksSchema.optional(),
  soundEnabled: z.boolean().optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(6).max(200),
});

export interface ContactLinks {
  instagram?: string;
  facebook?: string;
  website?: string;
  whatsapp?: string;
}

export function parseContactLinks(raw: string | null | undefined): ContactLinks {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clean: ContactLinks = {};
    for (const key of ['instagram', 'facebook', 'website', 'whatsapp'] as const) {
      if (typeof parsed[key] === 'string' && parsed[key].trim()) {
        clean[key] = parsed[key].trim();
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function registerUserRoutes(app: FastifyInstance, db: Db): void {
  const authenticate = createAuthenticateHook(db);

  app.get('/api/v1/users/me/profile', { preHandler: authenticate, schema: { tags: ['Users'] } }, async (request) => {
    const row = db
      .prepare(
        `SELECT id, email, name, platform_role, avatar_url, contact_links, sound_enabled, created_at
         FROM users WHERE id = ?`,
      )
      .get(request.authUser!.id) as {
      id: string;
      email: string;
      name: string;
      platform_role: 'USER' | 'SUPER_ADMIN';
      avatar_url: string | null;
      contact_links: string;
      sound_enabled: number;
      created_at: string;
    };

    return {
      data: {
        id: row.id,
        email: row.email,
        name: row.name,
        platformRole: row.platform_role,
        avatarUrl: row.avatar_url,
        contactLinks: parseContactLinks(row.contact_links),
        soundEnabled: row.sound_enabled === 1,
        createdAt: row.created_at,
      },
    };
  });

  app.patch('/api/v1/users/me/profile', { preHandler: authenticate, schema: { tags: ['Users'] } }, async (request) => {
    const body = updateProfileSchema.parse(request.body);
    const userId = request.authUser!.id;

    const current = db
      .prepare('SELECT name, avatar_url, contact_links, sound_enabled FROM users WHERE id = ?')
      .get(userId) as {
      name: string;
      avatar_url: string | null;
      contact_links: string;
      sound_enabled: number;
    };

    const nextName = body.name ?? current.name;
    const nextAvatar =
      body.avatarUrl === undefined ? current.avatar_url : body.avatarUrl ? body.avatarUrl : null;
    const mergedContacts = body.contactLinks
      ? {
          ...parseContactLinks(current.contact_links),
          ...body.contactLinks,
        }
      : parseContactLinks(current.contact_links);

    const cleanedContacts: ContactLinks = {};
    for (const key of ['instagram', 'facebook', 'website', 'whatsapp'] as const) {
      const val = mergedContacts[key]?.trim();
      if (val) cleanedContacts[key] = val;
    }

    const nextSound = body.soundEnabled === undefined ? current.sound_enabled : body.soundEnabled ? 1 : 0;

    db.prepare(
      `UPDATE users
       SET name = ?, avatar_url = ?, contact_links = ?, sound_enabled = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(nextName, nextAvatar, JSON.stringify(cleanedContacts), nextSound, userId);

    return {
      data: {
        id: userId,
        email: request.authUser!.email,
        name: nextName,
        platformRole: request.authUser!.platformRole,
        avatarUrl: nextAvatar,
        contactLinks: cleanedContacts,
        soundEnabled: nextSound === 1,
      },
    };
  });

  app.post(
    '/api/v1/users/me/password',
    { preHandler: authenticate, schema: { tags: ['Users'] } },
    async (request) => {
      const body = changePasswordSchema.parse(request.body);
      const userId = request.authUser!.id;

      const row = db
        .prepare('SELECT password_hash FROM users WHERE id = ?')
        .get(userId) as { password_hash: string };

      if (!verifyPassword(body.currentPassword, row.password_hash)) {
        throw new AppError(400, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect');
      }

      withTransaction(db, () => {
        db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(
          hashPassword(body.newPassword),
          userId,
        );
        db.prepare(`UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL`).run(
          userId,
        );
      });

      return { data: { passwordUpdated: true } };
    },
  );
}

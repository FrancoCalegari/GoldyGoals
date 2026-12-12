import { config } from './config.ts';
import type { Db } from './db/index.ts';
import { hashPassword, newId } from './lib/crypto.ts';

export function seedPlatformAdmin(db: Db): void {
  const email = config.adminEmail.toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (!existing) {
    db.prepare(
      `INSERT INTO users (id, email, password_hash, name, platform_role)
       VALUES (?, ?, ?, ?, 'SUPER_ADMIN')`,
    ).run(newId(), email, hashPassword(config.adminPassword), config.adminName);
  }
}

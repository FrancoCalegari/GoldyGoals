import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL = readFileSync(join(__dirname, 'schema.sql'), 'utf8');

// ponytail: using node:sqlite single-node DB (BEGIN IMMEDIATE); swap this wrapper to pg.Pool + SELECT ... FOR UPDATE if scaling horizontally.
export type Db = DatabaseSync;

let activeTxDepth = 0;

function hasColumn(db: Db, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((r) => r.name === column);
}

function runMigrations(db: Db): void {
  if (!hasColumn(db, 'users', 'avatar_url')) {
    db.exec(`ALTER TABLE users ADD COLUMN avatar_url TEXT;`);
  }
  if (!hasColumn(db, 'users', 'contact_links')) {
    db.exec(`ALTER TABLE users ADD COLUMN contact_links TEXT NOT NULL DEFAULT '{}';`);
  }
  if (!hasColumn(db, 'users', 'sound_enabled')) {
    db.exec(`ALTER TABLE users ADD COLUMN sound_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sound_enabled IN (0, 1));`);
  }
  if (!hasColumn(db, 'users', 'updated_at')) {
    db.exec(`ALTER TABLE users ADD COLUMN updated_at TEXT;`);
  }

  if (!hasColumn(db, 'rewards', 'rarity')) {
    db.exec(
      `ALTER TABLE rewards ADD COLUMN rarity TEXT NOT NULL DEFAULT 'COMMON' CHECK (rarity IN ('COMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC'));`,
    );
  }
  if (!hasColumn(db, 'rewards', 'logo_url')) {
    db.exec(`ALTER TABLE rewards ADD COLUMN logo_url TEXT;`);
  }
  if (!hasColumn(db, 'rewards', 'banner_url')) {
    db.exec(`ALTER TABLE rewards ADD COLUMN banner_url TEXT;`);
  }
  if (!hasColumn(db, 'rewards', 'particle_effect')) {
    db.exec(
      `ALTER TABLE rewards ADD COLUMN particle_effect TEXT NOT NULL DEFAULT 'NONE' CHECK (particle_effect IN ('NONE', 'SPARKLES', 'CONFETTI', 'GOLD_RAIN', 'FIREWORKS', 'AURA'));`,
    );
  }

  const goalTableDef = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'goals'`)
    .get() as { sql: string } | undefined;

  if (goalTableDef && !goalTableDef.sql.includes('TIME_QUEST')) {
    const hasQuestPayload = hasColumn(db, 'goals', 'quest_payload');
    const hasDifficulty = hasColumn(db, 'goals', 'difficulty');
    const hasAutoVerify = hasColumn(db, 'goals', 'auto_verify');
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(`
        CREATE TABLE goals_v2 (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
          group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
          created_by_member_id TEXT NOT NULL REFERENCES workspace_members(id),
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          type TEXT NOT NULL CHECK (type IN ('TASK', 'CHALLENGE', 'QUIZ', 'PARTICIPATION', 'TIME_QUEST')),
          difficulty TEXT NOT NULL DEFAULT 'COMMON' CHECK (difficulty IN ('COMMON', 'MEDIUM', 'HARD')),
          reward_coins INTEGER NOT NULL CHECK (reward_coins > 0),
          is_repeatable INTEGER NOT NULL DEFAULT 0 CHECK (is_repeatable IN (0, 1)),
          auto_verify INTEGER NOT NULL DEFAULT 0 CHECK (auto_verify IN (0, 1)),
          due_date TEXT,
          status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
          quiz_payload TEXT,
          quest_payload TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);
      db.exec(`
        INSERT INTO goals_v2 (
          id, workspace_id, group_id, created_by_member_id, title, description,
          type, difficulty, reward_coins, is_repeatable, auto_verify, due_date, status, quiz_payload, quest_payload, created_at
        )
        SELECT
          id, workspace_id, group_id, created_by_member_id, title, description,
          type, ${hasDifficulty ? 'difficulty' : "'COMMON'"}, reward_coins, is_repeatable, ${hasAutoVerify ? 'auto_verify' : '0'}, due_date, status, quiz_payload,
          ${hasQuestPayload ? 'quest_payload' : 'NULL'}, created_at
        FROM goals;
      `);
      db.exec('DROP TABLE goals;');
      db.exec('ALTER TABLE goals_v2 RENAME TO goals;');
      db.exec('CREATE INDEX IF NOT EXISTS idx_goals_workspace_group ON goals(workspace_id, group_id, status);');
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  } else {
    if (!hasColumn(db, 'goals', 'quest_payload')) {
      db.exec('ALTER TABLE goals ADD COLUMN quest_payload TEXT;');
    }
    if (!hasColumn(db, 'goals', 'difficulty')) {
      db.exec(
        `ALTER TABLE goals ADD COLUMN difficulty TEXT NOT NULL DEFAULT 'COMMON' CHECK (difficulty IN ('COMMON', 'MEDIUM', 'HARD'));`,
      );
    }
    if (!hasColumn(db, 'goals', 'auto_verify')) {
      db.exec(
        `ALTER TABLE goals ADD COLUMN auto_verify INTEGER NOT NULL DEFAULT 0 CHECK (auto_verify IN (0, 1));`,
      );
    }
  }

  if (!hasColumn(db, 'time_quest_sessions', 'live_state')) {
    db.exec(`ALTER TABLE time_quest_sessions ADD COLUMN live_state TEXT;`);
  }
}

export function initDb(dbPath: string): Db {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);
  runMigrations(db);
  return db;
}

export function withTransaction<T>(db: Db, fn: () => T): T {
  const isOuter = activeTxDepth === 0;
  const savepoint = `sp_${activeTxDepth}`;
  activeTxDepth += 1;
  db.exec(isOuter ? 'BEGIN IMMEDIATE;' : `SAVEPOINT ${savepoint};`);
  try {
    const result = fn();
    db.exec(isOuter ? 'COMMIT;' : `RELEASE SAVEPOINT ${savepoint};`);
    return result;
  } catch (err) {
    try {
      db.exec(isOuter ? 'ROLLBACK;' : `ROLLBACK TO SAVEPOINT ${savepoint};`);
    } catch {
      // ignore rollback errors if connection already rolled back
    }
    throw err;
  } finally {
    activeTxDepth -= 1;
  }
}

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  platform_role TEXT NOT NULL DEFAULT 'USER' CHECK (platform_role IN ('USER', 'SUPER_ADMIN')),
  avatar_url TEXT,
  contact_links TEXT NOT NULL DEFAULT '{}',
  sound_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sound_enabled IN (0, 1)),
  updated_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  device_label TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('COUPLE', 'INSTITUTION')),
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING_PAIRING', 'ACTIVE', 'SUSPENDED')),
  invite_code TEXT NOT NULL UNIQUE,
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS workspace_members (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('COUPLE_PARTNER', 'INSTITUTION_ADMIN', 'TEACHER', 'STUDENT')),
  status TEXT NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'ACTIVE', 'REJECTED', 'SUSPENDED')),
  coin_balance INTEGER NOT NULL DEFAULT 0 CHECK (coin_balance >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (workspace_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members(user_id);
CREATE INDEX IF NOT EXISTS idx_workspace_members_ws_status ON workspace_members(workspace_id, status);

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('COURSE', 'WORKSHOP', 'SUBJECT', 'EVENT')),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  join_code TEXT NOT NULL UNIQUE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_groups_workspace ON groups(workspace_id);

CREATE TABLE IF NOT EXISTS group_members (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('TEACHER', 'STUDENT')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (group_id, member_id)
);

CREATE INDEX IF NOT EXISTS idx_group_members_member ON group_members(member_id);

CREATE TABLE IF NOT EXISTS goals (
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

CREATE INDEX IF NOT EXISTS idx_goals_workspace_group ON goals(workspace_id, group_id, status);

CREATE TABLE IF NOT EXISTS time_quest_sessions (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED', 'STOPPED')),
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  elapsed_seconds INTEGER NOT NULL DEFAULT 0,
  fail_reason TEXT,
  items_state TEXT,
  live_state TEXT
);

CREATE INDEX IF NOT EXISTS idx_tq_sessions_goal_member ON time_quest_sessions(goal_id, member_id, status);

CREATE TABLE IF NOT EXISTS goal_submissions (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('PENDING_REVIEW', 'APPROVED', 'REJECTED')),
  evidence_text TEXT,
  answers_payload TEXT,
  suggested_score REAL,
  final_score REAL,
  coins_awarded INTEGER NOT NULL DEFAULT 0 CHECK (coins_awarded >= 0),
  review_note TEXT,
  reviewed_by_member_id TEXT REFERENCES workspace_members(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_submissions_goal_status ON goal_submissions(goal_id, status);
CREATE INDEX IF NOT EXISTS idx_submissions_ws_member ON goal_submissions(workspace_id, member_id);

CREATE TABLE IF NOT EXISTS rewards (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
  created_by_member_id TEXT NOT NULL REFERENCES workspace_members(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cost_coins INTEGER NOT NULL CHECK (cost_coins > 0),
  stock INTEGER CHECK (stock IS NULL OR stock >= 0),
  rarity TEXT NOT NULL DEFAULT 'COMMON' CHECK (rarity IN ('COMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC')),
  logo_url TEXT,
  banner_url TEXT,
  particle_effect TEXT NOT NULL DEFAULT 'NONE' CHECK (particle_effect IN ('NONE', 'SPARKLES', 'CONFETTI', 'GOLD_RAIN', 'FIREWORKS', 'AURA')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_rewards_workspace_group ON rewards(workspace_id, group_id, is_active);

CREATE TABLE IF NOT EXISTS redemptions (
  id TEXT PRIMARY KEY,
  reward_id TEXT NOT NULL REFERENCES rewards(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
  cost_coins_snapshot INTEGER NOT NULL CHECK (cost_coins_snapshot > 0),
  status TEXT NOT NULL CHECK (status IN ('PENDING_DELIVERY', 'DELIVERED', 'CANCELLED')),
  note TEXT,
  redeemed_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_redemptions_workspace_status ON redemptions(workspace_id, status);

CREATE TABLE IF NOT EXISTS coin_transactions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount != 0),
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  type TEXT NOT NULL CHECK (type IN ('GOAL_REWARD', 'REDEMPTION_SPEND', 'REDEMPTION_REFUND', 'MANUAL_ADJUSTMENT')),
  reference_type TEXT,
  reference_id TEXT,
  description TEXT NOT NULL,
  created_by_member_id TEXT REFERENCES workspace_members(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_coin_tx_ws_member ON coin_transactions(workspace_id, member_id, created_at);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  payload TEXT,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, is_read, created_at);

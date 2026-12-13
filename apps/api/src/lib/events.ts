import { EventEmitter } from 'node:events';
import type { Db } from '../db/index.ts';
import { newId } from './crypto.ts';

export type RealtimeEventType =
  | 'GOAL_CREATED'
  | 'REWARD_CREATED'
  | 'COINS_RECEIVED'
  | 'SUBMISSION_CREATED'
  | 'SUBMISSION_REVIEWED'
  | 'REDEMPTION_CREATED'
  | 'REDEMPTION_UPDATED'
  | 'MEMBERSHIP_UPDATED'
  | 'TIME_QUEST_LIVE_UPDATE';

export interface RealtimeEvent {
  id: string;
  userId: string;
  workspaceId: string | null;
  type: RealtimeEventType;
  title: string;
  body: string;
  payload: Record<string, unknown> | null;
  createdAt: string;
}

// ponytail: in-memory EventEmitter bus for single-node SSE; swap to Redis Pub/Sub only if running multiple API replicas.
export class EventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  subscribe(userId: string, listener: (event: RealtimeEvent) => void): () => void {
    const channel = `user:${userId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  emitLive(
    userIds: Iterable<string>,
    input: {
      workspaceId: string;
      type: RealtimeEventType;
      title: string;
      body: string;
      payload?: Record<string, unknown> | null;
    },
  ): void {
    const createdAt = new Date().toISOString();
    const seen = new Set<string>();
    for (const userId of userIds) {
      if (!userId || seen.has(userId)) continue;
      seen.add(userId);
      const event: RealtimeEvent = {
        id: newId(),
        userId,
        workspaceId: input.workspaceId,
        type: input.type,
        title: input.title,
        body: input.body,
        payload: input.payload ?? null,
        createdAt,
      };
      this.emitter.emit(`user:${userId}`, event);
    }
  }

  notifyUser(
    db: Db,
    input: {
      userId: string;
      workspaceId?: string | null;
      type: RealtimeEventType;
      title: string;
      body: string;
      payload?: Record<string, unknown> | null;
    },
  ): RealtimeEvent {
    const id = newId();
    const createdAt = new Date().toISOString();
    const payloadJson = input.payload ? JSON.stringify(input.payload) : null;

    db.prepare(
      `INSERT INTO notifications (id, user_id, workspace_id, type, title, body, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, input.userId, input.workspaceId ?? null, input.type, input.title, input.body, payloadJson, createdAt);

    const event: RealtimeEvent = {
      id,
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
      type: input.type,
      title: input.title,
      body: input.body,
      payload: input.payload ?? null,
      createdAt,
    };

    this.emitter.emit(`user:${input.userId}`, event);
    return event;
  }

  notifyWorkspaceMembers(
    db: Db,
    input: {
      workspaceId: string;
      excludeUserId?: string;
      groupId?: string | null;
      roles?: string[];
      type: RealtimeEventType;
      title: string;
      body: string;
      payload?: Record<string, unknown> | null;
    },
  ): void {
    const conditions = [`wm.workspace_id = ?`, `wm.status = 'ACTIVE'`];
    const params: string[] = [input.workspaceId];

    if (input.excludeUserId) {
      conditions.push(`wm.user_id != ?`);
      params.push(input.excludeUserId);
    }
    if (input.roles?.length) {
      conditions.push(`wm.role IN (${input.roles.map(() => '?').join(', ')})`);
      params.push(...input.roles);
    }
    if (input.groupId) {
      conditions.push(
        `(wm.role IN ('INSTITUTION_ADMIN', 'TEACHER') OR wm.id IN (SELECT member_id FROM group_members WHERE group_id = ?))`,
      );
      params.push(input.groupId);
    }

    const recipients = db
      .prepare(`SELECT DISTINCT wm.user_id FROM workspace_members wm WHERE ${conditions.join(' AND ')}`)
      .all(...params) as Array<{ user_id: string }>;

    for (const r of recipients) {
      this.notifyUser(db, {
        userId: r.user_id,
        workspaceId: input.workspaceId,
        type: input.type,
        title: input.title,
        body: input.body,
        payload: input.payload,
      });
    }
  }
}

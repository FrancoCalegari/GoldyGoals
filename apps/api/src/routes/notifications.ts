import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/index.ts';
import { AppError } from '../lib/errors.ts';
import { EventBus } from '../lib/events.ts';
import { verifyAccessToken } from '../lib/jwt.ts';
import { createAuthenticateHook } from '../plugins/auth.ts';

export function registerNotificationRoutes(app: FastifyInstance, db: Db, eventBus: EventBus): void {
  const authenticate = createAuthenticateHook(db);
  const activeStreams = new Set<() => void>();

  app.addHook('onClose', async () => {
    for (const closeStream of activeStreams) {
      closeStream();
    }
    activeStreams.clear();
  });

  app.get('/api/v1/events/stream', { schema: { tags: ['Notifications'] } }, async (request, reply) => {
    const authHeader = request.headers.authorization;
    const query = request.query as { token?: string };
    const rawToken = authHeader?.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : query.token?.trim();

    if (!rawToken) {
      throw new AppError(401, 'UNAUTHORIZED', 'Missing access token for SSE stream');
    }

    const claims = await verifyAccessToken(rawToken);
    const user = db.prepare('SELECT id FROM users WHERE id = ?').get(claims.sub) as { id: string } | undefined;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'User account not found');
    }

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');

    const unsubscribe = eventBus.subscribe(user.id, (event) => {
      if (!res.writableEnded) {
        res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      }
    });

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': heartbeat\n\n');
      }
    }, 25_000);
    heartbeat.unref();

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      activeStreams.delete(cleanup);
      if (!res.writableEnded) {
        res.end();
      }
    };

    activeStreams.add(cleanup);
    request.raw.on('close', cleanup);
  });

  app.get(
    '/api/v1/notifications',
    { preHandler: authenticate, schema: { tags: ['Notifications'] } },
    async (request) => {
      const userId = request.authUser!.id;
      const rows = db
        .prepare(
          `SELECT id, workspace_id, type, title, body, payload, is_read, created_at
           FROM notifications
           WHERE user_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT 50`,
        )
        .all(userId) as Array<{
        id: string;
        workspace_id: string | null;
        type: string;
        title: string;
        body: string;
        payload: string | null;
        is_read: number;
        created_at: string;
      }>;

      const unreadRow = db
        .prepare(`SELECT COUNT(*) as total FROM notifications WHERE user_id = ? AND is_read = 0`)
        .get(userId) as { total: number };

      return {
        data: {
          unreadCount: unreadRow.total,
          items: rows.map((n) => ({
            id: n.id,
            workspaceId: n.workspace_id,
            type: n.type,
            title: n.title,
            body: n.body,
            payload: n.payload ? JSON.parse(n.payload) : null,
            isRead: n.is_read === 1,
            createdAt: n.created_at,
          })),
        },
      };
    },
  );

  app.patch(
    '/api/v1/notifications/:id/read',
    { preHandler: authenticate, schema: { tags: ['Notifications'] } },
    async (request) => {
      const { id } = request.params as { id: string };
      const res = db
        .prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?`)
        .run(id, request.authUser!.id);
      if (res.changes !== 1) {
        throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found');
      }
      return { data: { id, isRead: true } };
    },
  );

  app.post(
    '/api/v1/notifications/read-all',
    { preHandler: authenticate, schema: { tags: ['Notifications'] } },
    async (request) => {
      db.prepare(`UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0`).run(request.authUser!.id);
      return { data: { markedAllRead: true } };
    },
  );
}

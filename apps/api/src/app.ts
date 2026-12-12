import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { ZodError } from 'zod';
import { config } from './config.ts';
import { initDb, type Db } from './db/index.ts';
import { AppError } from './lib/errors.ts';
import { EventBus } from './lib/events.ts';
import { registerAdminRoutes } from './routes/admin.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerGoalRoutes } from './routes/goals.ts';
import { registerGroupRoutes } from './routes/groups.ts';
import { registerNotificationRoutes } from './routes/notifications.ts';
import { registerRewardRoutes } from './routes/rewards.ts';
import { registerUploadRoutes } from './routes/uploads.ts';
import { registerUserRoutes } from './routes/users.ts';
import { registerWalletRoutes } from './routes/wallet.ts';
import { registerWorkspaceRoutes } from './routes/workspaces.ts';
import { seedPlatformAdmin } from './seed.ts';

export interface BuildAppOptions {
  dbPath?: string;
  uploadsDir?: string;
  logger?: boolean;
  seedAdmin?: boolean;
  enableRateLimit?: boolean;
}

export async function buildApp(
  options: BuildAppOptions = {},
): Promise<{ app: FastifyInstance; db: Db; eventBus: EventBus }> {
  const db = initDb(options.dbPath ?? config.dbPath);
  const eventBus = new EventBus();
  if (options.seedAdmin !== false) {
    seedPlatformAdmin(db);
  }

  const app = Fastify({
    logger: options.logger ?? false,
    trustProxy: config.trustProxy,
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
  });

  await app.register(cors, {
    origin: config.corsOrigin,
    credentials: true,
  });

  await app.register(multipart, {
    limits: {
      fileSize: config.maxUploadBytes,
      files: 1,
    },
  });

  if (options.enableRateLimit !== false) {
    await app.register(rateLimit, {
      global: false,
      max: config.rateLimitMax,
      timeWindow: '1 minute',
    });
  }

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'GoldyGoals API',
        description: 'API-first backend para economía GoldyCoin en parejas e instituciones educativas.',
        version: '1.0.0',
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
        },
      },
      security: [{ bearerAuth: [] }],
    },
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
  });

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
          details: err.details ?? null,
        },
      });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: err.flatten(),
        },
      });
    }
    if (typeof (err as { statusCode?: number }).statusCode === 'number') {
      const statusCode = (err as { statusCode: number }).statusCode;
      return reply.status(statusCode).send({
        error: {
          code: 'REQUEST_ERROR',
          message: err instanceof Error ? err.message : 'Request error',
          details: null,
        },
      });
    }

    app.log.error(err);
    return reply.status(500).send({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Unexpected server error',
        details: null,
      },
    });
  });

  const healthHandler = async () => {
    db.prepare('SELECT 1').get();
    return { data: { status: 'ok', service: 'goldygoals-api', db: 'ok' } };
  };
  app.get('/health', healthHandler);
  app.get('/api/v1/health', healthHandler);

  registerAuthRoutes(app, db);
  registerUserRoutes(app, db);
  registerUploadRoutes(app, db, options.uploadsDir ?? config.uploadsDir);
  registerNotificationRoutes(app, db, eventBus);
  registerWorkspaceRoutes(app, db, eventBus);
  registerAdminRoutes(app, db);
  registerGroupRoutes(app, db);
  registerGoalRoutes(app, db, eventBus);
  registerRewardRoutes(app, db, eventBus);
  registerWalletRoutes(app, db, eventBus);

  app.addHook('onClose', async () => {
    db.close();
  });

  return { app, db, eventBus };
}

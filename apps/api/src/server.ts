import { buildApp } from './app.ts';
import { config, validateProductionConfig } from './config.ts';

validateProductionConfig();

const { app } = await buildApp({
  dbPath: config.dbPath,
  logger: true,
  seedAdmin: true,
});

const shutdown = async (signal: string) => {
  app.log.info(`Received ${signal}, shutting down GoldyGoals API...`);
  await app.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ port: config.port, host: config.host });
  app.log.info(`GoldyGoals API ready at http://localhost:${config.port} (OpenAPI docs at /docs)`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

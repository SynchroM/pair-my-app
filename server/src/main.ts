import { buildApp } from './app.js';
import { loadConfig } from './config.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const app = buildApp({
    dbPath: config.dbPath,
    logger: { level: config.logLevel },
    allowedAppIds: config.allowedAppIds,
    corsOrigins: config.corsOrigins,
    maxPairings: config.maxPairings,
    maxPendingPairings: config.maxPendingPairings,
    trustProxy: config.trustProxy,
  });

  const shutdown = async (signal: string): Promise<void> => {
    app.server.log.info({ signal }, 'Shutting down Relay server');
    try {
      await app.close();
      process.exit(0);
    } catch (error) {
      app.server.log.error({ err: error }, 'Error during Relay shutdown');
      process.exit(1);
    }
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    await app.server.listen({ host: config.host, port: config.port });
  } catch (error) {
    app.server.log.error({ err: error }, 'Failed to start Relay server');
    await app.close();
    process.exit(1);
  }
}

void main();

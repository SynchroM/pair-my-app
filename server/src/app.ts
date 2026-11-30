import Fastify, { type FastifyInstance } from 'fastify';
import { createDatabase, isDatabaseHealthy, type RelayDatabase } from './db.js';

export interface BuildAppOptions {
  db?: RelayDatabase;
  dbPath?: string;
  logger?: boolean | { level: string };
}

export interface RelayApp {
  server: FastifyInstance;
  db: RelayDatabase;
  close: () => Promise<void>;
}

export function buildApp(options: BuildAppOptions = {}): RelayApp {
  const ownsDb = options.db === undefined;
  const db = options.db ?? createDatabase(options.dbPath ?? './data/pairmyapp.db');

  const server = Fastify({
    logger: options.logger ?? true,
  });

  server.get('/healthz', async (_request, reply) => {
    if (!isDatabaseHealthy(db)) {
      return reply.code(503).send({
        status: 'error',
        message: 'Database unavailable',
      });
    }

    return reply.code(200).send({ status: 'ok' });
  });

  server.addHook('onClose', async () => {
    if (ownsDb && db.open) {
      db.close();
    }
  });

  return {
    server,
    db,
    close: async () => {
      await server.close();
      if (ownsDb && db.open) {
        db.close();
      }
    },
  };
}

import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import { createDatabase, isDatabaseHealthy, type RelayDatabase } from './db.js';
import { PendingPairingStore } from './pendingStore.js';
import { registerPairRoutes } from './routes/pair.js';

export interface BuildAppOptions {
  db?: RelayDatabase;
  dbPath?: string;
  logger?: FastifyServerOptions['logger'];
  now?: () => number;
}

export interface RelayApp {
  server: FastifyInstance;
  db: RelayDatabase;
  pendingStore: PendingPairingStore;
  close: () => Promise<void>;
}

export function buildApp(options: BuildAppOptions = {}): RelayApp {
  const ownsDb = options.db === undefined;
  const db = options.db ?? createDatabase(options.dbPath ?? './data/pairmyapp.db');
  const now = options.now ?? Date.now;
  const pendingStore = new PendingPairingStore({ now });

  const server = Fastify({
    logger: options.logger ?? true,
  });

  server.setErrorHandler((error: FastifyError, _request, reply) => {
    const statusCode = error.statusCode ?? 500;
    if (statusCode === 400) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: error.message,
      });
    }

    if (statusCode >= 500) {
      server.log.error({ err: error }, 'Unhandled server error');
      return reply.code(statusCode).send({
        error: 'internal_error',
        message: 'Internal server error',
      });
    }

    return reply.code(statusCode).send({
      error: 'request_error',
      message: error.message,
    });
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

  registerPairRoutes(server, { db, pendingStore, now });

  server.addHook('onClose', async () => {
    if (ownsDb && db.open) {
      db.close();
    }
  });

  return {
    server,
    db,
    pendingStore,
    close: async () => {
      await server.close();
      if (ownsDb && db.open) {
        db.close();
      }
    },
  };
}

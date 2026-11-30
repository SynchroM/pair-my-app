export interface RelayConfig {
  host: string;
  port: number;
  dbPath: string;
  logLevel: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig {
  const rawPort = env.PORT ?? '3000';
  const port = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT value: ${rawPort}`);
  }

  return {
    host: env.HOST ?? '0.0.0.0',
    port,
    dbPath: env.DB_PATH ?? './data/pairmyapp.db',
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}

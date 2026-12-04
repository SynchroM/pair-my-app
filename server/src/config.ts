export const DEFAULT_MAX_PAIRINGS = 10_000;
export const DEFAULT_MAX_PENDING_PAIRINGS = 1_000;

export interface RelayConfig {
  host: string;
  port: number;
  dbPath: string;
  logLevel: string;
  allowedAppIds: string[] | undefined;
  corsOrigins: string[] | undefined;
  maxPairings: number;
  maxPendingPairings: number;
  trustProxy: boolean | string;
}

function parsePositiveInt(raw: string | undefined, defaultValue: number, name: string): number {
  if (raw === undefined || raw.trim() === '') {
    return defaultValue;
  }

  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${name} value: ${raw}`);
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid ${name} value: ${raw}`);
  }

  return parsed;
}

function parseAllowedAppIds(raw: string | undefined): string[] | undefined {
  if (!raw) {
    return undefined;
  }

  const list = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  return list.length > 0 ? list : undefined;
}

function parseCorsOrigins(raw: string | undefined): string[] | undefined {
  if (!raw) {
    return undefined;
  }

  const list = raw
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => entry.length > 0);

  if (list.length === 0 || list.includes('*')) {
    return undefined;
  }

  return list;
}

function parseTrustProxy(raw: string | undefined): boolean | string {
  if (raw === undefined || raw.trim() === '') {
    return false;
  }

  const trimmed = raw.trim();
  if (trimmed === 'true') {
    return true;
  }
  if (trimmed === 'false') {
    return false;
  }
  return trimmed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig {
  const rawPort = env.PORT ?? '3000';
  if (!/^\d+$/.test(rawPort)) {
    throw new Error(`Invalid PORT value: ${rawPort}`);
  }
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT value: ${rawPort}`);
  }

  return {
    host: env.HOST ?? '0.0.0.0',
    port,
    dbPath: env.DB_PATH ?? './data/pairmyapp.db',
    logLevel: env.LOG_LEVEL ?? 'info',
    allowedAppIds: parseAllowedAppIds(env.ALLOWED_APP_IDS),
    corsOrigins: parseCorsOrigins(env.CORS_ORIGINS),
    maxPairings: parsePositiveInt(env.MAX_PAIRINGS, DEFAULT_MAX_PAIRINGS, 'MAX_PAIRINGS'),
    maxPendingPairings: parsePositiveInt(
      env.MAX_PENDING_PAIRINGS,
      DEFAULT_MAX_PENDING_PAIRINGS,
      'MAX_PENDING_PAIRINGS',
    ),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
  };
}

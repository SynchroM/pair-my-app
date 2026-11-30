const APP_ID_PATTERN = /^[a-zA-Z0-9._-]+$/;
const MAX_FIELD_LENGTH = 64;
const MAX_PAIRING_CODE_LENGTH = 256;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateAppId(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  if (value.length < 1 || value.length > MAX_FIELD_LENGTH) {
    return null;
  }

  if (!APP_ID_PATTERN.test(value)) {
    return null;
  }

  return value;
}

export function validateDeviceName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_FIELD_LENGTH) {
    return null;
  }

  return trimmed;
}

export function validatePairingCode(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  if (value.length < 1 || value.length > MAX_PAIRING_CODE_LENGTH) {
    return null;
  }

  if (value.trim().length === 0) {
    return null;
  }

  return value;
}

export function extractBearerToken(headerValue: string | string[] | undefined): string | null {
  if (typeof headerValue !== 'string') {
    return null;
  }

  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  return match?.[1] ?? null;
}

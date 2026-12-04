export class RelayHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'RelayHttpError';
    this.status = status;
    this.code = code;
  }
}

export class RelayControlError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'RelayControlError';
    this.code = code;
  }
}

export async function parseRelayErrorResponse(response: Response): Promise<RelayHttpError> {
  const fallbackMessage = response.statusText || `HTTP ${response.status}`;

  try {
    const body = (await response.json()) as { error?: unknown; message?: unknown };
    const code =
      typeof body.error === 'string' && body.error.length > 0 ? body.error : 'http_error';
    const message =
      typeof body.message === 'string' && body.message.length > 0 ? body.message : fallbackMessage;
    return new RelayHttpError(response.status, code, message);
  } catch {
    return new RelayHttpError(response.status, 'http_error', fallbackMessage);
  }
}

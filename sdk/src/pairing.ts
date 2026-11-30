import { parseRelayErrorResponse } from './errors.js';
import { formatQrPayload, type PairingQrData, type QrPayloadFormatter } from './qr.js';

export const DEFAULT_POLL_INTERVAL_MS = 1000;

export interface StartPairingOptions {
  relayUrl: string;
  appId: string;
  deviceName: string;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
}

export interface WaitForPairingOptions {
  pollIntervalMs?: number;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
}

export interface WaitForPairingResult {
  pairId: string;
  desktopToken: string;
  partnerName: string;
}

export interface PendingPairingSession {
  readonly relayUrl: string;
  readonly appId: string;
  readonly pairingCode: string;
  readonly expiresAt: string;
  buildQrPayload(formatter: QrPayloadFormatter): string;
  waitForPairing(options?: WaitForPairingOptions): Promise<WaitForPairingResult>;
}

export interface CompletePairingOptions {
  relayUrl: string;
  pairingCode: string;
  deviceName: string;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
}

export interface CompletePairingResult {
  pairId: string;
  token: string;
  partnerName: string;
}

interface PairStartResponse {
  pairingCode: string;
  pollToken: string;
  expiresAt: string;
}

type PairStatusResponse =
  | { status: 'pending' }
  | {
      status: 'completed';
      pairId: string;
      desktopToken: string;
      partnerName: string;
    };

interface PairCompleteResponse {
  pairId: string;
  mobileToken: string;
  partnerName: string;
}

function normalizeRelayUrl(relayUrl: string): string {
  return relayUrl.replace(/\/+$/, '');
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }

  return new DOMException('The operation was aborted', 'AbortError');
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError(signal);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    throwIfAborted(signal);
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    throwIfAborted(signal);

    const onAbort = (): void => {
      clearTimeout(timer);
      reject(createAbortError(signal));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function startPairing(options: StartPairingOptions): Promise<PendingPairingSession> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const baseUrl = normalizeRelayUrl(options.relayUrl);

  const response = await fetchImpl(`${baseUrl}/pair/start`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      appId: options.appId,
      deviceName: options.deviceName,
    }),
    signal: options.signal,
  });

  if (!response.ok) {
    throw await parseRelayErrorResponse(response);
  }

  const data = (await response.json()) as PairStartResponse;
  // Keep pollToken private inside this closure so QR builders and serialized session data never expose it.
  const pollToken = data.pollToken;
  const qrData: PairingQrData = {
    relayUrl: baseUrl,
    appId: options.appId,
    pairingCode: data.pairingCode,
    expiresAt: data.expiresAt,
  };

  return {
    relayUrl: baseUrl,
    appId: options.appId,
    pairingCode: data.pairingCode,
    expiresAt: data.expiresAt,
    buildQrPayload(formatter: QrPayloadFormatter): string {
      return formatQrPayload(qrData, formatter);
    },
    async waitForPairing(waitOptions: WaitForPairingOptions = {}): Promise<WaitForPairingResult> {
      const pollFetch = waitOptions.fetch ?? fetchImpl;
      const pollIntervalMs = waitOptions.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
      const signal = waitOptions.signal ?? options.signal;

      while (true) {
        throwIfAborted(signal);

        const pollResponse = await pollFetch(`${baseUrl}/pair/status`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${pollToken}`,
          },
          signal,
        });

        if (!pollResponse.ok) {
          throw await parseRelayErrorResponse(pollResponse);
        }

        const statusBody = (await pollResponse.json()) as PairStatusResponse;
        if (statusBody.status === 'completed') {
          return {
            pairId: statusBody.pairId,
            desktopToken: statusBody.desktopToken,
            partnerName: statusBody.partnerName,
          };
        }

        await sleep(pollIntervalMs, signal);
      }
    },
  };
}

export async function completePairing(
  options: CompletePairingOptions,
): Promise<CompletePairingResult> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const baseUrl = normalizeRelayUrl(options.relayUrl);

  const response = await fetchImpl(`${baseUrl}/pair/complete`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      pairingCode: options.pairingCode,
      deviceName: options.deviceName,
    }),
    signal: options.signal,
  });

  if (!response.ok) {
    throw await parseRelayErrorResponse(response);
  }

  const data = (await response.json()) as PairCompleteResponse;
  return {
    pairId: data.pairId,
    token: data.mobileToken,
    partnerName: data.partnerName,
  };
}

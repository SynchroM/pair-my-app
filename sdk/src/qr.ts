export interface PairingQrData {
  relayUrl: string;
  appId: string;
  pairingCode: string;
  expiresAt: string;
}

export type QrPayloadFormatter =
  | {
      scheme: string;
      host?: string;
    }
  | {
      baseUrl: string;
    }
  | ((data: PairingQrData) => string);

export interface ParsedQrPayload {
  pairingCode: string;
  relayUrl?: string;
  appId?: string;
}

const SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*$/;

export function formatQrPayload(data: PairingQrData, formatter: QrPayloadFormatter): string {
  // Always construct a clean object containing only public QR fields so pollToken can never leak.
  const qrData: PairingQrData = {
    relayUrl: data.relayUrl,
    appId: data.appId,
    pairingCode: data.pairingCode,
    expiresAt: data.expiresAt,
  };

  if (typeof formatter === 'function') {
    return formatter(qrData);
  }

  if ('scheme' in formatter) {
    if (!SCHEME_PATTERN.test(formatter.scheme)) {
      throw new Error(`Invalid URI scheme: ${formatter.scheme}`);
    }

    const host = formatter.host ?? 'pair';
    if (host.length === 0) {
      throw new Error('QR payload URI host must be non-empty');
    }

    const url = new URL(`${formatter.scheme}://${host}`);
    url.searchParams.set('code', qrData.pairingCode);
    url.searchParams.set('relay', qrData.relayUrl);
    url.searchParams.set('appId', qrData.appId);
    return url.toString();
  }

  const url = new URL(formatter.baseUrl);
  url.searchParams.set('code', qrData.pairingCode);
  url.searchParams.set('relay', qrData.relayUrl);
  url.searchParams.set('appId', qrData.appId);
  return url.toString();
}

export function parseQrPayloadUrl(payload: string): ParsedQrPayload {
  const url = new URL(payload);
  const pairingCode = url.searchParams.get('code') ?? url.searchParams.get('pairingCode');
  if (!pairingCode) {
    throw new Error('QR payload URL does not contain a pairing code');
  }

  const relayUrl = url.searchParams.get('relay') ?? url.searchParams.get('relayUrl') ?? undefined;
  const appId = url.searchParams.get('appId') ?? undefined;

  return {
    pairingCode,
    ...(relayUrl ? { relayUrl } : {}),
    ...(appId ? { appId } : {}),
  };
}

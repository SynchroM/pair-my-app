export const SDK_VERSION = '0.1.0';

export interface RelayClientConfig {
  relayUrl: string;
  appId: string;
}

export { RelayHttpError } from './errors.js';
export {
  type CompletePairingOptions,
  type CompletePairingResult,
  completePairing,
  DEFAULT_POLL_INTERVAL_MS,
  type PendingPairingSession,
  type StartPairingOptions,
  startPairing,
  type WaitForPairingOptions,
  type WaitForPairingResult,
} from './pairing.js';
export {
  formatQrPayload,
  type PairingQrData,
  type ParsedQrPayload,
  parseQrPayloadUrl,
  type QrPayloadFormatter,
} from './qr.js';

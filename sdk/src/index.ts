export const SDK_VERSION = '0.1.0';

export interface RelayClientConfig {
  relayUrl: string;
  appId: string;
}

export { RelayControlError, RelayHttpError } from './errors.js';
export {
  type CompletePairingOptions,
  type CompletePairingResult,
  completePairing,
  createMemoryPairingStorage,
  DEFAULT_POLL_INTERVAL_MS,
  type PairingStateClearer,
  type PairingStorage,
  type PendingPairingSession,
  type StartPairingOptions,
  type StoredPairing,
  startPairing,
  type UnpairOptions,
  type UnpairResult,
  unpair,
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
export {
  buildWebSocketUrl,
  type ConnectionUnpairOptions,
  type ConnectOptions,
  connect,
  createRelayConnection,
  DEFAULT_RECONNECT_BACKOFF_FACTOR,
  DEFAULT_RECONNECT_INITIAL_DELAY_MS,
  DEFAULT_RECONNECT_JITTER,
  DEFAULT_RECONNECT_MAX_DELAY_MS,
  type ReconnectingEvent,
  type RelayCloseEvent,
  RelayConnection,
  type RelayConnectionEvents,
  type RelayConnectionState,
  type WebSocketLike,
  type WebSocketLikeConstructor,
  WS_CLOSE_MESSAGE_TOO_BIG,
  WS_CLOSE_PAIRING_INVALIDATED,
  WS_CLOSE_SESSION_REPLACED,
} from './ws.js';

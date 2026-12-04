import { RelayControlError } from './errors.js';
import { type PairingStateClearer, type UnpairResult, unpair } from './pairing.js';

export const WS_CLOSE_PAIRING_INVALIDATED = 4001;
export const WS_CLOSE_SESSION_REPLACED = 4002;
export const WS_CLOSE_MESSAGE_TOO_BIG = 1009;

export const DEFAULT_RECONNECT_INITIAL_DELAY_MS = 500;
export const DEFAULT_RECONNECT_MAX_DELAY_MS = 30_000;
export const DEFAULT_RECONNECT_BACKOFF_FACTOR = 2;
export const DEFAULT_RECONNECT_JITTER = 0.2;

export type RelayConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface RelayCloseEvent {
  code: number;
  reason: string;
  wasClean: boolean;
  willReconnect: boolean;
}

export interface ReconnectingEvent {
  attempt: number;
  delayMs: number;
}

export interface WebSocketLike {
  readonly readyState: number;
  binaryType: 'blob' | 'arraybuffer';
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open', listener: (event: Event) => void): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  addEventListener(type: 'close', listener: (event: CloseEvent) => void): void;
  addEventListener(type: 'error', listener: (event: Event) => void): void;
  removeEventListener(type: 'open', listener: (event: Event) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'close', listener: (event: CloseEvent) => void): void;
  removeEventListener(type: 'error', listener: (event: Event) => void): void;
}

export type WebSocketLikeConstructor = new (url: string) => WebSocketLike;

export interface RelayConnectionEvents {
  open: () => void;
  close: (event: RelayCloseEvent) => void;
  message: (data: Uint8Array) => void;
  peerOnline: () => void;
  peerOffline: () => void;
  error: (error: RelayControlError | Error) => void;
  invalidated: () => void;
  replaced: () => void;
  reconnecting: (info: ReconnectingEvent) => void;
}

export interface ConnectionUnpairOptions {
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
}

export interface ConnectOptions {
  relayUrl: string;
  token: string;
  storage?: PairingStateClearer;
  onClearState?: () => void | Promise<void>;
  reconnect?: boolean;
  reconnectInitialDelayMs?: number;
  reconnectMaxDelayMs?: number;
  reconnectBackoffFactor?: number;
  reconnectJitter?: number;
  WebSocket?: WebSocketLikeConstructor;
  onOpen?: () => void;
  onClose?: (event: RelayCloseEvent) => void;
  onMessage?: (data: Uint8Array) => void;
  onPeerOnline?: () => void;
  onPeerOffline?: () => void;
  onError?: (error: RelayControlError | Error) => void;
  onInvalidated?: () => void;
  onReplaced?: () => void;
  onReconnecting?: (info: ReconnectingEvent) => void;
}

const WS_READY_STATE_CONNECTING = 0;
const WS_READY_STATE_OPEN = 1;

const textEncoder = new TextEncoder();

function buildHttpRelayUrl(relayUrl: string): string {
  const url = new URL(relayUrl);
  if (url.protocol === 'ws:') {
    url.protocol = 'http:';
  } else if (url.protocol === 'wss:') {
    url.protocol = 'https:';
  } else if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported relay URL protocol: ${url.protocol}`);
  }

  url.pathname = url.pathname.replace(/\/+$/, '');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

export function buildWebSocketUrl(relayUrl: string, token: string): string {
  const url = new URL(relayUrl);
  if (url.protocol === 'http:') {
    url.protocol = 'ws:';
  } else if (url.protocol === 'https:') {
    url.protocol = 'wss:';
  } else if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new Error(`Unsupported relay URL protocol: ${url.protocol}`);
  }

  const basePath = url.pathname.replace(/\/+$/, '');
  url.pathname = `${basePath}/ws`;
  url.searchParams.set('token', token);
  return url.toString();
}

export class RelayConnection {
  private readonly httpRelayUrl: string;
  private readonly wsUrl: string;
  private readonly token: string;
  private readonly storage: PairingStateClearer | undefined;
  private readonly onClearState: (() => void | Promise<void>) | undefined;
  private readonly WebSocketCtor: WebSocketLikeConstructor;
  private readonly reconnectEnabled: boolean;
  private readonly reconnectInitialDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly reconnectBackoffFactor: number;
  private readonly reconnectJitter: number;

  private readonly listeners: {
    [K in keyof RelayConnectionEvents]: Set<RelayConnectionEvents[K]>;
  } = {
    open: new Set(),
    close: new Set(),
    message: new Set(),
    peerOnline: new Set(),
    peerOffline: new Set(),
    error: new Set(),
    invalidated: new Set(),
    replaced: new Set(),
    reconnecting: new Set(),
  };

  private ws: WebSocketLike | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectAttempt = 0;
  private manuallyClosed = false;
  private _state: RelayConnectionState = 'idle';
  private _peerOnline = false;

  constructor(options: ConnectOptions) {
    if (!options.token || options.token.trim().length === 0) {
      throw new Error('Participant token must be a non-empty string');
    }

    const ctor =
      options.WebSocket ?? (globalThis.WebSocket as WebSocketLikeConstructor | undefined);
    if (!ctor) {
      throw new Error('No WebSocket implementation available in this environment');
    }

    this.httpRelayUrl = buildHttpRelayUrl(options.relayUrl);
    this.wsUrl = buildWebSocketUrl(options.relayUrl, options.token);
    this.token = options.token;
    this.storage = options.storage;
    this.onClearState = options.onClearState;
    this.WebSocketCtor = ctor;
    this.reconnectEnabled = options.reconnect ?? true;
    this.reconnectInitialDelayMs =
      options.reconnectInitialDelayMs ?? DEFAULT_RECONNECT_INITIAL_DELAY_MS;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;
    this.reconnectBackoffFactor =
      options.reconnectBackoffFactor ?? DEFAULT_RECONNECT_BACKOFF_FACTOR;
    this.reconnectJitter = Math.max(
      0,
      Math.min(1, options.reconnectJitter ?? DEFAULT_RECONNECT_JITTER),
    );

    if (options.onOpen) this.on('open', options.onOpen);
    if (options.onClose) this.on('close', options.onClose);
    if (options.onMessage) this.on('message', options.onMessage);
    if (options.onPeerOnline) this.on('peerOnline', options.onPeerOnline);
    if (options.onPeerOffline) this.on('peerOffline', options.onPeerOffline);
    if (options.onError) this.on('error', options.onError);
    if (options.onInvalidated) this.on('invalidated', options.onInvalidated);
    if (options.onReplaced) this.on('replaced', options.onReplaced);
    if (options.onReconnecting) this.on('reconnecting', options.onReconnecting);
  }

  get state(): RelayConnectionState {
    return this._state;
  }

  get isConnected(): boolean {
    return this._state === 'open' && this.ws?.readyState === WS_READY_STATE_OPEN;
  }

  get isPeerOnline(): boolean {
    return this._peerOnline;
  }

  on<K extends keyof RelayConnectionEvents>(
    event: K,
    listener: RelayConnectionEvents[K],
  ): () => void {
    this.listeners[event].add(listener);
    return () => {
      this.off(event, listener);
    };
  }

  once<K extends keyof RelayConnectionEvents>(
    event: K,
    listener: RelayConnectionEvents[K],
  ): () => void {
    const wrapper = ((...args: Parameters<RelayConnectionEvents[K]>) => {
      this.off(event, wrapper);
      (listener as (...cbArgs: unknown[]) => void)(...args);
    }) as RelayConnectionEvents[K];
    return this.on(event, wrapper);
  }

  off<K extends keyof RelayConnectionEvents>(event: K, listener: RelayConnectionEvents[K]): void {
    this.listeners[event].delete(listener);
  }

  connect(): void {
    if (
      this.ws &&
      (this.ws.readyState === WS_READY_STATE_CONNECTING ||
        this.ws.readyState === WS_READY_STATE_OPEN)
    ) {
      return;
    }

    this.clearReconnectTimer();
    this.manuallyClosed = false;
    this.openSocket();
  }

  send(data: string | Uint8Array): void {
    if (!this.ws || this.ws.readyState !== WS_READY_STATE_OPEN) {
      throw new Error('Cannot send message: WebSocket is not connected');
    }

    const payload = typeof data === 'string' ? textEncoder.encode(data) : data;
    this.ws.send(payload);
  }

  close(code = 1000, reason = 'client_closed'): void {
    this.manuallyClosed = true;
    this.clearReconnectTimer();
    this._peerOnline = false;
    this._state = 'closed';

    const socket = this.ws;
    if (
      socket &&
      (socket.readyState === WS_READY_STATE_CONNECTING || socket.readyState === WS_READY_STATE_OPEN)
    ) {
      socket.close(code, reason);
    }
  }

  async unpair(options: ConnectionUnpairOptions = {}): Promise<UnpairResult> {
    return unpair({
      relayUrl: this.httpRelayUrl,
      token: this.token,
      connection: this,
      storage: this.storage,
      onClearState: this.onClearState,
      fetch: options.fetch,
      signal: options.signal,
    });
  }

  private clearLocalStateSync(): void {
    try {
      const storageResult = this.storage?.clear();
      if (storageResult && typeof (storageResult as Promise<void>).catch === 'function') {
        void (storageResult as Promise<void>).catch((err) => {
          this.emit('error', err instanceof Error ? err : new Error(String(err)));
        });
      }
    } catch (err) {
      this.emit('error', err instanceof Error ? err : new Error(String(err)));
    }

    try {
      const hookResult = this.onClearState?.();
      if (hookResult && typeof (hookResult as Promise<void>).catch === 'function') {
        void (hookResult as Promise<void>).catch((err) => {
          this.emit('error', err instanceof Error ? err : new Error(String(err)));
        });
      }
    } catch (err) {
      this.emit('error', err instanceof Error ? err : new Error(String(err)));
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private emit<K extends keyof RelayConnectionEvents>(
    event: K,
    ...args: Parameters<RelayConnectionEvents[K]>
  ): void {
    for (const listener of [...this.listeners[event]]) {
      (listener as (...cbArgs: unknown[]) => void)(...args);
    }
  }

  private openSocket(): void {
    this._state = 'connecting';
    const socket = new this.WebSocketCtor(this.wsUrl);
    socket.binaryType = 'arraybuffer';
    this.ws = socket;

    const onOpen = (): void => {
      if (this.ws !== socket || this.manuallyClosed) {
        return;
      }

      this.reconnectAttempt = 0;
      this._state = 'open';
      this.emit('open');
    };

    const onMessage = (event: MessageEvent): void => {
      if (this.ws !== socket || this.manuallyClosed) {
        return;
      }

      const data = event.data as unknown;
      if (typeof data === 'string') {
        this.handleControlFrame(data);
        return;
      }

      if (data instanceof ArrayBuffer) {
        this.emit('message', new Uint8Array(data));
        return;
      }

      if (ArrayBuffer.isView(data)) {
        this.emit('message', new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        return;
      }

      if (typeof Blob !== 'undefined' && data instanceof Blob) {
        void data.arrayBuffer().then((buffer) => {
          if (this.ws === socket && !this.manuallyClosed) {
            this.emit('message', new Uint8Array(buffer));
          }
        });
      }
    };

    const onError = (): void => {
      if (this.ws !== socket || this.manuallyClosed) {
        return;
      }

      this.emit('error', new Error('WebSocket connection error'));
    };

    const onClose = (event: CloseEvent): void => {
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('message', onMessage);
      socket.removeEventListener('error', onError);
      socket.removeEventListener('close', onClose);

      if (this.ws !== socket) {
        return;
      }

      this.ws = undefined;
      this._peerOnline = false;

      const code = event.code;
      const reason = event.reason ?? '';
      const wasClean = event.wasClean;

      const isTerminalCode =
        code === WS_CLOSE_PAIRING_INVALIDATED || code === WS_CLOSE_SESSION_REPLACED;
      const willReconnect = !this.manuallyClosed && this.reconnectEnabled && !isTerminalCode;

      if (!willReconnect) {
        this._state = 'closed';
      }

      this.emit('close', { code, reason, wasClean, willReconnect });

      if (code === WS_CLOSE_PAIRING_INVALIDATED) {
        this.clearLocalStateSync();
        this.emit('invalidated');
        return;
      }

      if (code === WS_CLOSE_SESSION_REPLACED) {
        this.emit('replaced');
        return;
      }

      if (willReconnect && !this.manuallyClosed && this.ws === undefined) {
        this.scheduleReconnect();
      }
    };

    socket.addEventListener('open', onOpen);
    socket.addEventListener('message', onMessage);
    socket.addEventListener('error', onError);
    socket.addEventListener('close', onClose);
  }

  private scheduleReconnect(): void {
    const baseDelay = Math.min(
      this.reconnectMaxDelayMs,
      this.reconnectInitialDelayMs * this.reconnectBackoffFactor ** this.reconnectAttempt,
    );
    const delayMs = Math.round(baseDelay * (1 + Math.random() * this.reconnectJitter));
    const attempt = this.reconnectAttempt + 1;
    this.reconnectAttempt = attempt;
    this._state = 'reconnecting';

    this.emit('reconnecting', { attempt, delayMs });

    if (this.manuallyClosed || this.ws !== undefined || this.reconnectTimer !== undefined) {
      return;
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.manuallyClosed || this.ws !== undefined) {
        return;
      }
      this.openSocket();
    }, delayMs);
  }

  private handleControlFrame(rawText: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return;
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return;
    }

    const record = parsed as Record<string, unknown>;
    const type = record.type;

    if (type === 'peer_online') {
      this._peerOnline = true;
      this.emit('peerOnline');
      return;
    }

    if (type === 'peer_offline') {
      this._peerOnline = false;
      this.emit('peerOffline');
      return;
    }

    if (type === 'error') {
      const code =
        typeof record.code === 'string' && record.code.length > 0 ? record.code : 'error';
      const message =
        typeof record.message === 'string' && record.message.length > 0
          ? record.message
          : 'Relay error';
      this.emit('error', new RelayControlError(code, message));
    }
  }
}

export function createRelayConnection(options: ConnectOptions): RelayConnection {
  return new RelayConnection(options);
}

export function connect(options: ConnectOptions): RelayConnection {
  const connection = new RelayConnection(options);
  connection.connect();
  return connection;
}

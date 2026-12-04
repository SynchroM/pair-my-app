import {
  connect,
  type PendingPairingSession,
  type QrPayloadFormatter,
  type RelayConnection,
  type RelayConnectionState,
  RelayControlError,
  RelayHttpError,
  type StoredPairing,
  startPairing,
} from '@pairmyapp/sdk';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { QrCodeSvg } from './QrCodeSvg';
import { createDesktopPairingStorage } from './storage';

interface ChatMessage {
  id: string;
  sender: 'self' | 'partner' | 'system';
  text: string;
  timestamp: string;
}

const DEFAULT_RELAY_URL = 'http://localhost:3000';
const DEFAULT_APP_ID = 'com.example.pairmyapp-demo';
const DEFAULT_DEVICE_NAME = 'Demo Desktop';
const DEFAULT_QR_TARGET_URL = 'http://localhost:5174';

const textDecoder = new TextDecoder();

function resolveQrFormatter(qrTargetUrl: string): QrPayloadFormatter {
  const trimmed = qrTargetUrl.trim();
  if (trimmed.length === 0) {
    return { scheme: 'pairmyapp', host: 'pair' };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return { baseUrl: trimmed };
  }

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]+)/.exec(trimmed);
  if (schemeMatch?.[1] && schemeMatch[2]) {
    return { scheme: schemeMatch[1], host: schemeMatch[2] };
  }

  throw new Error('QR target URL must start with http://, https://, or a custom scheme://host');
}

function makeMessageId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function App() {
  const storage = useMemo(() => createDesktopPairingStorage(), []);

  const [pairing, setPairing] = useState<StoredPairing | null>(() => storage.get());
  const [relayUrl, setRelayUrl] = useState<string>(
    () => storage.get()?.relayUrl ?? DEFAULT_RELAY_URL,
  );
  const [appId, setAppId] = useState<string>(() => storage.get()?.appId ?? DEFAULT_APP_ID);
  const [deviceName, setDeviceName] = useState<string>(DEFAULT_DEVICE_NAME);
  const [qrTargetUrl, setQrTargetUrl] = useState<string>(DEFAULT_QR_TARGET_URL);

  const [pendingQrPayload, setPendingQrPayload] = useState<string | null>(null);
  const [pendingExpiresAt, setPendingExpiresAt] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [copied, setCopied] = useState(false);

  const [connectionState, setConnectionState] = useState<RelayConnectionState>('idle');
  const [peerOnline, setPeerOnline] = useState(false);
  const [isReplaced, setIsReplaced] = useState(false);
  const [isUnpairing, setIsUnpairing] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draftMessage, setDraftMessage] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const pairingAbortRef = useRef<AbortController | null>(null);
  const connectionRef = useRef<RelayConnection | null>(null);

  useEffect(() => {
    if (!pairing) {
      connectionRef.current?.close();
      connectionRef.current = null;
      setConnectionState('idle');
      setPeerOnline(false);
      return;
    }

    const activeRelayUrl = pairing.relayUrl ?? DEFAULT_RELAY_URL;
    setIsReplaced(false);

    const conn = connect({
      relayUrl: activeRelayUrl,
      token: pairing.token,
      storage,
      onOpen: () => {
        setConnectionState('open');
        setIsReplaced(false);
        setErrorMessage(null);
      },
      onClose: (event) => {
        setPeerOnline(false);
        setConnectionState(event.willReconnect ? 'reconnecting' : 'closed');
      },
      onReconnecting: () => {
        setConnectionState('reconnecting');
      },
      onPeerOnline: () => {
        setPeerOnline(true);
        setMessages((prev) => [
          ...prev,
          {
            id: makeMessageId(),
            sender: 'system',
            text: `${pairing.partnerName} is online`,
            timestamp: new Date().toLocaleTimeString(),
          },
        ]);
      },
      onPeerOffline: () => {
        setPeerOnline(false);
        setMessages((prev) => [
          ...prev,
          {
            id: makeMessageId(),
            sender: 'system',
            text: `${pairing.partnerName} went offline`,
            timestamp: new Date().toLocaleTimeString(),
          },
        ]);
      },
      onMessage: (data) => {
        const text = textDecoder.decode(data);
        setMessages((prev) => [
          ...prev,
          {
            id: makeMessageId(),
            sender: 'partner',
            text,
            timestamp: new Date().toLocaleTimeString(),
          },
        ]);
      },
      onInvalidated: () => {
        connectionRef.current = null;
        setPairing(null);
        setPeerOnline(false);
        setConnectionState('closed');
        setMessages([]);
        setNotice('Pairing invalidated (4001). Local token cleared.');
        setErrorMessage(null);
      },
      onReplaced: () => {
        setIsReplaced(true);
        setPeerOnline(false);
        setConnectionState('closed');
        setNotice('Session replaced by another connection (4002). Auto-reconnect stopped.');
      },
      onError: (err) => {
        if (err instanceof RelayControlError) {
          setErrorMessage(`Relay error (${err.code}): ${err.message}`);
        } else {
          setErrorMessage(err.message);
        }
      },
    });

    connectionRef.current = conn;
    setConnectionState(conn.state);

    return () => {
      conn.close();
      if (connectionRef.current === conn) {
        connectionRef.current = null;
      }
    };
  }, [pairing, storage]);

  useEffect(() => {
    return () => {
      pairingAbortRef.current?.abort();
    };
  }, []);

  async function handleStartPairing(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    setNotice(null);
    setCopied(false);

    let formatter: QrPayloadFormatter;
    try {
      formatter = resolveQrFormatter(qrTargetUrl);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Invalid QR target URL');
      return;
    }

    pairingAbortRef.current?.abort();
    const controller = new AbortController();
    pairingAbortRef.current = controller;

    setIsStarting(true);

    let session: PendingPairingSession;
    try {
      session = await startPairing({
        relayUrl: relayUrl.trim(),
        appId: appId.trim(),
        deviceName: deviceName.trim(),
        signal: controller.signal,
      });

      const payload = session.buildQrPayload(formatter);
      setPendingQrPayload(payload);
      setPendingExpiresAt(session.expiresAt);
      setIsStarting(false);

      const completed = await session.waitForPairing({ signal: controller.signal });
      const stored: StoredPairing = {
        pairId: completed.pairId,
        token: completed.desktopToken,
        partnerName: completed.partnerName,
        appId: session.appId,
        relayUrl: session.relayUrl,
      };
      storage.set(stored);
      setPendingQrPayload(null);
      setPendingExpiresAt(null);
      setMessages([]);
      setNotice(`Paired with ${completed.partnerName}!`);
      setPairing(stored);
    } catch (err) {
      setIsStarting(false);
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setPendingQrPayload(null);
      setPendingExpiresAt(null);
      if (err instanceof RelayHttpError) {
        setErrorMessage(`${err.message} (${err.code}, HTTP ${err.status})`);
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to complete pairing');
      }
    }
  }

  function handleCancelPending() {
    pairingAbortRef.current?.abort();
    pairingAbortRef.current = null;
    setIsStarting(false);
    setPendingQrPayload(null);
    setPendingExpiresAt(null);
    setNotice('Pending pairing canceled.');
  }

  async function handleCopyPayload() {
    if (!pendingQrPayload) {
      return;
    }

    try {
      await navigator.clipboard?.writeText(pendingQrPayload);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setErrorMessage('Clipboard unavailable; copy the QR payload string directly.');
    }
  }

  function handleSendMessage(event: FormEvent) {
    event.preventDefault();
    const text = draftMessage.trim();
    const conn = connectionRef.current;
    if (!text || !conn?.isConnected) {
      return;
    }

    setErrorMessage(null);
    conn.send(text);
    setMessages((prev) => [
      ...prev,
      {
        id: makeMessageId(),
        sender: 'self',
        text,
        timestamp: new Date().toLocaleTimeString(),
      },
    ]);
    setDraftMessage('');
  }

  async function handleUnpair() {
    const conn = connectionRef.current;
    if (!conn) {
      storage.clear();
      setPairing(null);
      return;
    }

    setIsUnpairing(true);
    setErrorMessage(null);
    try {
      await conn.unpair();
      setPairing(null);
      setMessages([]);
      setPeerOnline(false);
      setNotice('Unpaired successfully. Local token cleared.');
    } catch (err) {
      if (err instanceof RelayHttpError && err.status === 404) {
        setPairing(null);
        setMessages([]);
        setPeerOnline(false);
        setNotice('Pairing already removed on Relay. Local token cleared.');
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to unpair');
      }
    } finally {
      setIsUnpairing(false);
    }
  }

  function handleReconnect() {
    const conn = connectionRef.current;
    if (!conn) {
      return;
    }
    setNotice(null);
    setErrorMessage(null);
    setIsReplaced(false);
    conn.connect();
    setConnectionState(conn.state);
  }

  return (
    <main className="app-shell">
      <header className="header">
        <div>
          <h1>PairMyApp — Desktop Client</h1>
          <p className="subtitle">
            Initiates pairing, displays QR SVG + copyable payload, and relays real-time messages.
          </p>
        </div>
        <div className="badge-row">
          <span className="badge" data-testid="connection-status">
            WS: {connectionState}
          </span>
          {pairing ? (
            <span
              className={`badge ${peerOnline ? 'badge-online' : 'badge-offline'}`}
              data-testid="peer-status"
            >
              {peerOnline ? 'Peer Online' : 'Peer Offline'}
            </span>
          ) : (
            <span className="badge" data-testid="peer-status">
              Unpaired
            </span>
          )}
        </div>
      </header>

      {notice && (
        <div className="notice notice-info" role="status" data-testid="notice-banner">
          {notice}
        </div>
      )}

      {errorMessage && (
        <div className="notice notice-error" role="alert" data-testid="error-banner">
          {errorMessage}
        </div>
      )}

      {!pairing ? (
        <section className="card">
          <h2>Start Pairing</h2>
          <form onSubmit={handleStartPairing}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="desktop-relay-url">Relay URL</label>
                <input
                  id="desktop-relay-url"
                  type="url"
                  required
                  value={relayUrl}
                  disabled={Boolean(pendingQrPayload) || isStarting}
                  onChange={(e) => setRelayUrl(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="desktop-app-id">Application (appId)</label>
                <input
                  id="desktop-app-id"
                  type="text"
                  required
                  maxLength={64}
                  value={appId}
                  disabled={Boolean(pendingQrPayload) || isStarting}
                  onChange={(e) => setAppId(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="desktop-device-name">Device Name</label>
                <input
                  id="desktop-device-name"
                  type="text"
                  required
                  maxLength={64}
                  value={deviceName}
                  disabled={Boolean(pendingQrPayload) || isStarting}
                  onChange={(e) => setDeviceName(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="desktop-qr-target">QR Target Base URL (optional)</label>
                <input
                  id="desktop-qr-target"
                  type="text"
                  value={qrTargetUrl}
                  placeholder="http://localhost:5174 or myapp://pair"
                  disabled={Boolean(pendingQrPayload) || isStarting}
                  onChange={(e) => setQrTargetUrl(e.target.value)}
                />
                <span className="hint">
                  Builds the QR URL using this base (or pairmyapp://pair if blank).
                </span>
              </div>
            </div>

            <div className="actions">
              {!pendingQrPayload ? (
                <button type="submit" disabled={isStarting} data-testid="start-pairing-btn">
                  {isStarting ? 'Starting...' : 'Start Pairing'}
                </button>
              ) : (
                <button
                  type="button"
                  className="secondary"
                  onClick={handleCancelPending}
                  data-testid="cancel-pairing-btn"
                >
                  Cancel Pending Pairing
                </button>
              )}
            </div>
          </form>

          {pendingQrPayload && (
            <div className="card" style={{ marginTop: '1.25rem', marginBottom: 0 }}>
              <h2>Scan QR Code or Copy Payload</h2>
              <div className="qr-panel">
                <div className="qr-box">
                  <QrCodeSvg value={pendingQrPayload} />
                </div>
                <div>
                  <div className="field">
                    <label htmlFor="desktop-qr-payload">QR Payload String</label>
                    <div className="payload-row">
                      <input
                        id="desktop-qr-payload"
                        data-testid="qr-payload-input"
                        className="payload-input"
                        type="text"
                        readOnly
                        value={pendingQrPayload}
                        onFocus={(e) => e.currentTarget.select()}
                      />
                      <button
                        type="button"
                        className="secondary"
                        onClick={handleCopyPayload}
                        data-testid="copy-qr-btn"
                      >
                        {copied ? 'Copied!' : 'Copy'}
                      </button>
                    </div>
                    <span className="hint">
                      Paste this string into the Mobile Demo SPA (or scan the QR when hosted).
                    </span>
                  </div>
                  <p className="hint" style={{ marginTop: '0.85rem' }}>
                    Waiting for Mobile Client via sequential polling (1s interval). Expires at{' '}
                    {pendingExpiresAt ? new Date(pendingExpiresAt).toLocaleTimeString() : '—'}.
                  </p>
                </div>
              </div>
            </div>
          )}
        </section>
      ) : (
        <>
          <section className="card">
            <h2>Active Pairing</h2>
            <div className="meta-list">
              <div className="meta-item">
                <span className="meta-label">Partner Name</span>
                <span className="meta-value" data-testid="partner-name">
                  {pairing.partnerName}
                </span>
              </div>
              <div className="meta-item">
                <span className="meta-label">Pair ID</span>
                <span className="meta-value" data-testid="pair-id">
                  {pairing.pairId}
                </span>
              </div>
              <div className="meta-item">
                <span className="meta-label">Application (appId)</span>
                <span className="meta-value">{pairing.appId ?? appId}</span>
              </div>
              <div className="meta-item">
                <span className="meta-label">Relay URL</span>
                <span className="meta-value">{pairing.relayUrl ?? relayUrl}</span>
              </div>
            </div>
            <div className="actions" style={{ marginTop: 0 }}>
              {isReplaced && (
                <button type="button" onClick={handleReconnect} data-testid="reconnect-btn">
                  Reconnect
                </button>
              )}
              <button
                type="button"
                className="danger"
                onClick={handleUnpair}
                disabled={isUnpairing}
                data-testid="unpair-btn"
              >
                {isUnpairing ? 'Unpairing...' : 'Unpair'}
              </button>
            </div>
          </section>

          <section className="card">
            <h2>Real-Time Chat</h2>
            <div className="chat-log" role="log" aria-live="polite" data-testid="chat-log">
              {messages.length === 0 ? (
                <p className="chat-empty">No messages yet. Send a message once peer is online.</p>
              ) : (
                messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`chat-item ${
                      msg.sender === 'self'
                        ? 'chat-self'
                        : msg.sender === 'partner'
                          ? 'chat-partner'
                          : 'chat-system'
                    }`}
                    data-testid={`chat-message-${msg.sender}`}
                  >
                    {msg.sender !== 'system' && (
                      <div className="chat-sender">
                        {msg.sender === 'self' ? 'You' : pairing.partnerName} · {msg.timestamp}
                      </div>
                    )}
                    <div>{msg.text}</div>
                  </div>
                ))
              )}
            </div>
            <form className="chat-form" onSubmit={handleSendMessage}>
              <input
                type="text"
                placeholder={
                  connectionState === 'open'
                    ? 'Type a message to Mobile...'
                    : 'Waiting for WebSocket connection...'
                }
                value={draftMessage}
                disabled={connectionState !== 'open'}
                onChange={(e) => setDraftMessage(e.target.value)}
                aria-label="Message text"
                data-testid="chat-input"
              />
              <button
                type="submit"
                disabled={connectionState !== 'open' || draftMessage.trim().length === 0}
                data-testid="send-btn"
              >
                Send
              </button>
            </form>
          </section>
        </>
      )}
    </main>
  );
}

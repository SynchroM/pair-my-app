import {
  completePairing,
  connect,
  type ParsedQrPayload,
  parseQrPayloadUrl,
  type RelayConnection,
  type RelayConnectionState,
  RelayControlError,
  RelayHttpError,
  type StoredPairing,
} from '@pairmyapp/sdk';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { createMobilePairingStorage } from './storage';

interface ChatMessage {
  id: string;
  sender: 'self' | 'partner' | 'system';
  text: string;
  timestamp: string;
}

const DEFAULT_RELAY_URL = 'http://localhost:3000';
const DEFAULT_DEVICE_NAME = 'Demo Mobile';

const textDecoder = new TextDecoder();

function makeMessageId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function readInitialQrFromLocation(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.has('code') || params.has('pairingCode')) {
      return window.location.href;
    }
  } catch {
    // Ignore malformed location search
  }
  return '';
}

function tryParseQrPayload(raw: string): { parsed?: ParsedQrPayload; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {};
  }

  try {
    return { parsed: parseQrPayloadUrl(trimmed) };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'Invalid QR payload URL',
    };
  }
}

export function App() {
  const storage = useMemo(() => createMobilePairingStorage(), []);

  const [pairing, setPairing] = useState<StoredPairing | null>(() => storage.get());
  const [deviceName, setDeviceName] = useState<string>(DEFAULT_DEVICE_NAME);
  const [qrPayloadInput, setQrPayloadInput] = useState<string>(() => readInitialQrFromLocation());
  const [fallbackRelayUrl, setFallbackRelayUrl] = useState<string>(DEFAULT_RELAY_URL);
  const [isCompleting, setIsCompleting] = useState(false);

  const [connectionState, setConnectionState] = useState<RelayConnectionState>('idle');
  const [peerOnline, setPeerOnline] = useState(false);
  const [isReplaced, setIsReplaced] = useState(false);
  const [isUnpairing, setIsUnpairing] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draftMessage, setDraftMessage] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const connectionRef = useRef<RelayConnection | null>(null);

  const qrParseResult = useMemo(() => tryParseQrPayload(qrPayloadInput), [qrPayloadInput]);
  const parsedQr = qrParseResult.parsed;
  const effectiveRelayUrl = parsedQr?.relayUrl ?? fallbackRelayUrl.trim();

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

  async function handleCompletePairing(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    setNotice(null);

    if (!parsedQr) {
      setErrorMessage(qrParseResult.error ?? 'Enter a valid QR payload URL first');
      return;
    }

    if (!effectiveRelayUrl) {
      setErrorMessage('Relay URL is required');
      return;
    }

    setIsCompleting(true);
    try {
      const completed = await completePairing({
        relayUrl: effectiveRelayUrl,
        pairingCode: parsedQr.pairingCode,
        deviceName: deviceName.trim(),
      });

      const stored: StoredPairing = {
        pairId: completed.pairId,
        token: completed.token,
        partnerName: completed.partnerName,
        ...(parsedQr.appId ? { appId: parsedQr.appId } : {}),
        relayUrl: effectiveRelayUrl,
      };
      storage.set(stored);
      setQrPayloadInput('');
      setMessages([]);
      setNotice(`Paired with ${completed.partnerName}!`);

      if (window.location.search) {
        window.history.replaceState(null, '', window.location.pathname);
      }

      setPairing(stored);
    } catch (err) {
      if (err instanceof RelayHttpError) {
        setErrorMessage(`${err.message} (${err.code}, HTTP ${err.status})`);
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to complete pairing');
      }
    } finally {
      setIsCompleting(false);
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
          <h1>PairMyApp — Mobile Client</h1>
          <p className="subtitle">
            Parses QR payloads or URL parameters, completes pairing, and relays real-time messages.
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
          <h2>Complete Pairing</h2>
          <form className="stack" onSubmit={handleCompletePairing}>
            <div className="field">
              <label htmlFor="mobile-device-name">Device Name</label>
              <input
                id="mobile-device-name"
                type="text"
                required
                maxLength={64}
                value={deviceName}
                disabled={isCompleting}
                onChange={(e) => setDeviceName(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="mobile-qr-payload">QR Payload URL</label>
              <textarea
                id="mobile-qr-payload"
                data-testid="mobile-qr-input"
                rows={3}
                placeholder="Paste QR payload string from Desktop (e.g. http://localhost:5174/?code=...&relay=...&appId=...)"
                value={qrPayloadInput}
                disabled={isCompleting}
                onChange={(e) => setQrPayloadInput(e.target.value)}
              />
              <span className="hint">
                Also auto-populated when opened with ?code=...&amp;relay=...&amp;appId=... query
                parameters.
              </span>
            </div>

            {qrParseResult.error && (
              <div className="notice notice-error" style={{ marginBottom: 0 }}>
                {qrParseResult.error}
              </div>
            )}

            {parsedQr && (
              <div className="parsed-preview" data-testid="parsed-qr-preview">
                <p>
                  <strong>Pairing Code:</strong>{' '}
                  <span data-testid="parsed-code">{parsedQr.pairingCode}</span>
                </p>
                <p>
                  <strong>Relay URL:</strong>{' '}
                  <span data-testid="parsed-relay">
                    {parsedQr.relayUrl ?? '(not in QR — using fallback below)'}
                  </span>
                </p>
                <p>
                  <strong>App ID:</strong>{' '}
                  <span data-testid="parsed-app-id">{parsedQr.appId ?? '(unspecified)'}</span>
                </p>
              </div>
            )}

            {!parsedQr?.relayUrl && (
              <div className="field">
                <label htmlFor="mobile-relay-url">Relay URL (fallback if omitted in QR)</label>
                <input
                  id="mobile-relay-url"
                  type="url"
                  required
                  value={fallbackRelayUrl}
                  disabled={isCompleting}
                  onChange={(e) => setFallbackRelayUrl(e.target.value)}
                />
              </div>
            )}

            <div className="actions">
              <button
                type="submit"
                disabled={isCompleting || !parsedQr || deviceName.trim().length === 0}
                data-testid="complete-pairing-btn"
              >
                {isCompleting ? 'Completing...' : 'Complete Pairing'}
              </button>
            </div>
          </form>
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
              {pairing.appId && (
                <div className="meta-item">
                  <span className="meta-label">Application (appId)</span>
                  <span className="meta-value">{pairing.appId}</span>
                </div>
              )}
              <div className="meta-item">
                <span className="meta-label">Relay URL</span>
                <span className="meta-value">{pairing.relayUrl ?? DEFAULT_RELAY_URL}</span>
              </div>
            </div>
            <div className="actions">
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
                    ? 'Type a message to Desktop...'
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

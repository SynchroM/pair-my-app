import crypto from 'node:crypto';

export const PENDING_PAIRING_TTL_MS = 10 * 60 * 1000;
export const COMPLETED_HANDOFF_GRACE_MS = 60 * 1000;
export const DEFAULT_MAX_PENDING_PAIRINGS = 1_000;

export class PendingCapacityError extends Error {
  constructor(message = 'Pending pairing capacity exceeded') {
    super(message);
    this.name = 'PendingCapacityError';
  }
}

export interface PendingPairing {
  pairingCode: string;
  pollToken: string;
  appId: string;
  desktopName: string;
  expiresAt: number;
}

export interface CompletedHandoff {
  pairId: string;
  desktopToken: string;
  partnerName: string;
}

export type PollResult = { status: 'pending' } | ({ status: 'completed' } & CompletedHandoff);

type PollEntry =
  | {
      state: 'pending';
      pairing: PendingPairing;
    }
  | {
      state: 'completed';
      handoff: CompletedHandoff;
      expiresAt: number;
    };

export interface PendingPairingStoreOptions {
  now?: () => number;
  ttlMs?: number;
  maxPending?: number;
}

export class PendingPairingStore {
  private readonly byCode = new Map<string, PendingPairing>();
  private readonly byPollToken = new Map<string, PollEntry>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxPending: number;

  constructor(options: PendingPairingStoreOptions = {}) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? PENDING_PAIRING_TTL_MS;
    this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING_PAIRINGS;
  }

  create(appId: string, desktopName: string): PendingPairing {
    this.pruneExpired();

    if (this.byPollToken.size >= this.maxPending) {
      throw new PendingCapacityError();
    }

    const pairingCode = crypto.randomBytes(24).toString('base64url');
    const pollToken = crypto.randomBytes(32).toString('base64url');
    const expiresAt = this.now() + this.ttlMs;

    const pairing: PendingPairing = {
      pairingCode,
      pollToken,
      appId,
      desktopName,
      expiresAt,
    };

    this.byCode.set(pairingCode, pairing);
    this.byPollToken.set(pollToken, { state: 'pending', pairing });

    return pairing;
  }

  getPendingByCode(pairingCode: string): PendingPairing | null {
    const pairing = this.byCode.get(pairingCode);
    if (!pairing) {
      return null;
    }

    if (this.now() >= pairing.expiresAt) {
      this.byCode.delete(pairingCode);
      this.byPollToken.delete(pairing.pollToken);
      return null;
    }

    return pairing;
  }

  markCompleted(pairingCode: string, handoff: CompletedHandoff): void {
    const pairing = this.byCode.get(pairingCode);
    if (!pairing) {
      return;
    }

    this.byCode.delete(pairingCode);
    this.byPollToken.set(pairing.pollToken, {
      state: 'completed',
      handoff,
      // Keep completed handoff briefly past the 10m pending window so an in-flight 1s poll isn't stranded.
      expiresAt: Math.max(pairing.expiresAt, this.now() + COMPLETED_HANDOFF_GRACE_MS),
    });
  }

  pollByToken(pollToken: string): PollResult | null {
    const entry = this.byPollToken.get(pollToken);
    if (!entry) {
      return null;
    }

    if (entry.state === 'pending') {
      if (this.now() >= entry.pairing.expiresAt) {
        this.byCode.delete(entry.pairing.pairingCode);
        this.byPollToken.delete(pollToken);
        return null;
      }

      return { status: 'pending' };
    }

    if (this.now() >= entry.expiresAt) {
      this.byPollToken.delete(pollToken);
      return null;
    }

    this.byPollToken.delete(pollToken);
    return {
      status: 'completed',
      pairId: entry.handoff.pairId,
      desktopToken: entry.handoff.desktopToken,
      partnerName: entry.handoff.partnerName,
    };
  }

  pruneExpired(): void {
    const currentTime = this.now();

    for (const [code, pairing] of this.byCode.entries()) {
      if (currentTime >= pairing.expiresAt) {
        this.byCode.delete(code);
        this.byPollToken.delete(pairing.pollToken);
      }
    }

    for (const [token, entry] of this.byPollToken.entries()) {
      const expiresAt = entry.state === 'pending' ? entry.pairing.expiresAt : entry.expiresAt;
      if (currentTime >= expiresAt) {
        this.byPollToken.delete(token);
      }
    }
  }

  size(): number {
    this.pruneExpired();
    return this.byPollToken.size;
  }
}

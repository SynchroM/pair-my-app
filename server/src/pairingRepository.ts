import type { RelayDatabase } from './db.js';

export type ParticipantRole = 'desktop' | 'mobile';

export interface ActivePairing {
  pairId: string;
  appId: string;
  desktopToken: string;
  mobileToken: string;
  desktopName: string;
  mobileName: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface AuthenticatedParticipant {
  pairId: string;
  appId: string;
  role: ParticipantRole;
  desktopName: string;
  mobileName: string;
  lastSeenAt: number;
}

interface PairingRow {
  pair_id: string;
  app_id: string;
  desktop_token: string;
  mobile_token: string;
  desktop_name: string;
  mobile_name: string;
  last_seen_at: number;
}

export function insertPairing(db: RelayDatabase, pairing: ActivePairing): void {
  db.prepare(
    `INSERT INTO pairings (
      pair_id,
      app_id,
      desktop_token,
      mobile_token,
      desktop_name,
      mobile_name,
      created_at,
      last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    pairing.pairId,
    pairing.appId,
    pairing.desktopToken,
    pairing.mobileToken,
    pairing.desktopName,
    pairing.mobileName,
    pairing.createdAt,
    pairing.lastSeenAt,
  );
}

export function findPairingByToken(
  db: RelayDatabase,
  token: string,
): AuthenticatedParticipant | null {
  const row = db
    .prepare(
      `SELECT
        pair_id,
        app_id,
        desktop_token,
        mobile_token,
        desktop_name,
        mobile_name,
        last_seen_at
      FROM pairings
      WHERE desktop_token = ? OR mobile_token = ?`,
    )
    .get(token, token) as PairingRow | undefined;

  if (!row) {
    return null;
  }

  return {
    pairId: row.pair_id,
    appId: row.app_id,
    role: row.desktop_token === token ? 'desktop' : 'mobile',
    desktopName: row.desktop_name,
    mobileName: row.mobile_name,
    lastSeenAt: row.last_seen_at,
  };
}

export function touchPairingLastSeen(db: RelayDatabase, pairId: string, timestamp: number): void {
  db.prepare('UPDATE pairings SET last_seen_at = ? WHERE pair_id = ?').run(timestamp, pairId);
}

export function insertPairingIfUnderCap(
  db: RelayDatabase,
  pairing: ActivePairing,
  maxPairings: number,
): boolean {
  const tx = db.transaction((): boolean => {
    const row = db.prepare('SELECT COUNT(*) AS count FROM pairings').get() as { count: number };
    if (row.count >= maxPairings) {
      return false;
    }

    insertPairing(db, pairing);
    return true;
  });

  return tx();
}

export function deleteStalePairings(db: RelayDatabase, cutoffTimestamp: number): string[] {
  const rows = db
    .prepare('DELETE FROM pairings WHERE last_seen_at <= ? RETURNING pair_id')
    .all(cutoffTimestamp) as Array<{ pair_id: string }>;
  return rows.map((row) => row.pair_id);
}

export function deletePairingByToken(
  db: RelayDatabase,
  token: string,
): AuthenticatedParticipant | null {
  const row = db
    .prepare(
      `DELETE FROM pairings
      WHERE desktop_token = ? OR mobile_token = ?
      RETURNING
        pair_id,
        app_id,
        desktop_token,
        mobile_token,
        desktop_name,
        mobile_name,
        last_seen_at`,
    )
    .get(token, token) as PairingRow | undefined;

  if (!row) {
    return null;
  }

  return {
    pairId: row.pair_id,
    appId: row.app_id,
    role: row.desktop_token === token ? 'desktop' : 'mobile',
    desktopName: row.desktop_name,
    mobileName: row.mobile_name,
    lastSeenAt: row.last_seen_at,
  };
}

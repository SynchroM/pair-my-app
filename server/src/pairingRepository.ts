import type { RelayDatabase } from './db.js';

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

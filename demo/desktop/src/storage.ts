import type { PairingStorage, StoredPairing } from '@pairmyapp/sdk';

const DESKTOP_PAIRING_STORAGE_KEY = 'pairmyapp.desktop.pairing';

export function createDesktopPairingStorage(): PairingStorage {
  return {
    get(): StoredPairing | null {
      try {
        const raw = window.localStorage.getItem(DESKTOP_PAIRING_STORAGE_KEY);
        if (!raw) {
          return null;
        }
        const parsed = JSON.parse(raw) as Partial<StoredPairing>;
        if (
          typeof parsed.pairId === 'string' &&
          parsed.pairId.length > 0 &&
          typeof parsed.token === 'string' &&
          parsed.token.length > 0 &&
          typeof parsed.partnerName === 'string' &&
          parsed.partnerName.length > 0
        ) {
          return {
            pairId: parsed.pairId,
            token: parsed.token,
            partnerName: parsed.partnerName,
            ...(typeof parsed.appId === 'string' ? { appId: parsed.appId } : {}),
            ...(typeof parsed.relayUrl === 'string' ? { relayUrl: parsed.relayUrl } : {}),
          };
        }
        return null;
      } catch {
        return null;
      }
    },

    set(pairing: StoredPairing): void {
      window.localStorage.setItem(DESKTOP_PAIRING_STORAGE_KEY, JSON.stringify(pairing));
    },

    clear(): void {
      window.localStorage.removeItem(DESKTOP_PAIRING_STORAGE_KEY);
    },
  };
}

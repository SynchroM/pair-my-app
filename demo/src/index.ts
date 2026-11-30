import { type RelayClientConfig, SDK_VERSION } from '@pairmyapp/sdk';

export function getDemoConfig(relayUrl: string, appId: string): RelayClientConfig {
  return { relayUrl, appId };
}

export { SDK_VERSION };

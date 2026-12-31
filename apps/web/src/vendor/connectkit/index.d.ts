import type * as React from 'react';
import {
  ConnectKitProvider as BaseConnectKitProvider,
  Context,
} from './components/ConnectKit';

export declare const CONNECTKIT_VERSION = "1.9.2";
// Patch: sets the app metadata (og:title injection, SIWE favicon) that
// getDefaultConfig used to set — the app no longer calls getDefaultConfig.
export declare function setDefaultAppMeta(meta: {
    appName: string;
    appIcon?: string;
}): void;
export * as Types from './types';
export { default as getDefaultConfig } from './defaultConfig';
export { default as getDefaultConnectors } from './defaultConnectors';
export { wallets } from './wallets';
export { useModal } from './hooks/useModal';
export { SIWEProvider, useSIWE, SIWE_NONCE_QUERY_KEY, SIWE_SESSION_QUERY_KEY, } from './siwe';
export type { SIWESession, SIWEConfig } from './siwe';
export type ConnectKitWalletAnalyticsContext = {
  walletProvider: 'robinhood' | 'rabby' | 'phantom' | 'metamask' | 'rainbow' | 'coinbase_wallet' | 'safe' | 'brave' | 'trust_wallet' | 'other_injected' | 'walletconnect_other' | 'unknown';
  connectorTransport: 'injected' | 'walletconnect' | 'coinbase_sdk' | 'safe' | 'unknown';
  connectionSurface: 'extension' | 'qr' | 'mobile_deeplink' | 'in_app_browser' | 'unknown';
  walletSelectionSource: 'branded_row' | 'detected_provider' | 'generic_walletconnect' | 'reconnect';
};
type ConnectKitProviderProps = React.ComponentProps<typeof BaseConnectKitProvider> & {
  /** Patch: callback payloads contain controlled enums only. */
  onWalletProviderSelected?: (wallet: ConnectKitWalletAnalyticsContext) => void;
  onWalletConnectAttempt?: (wallet: ConnectKitWalletAnalyticsContext) => void;
  /** The error remains local so the app can normalize it before capture. */
  onWalletConnectFailure?: (
    wallet: ConnectKitWalletAnalyticsContext,
    error: unknown,
  ) => void;
};
export declare const ConnectKitProvider: React.ComponentType<ConnectKitProviderProps>;
export { Context };
export { ConnectKitButton } from './components/ConnectButton';
export { default as SIWEButton } from './components/Standard/SIWE';
export { default as Avatar } from './components/Common/Avatar';
export { default as ChainIcon } from './components/Common/Chain';
export { default as useIsMounted } from './hooks/useIsMounted';
export { useChains } from './hooks/useChains';
export { useChainIsSupported } from './hooks/useChainIsSupported';
export { default as ConnectKitModalDemo } from './components/ConnectModal/demo';

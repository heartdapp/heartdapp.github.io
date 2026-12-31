import { connect } from "@wagmi/core";
import { useEffect, useRef, useState } from "react";
import { type Connector, useConfig } from "wagmi";
import metaMaskIcon from "../assets/wallets/metamask.svg?url";
import rainbowIcon from "../assets/wallets/rainbow.svg?url";
import robinhoodIcon from "../assets/wallets/robinhood.svg?url";
import walletConnectIcon from "../assets/wallets/walletconnect.svg?url";
import { useTranslate } from "../i18n";
import { isDeclined } from "../lib/declined";
import { isPhone } from "../lib/device";
import { useCopy } from "../lib/use-copy";
import { forgetWalletConnect } from "../lib/walletconnect";
import { QrCode } from "./qr-code";
import { WalletIcon } from "./wallet-icon";

const MAX_DISPLAY_URI_LENGTH = 2_048;

/** Only accept WalletConnect URIs that fit cleanly in a QR code and carry the `wc:` scheme. */
export function isValidWalletConnectUri(uri: unknown): uri is string {
  return (
    typeof uri === "string" &&
    uri.startsWith("wc:") &&
    uri.length <= MAX_DISPLAY_URI_LENGTH
  );
}

/** Links that hand a pairing code to a wallet app, from https://walletguide.walletconnect.com. */
const PHONE_WALLETS = [
  {
    name: "Robinhood Wallet",
    icon: robinhoodIcon,
    // Its own link works only on iPhone. Android opens the plain code in the installed wallet.
    link: (uri: string) =>
      /Android/i.test(navigator.userAgent)
        ? uri
        : `robinhood-wallet://wc?uri=${encodeURIComponent(uri)}`,
  },
  {
    name: "Rainbow",
    icon: rainbowIcon,
    link: (uri: string) =>
      `https://rnbwapp.com/wc?uri=${encodeURIComponent(uri)}`,
  },
  {
    name: "MetaMask",
    icon: metaMaskIcon,
    link: (uri: string) =>
      `https://metamask.app.link/wc?uri=${encodeURIComponent(uri)}`,
  },
];

/** Starts a connection and reports its pairing code. */
function usePairing(connector: Connector) {
  const config = useConfig();
  const [attempt, setAttempt] = useState(0);
  const [uri, setUri] = useState<string>();
  const [error, setError] = useState<unknown>();
  const redirected = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: A new attempt asks for a new code.
  useEffect(() => {
    let disposed = false;
    let completed = false;
    const onMessage = ({ type, data }: { type: string; data?: unknown }) => {
      if (disposed) return;
      if (type === "display_uri" && isValidWalletConnectUri(data)) {
        setUri(data);
      }
    };
    connector.emitter.on("message", onMessage);
    // WalletConnect cannot cancel an attempt, so after leaving, its result is ignored here.
    connect(config, { connector }).then(
      () => {
        completed = true;
      },
      (err: unknown) => {
        if (disposed) return;
        setUri(undefined);
        setError(err ?? new Error("WalletConnect pairing failed"));
      },
    );
    return () => {
      disposed = true;
      connector.emitter.off("message", onMessage);
      // Clear the saved session marker when pairing was abandoned without a mobile wallet redirect.
      if (
        !completed &&
        !redirected.current &&
        config.state.status !== "connected"
      ) {
        forgetWalletConnect();
      }
    };
  }, [config, connector, attempt]);

  const retry = () => {
    redirected.current = false;
    setError(undefined);
    setAttempt((count) => count + 1);
  };
  const markRedirected = () => {
    redirected.current = true;
  };
  return { uri, error, retry, markRedirected };
}

export function WalletConnectPanel({ connector }: { connector: Connector }) {
  const { uri, error, retry, markRedirected } = usePairing(connector);
  const [copied, copy] = useCopy();
  const t = useTranslate();
  const safeUri = isValidWalletConnectUri(uri) ? uri : undefined;

  if (error !== undefined) {
    return (
      <div className="pairing-failed" role="alert">
        <p>{t(isDeclined(error) ? "declined" : "pairingFailed")}</p>
        <button type="button" className="wallet-action" onClick={retry}>
          {t("tryAgain")}
        </button>
      </div>
    );
  }

  return (
    <>
      {isPhone() ? (
        <ul className="wallet-list" aria-busy={!safeUri}>
          {[
            ...PHONE_WALLETS,
            {
              name: t("anotherWallet"),
              icon: walletConnectIcon,
              link: (code: string) => code,
            },
          ].map(({ name, icon, link }) => (
            <li key={name}>
              <a
                className="wallet-row"
                href={safeUri && link(safeUri)}
                aria-disabled={!safeUri}
                onClick={() => {
                  if (safeUri) markRedirected();
                }}
              >
                <WalletIcon src={icon} name={name} />
                <span>{name}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <div className="qr-tile" aria-busy={!safeUri}>
            {safeUri && <QrCode value={safeUri} label={t("qrCode")} />}
          </div>
          <p className="pairing-hint">{t("scanHint")}</p>
        </>
      )}
      <button
        type="button"
        className="wallet-action"
        disabled={!safeUri}
        onClick={() => safeUri && copy(safeUri)}
      >
        <span aria-live="polite">{copied ? t("copied") : t("copyLink")}</span>
      </button>
    </>
  );
}

import { connect } from "@wagmi/core";
import { useEffect, useState } from "react";
import { type Connector, useConfig } from "wagmi";
import metaMaskIcon from "../assets/wallets/metamask.svg?url";
import rainbowIcon from "../assets/wallets/rainbow.svg?url";
import robinhoodIcon from "../assets/wallets/robinhood.svg?url";
import walletConnectIcon from "../assets/wallets/walletconnect.svg?url";
import { useTranslate } from "../i18n";
import { isPhone } from "../lib/device";
import { useCopy } from "../lib/use-copy";
import { QrCode } from "./qr-code";
import { WalletIcon } from "./wallet-icon";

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
  const [failed, setFailed] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: A new attempt asks for a new code.
  useEffect(() => {
    let disposed = false;
    const onMessage = ({ type, data }: { type: string; data?: unknown }) => {
      if (type === "display_uri" && typeof data === "string") setUri(data);
    };
    connector.emitter.on("message", onMessage);
    // WalletConnect cannot cancel an attempt, so after leaving, its result is ignored here.
    connect(config, { connector }).catch(() => {
      if (disposed) return;
      setUri(undefined);
      setFailed(true);
    });
    return () => {
      disposed = true;
      connector.emitter.off("message", onMessage);
    };
  }, [config, connector, attempt]);

  const retry = () => {
    setFailed(false);
    setAttempt((count) => count + 1);
  };
  return { uri, failed, retry };
}

export function WalletConnectPanel({ connector }: { connector: Connector }) {
  const { uri, failed, retry } = usePairing(connector);
  const [copied, copy] = useCopy();
  const t = useTranslate();

  if (failed) {
    return (
      <div className="pairing-failed" role="alert">
        <p>{t("pairingFailed")}</p>
        <button type="button" className="wallet-action" onClick={retry}>
          {t("tryAgain")}
        </button>
      </div>
    );
  }

  return (
    <>
      {isPhone() ? (
        <ul className="wallet-list" aria-busy={!uri}>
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
                href={uri && link(uri)}
                aria-disabled={!uri}
              >
                <WalletIcon src={icon} name={name} />
                <span>{name}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <div className="qr-tile" aria-busy={!uri}>
            {uri && <QrCode value={uri} label={t("qrCode")} />}
          </div>
          <p className="pairing-hint">{t("scanHint")}</p>
        </>
      )}
      <button
        type="button"
        className="wallet-action"
        disabled={!uri}
        onClick={() => uri && copy(uri)}
      >
        <span aria-live="polite">{copied ? t("copied") : t("copyLink")}</span>
      </button>
    </>
  );
}

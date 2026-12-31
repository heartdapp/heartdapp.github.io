import { useRef, useState } from "react";
import type { Address } from "viem";
import { useConfig } from "wagmi";
import { useTranslate } from "../i18n";
import {
  arrivesByItself,
  type BridgeStatus,
  type BridgeTransfer,
  claimBridge,
  minutesLeft,
  otherChain,
} from "../lib/bridge";
import {
  type FollowedTransfer,
  useBridgeStatus,
  useBridgeTransfers,
} from "../lib/bridge-query";
import { isDeclined } from "../lib/declined";
import { formatAmount, useFormat } from "../lib/format";
import type { ChainId } from "../lib/transfer";
import { useTransaction } from "../lib/use-transaction";
import type { ChainSnapshot } from "../lib/valuation";
import { canSend } from "../lib/wallet";
import { isMock } from "../mock/config";
import { ShortAddress } from "./address";
import { chainName } from "./asset";
import { DrawerScreens, FloatingDrawer, useScreens } from "./floating-drawer";
import { GasNote } from "./gas-note";
import { CheckIcon } from "./icons";
import { PageSection } from "./page-section";
import { RollingText } from "./rolling-text";
import { TokenLogo } from "./send-card";
import "./transfers.css";

const amountOf = ({ amount, arrives }: BridgeTransfer, lang: string) =>
  `${formatAmount(amount, lang)} ${arrives}`;

/** How many steps are behind it. */
const STEPS_DONE: Record<BridgeStatus["stage"], number> = {
  sending: 0,
  unsent: 0,
  confirming: 1,
  signing: 2,
  ready: 3,
  failed: 3,
  arrived: 4,
};

/** Follows a transfer over the bridge, and claims it when that is needed. */
export function TransferPanel({
  transfer,
  connected,
  own,
  onDone,
}: {
  transfer: BridgeTransfer;
  connected: Address | undefined;
  /** The connected wallet's part of the portfolio. */
  own: ChainSnapshot[];
  onDone?: () => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const config = useConfig();
  const { data: status, isError, refetch } = useBridgeStatus(transfer);
  const claim = useTransaction(
    (on, { account }: { chainId: ChainId; account: Address }) =>
      claimBridge(on, account, transfer),
  );

  const { from, to, hash, arrives } = transfer;
  const there = otherChain(from);
  const networks = {
    from: chainName(from) ?? "",
    to: chainName(there) ?? "",
  };
  const byItself = arrivesByItself(from);
  const stage = status?.stage ?? "sending";
  const done = STEPS_DONE[stage];
  const explorer = config.chains.find(({ id }) => id === from)?.blockExplorers
    ?.default.url;
  const count = (message: "blocksOf" | "signaturesOf") =>
    (status?.stage === "confirming" || status?.stage === "signing") && (
      <RollingText
        message={message}
        name="done"
        value={status.done}
        values={{ needed: fmt.integer(status.needed) }}
      />
    );
  const steps = [
    { label: t("stepSent", { network: networks.from }) },
    {
      label: t("stepConfirmed", { network: networks.from }),
      detail: count("blocksOf"),
      share: status?.stage === "confirming" && status.done / status.needed,
    },
    {
      label: t("stepSigned"),
      detail: count("signaturesOf"),
      share: status?.stage === "signing" && status.done / status.needed,
    },
    {
      label: t(
        byItself
          ? "stepArrived"
          : stage === "arrived"
            ? "stepClaimed"
            : "claimOn",
        { network: networks.to },
      ),
    },
  ];
  const waiting = done > 0 && done < 3;

  return (
    <>
      <div className="transfer-summary">
        <TokenLogo symbol={arrives} chainId={there} />
        <span className="asset-name">
          <strong>{amountOf(transfer, fmt.language)}</strong>
          <small>
            {networks.from} → {networks.to}
          </small>
        </span>
        {to && to !== connected && <ShortAddress address={to} />}
      </div>
      <ol className="transfer-steps" aria-live="polite">
        {steps.map(({ label, detail, share }, index) => {
          const state =
            index < done ? "done" : index === done ? "now" : "later";
          return (
            <li key={label} data-state={state} aria-current={state === "now"}>
              <span className="transfer-mark">
                {state === "done" && <CheckIcon />}
              </span>
              <span className="transfer-label">
                {label}
                {state === "now" && detail && <small>{detail}</small>}
              </span>
              {state === "now" && typeof share === "number" && (
                <span className="transfer-bar" aria-hidden="true">
                  <span style={{ width: `${share * 100}%` }} />
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {waiting && (
        <p className="pairing-hint">
          <strong>
            <RollingText
              message="minutesLeft"
              name="minutes"
              value={minutesLeft(from, status)}
            />
          </strong>{" "}
          {t(byItself ? "transferWait" : "transferWaitClaim")}
        </p>
      )}
      {stage === "failed" && (
        <p className="wallet-error" role="alert">
          {t("transferRefused", { network: networks.to })}
        </p>
      )}
      {stage === "unsent" && (
        <p className="wallet-error" role="alert">
          {t("transferUnsent")}
        </p>
      )}
      {isError && !status && (
        <p className="wallet-error" role="alert">
          {t("transferUnknown")}{" "}
          <button
            type="button"
            className="portfolio-retry"
            onClick={() => refetch()}
          >
            {t("tryAgain")}
          </button>
        </p>
      )}
      {stage === "ready" && !canSend(config) && (
        <p className="pairing-hint">{t("claimElsewhere")}</p>
      )}
      {stage === "ready" && canSend(config) && (
        <>
          <p className="pairing-hint">
            {t(connected ? "claimReady" : "claimConnect")}
          </p>
          {claim.error && (
            <p className="wallet-error" role="alert">
              {t(
                isDeclined(claim.error)
                  ? "declined"
                  : claim.sent
                    ? "sendUnconfirmed"
                    : "sendFailed",
              )}
            </p>
          )}
          {connected && <GasNote chainId={there} own={own} />}
          <button
            type="button"
            className="wallet-action wallet-action-primary"
            disabled={!connected || claim.isPending}
            onClick={() =>
              connected && claim.mutate({ chainId: there, account: connected })
            }
          >
            {claim.sent && claim.isPending
              ? t("confirming")
              : claim.isPending
                ? t("approveInWallet")
                : t("claimOn", { network: networks.to })}
          </button>
        </>
      )}
      {isMock(config) ? (
        <p className="pairing-hint">{t("demoSent")}</p>
      ) : (
        <a
          className="wallet-action"
          href={`${explorer}/tx/${hash}`}
          target="_blank"
          rel="noreferrer"
        >
          {t("viewTransaction")}
        </a>
      )}
      {onDone && (
        <button type="button" className="wallet-action" onClick={onDone}>
          {t("done")}
        </button>
      )}
    </>
  );
}

function TransferRow({
  followed: { transfer, status },
  onOpen,
}: {
  followed: FollowedTransfer;
  onOpen: (row: HTMLButtonElement) => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const sends = canSend(useConfig());
  const { from, arrives } = transfer;
  const there = otherChain(from);
  const stage = status?.stage;
  const state =
    stage === "ready" ? (
      sends && t("claim")
    ) : stage === "failed" ? (
      t("notArrived")
    ) : status ? (
      <RollingText
        message="aboutMinutes"
        name="minutes"
        value={minutesLeft(from, status)}
      />
    ) : (
      "…"
    );

  return (
    <li>
      <button
        type="button"
        className="asset"
        aria-haspopup="dialog"
        onClick={({ currentTarget }) => onOpen(currentTarget)}
      >
        <TokenLogo symbol={arrives} chainId={there} />
        <span className="asset-name">
          <span>{amountOf(transfer, fmt.language)}</span>
          <small>
            {stage === "ready"
              ? t("readyToClaim")
              : t("toNetwork", { network: chainName(there) ?? "" })}
          </small>
        </span>
        {state && (
          <span className="transfer-state" data-stage={stage}>
            {state}
          </span>
        )}
      </button>
    </li>
  );
}

const SHOWN = 3;

function TransferScreens(props: Parameters<typeof TransferPanel>[0]) {
  const t = useTranslate();
  return (
    <DrawerScreens
      screens={useScreens<"transfer">("transfer")}
      titleOf={() => t("transfer")}
    >
      {() => <TransferPanel {...props} />}
    </DrawerScreens>
  );
}

/** Transfers between chains that are on their way, ready to claim, or failed today. */
export function Transfers({
  accounts,
  connected,
  own,
}: {
  accounts: Address[];
  connected: Address | undefined;
  own: ChainSnapshot[];
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const { transfers, loading, failed, retry } = useBridgeTransfers(accounts);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<BridgeTransfer>();
  const [all, setAll] = useState(false);
  const row = useRef<HTMLButtonElement>(null);
  // What needs someone comes first.
  const sorted = transfers.toSorted(
    (a, b) =>
      Number(b.status?.stage === "ready") - Number(a.status?.stage === "ready"),
  );

  return (
    <>
      {accounts.length > 0 && (
        <PageSection title={t("bridge")}>
          {sorted.length > 0 ? (
            <ul className="assets transfers">
              {(all ? sorted : sorted.slice(0, SHOWN)).map((followed) => (
                <TransferRow
                  key={followed.transfer.key}
                  followed={followed}
                  onOpen={(button) => {
                    row.current = button;
                    setChosen(followed.transfer);
                    setOpen(true);
                  }}
                />
              ))}
            </ul>
          ) : (
            !failed && (
              <p className="portfolio-note transfers-note">
                {t(loading ? "loading" : "noTransfers")}
              </p>
            )
          )}
          {!all && sorted.length > SHOWN && (
            <button
              type="button"
              className="transfers-more"
              onClick={() => setAll(true)}
            >
              {t("showAll", { count: fmt.integer(sorted.length) })}
            </button>
          )}
          {failed && (
            <p className="portfolio-note transfers-note" role="alert">
              {t("transfersFailed")}{" "}
              <button type="button" className="portfolio-retry" onClick={retry}>
                {t("tryAgain")}
              </button>
            </p>
          )}
        </PageSection>
      )}
      <FloatingDrawer
        open={open}
        onOpenChange={setOpen}
        returnFocus={() => {
          // Its row is gone once it arrived, so the first of the others gets it.
          const next = row.current?.isConnected
            ? row.current
            : document.querySelector<HTMLElement>(".assets button");
          next?.focus({ preventScroll: true });
        }}
      >
        {chosen && (
          <TransferScreens transfer={chosen} connected={connected} own={own} />
        )}
      </FloatingDrawer>
    </>
  );
}

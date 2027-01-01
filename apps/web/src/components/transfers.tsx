import { type CSSProperties, useEffect, useRef, useState } from "react";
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
import { CheckIcon, Spinner } from "./icons";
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

/** Progress ratio clamped to `[0, 1]`, avoiding division by zero on malformed RPC counts. */
export const progressShare = (done: number, needed: number) =>
  needed > 0 ? Math.min(1, Math.max(0, done / needed)) : 0;

/** Matches an open transfer against live updates, including repriced/replaced tx hashes. */
export function reconcileTransfer(
  chosen: BridgeTransfer,
  transfers: readonly FollowedTransfer[],
): BridgeTransfer {
  const chosenHash = chosen.hash.toLowerCase();
  const byKeyOrHash = transfers.find(
    ({ transfer }) =>
      transfer.key === chosen.key || transfer.hash.toLowerCase() === chosenHash,
  );
  if (byKeyOrHash) return byKeyOrHash.transfer;
  const repriced = transfers.find(
    ({ transfer }) =>
      transfer.from === chosen.from &&
      transfer.symbol === chosen.symbol &&
      transfer.amount === chosen.amount &&
      transfer.sentAt === chosen.sentAt &&
      (!chosen.to ||
        !transfer.to ||
        transfer.to.toLowerCase() === chosen.to.toLowerCase()),
  );
  return repriced?.transfer ?? chosen;
}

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
    (on, { account }: { chainId: ChainId; account: Address }, signal) =>
      claimBridge(on, account, transfer, signal),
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
  const isTerminalFailure = stage === "failed" || stage === "unsent";
  const explorerOf = (chainId: ChainId) =>
    config.chains.find(({ id }) => id === chainId)?.blockExplorers?.default.url;
  const explorer = explorerOf(claim.sent ? there : from);
  const viewedHash = claim.sent?.hash ?? hash;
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
    { id: "sent", label: t("stepSent", { network: networks.from }) },
    {
      id: "confirmed",
      label: t("stepConfirmed", { network: networks.from }),
      detail: count("blocksOf"),
      share:
        status?.stage === "confirming"
          ? progressShare(status.done, status.needed)
          : undefined,
    },
    {
      id: "signed",
      label: t("stepSigned"),
      detail: count("signaturesOf"),
      share:
        status?.stage === "signing"
          ? progressShare(status.done, status.needed)
          : undefined,
    },
    {
      id: "arrived",
      label:
        stage === "failed"
          ? t("notArrived")
          : t(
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
        {steps.map(({ id, label, detail, share }, index) => {
          const state =
            index < done
              ? "done"
              : index === done
                ? isTerminalFailure
                  ? "failed"
                  : "now"
                : "later";
          return (
            <li
              key={id}
              data-state={state}
              aria-current={state === "now" ? "step" : undefined}
            >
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
            disabled={!connected || claim.isPending || claim.isSuccess}
            aria-busy={claim.isPending || undefined}
            onClick={() => {
              if (connected && !claim.isPending && !claim.isSuccess) {
                claim.mutate({ chainId: there, account: connected });
              }
            }}
          >
            {claim.isPending && <Spinner />}
            {claim.isSuccess
              ? t("stepClaimed", { network: networks.to })
              : claim.sent && claim.isPending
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
        explorer && (
          <a
            className="wallet-action"
            href={`${explorer}/tx/${viewedHash}`}
            target="_blank"
            rel="noreferrer"
          >
            {t("viewTransaction")}
          </a>
        )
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
  index,
  followed: { transfer, status },
  onOpen,
}: {
  index: number;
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
    <li style={{ "--index": Math.min(index, 6) } as CSSProperties}>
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

/** Transfers between chains that are on their way, ready to claim, or failed today. Hidden without any. */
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
  const { transfers, failed, retry } = useBridgeTransfers(accounts);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<BridgeTransfer>();
  const [all, setAll] = useState(false);
  const row = useRef<HTMLButtonElement>(null);
  // What needs someone comes first.
  const sorted = transfers.toSorted(
    (a, b) =>
      Number(b.status?.stage === "ready") - Number(a.status?.stage === "ready"),
  );
  const live = chosen ? reconcileTransfer(chosen, transfers) : undefined;

  useEffect(() => {
    if (
      chosen &&
      live &&
      (live.key !== chosen.key || live.hash !== chosen.hash)
    ) {
      setChosen(live);
    }
  }, [chosen, live]);

  return (
    <>
      {(sorted.length > 0 || failed) && (
        <PageSection title={t("bridge")}>
          {sorted.length > 0 && (
            <ul className="assets transfers">
              {(all ? sorted : sorted.slice(0, SHOWN)).map(
                (followed, index) => (
                  <TransferRow
                    key={followed.transfer.key}
                    index={index}
                    followed={followed}
                    onOpen={(button) => {
                      row.current = button;
                      setChosen(followed.transfer);
                      setOpen(true);
                    }}
                  />
                ),
              )}
            </ul>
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
        {live && (
          <TransferScreens transfer={live} connected={connected} own={own} />
        )}
      </FloatingDrawer>
    </>
  );
}

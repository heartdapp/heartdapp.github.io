import { type CSSProperties, useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import { useConfig, useEstimateFeesPerGas } from "wagmi";
import { useTranslate } from "../i18n";
import { isDeclined } from "../lib/declined";
import { formatAmount, useFormat } from "../lib/format";
import { portfolioChains } from "../lib/snapshot";
import { toWhole } from "../lib/transfer";
import {
  estimateKeeperGas,
  formatTwapDuration,
  sendCancelTwapOrder,
  sendRotateTwapKeeper,
  type TwapOrder,
} from "../lib/twap";
import {
  saveKeeperKey,
  setOrderPaused,
  useTwapKeeper,
  useTwapRuntime,
} from "../lib/twap-keeper";
import { useTwapOrders } from "../lib/twap-query";
import { useTransaction } from "../lib/use-transaction";
import type { ChainSnapshot } from "../lib/valuation";
import { canSend } from "../lib/wallet";
import { isMock } from "../mock/config";
import { chainName } from "./asset";
import { DrawerScreens, FloatingDrawer, useScreens } from "./floating-drawer";
import { GasNote } from "./gas-note";
import { Spinner } from "./icons";
import { PageSection } from "./page-section";
import { TokenLogo } from "./send-card";
import { progressShare } from "./transfers";
import "./transfers.css";
import "./twap.css";

const SHOWN = 3;

const formatToken = (
  amount: bigint,
  decimals: number,
  symbol: string,
  lang: string,
) => `${formatAmount(toWhole(amount, decimals), lang)} ${symbol}`;

function useNowTick(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

/** Detail drawer panel showing live TWAP progress, stats, and pause/resume/cancel controls. */
export function TwapOrderPanel({
  order,
  connected,
  own,
  onDone,
}: {
  order: TwapOrder;
  connected: Address | undefined;
  own: ChainSnapshot[];
  onDone?: () => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const config = useConfig();
  const mock = isMock(config);
  const runtime = useTwapRuntime(order);
  const now = useNowTick(order.active && runtime.state === "waiting");
  const isOwner =
    connected !== undefined &&
    connected.toLowerCase() === order.owner.toLowerCase();
  const sends = canSend(config) && isOwner;

  const { data: fees } = useEstimateFeesPerGas({
    chainId: order.chainId,
    query: {
      enabled:
        order.active &&
        isOwner &&
        (runtime.state === "no_keeper" || runtime.state === "paused_gas"),
    },
  });
  const remainingChunks = Math.max(1, order.totalChunks - order.filledChunks);
  const rotateGas = estimateKeeperGas(remainingChunks, fees?.maxFeePerGas);

  const cancelTx = useTransaction((on, _req: { chainId: 1 | 369 }, signal) => {
    if (!connected) throw new Error("Wallet not connected");
    return sendCancelTwapOrder(on, connected, order, signal);
  });

  const rotateTx = useTransaction(
    async (on, req: { chainId: 1 | 369; gasStipend: bigint }, signal) => {
      if (!connected) throw new Error("Wallet not connected");
      const { hash, keeper } = await sendRotateTwapKeeper(
        on,
        connected,
        order,
        req.gasStipend,
        signal,
      );
      saveKeeperKey(isMock(on), keeper.address, keeper.privateKey);
      return hash;
    },
  );

  const swappedAmount =
    order.totalAmount > order.remaining
      ? order.totalAmount - order.remaining
      : 0n;
  const share = progressShare(order.filledChunks, order.totalChunks);
  const explorer = config.chains.find(({ id }) => id === order.chainId)
    ?.blockExplorers?.default.url;
  const chainSymbol =
    portfolioChains.find(({ id }) => id === order.chainId)?.symbol ?? "ETH";

  const nextSwapLabel = () => {
    if (!order.active) {
      return order.remaining === 0n ? t("done") : t("twapCancelled");
    }
    if (runtime.state === "executing") return t("twapSwapping");
    if (
      runtime.state === "paused_manual" ||
      runtime.state === "paused_impact" ||
      runtime.state === "paused_floor" ||
      runtime.state === "paused_allowance" ||
      runtime.state === "paused_gas" ||
      runtime.state === "no_keeper"
    ) {
      return t("twapPaused");
    }
    const leftSec = runtime.nextRunAt
      ? Math.max(0, Math.ceil((runtime.nextRunAt - now) / 1_000))
      : 0;
    if (leftSec <= 15) return t("twapDueNow");
    return formatTwapDuration(leftSec, t, fmt.integer);
  };

  const isPendingConfirm = order.orderId === 0n;
  const actionError = cancelTx.error ?? rotateTx.error;
  const needsKeeperSetup =
    !isPendingConfirm &&
    order.active &&
    (runtime.state === "no_keeper" || runtime.state === "paused_gas");
  const isManualPaused = runtime.state === "paused_manual";

  return (
    <>
      <div className="transfer-summary">
        <TokenLogo symbol={order.symbolOut} chainId={order.chainId} />
        <span className="asset-name">
          <strong>
            {formatToken(
              order.totalAmount,
              order.decimalsIn,
              order.symbolIn,
              fmt.language,
            )}{" "}
            → {order.symbolOut}
          </strong>
          <small>{chainName(order.chainId)}</small>
        </span>
      </div>

      <div className="twap-progress">
        <div className="twap-progress-head">
          <span>
            {t("twapProgress", {
              done: fmt.integer(order.filledChunks),
              total: fmt.integer(order.totalChunks),
            })}
          </span>
          <small>{fmt.share(share)}</small>
        </div>
        <span className="transfer-bar" aria-hidden="true">
          <span style={{ width: `${share * 100}%` }} />
        </span>
      </div>

      <dl className="twap-stats">
        <div>
          <dt>{t("swapped")}</dt>
          <dd>
            {formatToken(
              swappedAmount,
              order.decimalsIn,
              order.symbolIn,
              fmt.language,
            )}
          </dd>
        </div>
        <div>
          <dt>{t("twapReceived")}</dt>
          <dd>
            {formatToken(
              order.totalReceived,
              order.decimalsOut,
              order.symbolOut,
              fmt.language,
            )}
          </dd>
        </div>
        {order.active && (
          <div>
            <dt>{t("twapRemaining")}</dt>
            <dd>
              {formatToken(
                order.remaining,
                order.decimalsIn,
                order.symbolIn,
                fmt.language,
              )}
            </dd>
          </div>
        )}
        <div>
          <dt>{t("twapPerSwap")}</dt>
          <dd>
            {formatToken(
              order.chunkSize,
              order.decimalsIn,
              order.symbolIn,
              fmt.language,
            )}
          </dd>
        </div>
        <div>
          <dt>{t("twapInterval")}</dt>
          <dd>{formatTwapDuration(order.minInterval, t, fmt.integer)}</dd>
        </div>
        <div>
          <dt>{t("twapNextSwap")}</dt>
          <dd>{nextSwapLabel()}</dd>
        </div>
      </dl>

      {order.active && runtime.state === "no_keeper" && (
        <p className="pairing-hint">{t("twapNoKeeper")}</p>
      )}
      {order.active && runtime.state === "paused_impact" && (
        <p className="wallet-error" role="alert">
          {t("twapPausedImpact", {
            share: fmt.share(runtime.lastImpact ?? 0.5),
          })}
        </p>
      )}
      {order.active && runtime.state === "paused_floor" && (
        <p className="wallet-error" role="alert">
          {t("twapPausedFloor")}
        </p>
      )}
      {order.active && runtime.state === "paused_allowance" && (
        <p className="wallet-error" role="alert">
          {t("twapPausedAllowance")}
        </p>
      )}
      {order.active && runtime.state === "paused_gas" && (
        <p className="wallet-error" role="alert">
          {t("twapPausedGas", { symbol: chainSymbol })}
        </p>
      )}
      {order.active &&
        (runtime.state === "waiting" || runtime.state === "executing") && (
          <p className="pairing-hint">{t("twapKeepOpen")}</p>
        )}

      {actionError && (
        <p className="wallet-error" role="alert">
          {t(isDeclined(actionError) ? "declined" : "swapFailed")}
        </p>
      )}
      {order.active && isOwner && <GasNote chainId={order.chainId} own={own} />}

      <div className="twap-actions">
        {sends && needsKeeperSetup && (
          <button
            type="button"
            className="wallet-action wallet-action-primary"
            disabled={rotateTx.isPending || rotateGas === undefined}
            aria-busy={rotateTx.isPending || undefined}
            onClick={() => {
              if (rotateGas !== undefined && !rotateTx.isPending) {
                rotateTx.mutate({
                  chainId: order.chainId,
                  gasStipend: rotateGas,
                });
              }
            }}
          >
            {rotateTx.isPending && <Spinner />}
            {rotateTx.isPending ? t("approveInWallet") : t("twapResumeHere")}
          </button>
        )}

        {order.active && !isPendingConfirm && !needsKeeperSetup && (
          <button
            type="button"
            className="wallet-action"
            onClick={() => setOrderPaused(mock, order.key, !isManualPaused)}
          >
            {t(isManualPaused ? "twapResume" : "twapPause")}
          </button>
        )}

        {runtime.lastTxHash &&
          (mock ? (
            <p className="pairing-hint">{t("demoSent")}</p>
          ) : (
            explorer && (
              <a
                className="wallet-action"
                href={`${explorer}/tx/${runtime.lastTxHash}`}
                target="_blank"
                rel="noreferrer"
              >
                {t("twapLastTx")}
              </a>
            )
          ))}

        {sends && order.active && !isPendingConfirm && (
          <button
            type="button"
            className="wallet-action wallet-disconnect"
            disabled={cancelTx.isPending}
            aria-busy={cancelTx.isPending || undefined}
            onClick={() => {
              if (!cancelTx.isPending) {
                cancelTx.mutate({ chainId: order.chainId });
              }
            }}
          >
            {cancelTx.isPending && <Spinner />}
            {cancelTx.isPending ? t("approveInWallet") : t("twapCancel")}
          </button>
        )}

        {onDone && (
          <button type="button" className="wallet-action" onClick={onDone}>
            {t("done")}
          </button>
        )}
      </div>
    </>
  );
}

function TwapOrderRow({
  index,
  order,
  onOpen,
}: {
  index: number;
  order: TwapOrder;
  onOpen: (row: HTMLButtonElement) => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const runtime = useTwapRuntime(order);
  const now = useNowTick(order.active && runtime.state === "waiting");

  const stageAttr =
    runtime.state === "no_keeper"
      ? "ready"
      : runtime.state === "paused_impact" ||
          runtime.state === "paused_floor" ||
          runtime.state === "paused_allowance" ||
          runtime.state === "paused_gas"
        ? "failed"
        : undefined;

  const badge = (() => {
    if (!order.active) {
      return order.remaining === 0n ? t("done") : t("twapCancelled");
    }
    if (runtime.state === "no_keeper") return t("twapResume");
    if (runtime.state === "executing") return t("twapSwapping");
    if (runtime.state !== "waiting") return t("twapPaused");
    const leftSec = runtime.nextRunAt
      ? Math.max(0, Math.ceil((runtime.nextRunAt - now) / 1_000))
      : 0;
    if (leftSec <= 15) return t("twapDueNow");
    return formatTwapDuration(leftSec, t, fmt.integer);
  })();

  const progressText = t("twapProgress", {
    done: fmt.integer(order.filledChunks),
    total: fmt.integer(order.totalChunks),
  });
  const receivedText =
    order.totalReceived > 0n
      ? ` · ${formatToken(order.totalReceived, order.decimalsOut, order.symbolOut, fmt.language)}`
      : "";

  return (
    <li style={{ "--index": Math.min(index, 6) } as CSSProperties}>
      <button
        type="button"
        className="asset"
        aria-haspopup="dialog"
        onClick={({ currentTarget }) => onOpen(currentTarget)}
      >
        <TokenLogo symbol={order.symbolOut} chainId={order.chainId} />
        <span className="asset-name">
          <span>
            {formatToken(
              order.totalAmount,
              order.decimalsIn,
              order.symbolIn,
              fmt.language,
            )}{" "}
            → {order.symbolOut}
          </span>
          <small>
            {progressText}
            {receivedText}
          </small>
        </span>
        <span className="transfer-state" data-stage={stageAttr}>
          {badge}
        </span>
      </button>
    </li>
  );
}

function TwapOrderScreens(props: Parameters<typeof TwapOrderPanel>[0]) {
  const t = useTranslate();
  return (
    <DrawerScreens
      screens={useScreens<"twap">("twap")}
      titleOf={() => t("twap")}
    >
      {() => <TwapOrderPanel {...props} />}
    </DrawerScreens>
  );
}

/** Active and recent on-chain TWAP orders, driven automatically by the in-browser keeper. Hidden when empty. */
export function TwapOrders({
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
  const { data: orders = [] } = useTwapOrders(accounts);
  // Keep passing all orders (including newly completed/cancelled ones) so the keeper sweeps leftover gas.
  useTwapKeeper(orders);
  // Only show active TWAPs on the portfolio; completed and cancelled ones clear automatically like arrived bridges.
  const visible = orders.filter((order) => order.active);

  const [open, setOpen] = useState(false);
  const [chosenKeeper, setChosenKeeper] = useState<string>();
  const [all, setAll] = useState(false);
  const row = useRef<HTMLButtonElement>(null);

  const live = chosenKeeper
    ? orders.find(({ keeper }) => keeper.toLowerCase() === chosenKeeper)
    : undefined;

  return (
    <>
      {visible.length > 0 && (
        <PageSection title={t("twap")}>
          <ul className="assets transfers">
            {(all ? visible : visible.slice(0, SHOWN)).map((order, index) => (
              <TwapOrderRow
                key={order.key}
                index={index}
                order={order}
                onOpen={(button) => {
                  row.current = button;
                  setChosenKeeper(order.keeper.toLowerCase());
                  setOpen(true);
                }}
              />
            ))}
          </ul>
          {!all && visible.length > SHOWN && (
            <button
              type="button"
              className="transfers-more"
              onClick={() => setAll(true)}
            >
              {t("showAll", { count: fmt.integer(visible.length) })}
            </button>
          )}
        </PageSection>
      )}
      <FloatingDrawer
        open={open}
        onOpenChange={setOpen}
        returnFocus={() => {
          const next = row.current?.isConnected
            ? row.current
            : document.querySelector<HTMLElement>(".assets button");
          next?.focus({ preventScroll: true });
        }}
      >
        {live && (
          <TwapOrderScreens
            order={live}
            connected={connected}
            own={own}
            onDone={() => setOpen(false)}
          />
        )}
      </FloatingDrawer>
    </>
  );
}

import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { useFormat } from "../lib/format";
import { type HsiAction, loanOffer, salePrice } from "../lib/stake-actions";
import {
  canMint,
  type OwnStake,
  useHexToday,
  useLoan,
  useMintable,
} from "../lib/stake-query";
import {
  contentsOf,
  type HsiStake,
  hexDate,
  LOAN_PAYMENT_DAYS,
  loanDeadline,
  loanOutlastsStake,
  loanTermEnd,
  mintableHdrn,
  type Stake,
  type StakeAmount,
} from "../lib/stakes";
import { type ChainSnapshot, type PriceOf, tokensOn } from "../lib/valuation";
import { GasNote } from "./gas-note";
import { Spinner } from "./icons";
import { ActionError, useDate, useStakeAction } from "./stake-action";
import { useTokens } from "./stakes";
import { TransactionStatus } from "./transaction-status";

type Hsi = Extract<Stake, { kind: "hsi" }>;

const DONE: Record<HsiAction, MessageKey> = {
  tokenize: "tokenized",
  unwrap: "unwrapped",
  sell: "sold",
  borrow: "borrowed",
  pay: "paymentMade",
  repay: "loanRepaid",
};

/** Adds up what is in the same token, such as staked and earned HEX. */
function inEachToken(amounts: StakeAmount[]): StakeAmount[] {
  const totals = new Map<string, number>();
  for (const { symbol, amount } of amounts)
    totals.set(symbol, (totals.get(symbol) ?? 0) + amount);
  return [...totals].map(([symbol, amount]) => ({ symbol, amount }));
}

/** What changes hands, and what each part of it is worth. */
function Exchange({
  chainId,
  parts,
  priceOf,
}: {
  chainId: number;
  parts: { label: MessageKey; amounts: StakeAmount[] }[];
  priceOf: PriceOf;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const tokens = useTokens();
  return (
    <dl className="stake-result">
      {parts.flatMap(({ label, amounts }) => [
        <dt key={label}>{t(label)}</dt>,
        ...amounts.map((one) => {
          const price = priceOf(chainId, one.symbol);
          return (
            <dd key={`${label} ${one.symbol}`}>
              {tokens(one)}
              {price !== undefined && (
                <small>{fmt.usd(one.amount * price)}</small>
              )}
            </dd>
          );
        }),
      ])}
    </dl>
  );
}

/** Says when a loan's payments are too late, and warns if the loan nears term end or outlasts the HEX stake. */
export function LoanDeadline({
  stake,
  hexDay,
}: {
  stake: HsiStake;
  hexDay: number;
}) {
  const t = useTranslate();
  const dateOf = useDate();
  const deadline = loanDeadline(stake);
  if (deadline === undefined) return null;
  const termEnd = loanTermEnd(stake);
  const effective =
    termEnd !== undefined && termEnd < deadline ? termEnd : deadline;
  const pastTerm = termEnd !== undefined && hexDay >= termEnd;
  const nearTerm =
    termEnd !== undefined &&
    termEnd < deadline &&
    termEnd > hexDay &&
    termEnd - hexDay <= LOAN_PAYMENT_DAYS;
  const stakeEnd = stake.lockedDay + stake.stakedDays;
  const outlasts = loanOutlastsStake(stake);
  const showTermWarning = (pastTerm || nearTerm) && deadline > hexDay;
  const showOutlastsWarning =
    outlasts && !(showTermWarning && termEnd === stakeEnd);

  return (
    <>
      <p className="stake-warning">
        {deadline <= hexDay
          ? t("loanOverdue")
          : t("loanDeadline", {
              date: dateOf(hexDate(pastTerm ? deadline : effective)),
            })}
      </p>
      {showTermWarning && termEnd !== undefined && (
        <p className="stake-warning">
          {t(pastTerm ? "stakeEnded" : "stakeEnds", {
            date: dateOf(hexDate(termEnd)),
          })}
          {" · "}
          {t("repay")}
        </p>
      )}
      {showOutlastsWarning && (
        <p className="stake-warning">
          {t(stakeEnd > hexDay ? "stakeEnds" : "stakeEnded", {
            date: dateOf(hexDate(stakeEnd)),
          })}
          {" · "}
          {t("repay")}
        </p>
      )}
    </>
  );
}

/** One thing Hedron or Icosa does with a stake that Hedron holds: an NFT of it, a loan against it, or a sale. */
export function HsiPanel({
  account,
  sender,
  readOnly = false,
  chosen: { stake, chain },
  how,
  own,
  priceOf,
  onDone,
}: {
  account: Address;
  /** Connected wallet allowed to sign; omitted in preview/read-only mode. */
  sender?: Address;
  readOnly?: boolean;
  chosen: OwnStake & { stake: Hsi };
  how: HsiAction;
  own: ChainSnapshot[];
  priceOf: PriceOf;
  onDone: (completed?: boolean) => void;
}) {
  const t = useTranslate();
  const tokens = useTokens();
  const { mutate, isPending, isSuccess, error, sent, reset, waitingFor } =
    useStakeAction(readOnly ? undefined : (sender ?? account));
  const { chainId, raw, tokenId } = stake;
  const isPayment = how === "pay" || how === "repay";
  const ready =
    how === "unwrap" || how === "sell"
      ? !stake.isLoaned && tokenId !== undefined
      : isPayment
        ? Boolean(stake.isLoaned)
        : !stake.isLoaned &&
          tokenId === undefined &&
          (how !== "borrow" || stake.status !== "ended");
  const hdrnAddress = tokensOn(chainId).find(
    (token) => token.symbol === "HDRN",
  )?.address;
  const hdrnBalance = hdrnAddress
    ? own
        .find((snapshot) => snapshot.chainId === chainId)
        ?.balances.get(hdrnAddress)
    : undefined;
  const loan = useLoan(
    account,
    isPayment && stake.isLoaned ? stake : undefined,
    how === "pay" ? "pay" : "repay",
    { hexDay: chain.hexDay, hdrnBalance },
  );
  const loanAmount = stake.isLoaned ? loan.data : undefined;
  const hexToday = useHexToday(chainId, how === "sell" && ready);
  const { shareRate } = hexToday;
  const needsMintable = how === "borrow" && ready && canMint({ stake, chain });
  const mintable = useMintable(
    needsMintable ? account : undefined,
    needsMintable ? [{ stake, chain }] : [],
  );

  if (sent && "stake" in sent.request) {
    const sentAction =
      sent.request.type in DONE ? (sent.request.type as HsiAction) : how;
    const sentStaked = sent.request.stake.staked;
    return (
      <TransactionStatus
        chainId={sent.request.chainId}
        hash={sent.hash}
        isSuccess={isSuccess}
        error={error}
        done={t(DONE[sentAction])}
        onDone={() => {
          const completed = isSuccess;
          reset();
          onDone(completed);
        }}
      >
        <span className="sent-detail">{sentStaked && tokens(sentStaked)}</span>
      </TransactionStatus>
    );
  }

  const inHedron = (amount: number) => [{ symbol: "HDRN", amount }];
  const price = shareRate ? salePrice(raw, shareRate) : undefined;
  const estimatedHdrn =
    stake.earned.find(({ symbol }) => symbol === "HDRN")?.amount ??
    mintableHdrn(raw, chain.hexDay);
  const freeHdrn =
    how === "borrow"
      ? mintable.data
        ? (mintable.data.get(stake.key) ?? 0)
        : estimatedHdrn
      : 0;
  const parts = {
    tokenize: [],
    unwrap: [],
    borrow: [{ label: "youGet", amounts: inHedron(loanOffer(raw)) }],
    pay: loanAmount ? [{ label: "youPay", amounts: inHedron(loanAmount) }] : [],
    repay: loanAmount
      ? [{ label: "youPay", amounts: inHedron(loanAmount) }]
      : [],
    sell:
      ready && price
        ? [
            { label: "youGiveUp", amounts: inEachToken(contentsOf(stake)) },
            { label: "youGet", amounts: [{ symbol: "ICSA", amount: price }] },
          ]
        : [],
  }[how] as { label: MessageKey; amounts: StakeAmount[] }[];

  const loanError =
    isPayment && stake.isLoaned && loanAmount === undefined && loan.isError;
  const sellError = how === "sell" && ready && !price && hexToday.isError;
  const note = () => {
    if (isPayment) {
      if (!stake.isLoaned) return undefined;
      if (loanAmount === undefined)
        return loan.isError ? undefined : t("loading");
      return how === "pay"
        ? t("payNote")
        : t("repayFirst", {
            amount: tokens({ symbol: "HDRN", amount: loanAmount }),
          });
    }
    switch (how) {
      case "tokenize":
        return ready ? t("tokenizeNote") : undefined;
      case "unwrap":
        return ready && tokenId !== undefined
          ? t("unwrapFirst", { id: String(tokenId) })
          : undefined;
      case "borrow":
        return ready ? t("borrowNote") : undefined;
      case "sell":
        return ready && !price && !hexToday.isError && shareRate === undefined
          ? t("loading")
          : undefined;
    }
  };
  const text = note();
  const unknown = (isPayment && !loanAmount) || (how === "sell" && !price);

  return (
    <>
      {parts.length > 0 && (
        <Exchange chainId={chainId} parts={parts} priceOf={priceOf} />
      )}
      {text && <p className="stake-summary">{text}</p>}
      {loanError && (
        <p className="wallet-error" role="alert">
          {t("loanUnknown")}{" "}
          <button
            type="button"
            className="portfolio-retry"
            onClick={() => loan.refetch()}
          >
            {t("tryAgain")}
          </button>
        </p>
      )}
      {sellError && (
        <p className="wallet-error" role="alert">
          {t("termsFailed")}{" "}
          <button
            type="button"
            className="portfolio-retry"
            onClick={() => hexToday.refetch()}
          >
            {t("tryAgain")}
          </button>
        </p>
      )}
      {how === "borrow" && ready && freeHdrn > 0 && (
        <p className="stake-warning">
          {t("endUnminted", {
            amount: tokens({ symbol: "HDRN", amount: freeHdrn }),
          })}
        </p>
      )}
      {how === "borrow" &&
        needsMintable &&
        mintable.isError &&
        freeHdrn === 0 && (
          <p className="stake-warning">
            {t("endUnmintedUnknown")}{" "}
            <button
              type="button"
              className="portfolio-retry"
              onClick={() => mintable.refetch()}
            >
              {t("tryAgain")}
            </button>
          </p>
        )}
      {isPayment && stake.isLoaned && (
        <LoanDeadline stake={raw} hexDay={chain.hexDay} />
      )}
      {how === "sell" && ready && (
        <p className="stake-warning">{t("sellNote")}</p>
      )}
      <ActionError error={error} />
      <GasNote chainId={chainId} own={own} />
      <button
        type="button"
        className="wallet-action"
        disabled={readOnly || isPending || unknown || !ready}
        aria-busy={isPending || undefined}
        onClick={() => {
          if (readOnly || !ready) return;
          mutate({ type: how, chainId, stake });
        }}
      >
        {isPending && <Spinner />}
        {isPending ? waitingFor() : t(how)}
      </button>
    </>
  );
}

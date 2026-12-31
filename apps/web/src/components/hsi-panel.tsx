import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { useFormat } from "../lib/format";
import { type HsiAction, loanOffer, salePrice } from "../lib/stake-actions";
import { type OwnStake, useHexToday, useLoan } from "../lib/stake-query";
import {
  contentsOf,
  type HsiStake,
  hexDate,
  loanDeadline,
  type Stake,
  type StakeAmount,
} from "../lib/stakes";
import type { ChainSnapshot, PriceOf } from "../lib/valuation";
import { GasNote } from "./gas-note";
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

/** Says when a loan's payments are too late, if there is a loan. */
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
  return (
    deadline !== undefined && (
      <p className="stake-warning">
        {deadline > hexDay
          ? t("loanDeadline", { date: dateOf(hexDate(deadline)) })
          : t("loanOverdue")}
      </p>
    )
  );
}

/** One thing Hedron or Icosa does with a stake that Hedron holds: an NFT of it, a loan against it, or a sale. */
export function HsiPanel({
  account,
  chosen: { stake, chain },
  how,
  own,
  priceOf,
  onDone,
}: {
  account: Address;
  chosen: OwnStake & { stake: Hsi };
  how: HsiAction;
  own: ChainSnapshot[];
  priceOf: PriceOf;
  onDone: () => void;
}) {
  const t = useTranslate();
  const tokens = useTokens();
  const { mutate, isPending, isSuccess, error, sent, reset, waitingFor } =
    useStakeAction(account);
  const { chainId, raw, staked, tokenId } = stake;
  const isPayment = how === "pay" || how === "repay";
  const loan = useLoan(
    account,
    isPayment ? stake : undefined,
    how === "pay" ? "pay" : "repay",
  );
  const { shareRate } = useHexToday(chainId, how === "sell");

  if (sent) {
    return (
      <TransactionStatus
        chainId={chainId}
        hash={sent.hash}
        isSuccess={isSuccess}
        error={error}
        done={t(DONE[how])}
        onDone={() => {
          reset();
          onDone();
        }}
      >
        <span className="sent-detail">{staked && tokens(staked)}</span>
      </TransactionStatus>
    );
  }

  const inHedron = (amount: number) => [{ symbol: "HDRN", amount }];
  const price = shareRate && salePrice(raw, shareRate);
  const parts = {
    tokenize: [],
    unwrap: [],
    borrow: [{ label: "youGet", amounts: inHedron(loanOffer(raw)) }],
    pay: loan.data ? [{ label: "youPay", amounts: inHedron(loan.data) }] : [],
    repay: loan.data ? [{ label: "youPay", amounts: inHedron(loan.data) }] : [],
    sell: price
      ? [
          { label: "youGiveUp", amounts: inEachToken(contentsOf(stake)) },
          { label: "youGet", amounts: [{ symbol: "ICSA", amount: price }] },
        ]
      : [],
  }[how] as { label: MessageKey; amounts: StakeAmount[] }[];

  const note = () => {
    if (isPayment && loan.data === undefined)
      return t(loan.isError ? "loanUnknown" : "loading");
    switch (how) {
      case "tokenize":
        return t("tokenizeNote");
      case "unwrap":
        return t("unwrapFirst", { id: String(tokenId) });
      case "borrow":
        return t("borrowNote");
      case "pay":
        return t("payNote");
      case "repay":
        return t("repayFirst", {
          amount: tokens({ symbol: "HDRN", amount: loan.data ?? 0 }),
        });
      case "sell":
        return undefined;
    }
  };
  const text = note();
  const unknown = (isPayment && !loan.data) || (how === "sell" && !price);

  return (
    <>
      {parts.length > 0 && (
        <Exchange chainId={chainId} parts={parts} priceOf={priceOf} />
      )}
      {text && <p className="stake-summary">{text}</p>}
      {isPayment && <LoanDeadline stake={raw} hexDay={chain.hexDay} />}
      {how === "sell" && <p className="stake-warning">{t("sellNote")}</p>}
      <ActionError error={error} />
      <GasNote chainId={chainId} own={own} />
      <button
        type="button"
        className="wallet-action"
        disabled={isPending || unknown}
        onClick={() => mutate({ type: how, chainId, stake })}
      >
        {isPending ? waitingFor() : t(how)}
      </button>
    </>
  );
}

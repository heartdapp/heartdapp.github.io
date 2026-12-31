import NumberFlow, { type Format } from "@number-flow/react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { useTranslate } from "../i18n";
import { formatAmount, formatUsd } from "../lib/format";
import { decimalsIn } from "../lib/slippage";
import { portfolioChains } from "../lib/snapshot";
import { tokenInfo } from "../lib/token-info";
import type { ChainId } from "../lib/transfer";
import { ShortAddress } from "./address";
import { AddressAvatar } from "./address-avatar";
import { chainName } from "./asset";
import { FlipIcon } from "./icons";
import { RollingNumber } from "./rolling-text";

const chainLogo = (chainId: number) =>
  tokenInfo(portfolioChains.find(({ id }) => id === chainId)?.symbol ?? "")
    .logo;

/** A token's logo, with its chain's in the corner. */
export function TokenLogo({
  symbol,
  chainId,
}: {
  symbol: string;
  chainId: ChainId;
}) {
  const { logo } = tokenInfo(symbol);
  return (
    <span className="token-logo">
      <span className="asset-logo">
        {logo ? <img src={logo} alt="" /> : symbol.charAt(0)}
      </span>
      <img className="token-chain" src={chainLogo(chainId)} alt="" />
    </span>
  );
}

/** Whose it is, and which token on which chain. */
export function SendParty({
  address,
  chainId,
  symbol,
}: {
  address: string;
  chainId: ChainId;
  symbol: string;
}) {
  const { logo, name } = tokenInfo(symbol);
  return (
    <span className="send-party">
      <span className="send-stack" aria-hidden="true">
        <span>
          <AddressAvatar address={address} />
        </span>
        <img src={chainLogo(chainId)} alt="" />
        <img src={logo} alt="" />
      </span>
      <span className="send-names">
        <ShortAddress address={address} />
        <span>{chainName(chainId)}</span>
        <strong>{name}</strong>
      </span>
    </span>
  );
}

const DOLLARS: Format = { maximumFractionDigits: 2 };
const TOKENS: Format = { maximumFractionDigits: 8 };

/** The large number. Its digits roll as they change. */
function BigNumber({ text, inDollars }: { text: string; inDollars: boolean }) {
  return (
    <NumberFlow
      value={Number(text)}
      locales="en-US"
      prefix={inDollars ? "$" : undefined}
      suffix={text.endsWith(".") ? "." : undefined}
      format={{
        ...(inDollars ? DOLLARS : TOKENS),
        minimumFractionDigits: decimalsIn(text),
      }}
    />
  );
}

/** An amount, with what it comes to in the other unit below it. */
export function SendAmount({
  text,
  tokens,
  usd,
  symbol,
  inDollars,
  onFlip,
  field,
  onText,
}: {
  text: string;
  /** In whole tokens. */
  tokens: number;
  /** Missing when there is no price. */
  usd: number | undefined;
  symbol: string;
  inDollars: boolean;
  onFlip: () => void;
  field?: RefObject<HTMLInputElement | null>;
  /** Takes what is typed. Without it, the amount only follows another. */
  onText?: (text: string) => void;
}) {
  const t = useTranslate();
  const other = inDollars
    ? `${formatAmount(tokens)} ${symbol}`
    : usd !== undefined && formatUsd(usd);

  return (
    <div
      className="send-amounts"
      style={{ "--digits": text.length + 1 } as CSSProperties}
    >
      <div className="send-number" data-muted={!onText}>
        <BigNumber text={text} inDollars={inDollars} />
        {onText && (
          // Over the number and see-through, so typing, pasting and reading it out all work as usual.
          <input
            ref={field}
            data-vaul-no-drag
            aria-label={t("amount")}
            // The keypad below does this on phones.
            inputMode="none"
            autoComplete="off"
            enterKeyHint="done"
            value={text}
            onChange={({ target }) => onText(target.value)}
          />
        )}
      </div>
      {other && (
        <button
          type="button"
          className="send-pill"
          aria-label={`${other}. ${t("switchUnits")}`}
          onClick={onFlip}
        >
          <span className="send-equals">=</span>
          {inDollars || usd === undefined ? (
            <RollingNumber value={tokens} as="amount" after={` ${symbol}`} />
          ) : (
            <RollingNumber value={usd} as="usd" />
          )}
          <FlipIcon />
        </button>
      )}
    </div>
  );
}

/** One side of a transfer. Its heading opens the choices for it, if there are any. */
export function SendCard({
  heading,
  label,
  details,
  same,
  onOpen,
  children,
}: {
  heading: ReactNode;
  /** What opening it is for. */
  label: string;
  /** Beside the heading. */
  details?: ReactNode;
  /** Whether its amount only repeats the other side's. */
  same?: boolean;
  onOpen?: () => void;
  children: ReactNode;
}) {
  return (
    <section className="send-card" aria-label={label} data-same={same}>
      <div className="send-heading">
        {onOpen ? (
          <button type="button" className="send-open" onClick={onOpen}>
            <span className="visually-hidden">{label}: </span>
            {heading}
          </button>
        ) : (
          <div className="send-open">{heading}</div>
        )}
        {details && <div className="send-details">{details}</div>}
      </div>
      {children}
    </section>
  );
}

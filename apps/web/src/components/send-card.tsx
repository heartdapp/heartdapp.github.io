import NumberFlow, { type Format } from "@heartdapp/number-flow";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useSyncExternalStore,
} from "react";
import { useTranslate } from "../i18n";
import { currencyAffixes, numberLocale, useFormat } from "../lib/format";
import { useSavedWallets } from "../lib/saved-wallets";
import { language } from "../lib/settings";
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

const KEYPAD_MEDIA = "(hover: none) and (pointer: coarse)";

const subscribeKeypad = (onStoreChange: () => void) => {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return () => {};
  }
  const query = window.matchMedia(KEYPAD_MEDIA);
  query.addEventListener?.("change", onStoreChange);
  return () => query.removeEventListener?.("change", onStoreChange);
};

const getKeypadSnapshot = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia(KEYPAD_MEDIA).matches;

const getKeypadServerSnapshot = () => false;

/** Whether the custom keypad below is shown, matching `send.css`. */
function useHasKeypad() {
  return useSyncExternalStore(
    subscribeKeypad,
    getKeypadSnapshot,
    getKeypadServerSnapshot,
  );
}

/** A token's logo, with its chain's in the corner. */
export function TokenLogo({
  symbol,
  chainId,
}: {
  symbol: string;
  chainId: ChainId;
}) {
  const { logo } = tokenInfo(symbol, chainId);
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
  const { logo, name } = tokenInfo(symbol, chainId);
  const saved = useSavedWallets().find(
    (one) => one.address.toLowerCase() === address.toLowerCase(),
  )?.name;
  return (
    <span className="send-party">
      <span className="send-stack" aria-hidden="true">
        <span>
          <AddressAvatar address={address} />
        </span>
        <img src={chainLogo(chainId)} alt="" />
        {logo ? <img src={logo} alt="" /> : <span>{symbol.charAt(0)}</span>}
      </span>
      <span className="send-names">
        {saved ? (
          <span title={address}>{saved}</span>
        ) : (
          <ShortAddress address={address} />
        )}
        <span>{chainName(chainId)}</span>
        <strong>{name}</strong>
      </span>
    </span>
  );
}

const DOLLAR_MAX_DECIMALS = 2;
const TOKEN_MAX_DECIMALS = 8;
const DOLLARS: Format = { maximumFractionDigits: DOLLAR_MAX_DECIMALS };
const TOKENS: Format = { maximumFractionDigits: TOKEN_MAX_DECIMALS };

/** Intl format options for BigNumber, clamping minimumFractionDigits so Intl.NumberFormat never throws RangeError. */
export function bigNumberFormat(text: string, inDollars: boolean): Format {
  const maxDecimals = inDollars ? DOLLAR_MAX_DECIMALS : TOKEN_MAX_DECIMALS;
  return {
    ...(inDollars ? DOLLARS : TOKENS),
    minimumFractionDigits: Math.min(decimalsIn(text), maxDecimals),
  };
}

/** Lossless numeric string for NumberFlow so >15-digit balances never round via float64. */
export function bigNumberValue(text: string): `${number}` {
  const trimmed = text.endsWith(".") ? text.slice(0, -1) : text;
  if (!trimmed || !/^\d+(?:\.\d+)?$/.test(trimmed)) return "0";
  return trimmed as `${number}`;
}

/**
 * Keeps the transparent input's caret pinned to the right edge so it always matches the visible
 * end-cursor, while preserving explicit Select-All (`0..length`) for quick replace/clear.
 */
export function snapCaretToEnd(input: HTMLInputElement | null): void {
  if (!input) return;
  const len = input.value.length;
  const allSelected =
    len > 0 && input.selectionStart === 0 && input.selectionEnd === len;
  if (
    !allSelected &&
    (input.selectionStart !== len || input.selectionEnd !== len)
  ) {
    input.setSelectionRange(len, len);
  }
}

/** The large number. Its digits roll as they change. */
function BigNumber({ text, inDollars }: { text: string; inDollars: boolean }) {
  const chosen = language.use();
  const locale = numberLocale(chosen);
  const { before, after, decimal } = currencyAffixes(chosen);
  const trailing = text.endsWith(".") ? decimal : "";
  return (
    <NumberFlow
      value={bigNumberValue(text)}
      locales={locale}
      prefix={inDollars && before ? before : undefined}
      suffix={inDollars ? trailing + after || undefined : trailing || undefined}
      format={bigNumberFormat(text, inDollars)}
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
  onFlip?: () => void;
  field?: RefObject<HTMLInputElement | null>;
  /** Takes what is typed. Without it, the amount only follows another. */
  onText?: (text: string) => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const hasKeypad = useHasKeypad();

  useLayoutEffect(() => {
    const input = field?.current;
    if (input && input.value === text && document.activeElement === input) {
      snapCaretToEnd(input);
    }
  }, [field, text]);

  const { before, after } = currencyAffixes(fmt.language);
  const other = inDollars
    ? `${fmt.amount(tokens)} ${symbol}`
    : usd !== undefined && fmt.usd(usd);
  const affixWidth = inDollars
    ? (before + after).replace(/[\u200e\u200f]/g, "").length
    : 1;
  const equivalent = (
    <>
      <span className="send-equals">=</span>
      {inDollars || usd === undefined ? (
        <RollingNumber value={tokens} as="amount" after={` ${symbol}`} />
      ) : (
        <RollingNumber value={usd} as="usd" />
      )}
    </>
  );

  return (
    <div
      className="send-amounts"
      style={
        { "--digits": text.length + Math.max(1, affixWidth) } as CSSProperties
      }
    >
      <div className="send-number" data-muted={!onText}>
        <BigNumber text={text} inDollars={inDollars} />
        {onText && (
          // Over the number and see-through, so typing, pasting and reading it out all work as usual.
          <input
            ref={field}
            data-vaul-no-drag
            aria-label={t("amount")}
            // Suppress the OS keyboard only when the custom keypad below is shown.
            inputMode={hasKeypad ? "none" : "decimal"}
            autoComplete="off"
            enterKeyHint="done"
            value={text}
            onFocus={({ currentTarget }) => snapCaretToEnd(currentTarget)}
            onClick={({ currentTarget }) => snapCaretToEnd(currentTarget)}
            onSelect={({ currentTarget }) => snapCaretToEnd(currentTarget)}
            onKeyDown={(event) => {
              if (event.metaKey || event.ctrlKey || event.altKey) return;
              const input = event.currentTarget;
              if (
                event.key === "ArrowLeft" ||
                event.key === "ArrowRight" ||
                event.key === "Home" ||
                event.key === "End"
              ) {
                event.preventDefault();
                snapCaretToEnd(input);
                return;
              }
              if (event.key === "Backspace") {
                snapCaretToEnd(input);
                return;
              }
              if (event.key === "Delete") {
                event.preventDefault();
                const allSelected =
                  input.value.length > 0 &&
                  input.selectionStart === 0 &&
                  input.selectionEnd === input.value.length;
                onText(allSelected ? "" : text.slice(0, -1));
              }
            }}
            onPaste={(event) => {
              const pasted = event.clipboardData?.getData("text");
              if (pasted) {
                event.preventDefault();
                onText(pasted);
              }
            }}
            onChange={({ target }) => {
              onText(target.value);
              snapCaretToEnd(target);
            }}
          />
        )}
      </div>
      {other &&
        (onFlip ? (
          <button
            type="button"
            className="send-pill"
            aria-label={`${other}. ${t("switchUnits")}`}
            onClick={onFlip}
          >
            {equivalent}
            <FlipIcon />
          </button>
        ) : (
          <span className="send-pill">{equivalent}</span>
        ))}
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

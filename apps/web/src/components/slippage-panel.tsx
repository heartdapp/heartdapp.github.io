import NumberFlow from "@heartdapp/number-flow";
import { useEffect, useId, useRef, useState } from "react";
import { useConfig } from "wagmi";
import { useTranslate } from "../i18n";
import { amountText, amountValue, typeAmount } from "../lib/amount";
import {
  formatAmount,
  formatSlippage,
  numberLocale,
  percentAffixes,
  useFormat,
} from "../lib/format";
import { language, slippage } from "../lib/settings";
import {
  decimalsIn,
  isSlippage,
  pressKey,
  SLIPPAGE_PRESETS,
} from "../lib/slippage";
import { useSwapQuote } from "../lib/swap-query";
import { type TokenBalance, toWhole } from "../lib/transfer";
import {
  estimateTwapOutput,
  formatTwapDuration,
  planTwapChunks,
  TWAP_INTERVAL_PRESETS,
  TWAP_MAX_CHUNKS,
  type TwapDraft,
  twapAddressFor,
} from "../lib/twap";
import { chainName } from "./asset";
import { Keypad } from "./keypad";
import { SegmentedControl } from "./segmented-control";
import "./twap.css";

const USD_CHUNK_PRESETS = ["25", "50", "100", "250"] as const;
const SPLIT_CHUNK_PRESETS = [5, 10, 20, 50] as const;
const WARN_IMPACT = 0.05;

export interface SlippageTwapContext {
  from: TokenBalance | undefined;
  to: TokenBalance | undefined;
  totalAmount: bigint;
  inDollars: boolean;
  price: number | undefined;
  priceTo: number | undefined;
  draft: TwapDraft;
  onDraft: (next: TwapDraft) => void;
}

/** Resolves the edited slippage text, syncing immediately whenever external `saved` changes. */
export const resolveTypedSlippage = (
  draft: { base: string; typed: string },
  saved: string,
) => (draft.base === saved ? draft.typed : saved);

/** Validates an edited slippage string; omits `save` for incomplete trailing-dot or empty edits. */
export function commitSlippage(
  next: string,
  saved: string,
): { base: string; typed: string; save?: string } {
  if (next !== "" && !next.endsWith(".")) {
    const normalized = String(Number(next));
    if (isSlippage(normalized)) {
      return { base: normalized, typed: next, save: normalized };
    }
  }
  return { base: saved, typed: next };
}

/** Slippage tolerance and optional TWAP split settings with live first-swap slippage estimation. */
export function SlippagePanel({
  twap,
  onDone,
}: {
  twap?: SlippageTwapContext;
  onDone?: () => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const config = useConfig();
  const chunkFieldId = useId();
  const saved = slippage.use();
  const chosen = language.use();
  const locale = numberLocale(chosen);
  const { before, after, decimal } = percentAffixes(chosen);
  const outputRef = useRef<HTMLOutputElement>(null);
  // Differs from the saved value only while typing, as in "1." or "1.0".
  const [draft, setDraft] = useState({ base: saved, typed: saved });
  const typed = resolveTypedSlippage(draft, saved);

  useEffect(() => {
    setDraft((prev) =>
      prev.base === saved ? prev : { base: saved, typed: saved },
    );
  }, [saved]);

  const change = (next: string) => {
    const committed = commitSlippage(next, saved);
    setDraft({ base: committed.base, typed: committed.typed });
    if (committed.save !== undefined) slippage.set(committed.save);
  };

  // Allow desktop keyboard typing for Slippage when the touch keypad is hidden (and no input is focused).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (outputRef.current?.closest("[inert]")) return;
      if (document.activeElement?.matches("input, textarea")) return;
      const key =
        event.key === "Backspace"
          ? "delete"
          : event.key === ","
            ? "."
            : /^[\d.]$/.test(event.key)
              ? event.key
              : undefined;
      if (!key) return;
      event.preventDefault();
      const committed = commitSlippage(pressKey(typed, key), saved);
      setDraft({ base: committed.base, typed: committed.typed });
      if (committed.save !== undefined) slippage.set(committed.save);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [typed, saved]);

  const twapDraft = twap?.draft;
  const from = twap?.from;
  const to = twap?.to;
  const chunkInDollars = Boolean(
    twap &&
      twap.price !== undefined &&
      (twapDraft?.chunkUnit ? twapDraft.chunkUnit === "usd" : twap.inDollars),
  );
  const chunkUnits = {
    decimals: from?.decimals ?? 18,
    price: chunkInDollars ? twap?.price : undefined,
  };
  const chunkValue =
    twapDraft?.enabled && twapDraft.chunkText
      ? amountValue({ text: twapDraft.chunkText }, chunkUnits)
      : 0n;
  const effectiveTotal =
    twap && twap.totalAmount > 0n ? twap.totalAmount : chunkValue;
  const plan =
    twapDraft?.enabled && chunkValue > 0n && effectiveTotal > 0n
      ? planTwapChunks(
          effectiveTotal,
          chunkValue,
          twapDraft.intervalSeconds,
          from?.chainId,
        )
      : undefined;

  const firstChunkQuote = useSwapQuote(
    twapDraft?.enabled && from && to && plan && plan.firstChunk > 0n
      ? { from, to, amount: plan.firstChunk }
      : undefined,
    false,
  );
  const chunkQuote = (plan && firstChunkQuote.data) || undefined;
  const estimatedTotalOut =
    plan && chunkQuote && twap && twap.totalAmount > 0n
      ? estimateTwapOutput(
          twap.totalAmount,
          plan.firstChunk,
          chunkQuote.amountOut,
        )
      : undefined;
  const twapDeployed = from
    ? twapAddressFor(config, from.chainId) !== undefined
    : true;
  const saveDisabled = Boolean(
    twapDraft?.enabled && (chunkValue === 0n || plan?.tooManyChunks),
  );
  const save = () => {
    if (saveDisabled) return;
    const cleaned = typed.replace(/\.$/, "");
    if (cleaned) change(cleaned);
    onDone?.();
  };

  const formatOut = (amount: bigint) => {
    if (!to) return "—";
    const tokens = toWhole(amount, to.decimals);
    const tokenStr = `${formatAmount(tokens, fmt.language)} ${to.symbol}`;
    if (twap?.priceTo !== undefined) {
      return `${fmt.usd(tokens * twap.priceTo)} (${tokenStr})`;
    }
    return tokenStr;
  };

  return (
    <>
      <div className="presets">
        {SLIPPAGE_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-pressed={preset === saved}
            onClick={() => change(preset)}
          >
            {formatSlippage(preset, chosen)}
          </button>
        ))}
      </div>
      <output ref={outputRef} className="slippage-value">
        <NumberFlow
          value={Number(typed)}
          locales={locale}
          format={{ minimumFractionDigits: decimalsIn(typed) }}
          prefix={before || undefined}
          suffix={(typed.endsWith(".") ? decimal : "") + after || undefined}
        />
      </output>
      {!twapDraft?.enabled && (
        <Keypad onKey={(key) => change(pressKey(typed, key))} />
      )}
      {twap && twapDraft && (
        <section className="twap-settings" aria-label={t("twap")}>
          <div className="twap-section-header">
            <h3 className="twap-section-title">{t("twap")}</h3>
          </div>
          <SegmentedControl
            label={t("twap")}
            options={[
              { value: "instant", label: t("instant") },
              { value: "twap", label: t("twap") },
            ]}
            value={twapDraft.enabled ? "twap" : "instant"}
            onChange={(value) => {
              const enabled = value === "twap";
              let nextText = twapDraft.chunkText;
              const nextUnit =
                twapDraft.chunkUnit ??
                (twap.inDollars && twap.price !== undefined ? "usd" : "units");
              if (enabled && !nextText) {
                if (nextUnit === "usd") {
                  nextText = "50";
                } else if (twap.totalAmount > 0n && from) {
                  const tenth = twap.totalAmount / 10n;
                  nextText = amountText(tenth > 0n ? tenth : twap.totalAmount, {
                    decimals: from.decimals,
                    price: undefined,
                  });
                }
              }
              twap.onDraft({
                ...twapDraft,
                enabled,
                chunkText: nextText,
                chunkUnit: nextUnit,
              });
            }}
          />
          {twapDraft.enabled && (
            <>
              <div className="twap-field-row">
                <label className="twap-field-label" htmlFor={chunkFieldId}>
                  {t("twapPerSwap")}
                </label>
                <div className="twap-input-wrap">
                  {chunkInDollars && (
                    <span className="twap-input-affix" aria-hidden="true">
                      $
                    </span>
                  )}
                  <input
                    id={chunkFieldId}
                    type="text"
                    inputMode="decimal"
                    className="twap-input"
                    placeholder="0"
                    value={twapDraft.chunkText}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault();
                        save();
                      }
                    }}
                    onChange={({ target }) => {
                      const raw = target.value.trim();
                      if (raw === "") {
                        twap.onDraft({
                          ...twapDraft,
                          chunkText: "",
                          chunkUnit: chunkInDollars ? "usd" : "units",
                        });
                        return;
                      }
                      const next = typeAmount(
                        twapDraft.chunkText || "0",
                        raw,
                        chunkUnits,
                      );
                      twap.onDraft({
                        ...twapDraft,
                        chunkText: next === "0" && raw === "" ? "" : next,
                        chunkUnit: chunkInDollars ? "usd" : "units",
                      });
                    }}
                  />
                  {!chunkInDollars && from && (
                    <span className="twap-input-affix">{from.symbol}</span>
                  )}
                </div>
                {chunkInDollars ? (
                  <div className="twap-presets">
                    {USD_CHUNK_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        aria-pressed={twapDraft.chunkText === preset}
                        onClick={() =>
                          twap.onDraft({
                            ...twapDraft,
                            chunkText: preset,
                            chunkUnit: "usd",
                          })
                        }
                      >
                        ${preset}
                      </button>
                    ))}
                  </div>
                ) : (
                  from &&
                  twap.totalAmount > 0n && (
                    <div className="twap-presets">
                      {SPLIT_CHUNK_PRESETS.map((splits) => {
                        const part = twap.totalAmount / BigInt(splits);
                        if (part <= 0n) return null;
                        const partText = amountText(part, {
                          decimals: from.decimals,
                          price: undefined,
                        });
                        return (
                          <button
                            key={splits}
                            type="button"
                            aria-pressed={twapDraft.chunkText === partText}
                            onClick={() =>
                              twap.onDraft({
                                ...twapDraft,
                                chunkText: partText,
                                chunkUnit: "units",
                              })
                            }
                          >
                            1/{splits}
                          </button>
                        );
                      })}
                    </div>
                  )
                )}
              </div>

              <div className="twap-field-row">
                <span className="twap-field-label">{t("twapInterval")}</span>
                <div className="twap-presets">
                  {TWAP_INTERVAL_PRESETS.map((seconds) => (
                    <button
                      key={seconds}
                      type="button"
                      aria-pressed={twapDraft.intervalSeconds === seconds}
                      onClick={() =>
                        twap.onDraft({
                          ...twapDraft,
                          intervalSeconds: seconds,
                        })
                      }
                    >
                      {formatTwapDuration(seconds, t, fmt.integer)}
                    </button>
                  ))}
                </div>
              </div>

              {plan && (
                <div className="twap-estimate">
                  {twap.totalAmount > 0n && (
                    <div className="twap-estimate-row">
                      <span>{t("twap")}</span>
                      <strong>
                        {t("twapSwaps", {
                          count: fmt.integer(
                            plan.tooManyChunks ? TWAP_MAX_CHUNKS : plan.chunks,
                          ),
                        })}
                        {plan.tooManyChunks ? "+" : ""}
                      </strong>
                    </div>
                  )}
                  {twap.totalAmount > 0n &&
                    plan.chunks > 1 &&
                    !plan.tooManyChunks && (
                      <div className="twap-estimate-row">
                        <span>{t("twapDuration")}</span>
                        <strong>
                          {formatTwapDuration(
                            plan.totalSeconds,
                            t,
                            fmt.integer,
                          )}
                        </strong>
                      </div>
                    )}
                  {from && to && (
                    <>
                      <div className="twap-estimate-row">
                        <span>{t("twapFirstImpact")}</span>
                        <strong
                          data-warn={
                            chunkQuote && chunkQuote.impact >= WARN_IMPACT
                              ? "true"
                              : undefined
                          }
                        >
                          {firstChunkQuote.isFetching
                            ? t("loading")
                            : chunkQuote
                              ? fmt.share(chunkQuote.impact)
                              : "—"}
                        </strong>
                      </div>
                      <div className="twap-estimate-row">
                        <span>{t("twapFirstOutput")}</span>
                        <strong>
                          {firstChunkQuote.isFetching
                            ? t("loading")
                            : chunkQuote
                              ? formatOut(chunkQuote.amountOut)
                              : "—"}
                        </strong>
                      </div>
                      {estimatedTotalOut !== undefined &&
                        plan.chunks > 1 &&
                        !plan.tooManyChunks && (
                          <div className="twap-estimate-row">
                            <span>{t("twapTotalOutput")}</span>
                            <strong>
                              {firstChunkQuote.isFetching
                                ? t("loading")
                                : formatOut(estimatedTotalOut)}
                            </strong>
                          </div>
                        )}
                    </>
                  )}
                </div>
              )}

              {plan?.tooManyChunks && (
                <p className="wallet-error" role="alert">
                  {t("twapTooMany", { max: fmt.integer(TWAP_MAX_CHUNKS) })}
                </p>
              )}
              {from && !twapDeployed && (
                <p className="send-note">
                  {t("twapNotDeployed", {
                    network: chainName(from.chainId) ?? "",
                  })}
                </p>
              )}
            </>
          )}
        </section>
      )}
      {onDone && (
        <div className="twap-save-footer">
          <button
            type="button"
            className="wallet-action wallet-action-primary"
            disabled={saveDisabled}
            onClick={save}
          >
            {t("save")}
          </button>
        </div>
      )}
    </>
  );
}

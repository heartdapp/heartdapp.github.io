import { useTranslate } from "../i18n";
import { portfolioChains } from "../lib/snapshot";
import type { ChainSnapshot } from "../lib/valuation";

/** Says so when a wallet has nothing to pay a chain's network fee with. */
export function GasNote({
  chainId,
  own,
}: {
  chainId: number;
  /** The connected wallet's part of the portfolio. */
  own: ChainSnapshot[];
}) {
  const t = useTranslate();
  const symbol = portfolioChains.find(({ id }) => id === chainId)?.symbol;
  const empty =
    own.find((one) => one.chainId === chainId)?.native.balance === 0n;

  return empty && symbol ? (
    <p className="pairing-hint">{t("needGas", { symbol })}</p>
  ) : null;
}

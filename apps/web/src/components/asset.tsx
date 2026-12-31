import { formatAmount, formatUsd } from "../lib/format";
import { denomination } from "../lib/settings";
import { portfolioChains } from "../lib/snapshot";
import { tokenInfo } from "../lib/token-info";
import type { Holding } from "../lib/valuation";

export const chainName = (chainId: number) =>
  portfolioChains.find(({ id }) => id === chainId)?.name;

/** An asset's logo and name, with its value and amount in the order that the Amounts setting puts them. */
export function AssetSummary({
  asset: { symbol, amount, usd },
}: {
  asset: Holding;
}) {
  const inUnits = denomination.use() === "units";
  const { name, logo, isStablecoin } = tokenInfo(symbol);
  const units = formatAmount(amount);
  const value = usd === undefined ? undefined : formatUsd(usd);
  const [main, detail] =
    value === undefined
      ? [units]
      : inUnits
        ? [units, value]
        : // A stablecoin's amount would only repeat its value.
          [value, isStablecoin ? undefined : units];

  return (
    <>
      <span className="asset-logo">
        {logo ? <img src={logo} alt="" /> : symbol.charAt(0)}
      </span>
      <span className="asset-name">
        <span>{name}</span>
        <small>{symbol}</small>
      </span>
      <span className="asset-value">
        {main}
        {detail && <small>{detail}</small>}
      </span>
    </>
  );
}

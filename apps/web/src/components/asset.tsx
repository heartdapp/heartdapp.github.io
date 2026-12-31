import { formatAmount, formatUsd } from "../lib/format";
import { denomination } from "../lib/settings";
import { portfolioChains } from "../lib/snapshot";
import { tokenInfo } from "../lib/token-info";
import type { ChainAmount } from "../lib/valuation";

/** One row of the asset list. */
export interface Asset {
  symbol: string;
  /** Set when the row is for one chain only. */
  chainId?: number;
  amount: number;
  /** Missing when there is no price. */
  usd?: number;
  chains: ChainAmount[];
}

export const chainName = (chainId: number | undefined) =>
  portfolioChains.find(({ id }) => id === chainId)?.name;

/** An asset's logo and name, with its value and amount in the order that the Amounts setting puts them. */
export function AssetSummary({
  asset: { symbol, chainId, amount, usd },
}: {
  asset: Asset;
}) {
  const inUnits = denomination.use() === "units";
  const { name, logo, isStablecoin } = tokenInfo(symbol);
  const network = chainName(chainId);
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
        <small>{network ? `${symbol} · ${network}` : symbol}</small>
      </span>
      <span className="asset-value">
        {main}
        {detail && <small>{detail}</small>}
      </span>
    </>
  );
}

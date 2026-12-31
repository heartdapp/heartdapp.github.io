import { useTranslate } from "../i18n";
import { formatAmount, formatUsd } from "../lib/format";
import { denomination } from "../lib/settings";
import { portfolioChains } from "../lib/snapshot";
import { tokenInfo } from "../lib/token-info";
import { assetOf, type ChainAmount, type Holding } from "../lib/valuation";
import { LockIcon } from "./icons";

export const chainName = (chainId: number) =>
  portfolioChains.find(({ id }) => id === chainId)?.name;

/** Which chain a token is on. For a copy the bridge made, also where it came from. */
export function useTokenPlace() {
  const t = useTranslate();
  return ({ chainId, symbol }: Pick<ChainAmount, "chainId" | "symbol">) => {
    const network = chainName(chainId) ?? "";
    const origin = portfolioChains.find(({ id }) => id !== chainId)?.name;
    return assetOf(symbol) === symbol || !origin
      ? network
      : t("fromNetwork", { network, origin });
  };
}

/** An asset's logo and name, with its value and amount in the order that the Amounts setting puts them. */
export function AssetSummary({
  asset: { symbol, staked, amount, usd },
}: {
  asset: Holding;
}) {
  const t = useTranslate();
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
      <span className="asset-logo" data-staked={staked}>
        {logo ? <img src={logo} alt="" /> : symbol.charAt(0)}
        {staked && (
          <span className="asset-lock">
            <LockIcon />
          </span>
        )}
      </span>
      <span className="asset-name">
        <span>{staked ? t("stakedAsset", { symbol }) : name}</span>
        <small>{staked ? name : symbol}</small>
      </span>
      <span className="asset-value">
        {main}
        {detail && <small>{detail}</small>}
      </span>
    </>
  );
}

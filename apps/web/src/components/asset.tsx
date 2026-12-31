import type { CSSProperties } from "react";
import { useTranslate } from "../i18n";
import { useFormat } from "../lib/format";
import { denomination } from "../lib/settings";
import { portfolioChains } from "../lib/snapshot";
import { tokenInfo } from "../lib/token-info";
import { assetOf, type ChainAmount, type Holding } from "../lib/valuation";
import { LockIcon } from "./icons";
import { RollingNumber } from "./rolling-text";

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

/** An asset's logo and name. */
export function AssetName({
  asset: { symbol, staked },
}: {
  asset: Pick<Holding, "symbol" | "staked">;
}) {
  const t = useTranslate();
  const { name, logo } = tokenInfo(symbol);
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
    </>
  );
}

/** Rolls as it changes. It can't wrap, so one too long for its row is smaller. */
function AssetNumber({ value, as }: { value: number; as: "amount" | "usd" }) {
  const fmt = useFormat();
  const { length } = as === "usd" ? fmt.usd(value) : fmt.amount(value);
  return (
    <span
      className="asset-number"
      style={{ "--length": length } as CSSProperties}
    >
      <RollingNumber value={value} as={as} />
    </span>
  );
}

/** An asset's logo and name, with its value and amount in the order that the Amounts setting puts them. */
export function AssetSummary({ asset }: { asset: Holding }) {
  const inUnits = denomination.use() === "units";
  const { symbol, amount, usd } = asset;
  const { isStablecoin } = tokenInfo(symbol);
  const units = <AssetNumber value={amount} as="amount" />;
  const value =
    usd === undefined ? undefined : <AssetNumber value={usd} as="usd" />;
  const [main, detail] =
    value === undefined
      ? [units]
      : inUnits
        ? [units, value]
        : // A stablecoin's amount would only repeat its value.
          [value, isStablecoin ? undefined : units];

  return (
    <>
      <AssetName asset={asset} />
      <span className="asset-value">
        {main}
        {detail && <small>{detail}</small>}
      </span>
    </>
  );
}

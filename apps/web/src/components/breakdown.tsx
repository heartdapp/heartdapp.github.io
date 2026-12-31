import type { ReactNode } from "react";
import { useTranslate } from "../i18n";
import { useFormat } from "../lib/format";
import { denomination } from "../lib/settings";
import { tokenColor } from "../lib/token-colors";
import type { Holding, Valuation } from "../lib/valuation";
import { AssetName } from "./asset";
import { DrawerScreens, useScreens } from "./floating-drawer";
import { RollingNumber } from "./rolling-text";

/** An asset's part of the balance. One without a price has none, so only its amount shows. */
export function BreakdownRow({
  asset,
  total,
}: {
  asset: Holding;
  total: number;
}) {
  const fmt = useFormat();
  const inUnits = denomination.use() === "units";
  const { symbol, usd, amount } = asset;
  const share = usd === undefined || total <= 0 ? undefined : usd / total;
  return (
    <li className="asset breakdown-row">
      <AssetName asset={asset} />
      <span className="asset-value">
        {share === undefined ? "—" : fmt.share(share)}
        <small>
          {usd === undefined || inUnits ? fmt.amount(amount) : fmt.usd(usd)}
        </small>
      </span>
      <span className="breakdown-meter" aria-hidden="true">
        {share !== undefined && share > 0 && (
          <span
            style={{
              width: `${Math.min(1, share) * 100}%`,
              background: tokenColor(symbol),
            }}
          />
        )}
      </span>
    </li>
  );
}

/** Every asset in the balance by its share of it, largest first. */
export function BreakdownScreens({
  title,
  valuation: { holdings, total },
  uncounted,
}: {
  title: ReactNode;
  valuation: Valuation;
  /** What has no price, and so isn't in the total. */
  uncounted: string[];
}) {
  const t = useTranslate();
  return (
    <DrawerScreens
      screens={useScreens<"breakdown">("breakdown")}
      titleOf={() => title}
    >
      {() => (
        <>
          <strong className="breakdown-total">
            <RollingNumber value={total} as="usd" />
          </strong>
          <ul className="breakdown" aria-label={t("assets")}>
            {holdings.map((asset) => (
              <BreakdownRow key={asset.symbol} asset={asset} total={total} />
            ))}
          </ul>
          {uncounted.length > 0 && (
            <p className="pairing-hint">
              {t("notCounted", { symbols: uncounted.join(", ") })}
            </p>
          )}
        </>
      )}
    </DrawerScreens>
  );
}

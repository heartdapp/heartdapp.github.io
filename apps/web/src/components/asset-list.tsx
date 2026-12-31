import { type CSSProperties, useRef, useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { Stake } from "../lib/stakes";
import type { ChainSnapshot, Holding, PriceOf } from "../lib/valuation";
import { AssetSummary } from "./asset";
import { AssetScreens } from "./asset-screens";
import { FloatingDrawer } from "./floating-drawer";
import { StakedScreens } from "./staked-screens";
import "./asset-list.css";

/** What the drawer shows once an asset is gone, such as after sending all of it. */
const emptied = (asset: Holding): Holding => ({
  ...asset,
  amount: 0,
  usd: asset.usd && 0,
  chains: [],
});

const same = (a: Holding, b: Holding) =>
  a.symbol === b.symbol && !a.staked === !b.staked;

/** Every asset held, largest first, then those without a price. Stakes are assets of their own. Each opens a drawer with its actions. */
export function AssetList({
  assets,
  stakes,
  priceOf,
  accounts,
  connected,
  own,
}: {
  assets: Holding[];
  /** Every stake in the wallets. */
  stakes: Stake[];
  priceOf: PriceOf;
  /** Every wallet on the page. The connected one is first. */
  accounts: Address[];
  connected: Address | undefined;
  /** The connected wallet's part of the portfolio. */
  own: ChainSnapshot[];
}) {
  const t = useTranslate();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<Holding>();
  const row = useRef<HTMLButtonElement>(null);
  const shown =
    chosen && (assets.find((one) => same(one, chosen)) ?? emptied(chosen));

  return (
    <>
      {assets.length > 0 && (
        <ul className="assets" aria-label={t("assets")}>
          {assets.map((asset, index) => (
            <li
              key={`${asset.symbol} ${asset.staked ? "staked" : ""}`}
              style={{ "--index": Math.min(index, 6) } as CSSProperties}
            >
              <button
                type="button"
                className="asset"
                aria-haspopup="dialog"
                onClick={({ currentTarget }) => {
                  row.current = currentTarget;
                  setChosen(asset);
                  setOpen(true);
                }}
              >
                <AssetSummary asset={asset} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <FloatingDrawer
        open={open}
        onOpenChange={setOpen}
        returnFocus={() => row.current?.focus({ preventScroll: true })}
      >
        {shown?.staked && (
          <StakedScreens
            asset={shown}
            stakes={stakes.filter(({ asset }) => asset === shown.symbol)}
            priceOf={priceOf}
            connected={connected}
            own={own}
          />
        )}
        {shown && !shown.staked && (
          <AssetScreens
            asset={shown}
            priceOf={priceOf}
            accounts={accounts}
            connected={connected}
            own={own}
          />
        )}
      </FloatingDrawer>
    </>
  );
}

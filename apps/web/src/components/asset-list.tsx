import { type CSSProperties, useRef, useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { ChainSnapshot, Holding, PriceOf } from "../lib/valuation";
import { AssetSummary } from "./asset";
import { AssetScreens } from "./asset-screens";
import { FloatingDrawer } from "./floating-drawer";
import "./asset-list.css";

/** What the drawer shows once an asset is gone, such as after sending all of it. */
const emptied = (asset: Holding): Holding => ({
  ...asset,
  amount: 0,
  usd: asset.usd && 0,
  chains: [],
});

/** Every asset held, largest first, then those without a price. Each opens a drawer with its actions. */
export function AssetList({
  assets,
  priceOf,
  accounts,
  connected,
  own,
}: {
  assets: Holding[];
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
    chosen &&
    (assets.find(({ symbol }) => symbol === chosen.symbol) ?? emptied(chosen));

  return (
    <>
      {assets.length > 0 && (
        <ul className="assets" aria-label={t("assets")}>
          {assets.map((asset, index) => (
            <li
              key={asset.symbol}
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
        {shown && (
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

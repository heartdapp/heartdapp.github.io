import { type CSSProperties, useRef, useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { ChainSnapshot, Valuation } from "../lib/valuation";
import { type Asset, AssetSummary } from "./asset";
import { AssetScreens } from "./asset-screens";
import { FloatingDrawer } from "./floating-drawer";
import "./asset-list.css";

const keyOf = ({ symbol, chainId }: Asset) => `${symbol} ${chainId ?? ""}`;

/** What the drawer shows once an asset is gone, such as after sending all of it. */
const emptied = (asset: Asset): Asset => ({
  ...asset,
  amount: 0,
  usd: asset.usd && 0,
  chains: [],
});

/** Every asset held, largest first, then those without a price. Each opens a drawer with its actions. */
export function AssetList({
  valuation: { holdings, unpriced },
  accounts,
  connected,
  own,
}: {
  valuation: Valuation;
  /** Every wallet on the page. The connected one is first. */
  accounts: Address[];
  connected: Address | undefined;
  /** The connected wallet's part of the portfolio. */
  own: ChainSnapshot[];
}) {
  const t = useTranslate();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<Asset>();
  const row = useRef<HTMLButtonElement>(null);
  const assets: Asset[] = [
    ...holdings,
    ...unpriced.map((one) => ({ ...one, chains: [one] })),
  ];
  const shown =
    chosen &&
    (assets.find((asset) => keyOf(asset) === keyOf(chosen)) ?? emptied(chosen));

  return (
    <>
      {assets.length > 0 && (
        <ul className="assets" aria-label={t("assets")}>
          {assets.map((asset, index) => (
            <li
              key={keyOf(asset)}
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
            accounts={accounts}
            connected={connected}
            own={own}
          />
        )}
      </FloatingDrawer>
    </>
  );
}

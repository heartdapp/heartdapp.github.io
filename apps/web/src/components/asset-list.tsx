import { type CSSProperties, useCallback, useRef, useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { ChainStaking, Stake } from "../lib/stakes";
import type { ChainSnapshot, Holding, PriceOf } from "../lib/valuation";
import { AssetSummary } from "./asset";
import { AssetScreens } from "./asset-screens";
import { FloatingDrawer } from "./floating-drawer";
import { PageSection } from "./page-section";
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
  chains,
  priceOf,
  wallets,
  connected,
  own,
}: {
  assets: Holding[];
  /** Every stake in the wallets. */
  stakes: Stake[];
  chains: ChainStaking[];
  priceOf: PriceOf;
  /** Every wallet on the page, with its own part of the assets. The connected one is first. */
  wallets: { account: Address; assets: Holding[] }[];
  connected: Address | undefined;
  /** The connected wallet's part of the portfolio. */
  own: ChainSnapshot[];
}) {
  const t = useTranslate();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const [chosen, setChosen] = useState<Holding>();
  const row = useRef<HTMLButtonElement>(null);
  const shown =
    chosen && (assets.find((one) => same(one, chosen)) ?? emptied(chosen));
  const parts = wallets.flatMap(({ account, assets }) => {
    const held = shown && assets.find((one) => same(one, shown));
    return held ? [{ account, held }] : [];
  });

  return (
    <>
      {assets.length > 0 && (
        <PageSection title={t("tokens")}>
          <ul className="assets">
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
        </PageSection>
      )}
      <FloatingDrawer
        open={open}
        onOpenChange={setOpen}
        returnFocus={() => {
          const next = row.current?.isConnected
            ? row.current
            : (document.querySelector<HTMLElement>(".assets button") ??
              document.querySelector<HTMLElement>(".portfolio-open") ??
              document.querySelector<HTMLElement>(".portfolio-action") ??
              document.querySelector<HTMLElement>(".connect-button"));
          next?.focus({ preventScroll: true });
        }}
      >
        {shown?.staked && (
          <StakedScreens
            asset={shown}
            parts={parts}
            stakes={stakes.filter(({ asset }) => asset === shown.symbol)}
            chains={chains}
            priceOf={priceOf}
            connected={connected}
            own={own}
            onClose={close}
          />
        )}
        {shown && !shown.staked && (
          <AssetScreens
            asset={shown}
            parts={parts}
            priceOf={priceOf}
            accounts={wallets.map(({ account }) => account)}
            connected={connected}
            own={own}
            onClose={close}
          />
        )}
      </FloatingDrawer>
    </>
  );
}

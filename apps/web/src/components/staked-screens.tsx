import { useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { portfolioChains } from "../lib/snapshot";
import { renewal } from "../lib/stake-actions";
import {
  canMint,
  type OwnStake,
  useCommunisMints,
  useOwnRewards,
  useOwnStakes,
} from "../lib/stake-query";
import { lockOf, type Stake } from "../lib/stakes";
import type { ChainSnapshot, Holding, PriceOf } from "../lib/valuation";
import { type AssetAction, AssetActions, AssetOverview } from "./asset-panel";
import { DrawerScreens, useScreens } from "./floating-drawer";
import {
  ClaimBonusPanel,
  ClaimRewardsPanel,
  ExtendPanel,
  MintCommunisPanel,
  MintHedronPanel,
} from "./mint-panels";
import { EndListPanel, EndPanel } from "./stake-panels";
import { StakesList } from "./stakes";

type View =
  | "asset"
  | "endList"
  | "end"
  | "hedron"
  | "communis"
  | "bonus"
  | "rewards"
  | "extend";

const TITLES: Record<Exclude<View, "asset">, MessageKey> = {
  endList: "endStake",
  end: "endStake",
  hedron: "mintHedron",
  communis: "mintCommunis",
  bonus: "claimBonus",
  rewards: "claimRewards",
  extend: "extend",
};

/** A lock with nothing but rewards left has no tokens to take out. */
const canEnd = ({ stake }: OwnStake) =>
  stake.kind !== "locked" || !!stake.staked;

/** Stakes of one token as an asset of their own, with what can be done with them. */
export function StakedScreens({
  asset,
  stakes,
  priceOf,
  connected,
  own,
}: {
  asset: Holding;
  /** Every wallet's. */
  stakes: Stake[];
  priceOf: PriceOf;
  connected: Address | undefined;
  /** The connected wallet's part of the portfolio. */
  own: ChainSnapshot[];
}) {
  const t = useTranslate();
  const screens = useScreens<View>("asset");
  const { push, back } = screens;
  const { symbol } = asset;
  const ownStakes = useOwnStakes(connected, symbol);
  const rewards = useOwnRewards(connected, symbol);
  const communis = useCommunisMints(
    connected,
    symbol === "HEX" ? ownStakes : [],
  );
  const [chosen, setChosen] = useState<OwnStake>();

  const ending = ownStakes.filter(canEnd);
  const [only] = ending;
  const when = (possible: boolean, view: View) =>
    possible ? () => push(view) : undefined;
  const end: AssetAction = {
    label: "endStake",
    onClick:
      only &&
      (() => {
        setChosen(only);
        push(ending.length > 1 ? "endList" : "end");
      }),
  };
  const actions = (): AssetAction[] => {
    if (symbol === "HEX")
      return [
        end,
        {
          label: "mintHedron",
          onClick: when(ownStakes.some(canMint), "hedron"),
        },
      ];
    if (symbol === "COM")
      return [
        end,
        {
          label: "claimBonus",
          onClick: when(
            ownStakes.some(({ stake }) => stake.earned.length > 0),
            "bonus",
          ),
        },
      ];
    if (lockOf(symbol))
      return [
        end,
        { label: "claim", onClick: when(rewards.length > 0, "rewards") },
        {
          label: "extend",
          onClick: when(
            ownStakes.some(({ stake, chain }) => renewal(stake, chain)),
            "extend",
          ),
        },
      ];
    return [end];
  };
  const loaded = own.length === portfolioChains.length;
  const whyNot = !connected
    ? "stakesConnect"
    : loaded && ownStakes.length === 0
      ? "stakesNone"
      : undefined;

  return (
    <DrawerScreens
      screens={screens}
      titleOf={(screen) =>
        screen === "asset" ? t("stakedAsset", { symbol }) : t(TITLES[screen])
      }
    >
      {(screen) => {
        if (screen === "asset")
          return (
            <>
              <AssetOverview asset={asset} />
              <AssetActions actions={actions()} whyNot={whyNot} />
              {!!communis.data?.size && (
                <button
                  type="button"
                  className="wallet-action"
                  onClick={() => push("communis")}
                >
                  {t("mintCommunis")}
                </button>
              )}
              <StakesList stakes={stakes} priceOf={priceOf} />
            </>
          );
        if (!connected)
          return <p className="drawer-note">{t("stakesConnect")}</p>;
        const panel = { account: connected, stakes: ownStakes, own };
        switch (screen) {
          case "endList":
            return (
              <EndListPanel
                stakes={ending}
                priceOf={priceOf}
                onChoose={(stake) => {
                  setChosen(stake);
                  push("end");
                }}
              />
            );
          case "end":
            return (
              chosen && (
                <EndPanel
                  key={chosen.stake.key}
                  account={connected}
                  // Its place in the list can change while this is open. It is gone once it has ended.
                  chosen={
                    ownStakes.find(
                      ({ stake }) => stake.key === chosen.stake.key,
                    ) ?? chosen
                  }
                  own={own}
                  priceOf={priceOf}
                  onDone={back}
                />
              )
            );
          case "hedron":
            return <MintHedronPanel {...panel} />;
          case "communis":
            return <MintCommunisPanel {...panel} />;
          case "bonus":
            return <ClaimBonusPanel {...panel} />;
          case "rewards":
            return <ClaimRewardsPanel {...panel} rewards={rewards} />;
          case "extend":
            return <ExtendPanel {...panel} />;
        }
      }}
    </DrawerScreens>
  );
}

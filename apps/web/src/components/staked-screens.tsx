import { useEffect, useState } from "react";
import type { Address as AddressType } from "viem";
import { useConfig } from "wagmi";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { useFormat } from "../lib/format";
import {
  type HsiAction,
  hsiActions,
  isFree,
  isHexStake,
  renewal,
} from "../lib/stake-actions";
import {
  canMint,
  type OwnStake,
  useCommunisMints,
  useMintable,
  useOwnRewards,
} from "../lib/stake-query";
import type { ChainStaking, Stake } from "../lib/stakes";
import type {
  ChainSnapshot,
  Holding,
  PriceOf,
  WalletPart,
} from "../lib/valuation";
import { canSend } from "../lib/wallet";
import { findWalletConnect, startWalletConnect } from "../lib/walletconnect";
import { Address } from "./address";
import { AssetOverview } from "./asset-panel";
import { ConnectPanel } from "./connect-panel";
import { DrawerScreens, useScreens } from "./floating-drawer";
import { HsiPanel } from "./hsi-panel";
import {
  ClaimBonusPanel,
  ClaimRewardsPanel,
  ExtendPanel,
  MintCommunisPanel,
  MintHedronPanel,
} from "./mint-panels";
import { StakeDetail } from "./stake-detail";
import { EndPanel } from "./stake-panels";
import { StakesList } from "./stakes";
import { useWalletName } from "./wallet-tag";
import { WalletConnectPanel } from "./walletconnect-panel";

type Action =
  HsiAction | "end" | "hedron" | "communis" | "bonus" | "rewards" | "extend";
type View = "asset" | "stake" | Action | "connect" | "walletconnect";

const TITLES: Record<Exclude<View, "asset" | "stake">, MessageKey> = {
  connect: "connect",
  walletconnect: "walletConnect",
  tokenize: "tokenize",
  unwrap: "unwrap",
  sell: "sell",
  borrow: "borrow",
  pay: "pay",
  repay: "repay",
  end: "endStake",
  hedron: "mintHedron",
  communis: "mintCommunis",
  bonus: "claimBonus",
  rewards: "claimRewards",
  extend: "extend",
};

/**
 * What to do with a stake that is over, in this order. Ending it gives up all it could still mint, and Communis
 * only pays its end bonus for some weeks.
 */
const LAST_STEPS: Action[] = ["communis", "hedron", "end"];

/** A lock with nothing but rewards left has no tokens to take out. */
const canEnd = ({ stake }: OwnStake) =>
  stake.kind !== "locked" || !!stake.staked;

/** Says which wallet an action takes, when that one isn't connected. */
function PreviewNote({ owner }: { owner: AddressType }) {
  const t = useTranslate();
  const name = useWalletName(owner);
  // The wallet goes wherever the language puts it.
  const [before, after] = t("previewOnly", { wallet: "\0" }).split("\0");
  return (
    <p className="pairing-hint preview-note">
      {before}
      <Address address={owner} name={name} />
      {after}
    </p>
  );
}

/** What can be done with a stake. Once it is over, what is left to do is numbered, and the next step stands out. */
function StakeActions({
  actions,
  isOver,
  onChoose,
}: {
  actions: Action[];
  isOver: boolean;
  onChoose: (action: Action) => void;
}) {
  const t = useTranslate();
  const fmt = useFormat();
  const steps =
    isOver && actions.includes("end")
      ? actions.filter((action) => LAST_STEPS.includes(action))
      : [];
  return (
    <div className="stake-actions">
      {actions.map((action) => {
        const step = steps.indexOf(action);
        return (
          <button
            key={action}
            type="button"
            className={
              step === 0
                ? "wallet-action wallet-action-primary"
                : "wallet-action"
            }
            onClick={() => onChoose(action)}
          >
            {step >= 0 && steps.length > 1 && (
              <span className="stake-step">{fmt.integer(step + 1)}</span>
            )}
            {t(TITLES[action])}
          </button>
        );
      })}
    </div>
  );
}

/** Stakes of one token as an asset of their own. Choosing one shows all about it, and what can be done with it. */
export function StakedScreens({
  asset,
  parts,
  stakes,
  chains,
  priceOf,
  connected,
  own,
}: {
  asset: Holding;
  parts: WalletPart[];
  /** Every wallet's. */
  stakes: Stake[];
  chains: ChainStaking[];
  priceOf: PriceOf;
  connected: AddressType | undefined;
  /** The connected wallet's part of the portfolio. */
  own: ChainSnapshot[];
}) {
  const t = useTranslate();
  const config = useConfig();
  const sends = canSend(config);
  const screens = useScreens<View>("asset");
  const { path, push, back, backTo } = screens;
  const { symbol } = asset;
  const [opened, choose] = useState<Stake>();
  // What it is can change while this is open. Once it is gone, what it was when it was opened stays.
  const current = stakes.find(({ key }) => key === opened?.key);
  const stake = current ?? opened;
  const chain = chains.find(({ chainId }) => chainId === stake?.chainId);
  const chosen = stake && chain && { stake, chain };
  const owner = stake?.owner;
  const mine = !!connected && owner === connected;

  const checked = chosen && current ? [chosen] : [];
  const mintable = useMintable(owner, checked);
  const communis = useCommunisMints(owner, checked);
  const rewards = useOwnRewards(owner, symbol).filter(
    ({ chainId, stakeId }) =>
      stake?.kind === "locked" &&
      stake.chainId === chainId &&
      stake.raw.id === stakeId,
  );
  /** Everything that can be done with it now. */
  const actionsOf = (one: OwnStake): Action[] => {
    const { stake, chain } = one;
    // What comes first is only known once both have been read.
    if (isHexStake(stake) && (mintable.isPending || communis.isPending))
      return [];
    return [
      ...(communis.data?.has(stake.key) ? ["communis" as const] : []),
      ...(canMint(one) && (mintable.data?.has(stake.key) ?? true)
        ? ["hedron" as const]
        : []),
      ...(canEnd(one) && (stake.kind !== "hsi" || isFree(stake))
        ? ["end" as const]
        : []),
      ...hsiActions(stake),
      ...(stake.kind === "communis" && stake.earned.length > 0
        ? ["bonus" as const]
        : []),
      ...(rewards.length > 0 ? ["rewards" as const] : []),
      ...(renewal(stake, chain) ? ["extend" as const] : []),
    ];
  };
  /** Back to the stake if there is one still, or else to the list. */
  const done = () => (current ? back() : backTo("asset"));

  const walletConnect = findWalletConnect(config);
  const before = path[path.indexOf("connect") - 1];
  // Once a wallet is connected, this goes on from where it was needed.
  useEffect(() => {
    if (connected && before) backTo(before);
  }, [connected, before, backTo]);

  const panelOf = (action: Action, { stake, chain }: OwnStake) => {
    const { owner: account } = stake;
    const chosen = { stake, chain };
    const panel = { account, stakes: [chosen], own: mine ? own : [] };
    switch (action) {
      case "tokenize":
      case "unwrap":
      case "sell":
      case "borrow":
      case "pay":
      case "repay":
        return (
          stake.kind === "hsi" && (
            <HsiPanel
              account={account}
              chosen={{ stake, chain }}
              how={action}
              own={panel.own}
              priceOf={priceOf}
              onDone={done}
            />
          )
        );
      case "end":
        return (
          <EndPanel
            key={stake.key}
            account={account}
            chosen={chosen}
            own={panel.own}
            priceOf={priceOf}
            onDone={done}
          />
        );
      case "hedron":
        return <MintHedronPanel {...panel} onDone={done} />;
      case "communis":
        return <MintCommunisPanel {...panel} onDone={done} />;
      case "bonus":
        return <ClaimBonusPanel {...panel} onDone={done} />;
      case "rewards":
        return <ClaimRewardsPanel {...panel} rewards={rewards} />;
      case "extend":
        return <ExtendPanel {...panel} onDone={done} />;
    }
  };

  return (
    <DrawerScreens
      screens={screens}
      titleOf={(screen) =>
        screen === "asset"
          ? t("stakedAsset", { symbol })
          : screen === "stake"
            ? t("oneStake", { symbol })
            : t(TITLES[screen])
      }
    >
      {(screen) => {
        switch (screen) {
          case "asset":
            return (
              <>
                <AssetOverview asset={asset} parts={parts} />
                <StakesList
                  parts={parts}
                  stakes={stakes}
                  priceOf={priceOf}
                  onChoose={(one) => {
                    choose(one);
                    push("stake");
                  }}
                />
              </>
            );
          case "stake":
            return (
              chosen && (
                <StakeDetail {...chosen} priceOf={priceOf}>
                  {current && (
                    <StakeActions
                      actions={actionsOf(chosen)}
                      isOver={isHexStake(current) && current.status === "ended"}
                      onChoose={push}
                    />
                  )}
                </StakeDetail>
              )
            );
          case "connect":
            return (
              <ConnectPanel onWalletConnect={() => push("walletconnect")} />
            );
          case "walletconnect":
            return (
              walletConnect && <WalletConnectPanel connector={walletConnect} />
            );
          default:
            return (
              chosen && (
                <>
                  <fieldset
                    className="send-fields stake-preview"
                    disabled={!sends || !mine}
                  >
                    {panelOf(screen, chosen)}
                  </fieldset>
                  {sends ? (
                    !mine && <PreviewNote owner={chosen.stake.owner} />
                  ) : (
                    <p className="pairing-hint preview-note">{t("readOnly")}</p>
                  )}
                  {sends && !connected && (
                    <button
                      type="button"
                      className="wallet-action"
                      onClick={() => {
                        startWalletConnect(config);
                        push("connect");
                      }}
                    >
                      {t("connect")}
                    </button>
                  )}
                </>
              )
            );
        }
      }}
    </DrawerScreens>
  );
}

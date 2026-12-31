import NumberFlow, { type Format } from "@number-flow/react";
import { type Address as AddressType, formatUnits } from "viem";
import {
  useBalance,
  useChains,
  useConnection,
  useDisconnect,
  useEnsName,
  useSwitchChain,
} from "wagmi";
import { mainnet } from "wagmi/chains";
import { useTranslate } from "../i18n";
import { useNativePrice } from "../lib/portfolio-query";
import { denomination } from "../lib/settings";
import { useCopy } from "../lib/use-copy";
import { ShortAddress } from "./address";
import { AddressAvatar } from "./address-avatar";
import { SegmentedControl } from "./segmented-control";

const UNITS_FORMAT: Format = {
  notation: "compact",
  maximumFractionDigits: 3,
};
const DOLLARS_FORMAT: Format = { style: "currency", currency: "USD" };

export function AccountPanel({
  address,
  onDisconnect,
}: {
  address: AddressType;
  onDisconnect: () => void;
}) {
  const t = useTranslate();
  const [copied, copy] = useCopy();
  const chains = useChains();
  const { chainId } = useConnection();
  const { data: ensName } = useEnsName({ chainId: mainnet.id, address });
  const chain = chains.find(({ id }) => id === chainId);
  const { data: balance, isPlaceholderData } = useBalance({
    address,
    chainId: chain?.id,
    query: {
      enabled: !!chain,
      // Keep this account's last balance while another network's loads, so the digits can roll.
      placeholderData: (last, query) =>
        query?.queryKey[1].address === address ? last : undefined,
    },
  });
  const {
    mutate: switchChain,
    isPending: switching,
    error: switchError,
  } = useSwitchChain();
  // Found by symbol, because right after switching the balance is still the last network's.
  const { price, isPending: pricing } = useNativePrice(
    address,
    balance?.symbol,
  );
  const inDollars = denomination.use() === "usd";
  const amount =
    balance && Number(formatUnits(balance.value, balance.decimals));
  const { mutate: disconnect } = useDisconnect();

  return (
    <>
      <div className="account">
        <span className="account-avatar">
          <AddressAvatar address={address} />
        </span>
        {ensName && <strong>{ensName}</strong>}
        <button
          type="button"
          className="account-copy"
          title={address}
          onClick={() => copy(address)}
        >
          <ShortAddress address={address} />
          <span aria-live="polite">{copied ? t("copied") : t("copy")}</span>
        </button>
        <span className="account-balance" aria-busy={isPlaceholderData}>
          {!chain ? (
            t("chooseNetwork")
          ) : amount === undefined || (inDollars && pricing) ? (
            "…"
          ) : inDollars && price !== undefined ? (
            <NumberFlow
              value={amount * price}
              locales="en-US"
              format={DOLLARS_FORMAT}
            />
          ) : (
            <NumberFlow
              value={amount}
              locales="en-US"
              format={UNITS_FORMAT}
              suffix={` ${balance?.symbol}`}
            />
          )}
        </span>
      </div>
      <SegmentedControl
        label={t("network")}
        options={chains.map(({ id, name }) => ({ value: id, label: name }))}
        value={chainId}
        disabled={switching}
        onChange={(id) => switchChain({ chainId: id })}
      />
      {switchError && (
        <p className="wallet-error" role="alert">
          {t("networkFailed")}
        </p>
      )}
      <button
        type="button"
        className="wallet-action wallet-disconnect"
        onClick={() => {
          disconnect();
          onDisconnect();
        }}
      >
        {t("disconnect")}
      </button>
    </>
  );
}

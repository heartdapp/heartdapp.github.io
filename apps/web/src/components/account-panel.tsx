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
import { useCopy } from "../lib/use-copy";
import { shortAddress } from "./address";
import { AddressAvatar } from "./address-avatar";

const BALANCE_FORMAT: Format = {
  notation: "compact",
  maximumFractionDigits: 3,
};

export function AccountPanel({
  address,
  onDisconnect,
}: {
  address: AddressType;
  onDisconnect: () => void;
}) {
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
          {shortAddress(address)}
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
        <span className="account-balance" aria-busy={isPlaceholderData}>
          {balance && chain ? (
            <NumberFlow
              value={Number(formatUnits(balance.value, balance.decimals))}
              format={BALANCE_FORMAT}
              suffix={` ${balance.symbol}`}
            />
          ) : chain ? (
            "…"
          ) : (
            "Choose a supported network"
          )}
        </span>
      </div>
      <fieldset className="networks" disabled={switching}>
        <legend>Network</legend>
        {chains.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === chainId}
            onClick={() => switchChain({ chainId: id })}
          >
            {name}
          </button>
        ))}
      </fieldset>
      {switchError && (
        <p className="wallet-error" role="alert">
          The network didn't change. Try switching it in your wallet.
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
        Disconnect
      </button>
    </>
  );
}

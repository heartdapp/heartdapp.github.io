import { useState } from "react";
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
import { shortAddress } from "./address";
import { AddressAvatar } from "./address-avatar";

const amount = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 3,
});

export function AccountPanel({
  address,
  onDisconnect,
}: {
  address: AddressType;
  onDisconnect: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const chains = useChains();
  const { chainId } = useConnection();
  const { data: ensName } = useEnsName({ chainId: mainnet.id, address });
  const chain = chains.find(({ id }) => id === chainId);
  const { data: balance } = useBalance({
    address,
    chainId: chain?.id,
    query: { enabled: !!chain },
  });
  const {
    mutate: switchChain,
    isPending: switching,
    error: switchError,
  } = useSwitchChain();
  const { mutate: disconnect } = useDisconnect();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // The browser refused. The full address is in the button's tooltip.
    }
  };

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
          onClick={copy}
        >
          {shortAddress(address)}
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
        <span className="account-balance">
          {balance
            ? `${amount.format(Number(formatUnits(balance.value, balance.decimals)))} ${balance.symbol}`
            : chain
              ? "…"
              : "Choose a supported network"}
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
        className="wallet-disconnect"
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

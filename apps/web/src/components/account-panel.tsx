import NumberFlow from "@heartdapp/number-flow";
import { type Address as AddressType, formatUnits } from "viem";
import {
  useBalance,
  useChains,
  useConfig,
  useConnection,
  useDisconnect,
  useEnsName,
  useSwitchChain,
} from "wagmi";
import { mainnet } from "wagmi/chains";
import { useTranslate } from "../i18n";
import { clearSentForAccount } from "../lib/bridge-query";
import { isDeclined } from "../lib/declined";
import { COMPACT_FORMAT, DOLLARS_FORMAT, numberLocale } from "../lib/format";
import { clearWalletHistory } from "../lib/history-cache";
import { useNativePrice } from "../lib/portfolio-query";
import { denomination, language, mode } from "../lib/settings";
import { useCopy } from "../lib/use-copy";
import { ShortAddress } from "./address";
import { AddressAvatar } from "./address-avatar";
import { Spinner } from "./icons";
import { SegmentedControl } from "./segmented-control";

/** Mounted only outside Demo mode so live balance and snapshot RPCs never fire in Demo. */
function LiveAccountBalance({
  address,
  chain,
}: {
  address: AddressType;
  chain: { id: number; name: string } | undefined;
}) {
  const t = useTranslate();
  const locale = numberLocale(language.use());
  const {
    data: balance,
    isPlaceholderData,
    isError,
    refetch,
  } = useBalance({
    address,
    chainId: chain?.id,
    query: {
      enabled: !!chain,
      // Keep this account's last balance while another network's loads, so the digits can roll.
      placeholderData: (last, query) =>
        query?.queryKey[1].address === address ? last : undefined,
    },
  });
  // Found by symbol, because right after switching the balance is still the last network's.
  const { price, isPending: pricing } = useNativePrice(
    address,
    balance?.symbol,
  );
  const inDollars = denomination.use() === "usd";
  const amount =
    balance && Number(formatUnits(balance.value, balance.decimals));
  const balanceFailed = !!chain && isError && amount === undefined;

  return (
    <>
      <span className="account-balance" aria-busy={isPlaceholderData}>
        {!chain ? (
          t("chooseNetwork")
        ) : balanceFailed ? (
          "—"
        ) : amount === undefined || (inDollars && pricing) ? (
          "…"
        ) : inDollars && price !== undefined ? (
          <NumberFlow
            value={amount * price}
            locales={locale}
            format={DOLLARS_FORMAT}
          />
        ) : (
          <NumberFlow
            value={amount}
            locales={locale}
            format={COMPACT_FORMAT}
            suffix={` ${balance?.symbol}`}
          />
        )}
      </span>
      {balanceFailed && (
        <>
          <p className="wallet-error" role="alert">
            {t("loadFailed", { networks: chain.name })}
          </p>
          <button
            type="button"
            className="wallet-action"
            onClick={() => void refetch()}
          >
            {t("tryAgain")}
          </button>
        </>
      )}
    </>
  );
}

export function AccountPanel({
  address,
  onDisconnect,
}: {
  address: AddressType;
  onDisconnect: () => void;
}) {
  const t = useTranslate();
  const config = useConfig();
  const demo = mode.use() === "demo";
  const [copied, copy] = useCopy();
  const chains = useChains();
  const { chainId } = useConnection();
  const { data: ensName } = useEnsName({
    chainId: mainnet.id,
    address,
    query: { enabled: !demo },
  });
  const chain = chains.find(({ id }) => id === chainId);
  const {
    mutate: switchChain,
    isPending: switching,
    error: switchError,
    reset: resetSwitch,
  } = useSwitchChain();
  const {
    mutateAsync: disconnectAsync,
    isPending: disconnecting,
    error: disconnectError,
    reset: resetDisconnect,
  } = useDisconnect();
  const busy = switching || disconnecting;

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
        {!demo && <LiveAccountBalance address={address} chain={chain} />}
      </div>
      <SegmentedControl
        label={t("network")}
        options={chains.map(({ id, name }) => ({ value: id, label: name }))}
        value={chainId}
        disabled={demo || busy}
        onChange={(id) => {
          resetDisconnect();
          switchChain({ chainId: id });
        }}
      />
      {switchError && (
        <p className="wallet-error" role="alert">
          {t(isDeclined(switchError) ? "declined" : "networkFailed")}
        </p>
      )}
      {disconnectError && (
        <p className="wallet-error" role="alert">
          {t(isDeclined(disconnectError) ? "declined" : "tryAgain")}
        </p>
      )}
      <button
        type="button"
        className="wallet-action wallet-disconnect"
        disabled={busy}
        aria-busy={disconnecting || undefined}
        onClick={() => {
          if (busy) return;
          resetSwitch();
          void disconnectAsync()
            .then(() => {
              if (!demo) {
                clearWalletHistory(address, config);
                clearSentForAccount(address);
              }
              onDisconnect();
            })
            .catch(() => {
              // Surfaced via disconnectError above; keep the drawer open.
            });
        }}
      >
        {disconnecting && <Spinner />}
        {t("disconnect")}
      </button>
    </>
  );
}

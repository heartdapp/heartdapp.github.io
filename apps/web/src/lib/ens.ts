import { useEffect, useState } from "react";
import { normalize } from "viem/ens";
import { useEnsAddress } from "wagmi";
import { mainnet } from "wagmi/chains";
import type { MessageKey } from "../i18n/en";

const TYPING_PAUSE_MS = 300;

/** The name in its standard form, or nothing if the text cannot be an ENS name. */
export function parseEnsName(text: string): string | undefined {
  if (!/^[^.].*\.[^.]{2,}$/.test(text)) return undefined;
  try {
    return normalize(text);
  } catch {
    return undefined; // It has characters that names cannot have.
  }
}

/** Looks up a name's address on Ethereum once typing pauses. */
export function useEnsLookup(name: string | undefined) {
  const [settled, setSettled] = useState(name);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(name), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [name]);

  const waiting = name !== settled;
  const { data, isError, isPending, isFetching } = useEnsAddress({
    chainId: mainnet.id,
    name: settled,
    query: { enabled: !!settled, retry: 1 },
  });
  if (!name) return { pending: false };
  if (waiting || isPending || isFetching) return { pending: true };
  const problem: MessageKey | undefined = isError
    ? "ensFailed"
    : data
      ? undefined
      : "ensNotFound";
  return {
    pending: false,
    address: isError ? undefined : (data ?? undefined),
    problem,
  };
}

import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Address, Hash } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mainnet } from "wagmi/chains";
import type {
  BridgeRoute,
  BridgeStatus,
  BridgeTransfer,
} from "../src/lib/bridge";
import type { FollowedTransfer } from "../src/lib/bridge-query";
import { DEMO_ACCOUNT } from "../src/lib/demo";
import { pulsechain } from "../src/lib/gas";
import { slippage } from "../src/lib/settings";
import { portfolioChains } from "../src/lib/snapshot";
import type { SwapQuote } from "../src/lib/swap";
import type { TokenBalance } from "../src/lib/transfer";
import { type ChainSnapshot, tokensOn } from "../src/lib/valuation";
import { createMockConfig } from "../src/mock/config";

const wagmiMocks = vi.hoisted(() => ({
  config: undefined as unknown,
  fees: undefined as { maxFeePerGas?: bigint } | undefined,
}));

const bridgeQueryMocks = vi.hoisted(() => ({
  terms: {
    data: undefined as { min: bigint; max: bigint; fee: bigint } | undefined,
    isError: false,
    refetch: vi.fn(),
  },
  stranded: {
    data: false as boolean | undefined,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  },
  strandedArgs: [] as Array<[unknown, unknown]>,
  status: {
    data: undefined as BridgeStatus | undefined,
    isError: false,
    refetch: vi.fn(),
  },
  transfers: {
    transfers: [] as FollowedTransfer[],
    failed: false,
    retry: vi.fn(),
  },
  rememberSent: vi.fn(),
}));

const swapQueryMocks = vi.hoisted(() => ({
  quoted: {
    data: undefined as SwapQuote | null | undefined,
    isError: false,
    isFetching: false,
    isPlaceholderData: false,
    refetch: vi.fn(),
  },
}));

const transactionMocks = vi.hoisted(() => ({
  state: {
    mutate: vi.fn(),
    isPending: false,
    isSuccess: false,
    error: null as Error | null,
    sent: undefined as { request: unknown; hash: Hash } | undefined,
    reset: vi.fn(),
  },
  sendFn: undefined as
    | ((
        config: unknown,
        request: unknown,
        signal: AbortSignal,
      ) => Promise<Hash>)
    | undefined,
  onSentFn: undefined as
    | ((request: unknown, hash: Hash, replaced?: Hash) => void)
    | undefined,
}));

const amountMocks = vi.hoisted(() => ({
  resetKeys: [] as Array<string | undefined>,
  value: 0n,
  text: "0",
  inDollars: false,
  setExact: vi.fn(),
  clear: vi.fn(),
  onText: vi.fn(),
  onKey: vi.fn(),
  onFlip: vi.fn(),
}));

const addressFieldMocks = vi.hoisted(() => ({
  address: undefined as Address | undefined,
  ensName: undefined as string | undefined,
  lookup: {
    pending: false,
    address: undefined as Address | undefined,
    problem: undefined as "ensFailed" | "ensNotFound" | undefined,
  },
}));

const savedWalletsMock = vi.hoisted(() => ({
  wallets: [] as Array<{ address: Address; name: string }>,
}));

const sendActionMock = vi.hoisted(() => vi.fn());
const sendTokenMock = vi.hoisted(() => vi.fn());
const sendBridgeMock = vi.hoisted(() => vi.fn());
const sendSwapMock = vi.hoisted(() => vi.fn());
const claimBridgeMock = vi.hoisted(() => vi.fn());

vi.mock("wagmi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("wagmi")>();
  return {
    ...actual,
    useConfig: () => wagmiMocks.config,
    useEstimateFeesPerGas: () => ({ data: wagmiMocks.fees }),
    useEnsAddress: () => ({
      data: undefined,
      isError: false,
      isPending: false,
      isFetching: false,
    }),
  };
});

vi.mock("../src/lib/bridge-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/lib/bridge-query")>();
  return {
    ...actual,
    rememberSent: (...args: unknown[]) =>
      bridgeQueryMocks.rememberSent(...args),
    useBridgeTerms: () => bridgeQueryMocks.terms,
    useStranded: (from: unknown, to: unknown) => {
      bridgeQueryMocks.strandedArgs.push([from, to]);
      return bridgeQueryMocks.stranded;
    },
    useBridgeStatus: () => bridgeQueryMocks.status,
    useBridgeTransfers: () => bridgeQueryMocks.transfers,
  };
});

vi.mock("../src/lib/swap-query", () => ({
  useSwapQuote: () => swapQueryMocks.quoted,
}));

const twapQueryMocks = vi.hoisted(() => ({
  orders: [] as TwapOrder[],
}));

vi.mock("../src/lib/twap-query", () => ({
  useTwapOrders: () => ({ data: twapQueryMocks.orders }),
}));

vi.mock("../src/lib/use-transaction", () => ({
  useTransaction: (
    send: (
      config: unknown,
      request: unknown,
      signal: AbortSignal,
    ) => Promise<Hash>,
    onSent?: (request: unknown, hash: Hash, replaced?: Hash) => void,
  ) => {
    transactionMocks.sendFn = send;
    transactionMocks.onSentFn = onSent;
    return transactionMocks.state;
  },
}));

vi.mock("../src/lib/use-amount", () => ({
  useAmount: (_isLocked: boolean, _onChange: () => void, resetKey?: string) => {
    amountMocks.resetKeys.push(resetKey);
    return {
      field: { current: null },
      clear: amountMocks.clear,
      setExact: amountMocks.setExact,
      of: ({ price }: { decimals: number; price: number | undefined }) => ({
        inDollars: amountMocks.inDollars && price !== undefined,
        value: amountMocks.value,
        text: amountMocks.text,
        onText: amountMocks.onText,
        onKey: amountMocks.onKey,
        onFlip: amountMocks.onFlip,
      }),
    };
  },
}));

vi.mock("../src/components/address-field", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/components/address-field")>();
  return {
    ...actual,
    useAddressText: (text: string) => {
      const resolved = actual.useAddressText(text);
      if (addressFieldMocks.lookup.problem || addressFieldMocks.address) {
        return {
          address: addressFieldMocks.address,
          ensName: addressFieldMocks.ensName,
          lookup: addressFieldMocks.lookup,
        };
      }
      return resolved;
    },
  };
});

vi.mock("../src/lib/saved-wallets", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/lib/saved-wallets")>();
  return {
    ...actual,
    useSavedWallets: () => savedWalletsMock.wallets,
  };
});

vi.mock("../src/lib/stake-actions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/lib/stake-actions")>();
  return {
    ...actual,
    sendAction: (...args: unknown[]) => sendActionMock(...args),
  };
});

vi.mock("../src/lib/transfer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/transfer")>();
  return {
    ...actual,
    sendToken: (...args: unknown[]) => sendTokenMock(...args),
  };
});

vi.mock("../src/lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/bridge")>();
  return {
    ...actual,
    sendBridge: (...args: unknown[]) => sendBridgeMock(...args),
    claimBridge: (...args: unknown[]) => claimBridgeMock(...args),
  };
});

vi.mock("../src/lib/swap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/swap")>();
  return {
    ...actual,
    sendSwap: (...args: unknown[]) => sendSwapMock(...args),
  };
});

vi.mock("../src/components/floating-drawer", () => ({
  FloatingDrawer: ({ children }: { children: unknown }) => children,
  DrawerScreens: ({ children }: { children: (s: string) => unknown }) =>
    children("transfer"),
  useScreens: () => ({ path: ["transfer"], push: vi.fn(), back: vi.fn() }),
}));

import { ClaimRewardsPanel } from "../src/components/mint-panels";
import {
  bigNumberFormat,
  bigNumberValue,
  SendAmount,
  SendParty,
  snapCaretToEnd,
} from "../src/components/send-card";
import {
  applyPickedWallet,
  ChainOption,
  nextFromTarget,
  pickableWallets,
  SendFromPanel,
  SendToPanel,
  SendWalletsPanel,
} from "../src/components/send-options";
import { formatBridgeLimit, SendPanel } from "../src/components/send-panel";
import {
  commitSlippage,
  resolveTypedSlippage,
  SlippagePanel,
} from "../src/components/slippage-panel";
import {
  canRepeatSwapAmount,
  resolveRepeatSwapTarget,
  SwapPanel,
} from "../src/components/swap-panel";
import { TransactionStatus } from "../src/components/transaction-status";
import {
  progressShare,
  reconcileTransfer,
  TransferPanel,
  Transfers,
} from "../src/components/transfers";
import { TwapOrderPanel, TwapOrders } from "../src/components/twap-orders";
import { WrapPanel } from "../src/components/wrap-panel";
import type { TwapOrder } from "../src/lib/twap";
import { removeKeeperKey, saveKeeperKey } from "../src/lib/twap-keeper";
import { createKeeperKey } from "../src/lib/wallet";
import { DEMO_TWAP_ADDRESS } from "../src/mock/twap-bytecode";

const ACCOUNT = "0x1111111111111111111111111111111111111111" as Address;
const RECIPIENT = "0x2222222222222222222222222222222222222222" as Address;
const HASH_A = `0x${"aa".repeat(32)}` as Hash;
const HASH_B = `0x${"bb".repeat(32)}` as Hash;
const CLAIM_HASH = `0x${"cc".repeat(32)}` as Hash;

const nothing = async () => null;
const mockConfig = createMockConfig(DEMO_ACCOUNT, { 1: nothing, 369: nothing });
const liveConfig = {
  chains: [mainnet, pulsechain],
  connectors: [],
};

const ETH_BALANCE: TokenBalance = {
  chainId: 1,
  symbol: "ETH",
  decimals: 18,
  balance: 10n ** 18n,
};
const PLS_PLSX_BALANCE: TokenBalance = {
  chainId: 369,
  symbol: "PLSX",
  token: "0x95b303987a60c71504d99aa1bf13b96077868606",
  decimals: 18,
  balance: 10_000n * 10n ** 18n,
};
const ETH_HEX_BALANCE: TokenBalance = {
  chainId: 1,
  symbol: "HEX",
  token: "0x2b591e99afe9f32eaa6214f7b7629768c40eeb39",
  decimals: 8,
  balance: 10_000n * 10n ** 8n,
};
const PLS_HEX_BALANCE: TokenBalance = {
  chainId: 369,
  symbol: "HEX",
  token: "0x2b591e99afe9f32eaa6214f7b7629768c40eeb39",
  decimals: 8,
  balance: 10_000n * 10n ** 8n,
};
const ETH_TEAM_BALANCE: TokenBalance = {
  chainId: 1,
  symbol: "TEAM",
  token: "0xb7c9e99da8a857ce576a830a9c19312114d9de02",
  decimals: 8,
  balance: 1_000n * 10n ** 8n,
};
const PLS_TEAM_BALANCE: TokenBalance = {
  chainId: 369,
  symbol: "TEAM",
  token: "0xb7c9e99da8a857ce576a830a9c19312114d9de02",
  decimals: 8,
  balance: 1_000n * 10n ** 8n,
};

const OWN: ChainSnapshot[] = [
  {
    chainId: 1,
    native: {
      symbol: "ETH",
      wrapped: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
      balance: 10n ** 18n,
    },
    balances: new Map([
      ["0x2b591e99afe9f32eaa6214f7b7629768c40eeb39", 10_000n * 10n ** 8n],
      ["0x3819f64f282bf135d62168c1e513280daf905e06", 10_000n * 10n ** 9n],
      ["0x43026269e013f6e448e95462f784284c04793c83", 10_000n * 10n ** 9n],
    ]),
    pools: new Map(),
  },
  {
    chainId: 369,
    native: {
      symbol: "PLS",
      wrapped: "0xa1077a294dde1b09bb078844df40758a5d0f9a27",
      balance: 100_000n * 10n ** 18n,
    },
    balances: new Map([
      ["0x2b591e99afe9f32eaa6214f7b7629768c40eeb39", 10_000n * 10n ** 8n],
      ["0x95b303987a60c71504d99aa1bf13b96077868606", 10_000n * 10n ** 18n],
    ]),
    pools: new Map(),
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  wagmiMocks.config = mockConfig;
  wagmiMocks.fees = { maxFeePerGas: 10n ** 9n };
  bridgeQueryMocks.terms = {
    data: undefined,
    isError: false,
    refetch: vi.fn(),
  };
  bridgeQueryMocks.stranded = {
    data: false,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  };
  bridgeQueryMocks.strandedArgs = [];
  bridgeQueryMocks.status = {
    data: undefined,
    isError: false,
    refetch: vi.fn(),
  };
  bridgeQueryMocks.transfers = { transfers: [], failed: false, retry: vi.fn() };
  swapQueryMocks.quoted = {
    data: undefined,
    isError: false,
    isFetching: false,
    isPlaceholderData: false,
    refetch: vi.fn(),
  };
  transactionMocks.state = {
    mutate: vi.fn(),
    isPending: false,
    isSuccess: false,
    error: null,
    sent: undefined,
    reset: vi.fn(),
  };
  transactionMocks.sendFn = undefined;
  transactionMocks.onSentFn = undefined;
  amountMocks.resetKeys = [];
  amountMocks.value = 0n;
  amountMocks.text = "0";
  amountMocks.inDollars = false;
  addressFieldMocks.address = undefined;
  addressFieldMocks.ensName = undefined;
  addressFieldMocks.lookup = {
    pending: false,
    address: undefined,
    problem: undefined,
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("send-card (M05, M56, M73b, G2-6)", () => {
  it("M05: clamps minimumFractionDigits so Intl.NumberFormat never throws RangeError", () => {
    const usdFormat = bigNumberFormat("0.123456", true);
    expect(usdFormat.minimumFractionDigits).toBe(2);
    expect(usdFormat.maximumFractionDigits).toBe(2);
    expect(() =>
      new Intl.NumberFormat("en-US", usdFormat).format(0.123456),
    ).not.toThrow();

    const tokenFormat = bigNumberFormat("0.1234567899", false);
    expect(tokenFormat.minimumFractionDigits).toBe(8);
    expect(tokenFormat.maximumFractionDigits).toBe(8);
    expect(() =>
      new Intl.NumberFormat("en-US", tokenFormat).format(0.1234567899),
    ).not.toThrow();

    expect(() =>
      renderToStaticMarkup(
        createElement(SendAmount, {
          text: "0.12345",
          tokens: 1,
          usd: 0.12,
          symbol: "HEX",
          inDollars: true,
        }),
      ),
    ).not.toThrow();
  });

  it("G2-6: renders a non-interactive span when onFlip is omitted, and a flip button when provided", () => {
    const staticHtml = renderToStaticMarkup(
      createElement(SendAmount, {
        text: "100",
        tokens: 100,
        usd: 12.34,
        symbol: "HDRN",
        inDollars: false,
      }),
    );
    expect(staticHtml).toContain('<span class="send-pill">');
    expect(staticHtml).not.toContain('<button type="button" class="send-pill"');
    expect(staticHtml).not.toContain("Switch between dollars and units");

    const interactiveHtml = renderToStaticMarkup(
      createElement(SendAmount, {
        text: "100",
        tokens: 100,
        usd: 12.34,
        symbol: "HDRN",
        inDollars: false,
        onFlip: vi.fn(),
      }),
    );
    expect(interactiveHtml).toContain(
      '<button type="button" class="send-pill"',
    );
    expect(interactiveHtml).toContain("Switch between dollars and units");
  });

  it("M56: passes chainId to tokenInfo in SendParty and ChainOption for unprefixed bridged copies", () => {
    const ethPlsx = renderToStaticMarkup(
      createElement(SendParty, {
        address: ACCOUNT,
        chainId: 1,
        symbol: "PLSX",
      }),
    );
    expect(ethPlsx).toContain("PulseX from PulseChain");

    const plsUsdc = renderToStaticMarkup(
      createElement(SendParty, {
        address: ACCOUNT,
        chainId: 369,
        symbol: "USDC",
      }),
    );
    expect(plsUsdc).toContain("USD Coin from Ethereum");

    const optionHtml = renderToStaticMarkup(
      createElement(ChainOption, {
        chainId: 1,
        symbol: "INC",
        chosen: false,
        onChoose: vi.fn(),
      }),
    );
    expect(optionHtml).toContain("Incentive from PulseChain");
  });

  it("M73b: defaults inputMode to decimal when custom keypad media query is inactive", () => {
    const html = renderToStaticMarkup(
      createElement(SendAmount, {
        text: "1",
        tokens: 1,
        usd: 1,
        symbol: "USDC",
        inDollars: false,
        onText: vi.fn(),
      }),
    );
    expect(html).toContain('inputMode="decimal"');
    expect(html).not.toContain('inputMode="none"');
  });
});

describe("send-options (G2-5, M47a, M56, M61, M70)", () => {
  it("G2-5: flips destination chain on bridge From switch and disables unbridgeable tokens", () => {
    // Switching From to PulseChain HEX while bridging to 369 flips target to 1 (stays Bridge)
    expect(nextFromTarget(true, PLS_HEX_BALANCE, 369)).toEqual({
      allowed: true,
      to: 1,
    });
    // Switching From to Ethereum HEX while bridging to 369 keeps target 369
    expect(nextFromTarget(true, ETH_HEX_BALANCE, 369)).toEqual({
      allowed: true,
      to: 369,
    });
    // Unbridgeable PulseChain TEAM is rejected in Bridge mode
    expect(nextFromTarget(true, PLS_TEAM_BALANCE, 369)).toEqual({
      allowed: false,
      to: 369,
    });
    // Same-chain Send mode allows any balance with to=undefined
    expect(nextFromTarget(false, PLS_TEAM_BALANCE, undefined)).toEqual({
      allowed: true,
      to: undefined,
    });

    const html = renderToStaticMarkup(
      createElement(SendFromPanel, {
        sendable: [ETH_TEAM_BALANCE, PLS_TEAM_BALANCE],
        draft: { recipient: "", from: ETH_TEAM_BALANCE, to: 369 },
        onDraft: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(html).toContain("disabled");
    expect(html).toContain("The bridge doesn&#x27;t carry this.");
  });

  it("M61 & M56 & M70: validates explicit @chainId payment URIs, surfaces ensFailed, and uses isRenamedCopy", () => {
    // Unreachable @1 URI on PulseChain TEAM (cannot bridge out)
    const unreachableHtml = renderToStaticMarkup(
      createElement(SendToPanel, {
        from: ACCOUNT,
        sendable: [PLS_TEAM_BALANCE],
        draft: {
          recipient: `ethereum:${RECIPIENT}@1`,
          from: PLS_TEAM_BALANCE,
        },
        onDraft: vi.fn(),
        onScan: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(unreachableHtml).toContain("The bridge doesn&#x27;t carry this.");

    // M70: lookup.problem ("ensFailed") renders alert even if stale address were present
    addressFieldMocks.address = RECIPIENT;
    addressFieldMocks.lookup = {
      pending: false,
      address: RECIPIENT,
      problem: "ensFailed",
    };
    const ensErrHtml = renderToStaticMarkup(
      createElement(SendToPanel, {
        from: ACCOUNT,
        sendable: [ETH_HEX_BALANCE],
        draft: { recipient: "alice.eth", from: ETH_HEX_BALANCE },
        onDraft: vi.fn(),
        onScan: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(ensErrHtml).toContain("The name couldn&#x27;t be looked up.");
    addressFieldMocks.address = undefined;
    addressFieldMocks.lookup = {
      pending: false,
      address: undefined,
      problem: undefined,
    };

    // Unprefixed bridged copy (PulseChain PLSX -> Ethereum PLSX) must NOT say "different token from the PLSX on Ethereum"
    const plsxHtml = renderToStaticMarkup(
      createElement(SendToPanel, {
        from: ACCOUNT,
        sendable: [PLS_PLSX_BALANCE],
        draft: { recipient: RECIPIENT, from: PLS_PLSX_BALANCE, to: 1 },
        onDraft: vi.fn(),
        onScan: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(plsxHtml).not.toContain("a different token from the PLSX");

    // Renamed copy (PulseChain HEX -> Ethereum pHEX) DOES show bridgeCopy
    const hexHtml = renderToStaticMarkup(
      createElement(SendToPanel, {
        from: ACCOUNT,
        sendable: [PLS_HEX_BALANCE],
        draft: { recipient: RECIPIENT, from: PLS_HEX_BALANCE, to: 1 },
        onDraft: vi.fn(),
        onScan: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(hexHtml).toContain(
      "It arrives as pHEX, a different token from the HEX on Ethereum.",
    );
  });

  it("supports picking watched wallets from SendToPanel and renders saved names in AddressField and SendParty", () => {
    const wallets = [
      { address: ACCOUNT, name: "Main" },
      { address: RECIPIENT, name: "Savings" },
    ];
    expect(pickableWallets(wallets, ACCOUNT, false)).toEqual([
      { address: RECIPIENT, name: "Savings" },
    ]);
    expect(pickableWallets(wallets, ACCOUNT, true)).toEqual(wallets);

    // Picking a watched wallet clears any stale EIP-681 targetChain lock.
    expect(
      applyPickedWallet(
        { recipient: `ethereum:${ACCOUNT}@369`, targetChain: 369, to: 369 },
        RECIPIENT,
        { from: ACCOUNT, here: 1, canBridge: true },
      ),
    ).toEqual({
      recipient: RECIPIENT,
      targetChain: undefined,
      to: 369,
    });

    // Picking your own watched wallet on a bridgeable asset switches `to` to the other chain.
    expect(
      applyPickedWallet(
        { recipient: RECIPIENT, from: ETH_HEX_BALANCE, to: 1 },
        ACCOUNT,
        { from: ACCOUNT, here: 1, canBridge: true },
      ),
    ).toEqual({
      recipient: ACCOUNT,
      from: ETH_HEX_BALANCE,
      targetChain: undefined,
      to: 369,
    });

    try {
      // Without saved wallets, SendToPanel hides the Wallets push row and SendWalletsPanel shows the empty state.
      savedWalletsMock.wallets = [];
      const withoutWallets = renderToStaticMarkup(
        createElement(SendToPanel, {
          from: ACCOUNT,
          sendable: [ETH_HEX_BALANCE],
          draft: { recipient: "", from: ETH_HEX_BALANCE },
          onDraft: vi.fn(),
          onScan: vi.fn(),
          onWallets: vi.fn(),
          onDone: vi.fn(),
        }),
      );
      expect(withoutWallets).not.toContain(">Wallets<");
      expect(
        renderToStaticMarkup(
          createElement(SendWalletsPanel, {
            from: ACCOUNT,
            canBridge: true,
            onPick: vi.fn(),
          }),
        ),
      ).toContain("No wallets yet");

      // With saved wallets, SendToPanel renders the Wallets push row with the pickable count and shows the saved name note.
      savedWalletsMock.wallets = wallets;
      const bridgeToHtml = renderToStaticMarkup(
        createElement(SendToPanel, {
          from: ACCOUNT,
          sendable: [ETH_HEX_BALANCE],
          draft: { recipient: RECIPIENT, from: ETH_HEX_BALANCE },
          onDraft: vi.fn(),
          onScan: vi.fn(),
          onWallets: vi.fn(),
          onDone: vi.fn(),
        }),
      );
      expect(bridgeToHtml).toContain(">Wallets<");
      expect(bridgeToHtml).toContain(">2<");
      expect(bridgeToHtml).toContain(">Savings<");

      // Non-bridgeable asset excludes sender `from`, leaving count 1.
      const sameChainToHtml = renderToStaticMarkup(
        createElement(SendToPanel, {
          from: ACCOUNT,
          sendable: [PLS_TEAM_BALANCE],
          draft: { recipient: "", from: PLS_TEAM_BALANCE },
          onDraft: vi.fn(),
          onScan: vi.fn(),
          onWallets: vi.fn(),
          onDone: vi.fn(),
        }),
      );
      expect(sameChainToHtml).toContain(">Wallets<");
      expect(sameChainToHtml).toContain(">1<");

      // SendWalletsPanel marks the currently selected recipient with aria-pressed="true".
      const pickerHtml = renderToStaticMarkup(
        createElement(SendWalletsPanel, {
          from: ACCOUNT,
          canBridge: true,
          selected: RECIPIENT,
          onPick: vi.fn(),
        }),
      );
      expect(pickerHtml).toContain("Main");
      expect(pickerHtml).toContain("Savings");
      expect(pickerHtml).toContain('aria-pressed="true"');

      // SendParty renders the saved wallet name instead of only a truncated address.
      const partyHtml = renderToStaticMarkup(
        createElement(SendParty, {
          address: RECIPIENT,
          chainId: 1,
          symbol: "HEX",
        }),
      );
      expect(partyHtml).toContain("Savings");
      expect(partyHtml).toContain(`title="${RECIPIENT}"`);
    } finally {
      savedWalletsMock.wallets = [];
    }
  });
});

describe("send-panel (M02, M06, M09, M10a, M15, M20b, M47b/c, M56, M70, G2-6, G2-7)", () => {
  it("M47b: rounds bridgeMin up (ceil, no <0.0001) and bridgeMax down (floor)", () => {
    expect(formatBridgeLimit(1000_00400000n, 8, "en-US", "ceil")).toBe(
      "1,000.01",
    );
    expect(
      formatBridgeLimit(1000n * 10n ** 18n + 1n, 18, "en-US", "ceil"),
    ).toBe("1,000.01");
    expect(formatBridgeLimit(1000_00000000n, 8, "en-US", "ceil")).toBe("1,000");
    expect(formatBridgeLimit(5000_006000n, 6, "en-US", "floor")).toBe("5,000");
    expect(formatBridgeLimit(5000_019000n, 6, "en-US", "floor")).toBe(
      "5,000.01",
    );
    expect(formatBridgeLimit(50_000_000_000_000n, 18, "en-US", "ceil")).toBe(
      "0.00005",
    );
    expect(formatBridgeLimit(1n, 18, "en-US", "ceil")).toBe("0.00000001");
  });

  it("M06 & M09 & M20b: passes resetKey to useAmount, forwards signal, and gates rememberSent on !isMock", async () => {
    renderToStaticMarkup(
      createElement(SendPanel, {
        from: ACCOUNT,
        sendable: [ETH_HEX_BALANCE],
        own: OWN,
        priceOf: () => 0.01,
        draft: { recipient: RECIPIENT, from: ETH_HEX_BALANCE },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(amountMocks.resetKeys).toEqual(["1:HEX"]);

    const controller = new AbortController();
    sendTokenMock.mockResolvedValue(HASH_A);
    await transactionMocks.sendFn?.(
      mockConfig,
      {
        chainId: 1,
        transfer: {
          from: ACCOUNT,
          to: RECIPIENT,
          value: 100n,
          held: ETH_HEX_BALANCE,
        },
      },
      controller.signal,
    );
    expect(sendTokenMock).toHaveBeenCalledWith(
      mockConfig,
      expect.objectContaining({ from: ACCOUNT, to: RECIPIENT, value: 100n }),
      controller.signal,
    );

    // M20b: even with non-demo ACCOUNT on mockConfig, rememberSent is NOT called
    const route: BridgeRoute = {
      from: 1,
      symbol: "HEX",
      arrives: "eHEX",
      by: "approval",
      token: "0x2b591e99afe9f32eaa6214f7b7629768c40eeb39",
      tokenAcross: "0x57fde0a71132198bbec939b98976997af8a0e0e0",
      bridge: "0x1715a3e4a142d8b698131108995174f37aeba10d",
    };
    transactionMocks.onSentFn?.(
      {
        chainId: 1,
        transfer: {
          from: ACCOUNT,
          to: RECIPIENT,
          value: 100n,
          held: ETH_HEX_BALANCE,
        },
        bridged: { route, amount: 1, sentAt: 1000 },
      },
      HASH_A,
    );
    expect(bridgeQueryMocks.rememberSent).not.toHaveBeenCalled();

    // On live config, rememberSent IS called
    wagmiMocks.config = liveConfig;
    renderToStaticMarkup(
      createElement(SendPanel, {
        from: ACCOUNT,
        sendable: [ETH_HEX_BALANCE],
        own: OWN,
        priceOf: () => 0.01,
        draft: { recipient: RECIPIENT, from: ETH_HEX_BALANCE },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    transactionMocks.onSentFn?.(
      {
        chainId: 1,
        transfer: {
          from: ACCOUNT,
          to: RECIPIENT,
          value: 100n,
          held: ETH_HEX_BALANCE,
        },
        bridged: { route, amount: 1, sentAt: 1000 },
      },
      HASH_A,
    );
    expect(bridgeQueryMocks.rememberSent).toHaveBeenCalledTimes(1);
  });

  it("M10a & M47c & G2-7: enforces native max gas reserve, handles 0n maxFeePerGas, and disables Test when unspendable", () => {
    // M10a: value === balance when gas reserve makes max < balance
    amountMocks.value = 10n ** 18n;
    wagmiMocks.fees = { maxFeePerGas: 10n ** 11n };
    const overMaxHtml = renderToStaticMarkup(
      createElement(SendPanel, {
        from: ACCOUNT,
        sendable: [ETH_BALANCE],
        own: OWN,
        priceOf: () => 2000,
        draft: { recipient: RECIPIENT, from: ETH_BALANCE },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(overMaxHtml).toContain("Not enough ETH");

    // M47c: maxFeePerGas === 0n keeps Max and Test enabled
    amountMocks.value = 0n;
    wagmiMocks.fees = { maxFeePerGas: 0n };
    const zeroGasHtml = renderToStaticMarkup(
      createElement(SendPanel, {
        from: ACCOUNT,
        sendable: [ETH_BALANCE],
        own: OWN,
        priceOf: () => 2000,
        draft: { recipient: RECIPIENT, from: ETH_BALANCE },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(zeroGasHtml).not.toMatch(/disabled=""[^>]*>Max<\/button>/);
    expect(zeroGasHtml).not.toMatch(/disabled=""[^>]*>[^<]*Test<\/button>/);

    // G2-7: Test is disabled when bridge terms are not yet loaded
    bridgeQueryMocks.terms = {
      data: undefined,
      isError: false,
      refetch: vi.fn(),
    };
    const loadingBridgeHtml = renderToStaticMarkup(
      createElement(SendPanel, {
        from: ACCOUNT,
        sendable: [ETH_HEX_BALANCE],
        own: OWN,
        priceOf: () => 0.01,
        draft: { recipient: RECIPIENT, from: ETH_HEX_BALANCE, to: 369 },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(loadingBridgeHtml).toMatch(
      /<button type="button" class="send-pill" disabled="">.*Test<\/button>/,
    );
  });

  it("M15 & M70: fails closed on useStranded error during bridge and checks Ethereum code on same-chain PulseChain sends", () => {
    amountMocks.value = 1_000n * 10n ** 8n;
    bridgeQueryMocks.terms = {
      data: { min: 100n * 10n ** 8n, max: 100_000n * 10n ** 8n, fee: 0n },
      isError: false,
      refetch: vi.fn(),
    };
    bridgeQueryMocks.stranded = {
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: vi.fn(),
    };
    const bridgeErrHtml = renderToStaticMarkup(
      createElement(SendPanel, {
        from: ACCOUNT,
        sendable: [ETH_HEX_BALANCE],
        own: OWN,
        priceOf: () => 0.01,
        draft: { recipient: RECIPIENT, from: ETH_HEX_BALANCE, to: 369 },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(bridgeErrHtml).toContain("Couldn&#x27;t check the bridge");
    expect(bridgeErrHtml).toContain("Try again");
    expect(bridgeErrHtml).toContain(
      'class="wallet-action send-submit" disabled=""',
    );

    // M70: same-chain PulseChain send checks otherChain(369) === 1
    bridgeQueryMocks.strandedArgs = [];
    bridgeQueryMocks.stranded = {
      data: true,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };
    const pulseStrandedHtml = renderToStaticMarkup(
      createElement(SendPanel, {
        from: ACCOUNT,
        sendable: [PLS_HEX_BALANCE],
        own: OWN,
        priceOf: () => 0.01,
        draft: { recipient: RECIPIENT, from: PLS_HEX_BALANCE },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(bridgeQueryMocks.strandedArgs).toEqual([[1, RECIPIENT]]);
    expect(pulseStrandedHtml).toContain(
      "That address is a contract that isn&#x27;t on PulseChain.",
    );
    expect(pulseStrandedHtml).toContain(
      'class="wallet-action send-submit" disabled=""',
    );
  });

  it("M56 & M02: never borrows PulseChain USD price for unpriced Ethereum PLSX and surfaces bridge confirmation errors", () => {
    amountMocks.value = 100n * 10n ** 18n;
    bridgeQueryMocks.terms = {
      data: { min: 1n, max: 10n ** 24n, fee: 0n },
      isError: false,
      refetch: vi.fn(),
    };
    const html = renderToStaticMarkup(
      createElement(SendPanel, {
        from: ACCOUNT,
        sendable: [PLS_PLSX_BALANCE],
        own: OWN,
        priceOf: (chainId, symbol) =>
          chainId === 369 && symbol === "PLSX" ? 0.0001 : undefined,
        draft: { recipient: RECIPIENT, from: PLS_PLSX_BALANCE, to: 1 },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    // Only the From card has a USD flip button; the To card has no USD equivalent
    const pillMatches = html.match(/class="send-pill"/g) ?? [];
    // Test + Max + From flip + To clock = 4 pills (no 5th USD pill on To card)
    expect(pillMatches.length).toBe(4);
    expect(html).not.toContain("a different token from the PLSX");

    // M02: replaced bridge tx error renders TransactionStatus instead of swallowing error
    const route: BridgeRoute = {
      from: 369,
      symbol: "PLSX",
      arrives: "PLSX",
      by: "approval",
      token: "0x95b303987a60c71504d99aa1bf13b96077868606",
      tokenAcross: "0x4ac4aa1a32049c9646d12e8511859b4986d64a6c",
      bridge: "0x4fd0aaa7506f3d9cb8274bdb946ec42a1b8751ef",
    };
    transactionMocks.state = {
      ...transactionMocks.state,
      sent: {
        hash: HASH_A,
        request: {
          chainId: 369,
          transfer: {
            from: ACCOUNT,
            to: RECIPIENT,
            value: 100n * 10n ** 18n,
            held: PLS_PLSX_BALANCE,
          },
          bridged: { route, amount: 100, sentAt: 1000 },
        },
      },
      error: new Error("Transaction replaced"),
    };
    const replacedHtml = renderToStaticMarkup(
      createElement(SendPanel, {
        from: ACCOUNT,
        sendable: [PLS_PLSX_BALANCE],
        own: OWN,
        priceOf: () => undefined,
        draft: { recipient: RECIPIENT, from: PLS_PLSX_BALANCE, to: 1 },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(replacedHtml).toContain("isn&#x27;t confirmed");
  });
});

describe("swap-panel & wrap-panel (M06, M09, M23, M47c, G2-6)", () => {
  const sampleQuote: SwapQuote = {
    chainId: 1,
    from: ETH_BALANCE,
    to: ETH_HEX_BALANCE,
    amountIn: 10n ** 17n,
    amountOut: 10_000n * 10n ** 8n,
    fee: 0.003,
    impact: 0.001,
    hops: [],
    exchange: {
      name: "Uniswap",
      chainId: 1,
      router: "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45",
      v2Style: "uniswap",
      pairFee: 3000,
    },
  };

  it("M06 & M23 & M47c: blocks Swap submission on stale error/fetching quotes, shows retry banner, and handles 0n gas", async () => {
    amountMocks.value = 10n ** 17n;
    wagmiMocks.fees = { maxFeePerGas: 0n };
    swapQueryMocks.quoted = {
      data: sampleQuote,
      isError: true,
      isFetching: false,
      isPlaceholderData: false,
      refetch: vi.fn(),
    };
    const errorHtml = renderToStaticMarkup(
      createElement(SwapPanel, {
        account: ACCOUNT,
        own: OWN,
        priceOf: () => 2000,
        draft: { from: ETH_BALANCE, to: "HEX" },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onSlippage: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(amountMocks.resetKeys).toEqual(["1:ETH"]);
    expect(errorHtml).toContain("Couldn&#x27;t get a price");
    expect(errorHtml).toContain("Try again");
    expect(errorHtml).not.toContain("You get at least");
    expect(errorHtml).toContain(
      'class="wallet-action send-submit" disabled=""',
    );
    expect(errorHtml).not.toMatch(/disabled=""[^>]*>Max<\/button>/);

    // Fetching stale quote also blocks submit
    swapQueryMocks.quoted = {
      data: sampleQuote,
      isError: false,
      isFetching: true,
      isPlaceholderData: false,
      refetch: vi.fn(),
    };
    const fetchingHtml = renderToStaticMarkup(
      createElement(SwapPanel, {
        account: ACCOUNT,
        own: OWN,
        priceOf: () => 2000,
        draft: { from: ETH_BALANCE, to: "HEX" },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onSlippage: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(fetchingHtml).toContain("Finding the best price…");
    expect(fetchingHtml).toContain(
      'class="wallet-action send-submit" disabled=""',
    );

    // M09 & M23: sendSwap receives slippage, maxImpact, and AbortSignal
    const controller = new AbortController();
    sendSwapMock.mockResolvedValue(HASH_A);
    await transactionMocks.sendFn?.(
      mockConfig,
      {
        chainId: 1,
        quote: sampleQuote,
        minimum: 9_000n * 10n ** 8n,
        slippage: "0.5",
      },
      controller.signal,
    );
    expect(sendSwapMock).toHaveBeenCalledWith(
      mockConfig,
      ACCOUNT,
      {
        quote: sampleQuote,
        minimum: 9_000n * 10n ** 8n,
        slippage: "0.5",
        maxImpact: 0.5,
      },
      expect.any(Function),
      controller.signal,
    );
  });

  it("G2-6: SwapPanel renders non-interactive To pill when From token is unpriced (pHDRN -> HDRN)", () => {
    const html = renderToStaticMarkup(
      createElement(SwapPanel, {
        account: ACCOUNT,
        own: OWN,
        priceOf: (chainId, symbol) =>
          chainId === 1 && symbol === "HDRN" ? 0.00001 : undefined,
        draft: { from: { chainId: 1, symbol: "pHDRN" }, to: "HDRN" },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onSlippage: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(html).toContain('<span class="send-pill">');
    expect(html).not.toContain("Switch between dollars and units");
  });

  it("M09 & M47c: WrapPanel enables Max on 0n gas and forwards AbortSignal to sendAction", async () => {
    wagmiMocks.fees = { maxFeePerGas: 0n };
    const ethChain = portfolioChains[0];
    if (!ethChain) throw new Error("Missing Ethereum portfolio chain");
    const html = renderToStaticMarkup(
      createElement(WrapPanel, {
        account: ACCOUNT,
        chain: ethChain,
        first: "wrap",
        own: OWN,
        priceOf: () => 2000,
        onDone: vi.fn(),
      }),
    );
    expect(html).not.toMatch(/disabled=""[^>]*>Max<\/button>/);

    const controller = new AbortController();
    sendActionMock.mockResolvedValue(HASH_A);
    await transactionMocks.sendFn?.(
      mockConfig,
      { type: "wrap", chainId: 1, amount: 100n, back: false },
      controller.signal,
    );
    expect(sendActionMock).toHaveBeenCalledWith(
      mockConfig,
      ACCOUNT,
      { type: "wrap", chainId: 1, amount: 100n, back: false },
      undefined,
      controller.signal,
    );
  });
});

describe("transfers & transaction-status (M09, M42a/b, M48a/b/c/d, M73b)", () => {
  const baseTransfer: BridgeTransfer = {
    key: HASH_A,
    hash: HASH_A,
    from: 369,
    symbol: "HEX",
    arrives: "pHEX",
    amount: 500,
    to: RECIPIENT,
    sentAt: 1_700_000_000_000,
  };

  it("M48c: progressShare guards against needed <= 0 and clamps to [0, 1]", () => {
    expect(progressShare(0, 0)).toBe(0);
    expect(progressShare(5, 0)).toBe(0);
    expect(progressShare(-2, 5)).toBe(0);
    expect(progressShare(9, 5)).toBe(1);
    expect(progressShare(2, 5)).toBe(0.4);
  });

  it("M48b: reconcileTransfer updates hash when a pending bridge transfer is repriced", () => {
    const repriced: FollowedTransfer = {
      transfer: {
        ...baseTransfer,
        account: ACCOUNT,
        key: HASH_B,
        hash: HASH_B,
      },
      status: { stage: "confirming", done: 10, needed: 65 },
    };
    expect(reconcileTransfer(baseTransfer, [repriced]).hash).toBe(HASH_B);
    expect(reconcileTransfer(baseTransfer, []).hash).toBe(HASH_A);
  });

  it("M48a: terminal failed and unsent stages use data-state=failed, no aria-current, and no Claim label", () => {
    bridgeQueryMocks.status = {
      data: { stage: "failed" },
      isError: false,
      refetch: vi.fn(),
    };
    const failedHtml = renderToStaticMarkup(
      createElement(TransferPanel, {
        transfer: baseTransfer,
        connected: ACCOUNT,
        own: OWN,
      }),
    );
    expect(failedHtml).toContain('data-state="failed"');
    expect(failedHtml).not.toContain('data-state="now"');
    expect(failedHtml).not.toContain("aria-current");
    expect(failedHtml).not.toContain("Claim on Ethereum");
    expect(failedHtml).toContain("Didn&#x27;t arrive");

    bridgeQueryMocks.status = {
      data: { stage: "unsent" },
      isError: false,
      refetch: vi.fn(),
    };
    const unsentHtml = renderToStaticMarkup(
      createElement(TransferPanel, {
        transfer: baseTransfer,
        connected: ACCOUNT,
        own: OWN,
      }),
    );
    expect(unsentHtml).toContain('data-state="failed"');
    expect(unsentHtml).not.toContain('data-state="now"');
    expect(unsentHtml).not.toContain("aria-current");
  });

  it("M09 & M42a & M42b: forwards signal to claimBridge, disables claim on isSuccess, and links to destination claim tx", async () => {
    bridgeQueryMocks.status = {
      data: { stage: "ready" },
      isError: false,
      refetch: vi.fn(),
    };
    transactionMocks.state = {
      ...transactionMocks.state,
      isSuccess: true,
      sent: { hash: CLAIM_HASH, request: { chainId: 1, account: ACCOUNT } },
    };
    wagmiMocks.config = mockConfig;
    const claimedHtml = renderToStaticMarkup(
      createElement(TransferPanel, {
        transfer: baseTransfer,
        connected: ACCOUNT,
        own: OWN,
      }),
    );
    expect(claimedHtml).toContain("disabled");
    expect(claimedHtml).toContain("Claimed on Ethereum");

    // M09: forwards signal to claimBridge
    const controller = new AbortController();
    claimBridgeMock.mockResolvedValue(CLAIM_HASH);
    await transactionMocks.sendFn?.(
      mockConfig,
      { chainId: 1, account: ACCOUNT },
      controller.signal,
    );
    expect(claimBridgeMock).toHaveBeenCalledWith(
      mockConfig,
      ACCOUNT,
      baseTransfer,
      controller.signal,
    );

    // M42b: on live config with claim.sent, explorer links to Ethereum + CLAIM_HASH (not PulseScan + HASH_A)
    wagmiMocks.config = liveConfig;
    const liveClaimHtml = renderToStaticMarkup(
      createElement(TransferPanel, {
        transfer: baseTransfer,
        connected: ACCOUNT,
        own: OWN,
      }),
    );
    expect(liveClaimHtml).toContain(`https://etherscan.io/tx/${CLAIM_HASH}`);
    expect(liveClaimHtml).not.toContain(HASH_A);
  });

  it("M48d & M73b: omits explorer link when chain has no explorer and sets --index on TransferRow", () => {
    wagmiMocks.config = { chains: [{ id: 1 }, { id: 369 }], connectors: [] };
    const statusProps: Parameters<typeof TransactionStatus>[0] = {
      chainId: 1,
      hash: HASH_A,
      isSuccess: true,
      error: null,
      done: "Sent",
      onDone: vi.fn(),
      children: "1 ETH",
    };
    const statusHtml = renderToStaticMarkup(
      createElement(TransactionStatus, statusProps),
    );
    expect(statusHtml).not.toContain("undefined/tx");
    expect(statusHtml).not.toContain("View transaction");

    const panelHtml = renderToStaticMarkup(
      createElement(TransferPanel, {
        transfer: baseTransfer,
        connected: ACCOUNT,
        own: OWN,
      }),
    );
    expect(panelHtml).not.toContain("undefined/tx");

    wagmiMocks.config = mockConfig;
    bridgeQueryMocks.transfers = {
      transfers: [
        {
          transfer: { ...baseTransfer, account: ACCOUNT },
          status: { stage: "confirming", done: 1, needed: 65 },
        },
      ],
      failed: false,
      retry: vi.fn(),
    };
    const listHtml = renderToStaticMarkup(
      createElement(Transfers, {
        accounts: [ACCOUNT],
        connected: ACCOUNT,
        own: OWN,
      }),
    );
    expect(listHtml).toContain("--index:0");
  });

  it("renders disabled button with spinner and aria-busy while transactions are pending or confirming", () => {
    transactionMocks.state.isPending = true;
    wagmiMocks.config = mockConfig;
    bridgeQueryMocks.status = {
      data: { stage: "ready" },
      isError: false,
      refetch: vi.fn(),
    };

    const sendHtml = renderToStaticMarkup(
      createElement(SendPanel, {
        from: ACCOUNT,
        sendable: [ETH_HEX_BALANCE],
        own: OWN,
        priceOf: () => 0.01,
        draft: { recipient: RECIPIENT, from: ETH_HEX_BALANCE },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(sendHtml).toContain('disabled=""');
    expect(sendHtml).toContain('aria-busy="true"');
    expect(sendHtml).toContain("icon spinner");
    expect(sendHtml).toContain("Approve the request in your wallet");

    const swapHtml = renderToStaticMarkup(
      createElement(SwapPanel, {
        account: ACCOUNT,
        own: OWN,
        priceOf: () => 1,
        draft: { from: ETH_HEX_BALANCE, to: "USDC" },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onSlippage: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(swapHtml).toContain('disabled=""');
    expect(swapHtml).toContain('aria-busy="true"');
    expect(swapHtml).toContain("icon spinner");

    const ethChain = portfolioChains[0];
    if (!ethChain) throw new Error("Missing Ethereum portfolio chain");
    const wrapHtml = renderToStaticMarkup(
      createElement(WrapPanel, {
        account: ACCOUNT,
        chain: ethChain,
        first: "wrap",
        own: OWN,
        priceOf: () => 2_500,
        onDone: vi.fn(),
      }),
    );
    expect(wrapHtml).toContain('disabled=""');
    expect(wrapHtml).toContain('aria-busy="true"');
    expect(wrapHtml).toContain("icon spinner");

    const claimHtml = renderToStaticMarkup(
      createElement(TransferPanel, {
        transfer: baseTransfer,
        connected: ACCOUNT,
        own: OWN,
      }),
    );
    expect(claimHtml).toContain('disabled=""');
    expect(claimHtml).toContain('aria-busy="true"');
    expect(claimHtml).toContain("icon spinner");

    const confirmingStatusProps: Parameters<typeof TransactionStatus>[0] = {
      chainId: 1,
      hash: HASH_A,
      isSuccess: false,
      error: null,
      done: "Sent",
      onDone: vi.fn(),
      children: "1 ETH",
    };
    const confirmingHtml = renderToStaticMarkup(
      createElement(TransactionStatus, confirmingStatusProps),
    );
    expect(confirmingHtml).toContain('aria-busy="true"');
    expect(confirmingHtml).toContain("icon spinner");
    expect(confirmingHtml).toContain("Waiting for the network to confirm it…");

    // ActionList (MintHedronPanel / ClaimRewardsPanel / MintCommunisPanel):
    // single row shows inline spinner + disabled + aria-busy="true";
    // multi-row disables every row and shows pending-hint spinner even across drawer reopen.
    const singleActionHtml = renderToStaticMarkup(
      createElement(ClaimRewardsPanel, {
        account: ACCOUNT,
        stakes: [],
        rewards: [
          {
            chainId: 369,
            symbol: "BASE",
            stakeId: 1,
            period: 1,
            ticker: "HEX",
            amount: 50,
          },
        ],
        own: OWN,
      }),
    );
    expect(singleActionHtml).toContain('disabled=""');
    expect(singleActionHtml).toContain('aria-busy="true"');
    expect(singleActionHtml).toContain("icon spinner");
    expect(singleActionHtml).toContain("Approve the request in your wallet");

    const multiActionHtml = renderToStaticMarkup(
      createElement(ClaimRewardsPanel, {
        account: ACCOUNT,
        stakes: [],
        rewards: [
          {
            chainId: 369,
            symbol: "BASE",
            stakeId: 1,
            period: 1,
            ticker: "HEX",
            amount: 50,
          },
          {
            chainId: 369,
            symbol: "BASE",
            stakeId: 1,
            period: 1,
            ticker: "HDRN",
            amount: 100,
          },
        ],
        own: OWN,
      }),
    );
    expect(multiActionHtml).toContain("pending-hint");
    expect(multiActionHtml).toContain("icon spinner");
    expect(multiActionHtml).toContain('disabled=""');
  });
});

describe("slippage-panel (M13a)", () => {
  it("does not persist incomplete trailing-dot or empty edits and syncs external saved updates", () => {
    // Deleting "0.5" -> "0." must NOT write "0" to storage
    expect(commitSlippage("0.", "0.5")).toEqual({
      base: "0.5",
      typed: "0.",
    });
    expect(commitSlippage("1.", "1")).toEqual({
      base: "1",
      typed: "1.",
    });
    expect(commitSlippage("", "0.5")).toEqual({
      base: "0.5",
      typed: "",
    });

    // Complete valid numbers save normalized value while keeping typed precision (e.g. "1.0")
    expect(commitSlippage("0.3", "0.5")).toEqual({
      base: "0.3",
      typed: "0.3",
      save: "0.3",
    });
    expect(commitSlippage("1.0", "1")).toEqual({
      base: "1",
      typed: "1.0",
      save: "1",
    });

    // External saved updates immediately replace stale typed values
    expect(resolveTypedSlippage({ base: "0.5", typed: "0.5" }, "1")).toBe("1");
    expect(resolveTypedSlippage({ base: "0.5", typed: "0." }, "1")).toBe("1");
    expect(resolveTypedSlippage({ base: "0.5", typed: "0." }, "0.5")).toBe(
      "0.",
    );

    slippage.set("1");
    const html = renderToStaticMarkup(createElement(SlippagePanel));
    expect(html).toContain('aria-pressed="true"');
    slippage.set("0.5");
  });
});

describe("swap/send amount editor, vertical layout, and desktop keypad hiding", () => {
  it("snaps collapsed or partial caret selections to the end while preserving Select-All", () => {
    const makeInput = (value: string, start: number, end: number) => {
      let s = start;
      let e = end;
      return {
        value,
        get selectionStart() {
          return s;
        },
        get selectionEnd() {
          return e;
        },
        setSelectionRange: vi.fn((nextStart: number, nextEnd: number) => {
          s = nextStart;
          e = nextEnd;
        }),
      } as unknown as HTMLInputElement;
    };

    // Clicking near the left edge of "100" snaps caret to end (3, 3) so Backspace/typing never corrupts.
    const leftClick = makeInput("100", 0, 0);
    snapCaretToEnd(leftClick);
    expect(leftClick.setSelectionRange).toHaveBeenCalledWith(3, 3);

    // Partial selection inside the transparent input snaps to end too.
    const midSelect = makeInput("1000", 1, 2);
    snapCaretToEnd(midSelect);
    expect(midSelect.setSelectionRange).toHaveBeenCalledWith(4, 4);

    // Full Select-All (0..len) is preserved so Cmd+A + Backspace/type/paste works.
    const allSelected = makeInput("100", 0, 3);
    snapCaretToEnd(allSelected);
    expect(allSelected.setSelectionRange).not.toHaveBeenCalled();

    // Lossless numeric string formatting preserves >15-digit inputs and strips trailing decimal point.
    expect(bigNumberValue("1742383328093733.1")).toBe("1742383328093733.1");
    expect(bigNumberValue("100.")).toBe("100");
    expect(bigNumberValue("")).toBe("0");
  });

  it("keeps Swap/Send amounts stacked vertically and hides the numberpad on desktop", () => {
    const stylesCss = readFileSync(
      new URL("../src/styles.css", import.meta.url),
      "utf8",
    );
    const sendCss = readFileSync(
      new URL("../src/components/send.css", import.meta.url),
      "utf8",
    );
    const sendCardTsx = readFileSync(
      new URL("../src/components/send-card.tsx", import.meta.url),
      "utf8",
    );

    // Numberpad is hidden by default and only displayed on coarse touch-only devices.
    expect(stylesCss).toMatch(/\.keypad\s*\{[^}]*display:\s*none;[^}]*\}/s);
    expect(stylesCss).toMatch(
      /@media\s*\(hover:\s*none\)\s*and\s*\(pointer:\s*coarse\)\s*\{\s*\.keypad\s*\{\s*display:\s*grid;\s*\}\s*\}/s,
    );
    expect(sendCardTsx).toContain(
      'const KEYPAD_MEDIA = "(hover: none) and (pointer: coarse)";',
    );
    // .send-amounts stays vertical (grid) with no side-by-side flex override on short viewports.
    expect(sendCss).not.toMatch(/\.send-amounts\s*\{[^}]*display:\s*flex/s);
    expect(sendCss).not.toContain("any-pointer: coarse");
  });

  it("renders Again directly above Done on completed transactions when onAgain is provided", () => {
    wagmiMocks.config = liveConfig;

    const renderStatus = (props: Parameters<typeof TransactionStatus>[0]) =>
      renderToStaticMarkup(createElement(TransactionStatus, props));

    // Success + onAgain: renders View transaction, then Again, then Done.
    const withAgainHtml = renderStatus({
      chainId: 369,
      hash: HASH_A,
      isSuccess: true,
      error: null,
      done: "Swapped",
      onAgain: vi.fn(),
      onDone: vi.fn(),
      children: "100 COM for about 1 USDC",
    });
    const viewIdx = withAgainHtml.indexOf(">View transaction<");
    const againIdx = withAgainHtml.indexOf(
      '<button type="button" class="wallet-action">Again</button>',
    );
    const doneIdx = withAgainHtml.indexOf(
      '<button type="button" class="wallet-action">Done</button>',
    );
    expect(viewIdx).toBeGreaterThan(-1);
    expect(againIdx).toBeGreaterThan(viewIdx);
    expect(doneIdx).toBeGreaterThan(againIdx);

    // Without onAgain, during confirmation, or on unconfirmed error: omits Again.
    const withoutAgainHtml = renderStatus({
      chainId: 369,
      hash: HASH_A,
      isSuccess: true,
      error: null,
      done: "Sent",
      onDone: vi.fn(),
      children: "1 PLS",
    });
    expect(withoutAgainHtml).not.toContain(">Again<");

    const confirmingHtml = renderStatus({
      chainId: 369,
      hash: HASH_A,
      isSuccess: false,
      error: null,
      done: "Swapped",
      onAgain: vi.fn(),
      onDone: vi.fn(),
      children: "100 COM",
    });
    expect(confirmingHtml).not.toContain(">Again<");

    const errorHtml = renderStatus({
      chainId: 369,
      hash: HASH_A,
      isSuccess: false,
      error: new Error("unconfirmed"),
      done: "Swapped",
      onAgain: vi.fn(),
      onDone: vi.fn(),
      children: "100 COM",
    });
    expect(errorHtml).not.toContain(">Again<");

    // SwapPanel, SendPanel, and WrapPanel render Again above Done once confirmed.
    const swapQuote: SwapQuote = {
      chainId: 1,
      from: ETH_BALANCE,
      to: ETH_HEX_BALANCE,
      amountIn: 10n ** 17n,
      amountOut: 10_000n * 10n ** 8n,
      fee: 0.003,
      impact: 0.001,
      hops: [],
      exchange: {
        name: "Uniswap",
        chainId: 1,
        router: "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45",
        v2Style: "uniswap",
        pairFee: 3000,
      },
    };
    transactionMocks.state = {
      ...transactionMocks.state,
      isSuccess: true,
      sent: {
        hash: HASH_A,
        request: {
          chainId: 1,
          quote: swapQuote,
          minimum: 9_000n * 10n ** 8n,
          slippage: "0.5",
        },
      },
    };
    const swapDoneHtml = renderToStaticMarkup(
      createElement(SwapPanel, {
        account: ACCOUNT,
        own: OWN,
        priceOf: () => 2000,
        draft: { from: ETH_BALANCE, to: "HEX" },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onSlippage: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(swapDoneHtml.indexOf(">Again<")).toBeGreaterThan(
      swapDoneHtml.indexOf(">View transaction<"),
    );
    expect(swapDoneHtml.indexOf(">Done<")).toBeGreaterThan(
      swapDoneHtml.indexOf(">Again<"),
    );

    transactionMocks.state = {
      ...transactionMocks.state,
      isSuccess: true,
      sent: {
        hash: HASH_A,
        request: {
          chainId: 1,
          transfer: {
            from: ACCOUNT,
            to: RECIPIENT,
            value: 100n * 10n ** 8n,
            held: ETH_HEX_BALANCE,
          },
        },
      },
    };
    const sendDoneHtml = renderToStaticMarkup(
      createElement(SendPanel, {
        from: ACCOUNT,
        sendable: [ETH_HEX_BALANCE],
        own: OWN,
        priceOf: () => 0.01,
        draft: { recipient: RECIPIENT, from: ETH_HEX_BALANCE },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(sendDoneHtml.indexOf(">Again<")).toBeGreaterThan(
      sendDoneHtml.indexOf(">View transaction<"),
    );
    expect(sendDoneHtml.indexOf(">Done<")).toBeGreaterThan(
      sendDoneHtml.indexOf(">Again<"),
    );

    const ethChain = portfolioChains[0];
    if (!ethChain) throw new Error("Missing Ethereum portfolio chain");
    transactionMocks.state = {
      ...transactionMocks.state,
      isSuccess: true,
      sent: {
        hash: HASH_A,
        request: {
          type: "wrap",
          chainId: 1,
          amount: 10n ** 17n,
          back: false,
        },
      },
    };
    const wrapDoneHtml = renderToStaticMarkup(
      createElement(WrapPanel, {
        account: ACCOUNT,
        chain: ethChain,
        first: "wrap",
        own: OWN,
        priceOf: () => 2000,
        onDone: vi.fn(),
      }),
    );
    expect(wrapDoneHtml.indexOf(">Again<")).toBeGreaterThan(
      wrapDoneHtml.indexOf(">View transaction<"),
    );
    expect(wrapDoneHtml.indexOf(">Done<")).toBeGreaterThan(
      wrapDoneHtml.indexOf(">Again<"),
    );

    // canRepeatSwapAmount keeps the previous amount when remaining balance covers it, and clears when depleted.
    expect(
      canRepeatSwapAmount({
        from: PLS_PLSX_BALANCE,
        value: 1_000n * 10n ** 18n,
        max: PLS_PLSX_BALANCE.balance,
      }),
    ).toBe(true);
    expect(
      canRepeatSwapAmount({
        from: { ...PLS_PLSX_BALANCE, balance: 500n * 10n ** 18n },
        value: 1_000n * 10n ** 18n,
        max: 500n * 10n ** 18n,
      }),
    ).toBe(false);
    expect(
      canRepeatSwapAmount({
        from: ETH_BALANCE,
        value: 10n ** 18n,
        max: 9n * 10n ** 17n,
      }),
    ).toBe(false);
    expect(
      canRepeatSwapAmount({
        from: undefined,
        value: 100n,
        max: undefined,
      }),
    ).toBe(false);

    // resolveRepeatSwapTarget reads freshly rescanned portfolio & gas fee data from QueryClient
    // instead of stale pre-refresh props in the Again click closure.
    const qc = new QueryClient();
    const freshPlsxAddr = tokensOn(369).find(
      (token) => token.symbol === "PLSX",
    )?.address;
    if (!freshPlsxAddr) throw new Error("Missing PLSX token address");
    qc.setQueryData(["portfolio", 369, ACCOUNT], {
      chainId: 369,
      native: {
        symbol: "PLS",
        wrapped: "0xa1077a294dde1b09bb078844df40758a5d0f9a27",
        balance: 5n * 10n ** 18n,
      },
      balances: new Map([[freshPlsxAddr, 400n * 10n ** 18n]]),
      pools: new Map(),
      updatedAt: Date.now(),
    });
    const refreshedToken = resolveRepeatSwapTarget({
      queryClient: qc,
      account: ACCOUNT,
      from: PLS_PLSX_BALANCE, // stale prop still has 5,000 PLSX
      feePerGas: undefined,
      reservedGas: 1_000_000n,
    });
    expect(refreshedToken.from?.balance).toBe(400n * 10n ** 18n);
    expect(
      canRepeatSwapAmount({ ...refreshedToken, value: 1_000n * 10n ** 18n }),
    ).toBe(false);

    // Fresh higher maxFeePerGas in QueryClient lowers spendable native max below the repeated value.
    qc.setQueryData(["portfolio", 1, ACCOUNT], {
      chainId: 1,
      native: {
        symbol: "ETH",
        wrapped: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        balance: 10n ** 18n,
      },
      balances: new Map(),
      pools: new Map(),
      updatedAt: Date.now(),
    });
    qc.setQueryData(["estimateFeesPerGas", { chainId: 1 }], {
      maxFeePerGas: 200n * 10n ** 9n, // 1,000,000 * 200 gwei = 0.2 ETH reserved -> 0.8 ETH max
    });
    const refreshedNative = resolveRepeatSwapTarget({
      queryClient: qc,
      account: ACCOUNT,
      from: ETH_BALANCE,
      feePerGas: 1n * 10n ** 9n, // stale low fee would have left ~0.999 ETH
      reservedGas: 1_000_000n,
    });
    expect(refreshedNative.max).toBe(8n * 10n ** 17n);
    expect(
      canRepeatSwapAmount({ ...refreshedNative, value: 9n * 10n ** 17n }),
    ).toBe(false);

    // Falls back gracefully to props when no QueryClient is mounted.
    const fallbackTarget = resolveRepeatSwapTarget({
      queryClient: undefined,
      account: ACCOUNT,
      from: PLS_PLSX_BALANCE,
      feePerGas: undefined,
      reservedGas: 1_000_000n,
    });
    expect(fallbackTarget.from?.balance).toBe(PLS_PLSX_BALANCE.balance);
  });

  it("renders TWAP settings in SlippagePanel, TWAP mode in SwapPanel, and Portfolio TWAP progress section", () => {
    wagmiMocks.config = mockConfig;
    const chunkQuote: SwapQuote = {
      chainId: 369,
      from: PLS_PLSX_BALANCE,
      to: PLS_HEX_BALANCE,
      amountIn: 500n * 10n ** 18n,
      amountOut: 1_000n * 10n ** 8n,
      fee: 0.0029,
      impact: 0.084,
      hops: [],
      exchange: {
        name: "PulseX",
        chainId: 369,
        router: "0xda9aba4eacf54e0273f56dffee6b8f1e20b23bba",
        v2Style: "pulsex",
        pairFee: 2900,
      },
    };
    swapQueryMocks.quoted = {
      data: chunkQuote,
      isError: false,
      isFetching: false,
      isPlaceholderData: false,
      refetch: vi.fn(),
    };

    // 1. SlippagePanel renders Slippage + TWAP toggle, amount per swap, interval presets, estimated first swap slippage, and Save button.
    const slippageTwapHtml = renderToStaticMarkup(
      createElement(SlippagePanel, {
        onDone: vi.fn(),
        twap: {
          from: PLS_PLSX_BALANCE,
          to: PLS_HEX_BALANCE,
          totalAmount: 10_000n * 10n ** 18n,
          inDollars: true,
          price: 0.1,
          priceTo: 0.05,
          draft: {
            enabled: true,
            chunkText: "50",
            chunkUnit: "usd",
            intervalSeconds: 300,
          },
          onDraft: vi.fn(),
        },
      }),
    );
    expect(slippageTwapHtml).toContain("Instant");
    expect(slippageTwapHtml).toContain("TWAP");
    expect(slippageTwapHtml).toContain("Amount per swap");
    expect(slippageTwapHtml).toContain("20 swaps");
    expect(slippageTwapHtml).toContain("Est. first swap slippage");
    expect(slippageTwapHtml).toContain("8.4%");
    expect(slippageTwapHtml).toContain("Est. first swap output");
    expect(slippageTwapHtml).toContain("Est. TWAP output");
    expect(slippageTwapHtml).toContain(">Save<");
    expect(slippageTwapHtml).not.toMatch(/disabled=""[^>]*>Save<\/button>/);

    // Save disables when TWAP is enabled without a chunk amount.
    const slippageEmptyTwapHtml = renderToStaticMarkup(
      createElement(SlippagePanel, {
        onDone: vi.fn(),
        twap: {
          from: PLS_PLSX_BALANCE,
          to: PLS_HEX_BALANCE,
          totalAmount: 10_000n * 10n ** 18n,
          inDollars: true,
          price: 0.1,
          priceTo: 0.05,
          draft: {
            enabled: true,
            chunkText: "",
            chunkUnit: "usd",
            intervalSeconds: 300,
          },
          onDraft: vi.fn(),
        },
      }),
    );
    expect(slippageEmptyTwapHtml).toMatch(/disabled=""[^>]*>Save<\/button>/);

    // 2. SwapPanel in TWAP mode shows TWAP · 0.5%, TWAP summary, and Start TWAP submit button.
    amountMocks.value = 10_000n * 10n ** 8n;
    amountMocks.text = "1000";
    amountMocks.inDollars = true;
    const swapTwapHtml = renderToStaticMarkup(
      createElement(SwapPanel, {
        account: ACCOUNT,
        own: OWN,
        priceOf: (chainId, symbol) =>
          chainId === 369 && symbol === "HEX"
            ? 0.1
            : chainId === 369 && symbol === "PLSX"
              ? 0.05
              : undefined,
        draft: {
          from: PLS_HEX_BALANCE,
          to: "PLSX",
          twap: {
            enabled: true,
            chunkText: "50",
            chunkUnit: "usd",
            intervalSeconds: 300,
          },
        },
        onDraft: vi.fn(),
        onFrom: vi.fn(),
        onTo: vi.fn(),
        onSlippage: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(swapTwapHtml).toContain("TWAP · 0.5%");
    expect(swapTwapHtml).toContain("20 swaps of");
    expect(swapTwapHtml).toContain("Est. first swap slippage: 8.4%");
    expect(swapTwapHtml).toContain("Keep this tab open");
    expect(swapTwapHtml).toContain(">Start TWAP<");

    // 3. Portfolio TwapOrders section and TwapOrderPanel detail drawer render live progress & controls.
    const keeper = createKeeperKey();
    saveKeeperKey(true, keeper.address, keeper.privateKey);
    const activeOrder: TwapOrder = {
      key: `369:${DEMO_TWAP_ADDRESS}:1`,
      chainId: 369,
      contract: DEMO_TWAP_ADDRESS,
      orderId: 1n,
      owner: ACCOUNT,
      keeper: keeper.address,
      tokenIn: PLS_PLSX_BALANCE.token,
      tokenOut: PLS_HEX_BALANCE.token,
      symbolIn: "PLSX",
      symbolOut: "HEX",
      decimalsIn: 18,
      decimalsOut: 8,
      totalAmount: 10_000n * 10n ** 18n,
      remaining: 7_000n * 10n ** 18n,
      chunkSize: 1_000n * 10n ** 18n,
      minOutPerChunk: 500n * 10n ** 8n,
      totalReceived: 3_000n * 10n ** 8n,
      createdAt: 1_700_000_000,
      lastExecutedAt: 1_700_000_100,
      lastExecutedBlock: 100n,
      minInterval: 300,
      totalChunks: 10,
      filledChunks: 3,
      active: true,
      chainTime: 1_700_000_200,
      chainBlock: 101n,
      fetchedAt: Date.now(),
    };
    const twapQc = new QueryClient();
    twapQueryMocks.orders = [activeOrder];
    try {
      const sectionHtml = renderToStaticMarkup(
        createElement(
          QueryClientProvider,
          { client: twapQc },
          createElement(TwapOrders, {
            accounts: [ACCOUNT],
            connected: ACCOUNT,
            own: OWN,
          }),
        ),
      );
      expect(sectionHtml).toContain(">TWAP<");
      expect(sectionHtml).toContain("3 of 10 swaps");
      expect(sectionHtml).toContain("3,000 HEX");

      const detailHtml = renderToStaticMarkup(
        createElement(TwapOrderPanel, {
          order: activeOrder,
          connected: ACCOUNT,
          own: OWN,
          onDone: vi.fn(),
        }),
      );
      expect(detailHtml).toContain("3 of 10 swaps");
      expect(detailHtml).toContain("30%");
      expect(detailHtml).toContain(">Pause<");
      expect(detailHtml).toContain(">Cancel TWAP<");

      // Without local keeper key, prompts to Resume on this browser.
      removeKeeperKey(true, keeper.address);
      const otherBrowserHtml = renderToStaticMarkup(
        createElement(TwapOrderPanel, {
          order: activeOrder,
          connected: ACCOUNT,
          own: OWN,
          onDone: vi.fn(),
        }),
      );
      expect(otherBrowserHtml).toContain("Resume on this browser");

      // Completed / cancelled TWAPs are cleared from the Portfolio TWAP section automatically.
      twapQueryMocks.orders = [
        {
          ...activeOrder,
          active: false,
          remaining: 0n,
          filledChunks: activeOrder.totalChunks,
        },
      ];
      const clearedHtml = renderToStaticMarkup(
        createElement(
          QueryClientProvider,
          { client: twapQc },
          createElement(TwapOrders, {
            accounts: [ACCOUNT],
            connected: ACCOUNT,
            own: OWN,
          }),
        ),
      );
      expect(clearedHtml).not.toContain(">TWAP<");
      expect(clearedHtml).not.toContain("PLSX");
    } finally {
      twapQueryMocks.orders = [];
      removeKeeperKey(true, keeper.address);
    }
  });
});

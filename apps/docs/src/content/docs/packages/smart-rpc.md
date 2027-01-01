---
title: Smart RPC
description: How requests are routed between RPC endpoints on Ethereum and PulseChain, and how those are audited.
---

JSON-RPC routing for Ethereum and PulseChain: endpoint scoring, failover, chain-identity checks, caching, reorg handling and rate-limit budgets.

```ts
import { createSmartRpc } from "@heartdapp/smart-rpc";
import { ethereum } from "@heartdapp/smart-rpc/ethereum";
import { pulsechain } from "@heartdapp/smart-rpc/pulsechain";

const rpc = createSmartRpc({ transports: [ethereum(), pulsechain()] });

const block = await rpc.request({
	chainId: "eip155:369",
	method: "eth_blockNumber",
	params: [],
});

rpc.close();
```

Both chains work without keys. Pass `endpoints` to replace the public defaults, or keys to put your own ahead of them:

```ts
import { createProviders } from "@heartdapp/smart-rpc";

const providers = createProviders({
	alchemy: process.env.ALCHEMY_API_KEY, // Ethereum
	thirdweb: process.env.THIRDWEB_CLIENT_ID, // Ethereum and PulseChain
});

ethereum({ providers });
pulsechain({ providers });
```

Alchemy, dRPC, Dwellir and OnFinality cover Ethereum only.

## Ethereum defaults

| Endpoint                      | Old state | Logs             | Filters | Notes                                                        |
| ----------------------------- | --------- | ---------------- | ------- | ------------------------------------------------------------ |
| `eth.drpc.org`                | Yes       | Up to 100 blocks | No      | Batches limited to 3 calls                                   |
| `mainnet.rpc.sentio.xyz`      | Yes       | Up to 100 blocks | No      | Batches limited to 5 calls                                   |
| `mainnet.gateway.tenderly.co` | Yes       | No               | Yes     | 1 GB/day per-IP limit; log queries routed to other endpoints |
| `ethereum-rpc.publicnode.com` | No        | Yes              | Yes     |                                                              |

Measured on 2026-12-31. Wide log queries go to `ethereum-rpc.publicnode.com`; old state spreads across the three archive endpoints. All default endpoints are checked for browser CORS preflight support.

## PulseChain defaults

| Endpoint                        | Old state | Logs | Filters        | Notes                                                                         |
| ------------------------------- | --------- | ---- | -------------- | ----------------------------------------------------------------------------- |
| `rpc.pulsechain.com`            | Yes       | Yes  | No             | Not used for the `pending` tag, which it answers with an old block            |
| `pulsechain-rpc.publicnode.com` | No        | Yes  | Yes            |                                                                               |
| `builder.pulsonic.cloud/rpc`    | No        | Yes  | No             | No `eth_getBlockReceipts`                                                     |
| `rpc.pulsechainrpc.com`         | No        | No   | No log filters | Log reads hang. Not in the public chain registry, and its operator is unknown |

Measured on 2026-12-30. Old state has a single source, so reads at old blocks fail if `rpc.pulsechain.com` is down.

## Security audit

`bun run audit:rpc` calls every default endpoint on both chains and fails if one returns false data or points somewhere unsafe. It runs on each pull request and before each release.

- **Proven:** blocks must hash to their own ID, a block after the chains split must match the pinned one, and balances and `eth_call` results must match a state proof. Contract code must match a pinned hash.
- **Compared:** transaction lists, logs and receipts must match what most endpoints return.
- **Bounded:** no invented future blocks, and no gas price or priority fee over 10 times the typical gas price.
- **Addresses:** HTTPS only, no redirects to other hosts, no private IP addresses, browser CORS preflight (`OPTIONS`) and `POST` access from `https://heartdapp.github.io`, and no domain on [MetaMask's phishing list](https://github.com/MetaMask/eth-phishing-detect), including links in error messages.

An endpoint that is down shows as skipped with a warning. The audit fails if fewer than two endpoints agree on a block, because nothing could be checked. To add an endpoint, add it to the registry and the audit covers it.

It is a snapshot: an endpoint could behave during the audit and lie later, or lie only to some callers.

## Origin

`src/core`, `src/ethereum` and their tests are copied from [bloxwap/smart-rpc](https://github.com/bloxwap/smart-rpc) at commit `0187b33d94e35ab469033505e2321e9c1395757c` (0.10.4), under the MIT license in `LICENSE`. The other chains and the HyperEVM-only code were removed. Biome skips those directories so they stay easy to compare with upstream.

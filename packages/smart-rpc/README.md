# @heartican/smart-rpc

JSON-RPC routing for Ethereum and PulseChain: endpoint scoring, failover, chain-identity checks, caching, reorg handling and rate-limit budgets.

```ts
import { createSmartRpc } from "@heartican/smart-rpc";
import { ethereum } from "@heartican/smart-rpc/ethereum";
import { pulsechain } from "@heartican/smart-rpc/pulsechain";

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
import { createProviders } from "@heartican/smart-rpc";

const providers = createProviders({
  alchemy: process.env.ALCHEMY_API_KEY, // Ethereum
  thirdweb: process.env.THIRDWEB_CLIENT_ID, // Ethereum and PulseChain
});

ethereum({ providers });
pulsechain({ providers });
```

Alchemy, dRPC, Dwellir and OnFinality cover Ethereum only.

## PulseChain defaults

| Endpoint                        | Old state | Logs | Filters        | Notes                                                                         |
| ------------------------------- | --------- | ---- | -------------- | ----------------------------------------------------------------------------- |
| `rpc.pulsechain.com`            | Yes       | Yes  | No             | Not used for the `pending` tag, which it answers with an old block            |
| `pulsechain-rpc.publicnode.com` | No        | Yes  | Yes            |                                                                               |
| `builder.pulsonic.cloud/rpc`    | No        | Yes  | No             | No `eth_getBlockReceipts`                                                     |
| `rpc.pulsechainrpc.com`         | No        | No   | No log filters | Log reads hang. Not in the public chain registry, and its operator is unknown |

Measured on 2026-12-30. Old state has a single source, so reads at old blocks fail if `rpc.pulsechain.com` is down.

## Origin

`src/core`, `src/ethereum` and their tests are copied from [bloxwap/smart-rpc](https://github.com/bloxwap/smart-rpc) at commit `0187b33d94e35ab469033505e2321e9c1395757c` (0.10.4), under the MIT license in [LICENSE](LICENSE). The other chains and the HyperEVM-only code were removed. Biome skips those directories so they stay easy to compare with upstream.

---
title: The contracts package
description: The token list, contract index, ABIs and logos in packages/contracts, and how to add to them.
---

`packages/contracts` has the contracts for HEX, Hedron, Icosa, Communis, Maximus, PulseX and the PulseChain bridge on Ethereum (1) and PulseChain (369), plus the tokens and pools used to price them, and the exchanges that swaps go through: Uniswap on Ethereum, PulseX and 9mm on PulseChain.

| Path                                                        | What it is                                                                                            |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `src/tokens.json`                                           | ERC-20s in the [Uniswap token list](https://github.com/Uniswap/token-lists) format                    |
| `src/contracts.json`                                        | Every contract: the ERC-20s, NFTs, pools, exchanges, bridge, Diamond Hands and Multicall3             |
| `src/abis/`                                                 | ABIs, typed for viem                                                                                  |
| `blockchains/<chain>/assets/<address>/logo.png`, `logo.svg` | Logos, laid out like [Uniswap/assets](https://github.com/Uniswap/assets) but with lowercase addresses |
| `blockchains/<chain>/info/logo.png`, `logo.svg`             | ETH and PLS logos                                                                                     |

```ts
import {
	getContract,
	getLogoPath,
	getToken,
	tokenList,
} from "@heartdapp/contracts";
import { hexAbi } from "@heartdapp/contracts/abis";

const hex = getToken(369, "0x2b591e99afE9f32eAA6214f7B7629768c40Eeb39"); // any case
getContract(369, hex.address).abi; // "hex", exported as hexAbi
getLogoPath(369, hex.address, "svg"); // blockchains/pulsechain/assets/0x2b59…/logo.svg
```

## Things to know

- **Addresses are lowercase everywhere.** The token list schema accepts this, although it suggests checksummed addresses. Use viem's `getAddress` to checksum one for display.
- **Always look up by chain and address.** PulseChain forked Ethereum, so most contracts share an address, but not all: the PLSX address holds an unrelated contract on Ethereum.
- **Two PulseChain DAIs exist.** The list has DAI bridged from Ethereum (`0xefd7…`), not the forked copy at `0x6b17…`, which has lost its peg.
- **Bridged tokens are tagged `bridged`.** The bridge holds the original on the other chain. A bridged token often calls itself what a token already there is called, such as HEX, so the list names it eHEX (from Ethereum) or pHEX (from PulseChain). Its on-chain symbol is `symbol` in `contracts.json`.
- **Not every pool sets a price.** The site only swaps through the ones marked `swapOnly`. Prices come from the others, one deep pool for each token, so a thin pool can't move them.
- **`logoURI` points at `main` on GitHub**, so a new logo resolves only after it is pushed.
- **Every logo has a PNG.** COM, WETH, USDC, both DAIs and ETH have no SVG. WATER has no logo, because its makers never published one, so it has no `logoURI` either.

## Add a token

1. Add it to `src/tokens.json` and `src/contracts.json`, with its on-chain name.
2. Add `logo.png` (square, up to 256px) and, if there is one, `logo.svg`. List the formats in `logos`.
3. Add its ABI to `src/abis/` and `src/abis/index.ts` if it needs a new one.
4. Run `bun run verify:contracts`. It reports the `codeHash` to fill in. Copy that only once the explorer check passes.
5. Raise `version` and `timestamp` in `tokens.json`: minor for a new token, major for a removed one, patch for anything else.

`bun run test` checks the schema, the addresses and that the logo files match the index.

The [list of contracts](../) in these pages follows by itself. For the site, there is also [Demo](../../app/demo/#after-a-new-contract-token-or-action) to update.

## Sources

Names, symbols, decimals and pool tokens were read from both chains on 2026-12-30, and those of the exchanges and the `swapOnly` pools on 2026-12-31. ABIs come from verified source on Sourcify and the PulseChain explorer, except the reward distributor's: that contract is not verified on either, so its ABI is copied from heart-recovery. `HEX Stake Instance Implementation` is the code that every HSI runs. Only 9mm's HEX/WPLS pool is verified on PulseChain. Its others there use the ABI of its verified pool on Ethereum. Their bytecode is the same except for each pool's settings and the names of its callbacks. For proxies, the ABI is the implementation's.

HEX, PulseChain, Hedron, Icosa and Maximus logos come from the PulseChain Digital Assets brand kit. WETH, USDC and DAI come from Uniswap/assets.

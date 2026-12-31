# @heartdapp/contracts

Contracts for HEX, Hedron, Icosa, Communis, Maximus, PulseX and the PulseChain bridge on Ethereum (1) and PulseChain (369), plus the tokens and pools used to price them, and the exchanges that swaps go through: Uniswap on Ethereum, PulseX and 9mm on PulseChain.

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

## Verify

`bun run verify:contracts` compares every contract and ABI with what is on both chains, Etherscan and the PulseChain explorer. It exits with an error if anything differs or could not be checked, and usually takes under 20 seconds.

- **Not modified:** the deployed bytecode must match `codeHash`, on two RPC endpoints run by different operators. For a proxy, the implementation's address and bytecode must match too, so an upgrade fails the check until someone reviews it.
- **The right contract:** names, symbols, decimals, pool tokens and fees must match the chain.
- **The right ABI, says the explorer:** it must have verified the source, under the same contract name. Our ABI must be the same as the one there: every function, event, error and constructor, with the names and types of what goes in and comes out.
- **The right ABI, says the bytecode:** every function in our ABI must be in the code that runs. This doesn't depend on an explorer.
- **The project's own:** anyone can deploy a verified token called HEX, so something independent has to point to each token and NFT. See [below](#the-projects-own).

Ethereum uses Etherscan. Etherscan does not cover PulseChain, so that chain uses the PulseChain explorer. Neither needs an API key.

Everyone without a key shares Etherscan's limit of 20 calls a second, so it is sometimes busy. The tool retries for 45 seconds, then checks the remaining contracts on [Sourcify](https://sourcify.dev), which also verifies source against the deployed bytecode. Each line of the output names the explorer that answered.

Some contracts are verified on no explorer of their chain, and are marked `unverified`. For these, the bytecode must have exactly the functions in our ABI, and all of its events. That can't show what a function returns. The check fails once an explorer verifies one, as a reminder to remove the mark.

| `unverified`                                    | What else confirms it                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Diamond Hands reward distributors, both chains  | Nothing                                                                                   |
| 9mm's V3 pools on PulseChain, but one           | 9mm's verified pool on Ethereum, whose bytecode is the same except for settings and names |
| HEX Stake Instance Implementation on PulseChain | The same bytecode is verified on Ethereum                                                 |

### The project's own

The check starts from the tokens on CoinGecko's lists for [Ethereum](https://tokens.coingecko.com/ethereum/all.json) and [PulseChain](https://tokens.coingecko.com/pulsechain/all.json), by address and symbol. A token that no list has can have a page of the project's own instead, in `listedOn`, which has to contain its address. Only POLY needs that: Maximus gives its address on [poly.maximus.cash](https://poly.maximus.cash). From there, a contract is confirmed when:

- **A confirmed contract names it**, in its code or through a function. Hedron names the HSIs, Maximus Decimus names TEAM, TEAM names MAXI, and POLY names WATER. It doesn't count the other way around: a fake can name HEX too. Pools don't count either, because anyone can make one.
- **It is the same contract on the other chain**, at the same address with the same bytecode, from before PulseChain forked Ethereum.
- **The bridge made it**, and its record says which token it is a copy of. Both the bridge and the original have to be confirmed. The original must also be the one that the copy is named after.

A token that nothing confirms fails the check.

### When it runs

- **Every pull request and release** (`checks.yml`), with `--allow-outage`: a difference fails, but an explorer that doesn't answer is only a warning.
- **Every day** (`contracts.yml`), because a proxy such as USDC can change without a change here. There, a contract that could not be checked fails too.

The site has short ABIs of its own. `apps/web/tests/abis.test.ts` compares them with the ABIs here, at the addresses the site uses, and `tests/mock/copies.test.ts` compares the contracts Demo runs with `codeHash`.

## Sources

Names, symbols, decimals and pool tokens were read from both chains on 2026-12-30, and those of the exchanges and the `swapOnly` pools on 2026-12-31. ABIs come from verified source on Sourcify and the PulseChain explorer, except the reward distributor's: that contract is not verified on either, so its ABI is copied from heart-recovery. `HEX Stake Instance Implementation` is the code that every HSI runs. Only 9mm's HEX/WPLS pool is verified on PulseChain. Its others there use the ABI of its verified pool on Ethereum. Their bytecode is the same except for each pool's settings and the names of its callbacks. For proxies, the ABI is the implementation's.

HEX, PulseChain, Hedron, Icosa and Maximus logos come from the PulseChain Digital Assets brand kit. WETH, USDC and DAI come from Uniswap/assets.

## Add a token

1. Add it to `src/tokens.json` and `src/contracts.json`, with its on-chain name.
2. Add `logo.png` (square, up to 256px) and, if there is one, `logo.svg`. List the formats in `logos`.
3. Add its ABI to `src/abis/` and `src/abis/index.ts` if it needs a new one.
4. Run `bun run verify:contracts`. It reports the `codeHash` to fill in. Copy that only once the explorer check passes.
5. Add it to the Contracts table in the [root README](../../README.md#contracts).
6. Raise `version` and `timestamp` in `tokens.json`: minor for a new token, major for a removed one, patch for anything else.

`bun run test` checks the schema, the addresses and that the logo files match the index.

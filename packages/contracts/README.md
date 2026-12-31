# @heartican/contracts

Contracts for HEX, Hedron, Icosa, Communis, Maximus, PulseX and the PulseChain bridge on Ethereum (1) and PulseChain (369), plus the tokens and pools used to price them.

| Path                                                        | What it is                                                                                            |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `src/tokens.json`                                           | ERC-20s in the [Uniswap token list](https://github.com/Uniswap/token-lists) format                    |
| `src/contracts.json`                                        | Every contract: the ERC-20s, NFTs, pools, bridge, Diamond Hands and Multicall3                        |
| `src/abis/`                                                 | ABIs, typed for viem                                                                                  |
| `blockchains/<chain>/assets/<address>/logo.png`, `logo.svg` | Logos, laid out like [Uniswap/assets](https://github.com/Uniswap/assets) but with lowercase addresses |
| `blockchains/<chain>/info/logo.png`, `logo.svg`             | ETH and PLS logos                                                                                     |

```ts
import {
  getContract,
  getLogoPath,
  getToken,
  tokenList,
} from "@heartican/contracts";
import { hexAbi } from "@heartican/contracts/abis";

const hex = getToken(369, "0x2b591e99afE9f32eAA6214f7B7629768c40Eeb39"); // any case
getContract(369, hex.address).abi; // "hex", exported as hexAbi
getLogoPath(369, hex.address, "svg"); // blockchains/pulsechain/assets/0x2b59…/logo.svg
```

## Things to know

- **Addresses are lowercase everywhere.** The token list schema accepts this, although it suggests checksummed addresses. Use viem's `getAddress` to checksum one for display.
- **Always look up by chain and address.** PulseChain forked Ethereum, so most contracts share an address, but not all: the PLSX address holds an unrelated contract on Ethereum.
- **Two PulseChain DAIs exist.** The list has DAI bridged from Ethereum (`0xefd7…`), not the forked copy at `0x6b17…`, which has lost its peg.
- **Bridged tokens are tagged `bridged`.** The bridge holds the original on the other chain. A bridged token often calls itself what a token already there is called, such as HEX, so the list names it eHEX (from Ethereum) or pHEX (from PulseChain). Its on-chain symbol is `symbol` in `contracts.json`.
- **`logoURI` points at `main` on GitHub**, so a new logo resolves only after it is pushed.
- **Every logo has a PNG.** COM, WETH, USDC, both DAIs and ETH have no SVG.

## Verify

`bun run verify:contracts` checks every contract and exits with an error if anything differs or could not be checked. It takes up to a minute.

- **Not modified:** the deployed bytecode must match `codeHash`, on two RPC endpoints run by different operators. For a proxy, the implementation's address and bytecode must match too, so an upgrade fails the check until someone reviews it.
- **The right contract:** names, symbols, decimals, pool tokens and fees must match the chain.
- **Verified source:** the block explorer must have verified the source, under the same contract name and with the same functions and events as our ABI.

Ethereum uses Etherscan. Etherscan does not cover PulseChain, so that chain uses the PulseChain explorer. Neither needs an API key.

Everyone without a key shares Etherscan's limit of 20 calls a second, so it is sometimes busy. The tool retries for 45 seconds, then checks the remaining contracts on [Sourcify](https://sourcify.dev), which also verifies source against the deployed bytecode. Each line of the output names the explorer that answered.

The four Diamond Hands reward distributors are verified on neither explorer, and neither are 9mm's V3 pools on PulseChain. They are marked `unverified`: their bytecode is still checked, but nothing confirms their source. The check fails once an explorer verifies them, as a reminder to remove the mark.

## Sources

Names, symbols, decimals and pool tokens were read from both chains on 2026-12-30. ABIs come from verified source on Sourcify and the PulseChain explorer, except the reward distributor's: that contract is not verified on either, so its ABI is copied from heart-recovery. 9mm's pools on PulseChain use the ABI of its verified pool on Ethereum. Their bytecode is the same except for each pool's settings and the names of its callbacks. For proxies, the ABI is the implementation's.

HEX, PulseChain, Hedron, Icosa and Maximus logos come from the PulseChain Digital Assets brand kit. WETH, USDC and DAI come from Uniswap/assets.

## Add a token

1. Add it to `src/tokens.json` and `src/contracts.json`, with its on-chain name.
2. Add `logo.png` (square, up to 256px) and, if there is one, `logo.svg`. List the formats in `logos`.
3. Add its ABI to `src/abis/` and `src/abis/index.ts` if it needs a new one.
4. Run `bun run verify:contracts`. It reports the `codeHash` to fill in. Copy that only once the explorer check passes.
5. Add it to the Contracts table in the [root README](../../README.md#contracts).
6. Raise `version` and `timestamp` in `tokens.json`: minor for a new token, major for a removed one, patch for anything else.

`bun run test` checks the schema, the addresses and that the logo files match the index.

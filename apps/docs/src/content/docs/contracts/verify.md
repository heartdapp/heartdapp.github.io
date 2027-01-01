---
title: How contracts are verified
description: How the site knows that a contract is unmodified, has the right ABI, and is the project's own.
---

`bun run verify:contracts` compares every contract and ABI with what is on both chains, Etherscan and the PulseChain explorer. It exits with an error if anything differs or could not be checked, and usually takes under 20 seconds.

- **Not modified:** the deployed bytecode must match `codeHash`, on two RPC endpoints run by different operators. For a proxy, the implementation's address and bytecode must match too, so an upgrade fails the check until someone reviews it.
- **The right contract:** names, symbols, decimals, pool tokens and fees must match the chain.
- **The right ABI, says the explorer:** it must have verified the source, under the same contract name. Our ABI must be the same as the one there: every function, event, error and constructor, with the names and types of what goes in and comes out.
- **The right ABI, says the bytecode:** every function in our ABI must be in the code that runs. This doesn't depend on an explorer.
- **The project's own:** anyone can deploy a verified token called HEX, so something independent has to point to each token and NFT. See [below](#the-projects-own).

Ethereum uses Etherscan. Etherscan does not cover PulseChain, so that chain uses the PulseChain explorer. Neither needs an API key.

Everyone without a key shares Etherscan's rate limit, so it is sometimes busy or hourly-capped. The tool retries for up to 45 seconds (or fails fast on an hourly/daily cap), then checks the remaining contracts on [Sourcify](https://sourcify.dev) and falls back to [Routescan](https://routescan.io) for any contracts Sourcify does not cover. Each line of the output names the explorer that answered.

## Not verified by any explorer

Some contracts are verified on no explorer of their chain. They are marked `unverified`, and have a cross in [the list](../). For these, the bytecode must have exactly the functions in our ABI, and all of its events. That can't show what a function returns. The check fails once an explorer verifies one, as a reminder to remove the mark.

| `unverified`                                    | What else confirms it                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Diamond Hands reward distributors, both chains  | Nothing                                                                                   |
| 9mm's V3 pools on PulseChain, but one           | 9mm's verified pool on Ethereum, whose bytecode is the same except for settings and names |
| HEX Stake Instance Implementation on PulseChain | The same bytecode is verified on Ethereum                                                 |

## The project's own

The check starts from the tokens on CoinGecko's lists for [Ethereum](https://tokens.coingecko.com/ethereum/all.json) and [PulseChain](https://tokens.coingecko.com/pulsechain/all.json), by address and symbol. A token that no list has can have a page of the project's own instead, in `listedOn`, which has to contain its address. Only POLY needs that: Maximus gives its address on [poly.maximus.cash](https://poly.maximus.cash). From there, a contract is confirmed when:

- **A confirmed contract names it**, in its code or through a function. Hedron names the HSIs, Maximus Decimus names TEAM, TEAM names MAXI, and POLY names WATER. It doesn't count the other way around: a fake can name HEX too. Pools don't count either, because anyone can make one.
- **It is the same contract on the other chain**, at the same address with the same bytecode, from before PulseChain forked Ethereum.
- **The bridge made it**, and its record says which token it is a copy of. Both the bridge and the original have to be confirmed. The original must also be the one that the copy is named after.

A token that nothing confirms fails the check.

## When it runs

- **Every pull request and release** (`checks.yml`), with `--allow-outage`: a difference fails, but an explorer that doesn't answer is only a warning.
- **Every day** (`contracts.yml`), because a proxy such as USDC can change without a change here. There, a contract that could not be checked fails too.

The site has short ABIs of its own. `apps/web/tests/abis.test.ts` compares them with the ABIs here, at the addresses the site uses, and `tests/mock/copies.test.ts` compares the contracts Demo runs with `codeHash`.

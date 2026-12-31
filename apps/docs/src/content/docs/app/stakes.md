---
title: Stakes
description: What each kind of stake can do, and how the site puts its transactions together.
---

Stakes are read from HEX, Hedron, Icosa, Communis, Maximus and Diamond Hands in `apps/web/src/lib/stake-reads.ts`, with what they have earned, less any late penalty. Every stake opens a screen of its own, with all there is to know about it and only what can be done with it now.

In Live the actions are previews, because it only reads. In [Demo](../demo/), the wallet can:

| Stakes                        | Start, from the token's row                                 | On the row of its stakes                                                                                                     |
| ----------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| HEX                           | For 1 to 5,555 days, held by the wallet or by Hedron (HSI)  | End, mint Hedron, mint Communis. An HSI can also become an NFT and back, be sold to Icosa as one, or back a loan from Hedron |
| HDRN, ICSA                    | With Icosa, which adds it to the wallet's one stake of each | End, also the NFT stakes from Icosa's launch                                                                                 |
| DECI, LUCKY, TRIO, BASE, TEAM | For the pool's next stake                                   | End all or part, claim rewards, extend or restake                                                                            |
| COM                           | Only as it is minted from a HEX stake                       | End all or part, claim its bonus                                                                                             |

ETH and PLS can be wrapped, and WETH and WPLS unwrapped.

## When a HEX stake is over

What is left to do is numbered: mint Communis, mint Hedron, then end it. Ending it gives up all it could still mint, so that comes last.

## How a transaction is made

- **Every action is a single call**, put together by `callOf` in `apps/web/src/lib/stake-actions.ts`. It is simulated first, so one that would fail never reaches the wallet.
- **A contract that takes tokens is allowed exactly that amount.**
- **Before a stake is ended**, the drawer shows what it pays and costs by the contract's own rules, and what it could still mint.
- **While a transaction waits for its block**, the brand's colors run around the edge of the page (`apps/web/src/components/edge-glow.tsx`).

Each call the site can send also has a description in words, which wallets with [clear signing](../../packages/clear-signing/) can show instead of raw data. The tests fail if one is missing. Wallets only use them once the public registry has them, and nothing has been submitted yet.

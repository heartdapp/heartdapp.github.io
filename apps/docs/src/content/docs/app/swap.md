---
title: Swap
description: How the site finds a way through the exchanges, and what it refuses.
---

:::note
Swap works in [Demo](../demo/) only.
:::

Swap trades a token for another on the same chain, directly on its exchanges: Uniswap on Ethereum, PulseX and 9mm on PulseChain (`apps/web/src/lib/swap.ts`). No other server is involved. The page reads the pools in `packages/contracts`, tries every way through up to four of them, and asks again with every block.

- **The swap is one call to the exchange's own router**, which may take exactly that amount of the token. It fails, and nothing is swapped, if it would pay less than the slippage setting allows or takes longer than 20 minutes.
- **The fee shown is what the pools keep.** The site takes none.
- **Some tokens hardly trade.** From 5% on, the page says how much worse the amount makes the price. From 50% on, it refuses.

## What can't be swapped

Nobody trades these, so there is nothing to swap them with:

- On Ethereum: BASE, INC, WATER, and most of the copies of PulseChain's tokens.
- On PulseChain: WATER, and Ethereum's TEAM and WATER.

TEAM can be bought on Ethereum but not sold, because its only pool there has almost no DAI left.

All of them can be sent, and the copies can go back over the [bridge](../send/#over-the-bridge).

---
title: Demo and Live
description: The mock chains behind Demo, and why Live only reads.
---

The Demo / Live switch at the bottom of the menu swaps the real chains for a mock Ethereum and a mock PulseChain, and the real wallets for a made-up one. A badge in the header says so, and the page says "DEMO" in yellow beside the balance and the block numbers.

:::caution[Only Demo can send transactions]
Live is read-only: it shows balances, stakes, prices and transfers, and never asks a wallet to sign or send anything. Everything that sends goes through `apps/web/src/lib/wallet.ts`, which refuses on the real chains, and a test fails if anything goes around it. To let Live send again, set `LIVE_SENDS` there to `true`.
:::

## How it works

Both chains run in the browser, in a web worker (`apps/web/src/mock/worker.ts`), on [ZEVM](https://www.npmjs.com/package/@evmts/zevm), the engine of [TEVM](https://www.tevm.sh) 2. TEVM's own package isn't used, because its latest release doesn't bundle for browsers and has dependencies with known vulnerabilities.

- **The contracts are the real ones.** `apps/web/src/mock/state` has the code of [every contract](../../contracts/) in `packages/contracts`, and the storage they need, copied from both chains at one block. The rest of the site can't tell the difference: it reads and simulates the same calls, and sends the same transactions, in Demo as in Live.
- **The wallet has everything.** It is worth about $20,000, and holds every token, every kind of stake in every state, HSIs that are NFTs or behind a loan, and two transfers on the bridge. Its stakes were started through the contracts, and those that take years were then moved back in time in the contracts' storage (`apps/web/mock-chains/past.ts`).
- **Time goes on.** Each chain makes blocks at its real pace, every 12 seconds on Ethereum and every 10 on PulseChain, so a transaction waits for the next one. The bridge's validators are replaced by five mock ones, which sign what crosses after 65 blocks, as the real ones do. That takes about 14 minutes to PulseChain and 12 to Ethereum.
- **Nothing leaves the page.** No wallet or server is asked for anything, apart from the site for its own files. Reloading starts over. Connecting or adding a wallet switches back to Live.

## After a new contract, token or action

A storage slot that isn't in the copies reads as zero. To keep that from going unnoticed, `apps/web/mock-chains/everything.ts` does all there is to do on the site and compares the outcome with what the page said. The tests run it on the copies, and fail if anything is missing.

1. Add the new thing to `everything.ts`.
2. Run `bun run mock:build` in `apps/web`. It copies both chains again as they are now, and takes a few minutes.

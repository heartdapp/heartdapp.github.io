---
title: Run it
description: Install Heartdapp, start it, and find out what went wrong.
---

It needs [Bun](https://bun.sh) 1.4 or later, and [Node](https://nodejs.org) 22.23.4 or later.

```sh
bun install
bun run dev
```

The site is at http://localhost:5555/. These pages are at http://localhost:5555/docs, which goes on to their own server on port 5557. Both follow the files as they change. Both run in Turborepo's terminal UI, which has a log for each.

Search only works in a build of these pages, not while they run this way.

## Find out what went wrong

- **Use Demo.** The switch at the bottom of the menu swaps both chains for [mock ones](../app/demo/) that run in the browser. Every token, stake and action is there, and nothing costs anything.
- **Run one test file.** `bun run test stakes` in `apps/web` runs the test files with "stakes" in their name.
- **Compare with the chain.** If a number looks wrong, `bun run verify:contracts` says whether a contract changed, and `bun run audit:rpc` whether an RPC endpoint returns false data.
- **Look for blocked requests.** If the browser's console says that something was refused, it may be missing from the page's [security policy](../security/).

## Every command

| Command                    | What it does                                                                                                         |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `bun run dev`              | Runs the site and these pages                                                                                        |
| `bun run build`            | Builds everything                                                                                                    |
| `bun run test`             | Runs all the tests                                                                                                   |
| `bun run coverage`         | Runs them too, and says how much of the code they run                                                                |
| `bun run typecheck`        | Checks the types                                                                                                     |
| `bun run lint`             | Checks the style. `bun run format` fixes what it can                                                                 |
| `bun run verify:contracts` | Checks the [contracts and ABIs](../contracts/verify/) against both chains, Etherscan and the PulseChain explorer     |
| `bun run audit:rpc`        | Checks the live [RPC endpoints](../packages/smart-rpc/#security-audit) for false data                                |
| `bun run audit:deps`       | Checks dependencies for known vulnerabilities                                                                        |
| `bun run audit:osv`        | Checks them against [osv.dev](https://osv.dev) too. Needs `brew install osv-scanner`                                 |
| `bun run mock:build`       | In `apps/web`, copies both chains again for [Demo](../app/demo/#after-a-new-contract-token-or-action). Takes minutes |

## WalletConnect

WalletConnect needs a project ID from [Reown](https://dashboard.walletconnect.com). Copy `apps/web/.env.example` to `apps/web/.env` and set it there. Without one, WalletConnect is hidden.

## Write in these pages

Each page is a Markdown file in `apps/docs/src/content/docs`. A new one also needs a place in the sidebar, in `apps/docs/astro.config.ts`. Link to other pages with relative links, such as `../develop/`, so that they work wherever the site is.

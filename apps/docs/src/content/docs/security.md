---
title: Security
description: What the page may contact, who may frame it, and what it may send.
---

- **Live can't send anything.** It never asks a wallet to sign or send. `apps/web/src/lib/wallet.ts` [refuses on the real chains](../app/demo/), and a test fails if anything goes around it.
- **The page only contacts servers on a list.** It has a content security policy in `apps/web/astro.config.ts`. A new server, such as another RPC endpoint, must be added there or the browser blocks it.
- **Only Safe may show the page in a frame**, which `apps/web/src/lib/frame.ts` enforces.
- **RPC endpoints are checked for false data**, before each release and on every pull request. See the [security audit](../packages/smart-rpc/#security-audit).
- **Contracts are compared with both chains** every day, along with whether each token is the project's own. See [how they are verified](../contracts/verify/).
- **Wallets are saved in the browser only**, in its local storage. They are addresses, never keys.

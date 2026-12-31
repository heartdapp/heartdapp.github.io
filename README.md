# heartican

A static site and an RPC library in a Turborepo. The site is at https://heartican.github.io/.

| Path                 | What it is                                   |
| -------------------- | -------------------------------------------- |
| `apps/web`           | Astro static site, deployed to GitHub Pages  |
| `packages/smart-rpc` | JSON-RPC routing for Ethereum and PulseChain |
| `packages/tsconfig`  | Shared TypeScript config                     |

## Develop

Needs Bun 1.4+ and Node 22.23.4+.

```sh
bun install
bun run dev        # runs in Turborepo's terminal UI
bun run build
bun run test
bun run audit:rpc  # checks the live RPC endpoints for false data
bun run audit:deps # checks dependencies for known vulnerabilities
bun run audit:osv  # checks them against osv.dev too (needs `brew install osv-scanner`)
bun run typecheck
bun run lint       # `bun run format` fixes what it can
```

### Wallets

The connect button lists installed wallets, Coinbase Wallet and WalletConnect, using wagmi. WalletConnect shows its QR code, or links to phone wallets, in the same drawer. It needs a project ID from [Reown](https://dashboard.walletconnect.com). Copy `apps/web/.env.example` to `apps/web/.env` and set it there. For the deployed site, set the `WALLETCONNECT_PROJECT_ID` repository variable. Without one, WalletConnect is hidden.

The page has a content security policy in `apps/web/astro.config.ts`. A new server, such as another RPC endpoint, must be added there or the browser blocks it.

## Deploy

Every push to `main` deploys to GitHub Pages once the checks and the RPC security audit pass. Pull requests run the same checks. The site URL and base path come from the repository's Pages settings, so custom domains need no code change.

# heartican

A static site, an RPC library and a contract index in a Turborepo. The site is at https://heartican.github.io/.

| Path                 | What it is                                   |
| -------------------- | -------------------------------------------- |
| `apps/web`           | Astro static site, deployed to GitHub Pages  |
| `packages/contracts` | Token list, contract index, ABIs and logos   |
| `packages/smart-rpc` | JSON-RPC routing for Ethereum and PulseChain |
| `packages/tsconfig`  | Shared TypeScript config                     |

## Contracts

| Icon                                                                                                                                           | Symbol | Address                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------- |
| <img src="packages/contracts/blockchains/ethereum/assets/0x2b591e99afe9f32eaa6214f7b7629768c40eeb39/logo.png" alt="" width="24" height="24">   | HEX    | `0x2b591e99afe9f32eaa6214f7b7629768c40eeb39` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x3819f64f282bf135d62168c1e513280daf905e06/logo.png" alt="" width="24" height="24">   | HDRN   | `0x3819f64f282bf135d62168c1e513280daf905e06` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xfc4913214444af5c715cc9f7b52655e788a569ed/logo.png" alt="" width="24" height="24">   | ICSA   | `0xfc4913214444af5c715cc9f7b52655e788a569ed` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x5a9780bfe63f3ec57f01b087cd65bd656c9034a8/logo.png" alt="" width="24" height="24">   | COM    | `0x5a9780bfe63f3ec57f01b087cd65bd656c9034a8` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x0d86eb9f43c57f6ff3bc9e23d8f9d82503f0e84b/logo.png" alt="" width="24" height="24">   | MAXI   | `0x0d86eb9f43c57f6ff3bc9e23d8f9d82503f0e84b` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x6b32022693210cd2cfc466b9ac0085de8fc34ea6/logo.png" alt="" width="24" height="24">   | DECI   | `0x6b32022693210cd2cfc466b9ac0085de8fc34ea6` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x6b0956258ff7bd7645aa35369b55b61b8e6d6140/logo.png" alt="" width="24" height="24">   | LUCKY  | `0x6b0956258ff7bd7645aa35369b55b61b8e6d6140` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xf55cd1e399e1cc3d95303048897a680be3313308/logo.png" alt="" width="24" height="24">   | TRIO   | `0xf55cd1e399e1cc3d95303048897a680be3313308` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xe9f84d418b008888a992ff8c6d22389c2c3504e0/logo.png" alt="" width="24" height="24">   | BASE   | `0xe9f84d418b008888a992ff8c6d22389c2c3504e0` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xb7c9e99da8a857ce576a830a9c19312114d9de02/logo.png" alt="" width="24" height="24">   | TEAM   | `0xb7c9e99da8a857ce576a830a9c19312114d9de02` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x9d93692e826a4bd9e903e2a27d7fbd1e116efdad/logo.png" alt="" width="24" height="24">   | POLY   | `0x9d93692e826a4bd9e903e2a27d7fbd1e116efdad` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x8bd3d1472a656e312e94fb1bbdd599b8c51d18e3/logo.png" alt="" width="24" height="24">   | HSI    | `0x8bd3d1472a656e312e94fb1bbdd599b8c51d18e3` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2/logo.png" alt="" width="24" height="24">   | WETH   | `0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48/logo.png" alt="" width="24" height="24">   | USDC   | `0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x6b175474e89094c44da98b954eedeac495271d0f/logo.png" alt="" width="24" height="24">   | DAI    | `0x6b175474e89094c44da98b954eedeac495271d0f` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x95b303987a60c71504d99aa1b13b4da07b0790ab/logo.png" alt="" width="24" height="24"> | PLSX   | `0x95b303987a60c71504d99aa1b13b4da07b0790ab` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x2fa878ab3f87cc1c9737fc071108f904c0b0c95d/logo.png" alt="" width="24" height="24"> | INC    | `0x2fa878ab3f87cc1c9737fc071108f904c0b0c95d` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xa1077a294dde1b09bb078844df40758a5d0f9a27/logo.png" alt="" width="24" height="24"> | WPLS   | `0xa1077a294dde1b09bb078844df40758a5d0f9a27` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xefd766ccb38eaf1dfd701853bfce31359239f305/logo.png" alt="" width="24" height="24"> | DAI    | `0xefd766ccb38eaf1dfd701853bfce31359239f305` |

WETH, USDC and DAI (`0x6b17…`) are listed on Ethereum only. PLSX, INC, WPLS and DAI (`0xefd7…`) are on PulseChain only. The rest have the same address on both. Contracts without an icon are in [`contracts.json`](packages/contracts/src/contracts.json).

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
bun run verify:contracts  # checks the contracts against both chains and Etherscan
bun run typecheck
bun run lint       # `bun run format` fixes what it can
```

### Wallets

The header button opens a menu. Its connect screen lists installed wallets, Coinbase Wallet and WalletConnect, using wagmi. WalletConnect shows its QR code, or links to phone wallets, in the same drawer. It needs a project ID from [Reown](https://dashboard.walletconnect.com). Copy `apps/web/.env.example` to `apps/web/.env` and set it there. For the deployed site, set the `WALLETCONNECT_PROJECT_ID` repository variable. Without one, WalletConnect is hidden.

Wallets can also be saved by address, ENS name or QR code. They are kept in the browser's local storage, along with the settings. The balance and the asset list cover the connected wallet and the saved ones.

Clicking an asset shows its chains and stakes. Stakes are read from HEX, Hedron, Icosa, Communis, Maximus and Diamond Hands in `apps/web/src/lib/stake-reads.ts`. Balances count them with what they have earned, less any late penalty. Everything is valued at its market price, from the pools in `packages/contracts/src/contracts.json`. That includes Maximus tokens, which can trade for less than the HEX behind them.

The page has a content security policy in `apps/web/astro.config.ts`. A new server, such as another RPC endpoint, must be added there or the browser blocks it.

## Deploy

Every push to `main` deploys to GitHub Pages once the checks and the RPC security audit pass. Pull requests run the same checks. The site URL and base path come from the repository's Pages settings, so custom domains need no code change.

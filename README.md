<div align="center">

# Heartican

### Track, stake and bridge HEX on Ethereum and PulseChain. [Open the site](https://heartican.github.io/).

<!-- Each check is one job of checks.yml, as it last ran on main. A renamed job needs its new name here. It also sends the coverage to Codecov. -->

[![Deploy](https://img.shields.io/github/actions/workflow/status/heartican/heartican.github.io/deploy.yml?branch=main&label=deploy&style=flat-square)](https://github.com/heartican/heartican.github.io/actions/workflows/deploy.yml?query=branch%3Amain)
[![Unit tests](https://img.shields.io/github/check-runs/heartican/heartican.github.io/main?nameFilter=checks%20%2F%20Lint%2C%20types%2C%20tests%2C%20build&label=unit%20tests&style=flat-square)](https://github.com/heartican/heartican.github.io/actions/workflows/deploy.yml?query=branch%3Amain)
[![Test coverage](https://img.shields.io/codecov/c/github/heartican/heartican.github.io/main?label=test%20coverage&style=flat-square)](https://app.codecov.io/gh/heartican/heartican.github.io)
[![RPC security audit](https://img.shields.io/github/check-runs/heartican/heartican.github.io/main?nameFilter=checks%20%2F%20RPC%20security%20audit&label=RPC%20security%20audit&style=flat-square)](https://github.com/heartican/heartican.github.io/actions/workflows/deploy.yml?query=branch%3Amain)
[![Dependency audit](https://img.shields.io/github/check-runs/heartican/heartican.github.io/main?nameFilter=checks%20%2F%20Dependency%20audit&label=dependency%20audit&style=flat-square)](https://github.com/heartican/heartican.github.io/actions/workflows/deploy.yml?query=branch%3Amain)
[![OSV-Scanner](https://img.shields.io/github/check-runs/heartican/heartican.github.io/main?nameFilter=checks%20%2F%20OSV%20scan&label=OSV-Scanner&style=flat-square)](https://google.github.io/osv-scanner/)

</div>

## Packages

| Path                     | What it is                                            |
| ------------------------ | ----------------------------------------------------- |
| `apps/web`               | Astro static site, deployed to GitHub Pages           |
| `packages/clear-signing` | What a wallet can show for each transaction, in words |
| `packages/contracts`     | Token list, contract index, ABIs and logos            |
| `packages/smart-rpc`     | JSON-RPC routing for Ethereum and PulseChain          |
| `packages/tsconfig`      | Shared TypeScript config                              |

## Contracts

- ✅ A block explorer has the contract's source code, it matches what is on the chain, and the contract is the project's own, not another by the same name.
- ❌ No explorer has the source code.

`bun run verify:contracts` checks all of this every day, and [its README](packages/contracts/README.md#verify) says how, and what else is known about the ones marked ❌.

<details>
<summary>Ethereum: 29 tokens</summary>

| Icon                                                                                                                                         | Symbol | Verified | Address                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | -------------------------------------------- |
| <img src="packages/contracts/blockchains/ethereum/assets/0x2b591e99afe9f32eaa6214f7b7629768c40eeb39/logo.png" alt="" width="24" height="24"> | HEX    | ✅       | `0x2b591e99afe9f32eaa6214f7b7629768c40eeb39` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x3819f64f282bf135d62168c1e513280daf905e06/logo.png" alt="" width="24" height="24"> | HDRN   | ✅       | `0x3819f64f282bf135d62168c1e513280daf905e06` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xfc4913214444af5c715cc9f7b52655e788a569ed/logo.png" alt="" width="24" height="24"> | ICSA   | ✅       | `0xfc4913214444af5c715cc9f7b52655e788a569ed` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x5a9780bfe63f3ec57f01b087cd65bd656c9034a8/logo.png" alt="" width="24" height="24"> | COM    | ✅       | `0x5a9780bfe63f3ec57f01b087cd65bd656c9034a8` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x0d86eb9f43c57f6ff3bc9e23d8f9d82503f0e84b/logo.png" alt="" width="24" height="24"> | MAXI   | ✅       | `0x0d86eb9f43c57f6ff3bc9e23d8f9d82503f0e84b` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x6b32022693210cd2cfc466b9ac0085de8fc34ea6/logo.png" alt="" width="24" height="24"> | DECI   | ✅       | `0x6b32022693210cd2cfc466b9ac0085de8fc34ea6` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x6b0956258ff7bd7645aa35369b55b61b8e6d6140/logo.png" alt="" width="24" height="24"> | LUCKY  | ✅       | `0x6b0956258ff7bd7645aa35369b55b61b8e6d6140` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xf55cd1e399e1cc3d95303048897a680be3313308/logo.png" alt="" width="24" height="24"> | TRIO   | ✅       | `0xf55cd1e399e1cc3d95303048897a680be3313308` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xe9f84d418b008888a992ff8c6d22389c2c3504e0/logo.png" alt="" width="24" height="24"> | BASE   | ✅       | `0xe9f84d418b008888a992ff8c6d22389c2c3504e0` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xb7c9e99da8a857ce576a830a9c19312114d9de02/logo.png" alt="" width="24" height="24"> | TEAM   | ✅       | `0xb7c9e99da8a857ce576a830a9c19312114d9de02` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x9d93692e826a4bd9e903e2a27d7fbd1e116efdad/logo.png" alt="" width="24" height="24"> | POLY   | ✅       | `0x9d93692e826a4bd9e903e2a27d7fbd1e116efdad` |
|                                                                                                                                              | WATER  | ✅       | `0x77172400cc10e2747bcbf78ae0c7fa8ed8e71783` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x8bd3d1472a656e312e94fb1bbdd599b8c51d18e3/logo.png" alt="" width="24" height="24"> | HSI    | ✅       | `0x8bd3d1472a656e312e94fb1bbdd599b8c51d18e3` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2/logo.png" alt="" width="24" height="24"> | WETH   | ✅       | `0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48/logo.png" alt="" width="24" height="24"> | USDC   | ✅       | `0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x6b175474e89094c44da98b954eedeac495271d0f/logo.png" alt="" width="24" height="24"> | DAI    | ✅       | `0x6b175474e89094c44da98b954eedeac495271d0f` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x46f6e9bbcce8638b20ebbc83d33a2b5bfa9b7894/logo.png" alt="" width="24" height="24"> | pHEX   | ✅       | `0x46f6e9bbcce8638b20ebbc83d33a2b5bfa9b7894` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xa882606494d86804b5514e07e6bd2d6a6ee6d68a/logo.png" alt="" width="24" height="24"> | WPLS   | ✅       | `0xa882606494d86804b5514e07e6bd2d6a6ee6d68a` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x52eb1cc878c40c436de5f70ef7ddc28b12e66a50/logo.png" alt="" width="24" height="24"> | pHDRN  | ✅       | `0x52eb1cc878c40c436de5f70ef7ddc28b12e66a50` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x958bdc87c1491aefefc2525d3c282a77b0828765/logo.png" alt="" width="24" height="24"> | pICSA  | ✅       | `0x958bdc87c1491aefefc2525d3c282a77b0828765` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x209b3e21b661b6d4d7da6366f6aef477e7c51519/logo.png" alt="" width="24" height="24"> | pCOM   | ✅ \*    | `0x209b3e21b661b6d4d7da6366f6aef477e7c51519` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x6b66af50649801ebe8f00d5f9016b9f76b420dbb/logo.png" alt="" width="24" height="24"> | pMAXI  | ✅       | `0x6b66af50649801ebe8f00d5f9016b9f76b420dbb` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x1809e6dcdd11203a923d7cc4773a5c08ab7e1f1c/logo.png" alt="" width="24" height="24"> | pDECI  | ✅ \*    | `0x1809e6dcdd11203a923d7cc4773a5c08ab7e1f1c` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xe64a92b95c764411a070a0213c4df0b11a95e9b5/logo.png" alt="" width="24" height="24"> | pLUCKY | ✅ \*    | `0xe64a92b95c764411a070a0213c4df0b11a95e9b5` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x7f63be6483749db62cdf5a37b16e6d587be00e21/logo.png" alt="" width="24" height="24"> | pTRIO  | ✅       | `0x7f63be6483749db62cdf5a37b16e6d587be00e21` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x91ae2cbb9c132b5e1e8eb4bf62aa1cd142a6dc37/logo.png" alt="" width="24" height="24"> | pBASE  | ✅       | `0x91ae2cbb9c132b5e1e8eb4bf62aa1cd142a6dc37` |
| <img src="packages/contracts/blockchains/ethereum/assets/0xa53d1243e13be8956b4adba6bfdd026dadd97655/logo.png" alt="" width="24" height="24"> | pPOLY  | ✅       | `0xa53d1243e13be8956b4adba6bfdd026dadd97655` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x4ac429a7cdf2b533e2c0cff1b017f2c344e864e2/logo.png" alt="" width="24" height="24"> | PLSX   | ✅       | `0x4ac429a7cdf2b533e2c0cff1b017f2c344e864e2` |
| <img src="packages/contracts/blockchains/ethereum/assets/0x30b818b381e5b7fd7172f097a11b3b23656d4403/logo.png" alt="" width="24" height="24"> | INC    | ✅       | `0x30b818b381e5b7fd7172f097a11b3b23656d4403` |

\* Not confirmed at this address yet. Its bytecode is the same as pHEX's and the other copies' here, whose source is verified.

| Not a token              | Verified | Address                                      |
| ------------------------ | -------- | -------------------------------------------- |
| BASE Reward Distributor  | ❌       | `0x4c03598b0347c571c71b440f8ebd522553a2cb1b` |
| TRIO Reward Distributor  | ❌       | `0xa5dc9ae34ab52d877a5727d106e36318aa59e50b` |
| LUCKY Reward Distributor | ❌       | `0x9f17805c3713a2cf3e710aa7dce5a2cfb74e9972` |
| DECI Reward Distributor  | ❌       | `0x9844b2bd1e05f04a173edf6ee4cc83d52350b664` |

</details>

<details>
<summary>PulseChain: 31 tokens</summary>

| Icon                                                                                                                                           | Symbol | Verified | Address                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------- | -------------------------------------------- |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x2b591e99afe9f32eaa6214f7b7629768c40eeb39/logo.png" alt="" width="24" height="24"> | HEX    | ✅       | `0x2b591e99afe9f32eaa6214f7b7629768c40eeb39` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x3819f64f282bf135d62168c1e513280daf905e06/logo.png" alt="" width="24" height="24"> | HDRN   | ✅       | `0x3819f64f282bf135d62168c1e513280daf905e06` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xfc4913214444af5c715cc9f7b52655e788a569ed/logo.png" alt="" width="24" height="24"> | ICSA   | ✅       | `0xfc4913214444af5c715cc9f7b52655e788a569ed` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x5a9780bfe63f3ec57f01b087cd65bd656c9034a8/logo.png" alt="" width="24" height="24"> | COM    | ✅       | `0x5a9780bfe63f3ec57f01b087cd65bd656c9034a8` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x0d86eb9f43c57f6ff3bc9e23d8f9d82503f0e84b/logo.png" alt="" width="24" height="24"> | MAXI   | ✅       | `0x0d86eb9f43c57f6ff3bc9e23d8f9d82503f0e84b` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x6b32022693210cd2cfc466b9ac0085de8fc34ea6/logo.png" alt="" width="24" height="24"> | DECI   | ✅       | `0x6b32022693210cd2cfc466b9ac0085de8fc34ea6` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x6b0956258ff7bd7645aa35369b55b61b8e6d6140/logo.png" alt="" width="24" height="24"> | LUCKY  | ✅       | `0x6b0956258ff7bd7645aa35369b55b61b8e6d6140` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xf55cd1e399e1cc3d95303048897a680be3313308/logo.png" alt="" width="24" height="24"> | TRIO   | ✅       | `0xf55cd1e399e1cc3d95303048897a680be3313308` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xe9f84d418b008888a992ff8c6d22389c2c3504e0/logo.png" alt="" width="24" height="24"> | BASE   | ✅       | `0xe9f84d418b008888a992ff8c6d22389c2c3504e0` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xb7c9e99da8a857ce576a830a9c19312114d9de02/logo.png" alt="" width="24" height="24"> | TEAM   | ✅       | `0xb7c9e99da8a857ce576a830a9c19312114d9de02` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x9d93692e826a4bd9e903e2a27d7fbd1e116efdad/logo.png" alt="" width="24" height="24"> | POLY   | ✅       | `0x9d93692e826a4bd9e903e2a27d7fbd1e116efdad` |
|                                                                                                                                                | WATER  | ✅       | `0x77172400cc10e2747bcbf78ae0c7fa8ed8e71783` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x8bd3d1472a656e312e94fb1bbdd599b8c51d18e3/logo.png" alt="" width="24" height="24"> | HSI    | ✅       | `0x8bd3d1472a656e312e94fb1bbdd599b8c51d18e3` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x95b303987a60c71504d99aa1b13b4da07b0790ab/logo.png" alt="" width="24" height="24"> | PLSX   | ✅       | `0x95b303987a60c71504d99aa1b13b4da07b0790ab` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x2fa878ab3f87cc1c9737fc071108f904c0b0c95d/logo.png" alt="" width="24" height="24"> | INC    | ✅       | `0x2fa878ab3f87cc1c9737fc071108f904c0b0c95d` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xa1077a294dde1b09bb078844df40758a5d0f9a27/logo.png" alt="" width="24" height="24"> | WPLS   | ✅       | `0xa1077a294dde1b09bb078844df40758a5d0f9a27` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xefd766ccb38eaf1dfd701853bfce31359239f305/logo.png" alt="" width="24" height="24"> | DAI    | ✅       | `0xefd766ccb38eaf1dfd701853bfce31359239f305` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x57fde0a71132198bbec939b98976993d8d89d225/logo.png" alt="" width="24" height="24"> | eHEX   | ✅       | `0x57fde0a71132198bbec939b98976993d8d89d225` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x15d38573d2feeb82e7ad5187ab8c1d52810b1f07/logo.png" alt="" width="24" height="24"> | USDC   | ✅       | `0x15d38573d2feeb82e7ad5187ab8c1d52810b1f07` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x02dcdd04e3f455d838cd1249292c58f3b79e3c3c/logo.png" alt="" width="24" height="24"> | WETH   | ✅       | `0x02dcdd04e3f455d838cd1249292c58f3b79e3c3c` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xabf663531fa10ab8116cbf7d5c6229b018a26ff9/logo.png" alt="" width="24" height="24"> | eHDRN  | ✅       | `0xabf663531fa10ab8116cbf7d5c6229b018a26ff9` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xb4d363d5df85f0fbc746c236fd410d82bf856f78/logo.png" alt="" width="24" height="24"> | eICSA  | ✅       | `0xb4d363d5df85f0fbc746c236fd410d82bf856f78` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x0195d5990a7d6d7ee7a3a4610e357bb660494ba0/logo.png" alt="" width="24" height="24"> | eCOM   | ✅       | `0x0195d5990a7d6d7ee7a3a4610e357bb660494ba0` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x352511c9bc5d47dbc122883ed9353e987d10a3ba/logo.png" alt="" width="24" height="24"> | eMAXI  | ✅       | `0x352511c9bc5d47dbc122883ed9353e987d10a3ba` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x189a3ca3cc1337e85c7bc0a43b8d3457fd5aae89/logo.png" alt="" width="24" height="24"> | eDECI  | ✅       | `0x189a3ca3cc1337e85c7bc0a43b8d3457fd5aae89` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x8924f56df76ca9e7babb53489d7bef4fb7caff19/logo.png" alt="" width="24" height="24"> | eLUCKY | ✅       | `0x8924f56df76ca9e7babb53489d7bef4fb7caff19` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0x0f3c6134f4022d85127476bc4d3787860e5c5569/logo.png" alt="" width="24" height="24"> | eTRIO  | ✅       | `0x0f3c6134f4022d85127476bc4d3787860e5c5569` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xda073388422065fe8d3b5921ec2ae475bae57bed/logo.png" alt="" width="24" height="24"> | eBASE  | ✅       | `0xda073388422065fe8d3b5921ec2ae475bae57bed` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xe986610b69d362493bba34fbbca98db430643db9/logo.png" alt="" width="24" height="24"> | eTEAM  | ✅       | `0xe986610b69d362493bba34fbbca98db430643db9` |
| <img src="packages/contracts/blockchains/pulsechain/assets/0xaeb31a146c8968f1cdf324262bcfad4166800983/logo.png" alt="" width="24" height="24"> | ePOLY  | ✅       | `0xaeb31a146c8968f1cdf324262bcfad4166800983` |
|                                                                                                                                                | eWATER | ✅       | `0x65352b1fc699f341a81d3c78b1e44f51398a5619` |

| Not a token                       | Verified | Address                                      |
| --------------------------------- | -------- | -------------------------------------------- |
| HEX Stake Instance Implementation | ❌       | `0x64de999ce2fcbcf4f37ab16341de78ddf8722ad2` |
| BASE Reward Distributor           | ❌       | `0x4c03598b0347c571c71b440f8ebd522553a2cb1b` |
| TRIO Reward Distributor           | ❌       | `0xa5dc9ae34ab52d877a5727d106e36318aa59e50b` |
| LUCKY Reward Distributor          | ❌       | `0x9f17805c3713a2cf3e710aa7dce5a2cfb74e9972` |
| DECI Reward Distributor           | ❌       | `0x9844b2bd1e05f04a173edf6ee4cc83d52350b664` |
| 9mm V3 MAXI/HEX                   | ❌       | `0x0f77baafe4546c1e7a5f7e6083526b3e80abe7ef` |
| 9mm V3 HEX/DECI                   | ❌       | `0x2174fcaba8c58ae4d894728a5c6c63fc93f508e6` |
| 9mm V3 HEX/LUCKY                  | ❌       | `0x22fcbac7f2bf4a9389cdd86b1bb07be8dc2516a3` |
| 9mm V3 HEX/DAI                    | ❌       | `0x6ace474a9fde57e663e47a4c7965964440b35f71` |
| 9mm V3 HEX/eHEX                   | ❌       | `0xce743d8b493c81ae0164f619c43068021c5564fb` |
| 9mm V3 USDC/HEX                   | ❌       | `0xec1ff11b2e75278271458e074205d3a396362da5` |
| 9mm V3 PLSX/WPLS                  | ❌       | `0x98bb7fe00f82c495229eb302d1ae708ff931728e` |

</details>

HEX through HSI have the same address on both chains. Tokens that came over the PulseChain bridge, which holds the original on the other chain, are listed on the chain they came to. One that shares its name with a token already there gets a letter for where it came from: pHEX on Ethereum is PulseChain's HEX, and eHEX on PulseChain is Ethereum's. Pools and other verified contracts are in [`contracts.json`](packages/contracts/src/contracts.json).

## Develop

Needs Bun 1.4+ and Node 22.23.4+.

```sh
bun install
bun run dev        # runs in Turborepo's terminal UI
bun run build
bun run test
bun run coverage   # runs the tests, and says how much of the code they run
bun run audit:rpc  # checks the live RPC endpoints for false data
bun run audit:deps # checks dependencies for known vulnerabilities
bun run audit:osv  # checks them against osv.dev too (needs `brew install osv-scanner`)
bun run verify:contracts  # checks the contracts and ABIs against both chains, Etherscan and the PulseChain explorer
bun run typecheck
bun run lint       # `bun run format` fixes what it can
```

### Brand colors

https://heartican.github.io/brand/ shows every color and gradient in `apps/web/src/palette.css`, with values to copy. A color added there shows up on the page.

### Wallets

The header button opens a menu. Its connect screen lists installed wallets, Coinbase Wallet and WalletConnect, using wagmi. WalletConnect shows its QR code, or links to phone wallets, in the same drawer. It needs a project ID from [Reown](https://dashboard.walletconnect.com). Copy `apps/web/.env.example` to `apps/web/.env` and set it there. For the deployed site, set the `WALLETCONNECT_PROJECT_ID` repository variable. Without one, WalletConnect is hidden.

Wallets can also be saved by address, ENS name or QR code. They are kept in the browser's local storage, along with the settings. The balance and the asset list cover the connected wallet and the saved ones. Inside an asset, each list is grouped by wallet, under the name it was saved with, or else its ENS name or its address.

The list has one row for each asset and one for its stakes. An asset's row adds up both chains, and the copies of it that came over the bridge. Each of those is a contract of its own with its own price, so the drawer lists them apart, and Send asks which one to send. The chart above counts an asset and its stakes together. Everything is valued at its market price, from the pools in `packages/contracts/src/contracts.json`. That includes Maximus tokens, which can trade for less than the HEX behind them.

Stakes are read from HEX, Hedron, Icosa, Communis, Maximus and Diamond Hands in `apps/web/src/lib/stake-reads.ts`, with what they have earned, less any late penalty. Every stake opens a screen with all there is to know about it and what can be done with it. In Live the actions are previews, because it only reads (see [Demo](#demo)). In Demo, the wallet can:

| Stakes                        | Start, from the token's row                                 | On the row of its stakes                                                                                                     |
| ----------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| HEX                           | For 1 to 5,555 days, held by the wallet or by Hedron (HSI)  | End, mint Hedron, mint Communis. An HSI can also become an NFT and back, be sold to Icosa as one, or back a loan from Hedron |
| HDRN, ICSA                    | With Icosa, which adds it to the wallet's one stake of each | End, also the NFT stakes from Icosa's launch                                                                                 |
| DECI, LUCKY, TRIO, BASE, TEAM | For the pool's next stake                                   | End all or part, claim rewards, extend or restake                                                                            |
| COM                           | Only as it is minted from a HEX stake                       | End all or part, claim its bonus                                                                                             |

A stake opens a screen of its own, with only what can be done with it now. Once a HEX stake's term is over, what is left to do is numbered: mint Communis, mint Hedron, then end it, because ending it gives up all it could still mint. ETH and PLS can be wrapped, and WETH and WPLS unwrapped.

Every one of them is a single call, put together by `callOf` in `apps/web/src/lib/stake-actions.ts`. It is simulated first, so one that would fail never reaches the wallet. A contract that takes tokens is allowed exactly that amount. Before a stake is ended, the drawer shows what it pays and costs by the contract's own rules, and what it could still mint. While a transaction waits for its block, the brand's colors run around the edge of the page (`apps/web/src/components/edge-glow.tsx`).

Each call the site can send also has a description in words, which wallets with [clear signing](packages/clear-signing) can show instead of raw data. The tests fail if one is missing. Wallets only use them once the public registry has them, and nothing has been submitted yet.

Swap, Send and Bridge work in Demo only.

Swap trades a token for another on the same chain, directly on its exchanges: Uniswap on Ethereum, PulseX and 9mm on PulseChain (`apps/web/src/lib/swap.ts`). No other server is involved. The page reads the pools in `packages/contracts`, tries every way through up to four of them, and asks again with every block:

- The swap is one call to the exchange's own router, which may take exactly that amount of the token. It fails, and nothing is swapped, if it would pay less than the slippage setting allows or takes longer than 20 minutes.
- The fee shown is what the pools keep. The site takes none.
- Some tokens hardly trade. From 5% on, the page says how much worse the amount makes the price. From 50% on, it refuses.
- Nobody trades BASE, INC and most of the copies of PulseChain's tokens on Ethereum, or TEAM's copy on PulseChain, so those can't be swapped. TEAM itself can be bought on Ethereum but not sold, because its only pool there has almost no DAI left. All of them can go back over the bridge or be sent.

Send reaches any address on either chain, which can be typed, pasted or scanned from a QR code. Bridge opens it with the other chain already picked. Picking the other chain sends the token over the [PulseChain bridge](https://bridge.pulsechain.com), using its contracts directly (`apps/web/src/lib/bridge.ts`):

- It carries every listed token both ways, except TEAM from PulseChain, which nobody has sent yet, so Ethereum has no copy of it. What arrives can be a different token. ETH becomes WETH and PLS becomes WPLS. A token that both chains have, such as HEX, becomes a copy that can't be staked there, and only Ethereum's HEX has much of a market on the other side. Sending a copy back returns the original.
- To PulseChain there is no bridge fee, and the token arrives by itself in about 15 minutes. To Ethereum the fee is 0.3%, and after about 13 minutes someone has to claim the token there and pay for gas in ETH. Fees and limits are read from the bridge.
- Transfers under way are under Bridge, between the balance and the tokens, until they arrive or are claimed. After that they are part of the balance. One that failed stays for a day. Without any, Bridge is hidden. Each step is read from the bridge contracts. The list comes from the bridge's own indexes, so transfers made on other sites show up too. A transfer just sent is kept in local storage until it is indexed.

### Demo

The Demo / Live switch at the bottom of the menu swaps the real chains for a mock Ethereum and a mock PulseChain, and the real wallets for a made-up one. A badge in the header says so, and the page says "DEMO" in yellow beside the balance and the block numbers. Both chains run in the browser, in a web worker (`apps/web/src/mock/worker.ts`), on [ZEVM](https://www.npmjs.com/package/@evmts/zevm), the engine of [TEVM](https://www.tevm.sh) 2. TEVM's own package isn't used, because its latest release doesn't bundle for browsers and has dependencies with known vulnerabilities.

**Only Demo can send transactions. Live is read-only**: it shows balances, stakes, prices and transfers, and never asks a wallet to sign or send anything. Everything that sends goes through `apps/web/src/lib/wallet.ts`, which refuses on the real chains, and a test fails if anything goes around it. To let Live send again, set `LIVE_SENDS` there to `true`.

- **The contracts are the real ones.** `apps/web/src/mock/state` has the code of every contract in `packages/contracts`, and the storage they need, copied from both chains at one block. The rest of the site can't tell the difference: it reads and simulates the same calls, and sends the same transactions, in Demo as in Live.
- **The wallet has everything.** It is worth about $20,000, and holds every token, every kind of stake in every state, HSIs that are NFTs or behind a loan, and two transfers on the bridge. Its stakes were started through the contracts, and those that take years were then moved back in time in the contracts' storage (`apps/web/mock-chains/past.ts`).
- **Time goes on.** Each chain makes blocks at its real pace, every 12 seconds on Ethereum and every 10 on PulseChain, so a transaction waits for the next one. The bridge's validators are replaced by five mock ones, which sign what crosses after 65 blocks, as the real ones do. That takes about 14 minutes to PulseChain and 12 to Ethereum.
- **Nothing leaves the page.** No wallet or server is asked for anything, apart from the site for its own files. Reloading starts over. Connecting or adding a wallet switches back to Live.

A storage slot that isn't in the copies reads as zero. To keep that from going unnoticed, `apps/web/mock-chains/everything.ts` does all there is to do on the site, compares the outcome with what the page said, and the tests run it on the copies and fail if anything is missing. After a new contract, token or action, add it there and run `bun run mock:build` in `apps/web`, which copies both chains again as they are now and takes a few minutes.

### Security

The page has a content security policy in `apps/web/astro.config.ts`. A new server, such as another RPC endpoint, must be added there or the browser blocks it. Only Safe may show the page in a frame, which `apps/web/src/lib/frame.ts` enforces.

## Deploy

Every push to `main` deploys to GitHub Pages once the checks pass, including the RPC security audit and the [comparison of contracts and ABIs](packages/contracts/README.md#verify) with both chains. Pull requests run the same checks. The site URL and base path come from the repository's Pages settings, so custom domains need no code change.

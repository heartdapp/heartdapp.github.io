# Vendored ConnectKit 1.9.2

[ConnectKit](https://github.com/family/connectkit) 1.9.2, its last release (BSD-2-Clause, see `LICENSE`). `index.js` is the upstream bundle with changes, and the `.d.ts` files are the upstream types. It is vendored because upstream is archived and the npm package has no way to add wallets. Biome skips this directory.

Changes in `index.js`, marked with `Patch` comments:

- **Wallets:** entries for the branded Robinhood, Phantom, Rainbow and MetaMask connectors in `src/lib/branded-wallets.ts`. Robinhood is first, then installed wallets, then the configured order. Coinbase Wallet shows as "Base", its current name.
- **Phantom on mobile:** opens the current page in Phantom's in-app browser, because its WalletConnect link cannot return to the site.
- **WalletConnect:** retries failed pairings, reuses a live pairing, restarts a dead relay connection, and connects on the chain the wallet approved.
- **QR codes:** drawn with `src/lib/qr-layout.ts`, with the correct orientation and quiet zone.
- **Size:** the Aave, `buffer`, `detect-browser` and `resize-observer-polyfill` dependencies are gone, and `qrcode` loads on demand.
- **Avatars:** the ENS avatar lookup is gone, so no remote images load. The site passes its own through `customAvatar`.

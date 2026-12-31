---
title: Wallets and assets
description: Connecting and saving wallets, and how the balance and the asset list are put together.
---

## Connect a wallet

The header button opens a menu. Its connect screen lists installed wallets, Coinbase Wallet and WalletConnect, using wagmi. WalletConnect shows its QR code, or links to phone wallets, in the same drawer. It needs [a project ID](../../develop/#walletconnect).

## Save a wallet

Wallets can also be saved by address, ENS name or QR code. They are kept in the browser's local storage, along with the settings.

The balance and the asset list cover the connected wallet and the saved ones. Inside an asset, each list is grouped by wallet, under the name it was saved with, or else its ENS name or its address.

## The asset list

The list has one row for each asset and one for its stakes. An asset's row adds up both chains, and the copies of it that came over the [bridge](../send/#over-the-bridge). Each of those is a contract of its own with its own price, so the drawer lists them apart, and Send asks which one to send. The chart above counts an asset and its stakes together.

## Prices

Everything is valued at its market price, from the pools in `packages/contracts/src/contracts.json`. That includes Maximus tokens, which can trade for less than the HEX behind them. An asset without a pool worth reading has no value, and the page says that it isn't counted.

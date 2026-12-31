---
title: Send and bridge
description: Sending on one chain, and to the other over the PulseChain bridge.
---

:::note
Send and Bridge work in [Demo](../demo/) only.
:::

Send reaches any address on either chain, which can be typed, pasted or scanned from a QR code. Bridge opens it with the other chain already picked.

## Over the bridge

Picking the other chain sends the token over the [PulseChain bridge](https://bridge.pulsechain.com), using its contracts directly (`apps/web/src/lib/bridge.ts`).

It carries every listed token both ways, except TEAM and WATER from PulseChain. Nobody has sent those yet, so Ethereum has no copy of them.

### What arrives

What arrives can be a different token. Sending a copy back returns the original.

- ETH becomes WETH, and PLS becomes WPLS.
- A token that both chains have, such as HEX, becomes a copy that can't be staked there. Only Ethereum's HEX has much of a market on the other side.

### Fees and time

|               | Fee  | Time             | At the end                                                   |
| ------------- | ---- | ---------------- | ------------------------------------------------------------ |
| To PulseChain | None | About 15 minutes | The token arrives by itself                                  |
| To Ethereum   | 0.3% | About 13 minutes | Someone has to claim the token there, and pay for gas in ETH |

Fees and limits are read from the bridge.

### Transfers under way

They are under Bridge, between the balance and the tokens, until they arrive or are claimed. After that they are part of the balance. One that failed stays for a day. Without any, Bridge is hidden.

Each step is read from the bridge contracts. The list comes from the bridge's own indexes, so transfers made on other sites show up too. A transfer just sent is kept in local storage until it is indexed.

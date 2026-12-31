---
title: Clear signing
description: What a wallet can show for each of the site's transactions, in words.
---

What a wallet can show when it asks to sign one of the site's transactions: "Lock 1,000 HEX in a stake for 5,555 days" instead of a row of numbers and letters. There is a description for every call the site can send, on Ethereum and PulseChain, in the format of [ERC-7730](https://eips.ethereum.org/EIPS/eip-7730).

**Wallets don't read these files from here, or from the site.** They take them from the public [clear signing registry](https://github.com/ethereum/clear-signing-erc7730-registry), so nothing changes in a wallet until a file is accepted there. Nothing here has been submitted yet. Even then, each wallet decides which chains and files it supports.

| Path                  | What it is                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| `registry/`           | The descriptions, one folder for each project, laid out and formatted like the public registry |
| `registry/*/testsv2/` | Example transactions for each file, with what a wallet should show                             |
| `ercs/`, `specs/`     | Copies of the registry's shared token files and schemas, from its commit `3d3b4df`             |
| `src/index.ts`        | Shows a transaction the way a wallet would, with the registry's own library. For tests only    |

```ts
import { show } from "@heartdapp/clear-signing";

const { lines, problems } = await show({ chainId: 369, to: HEX, data });
// lines: what a wallet shows. problems: whatever it couldn't show, empty if all is clear.
```

## What the tests check

- Here: each file follows the standard, its functions and parameter names are the contract's own, every parameter is shown or checked, and every function has an example that is shown as expected.
- In `apps/web/tests/abis.test.ts`: every function the site can call has a description on every contract it is called on.
- In `apps/web/tests/mock/`: every transaction that Demo sends while it tries everything is shown without a problem.

So a new call on the site fails the tests until it is described here.

## Add a call

1. Add the function to its contract's file in `registry/`, or make one. Copy the signature with its parameter names from `packages/contracts/src/abis`.
2. Show every parameter. If one has to have a certain value, use `mustMatch`, and a wallet refuses anything else. A wallet may show either the sentence (`interpolatedIntent`) or the list of fields, so each has to say all that matters.
3. Add an example to the file in `testsv2/`. Run the tests with an empty `expected`, and they print what would be shown. Read it before copying it.

Biome leaves these files alone. Format them with Prettier at a width of 140, as the registry does.

## Things to know

- **Plain tokens have no file.** Wallets know how to show a transfer or an approval of a token by themselves. The bridged tokens have one because sending them back over the bridge is a call of their own, `transferAndCall`. It is only shown when it goes to the bridge.
- **A claim shows what is inside it.** The bridge's message on Ethereum is one long value. The description opens it up, and shows who gets how much of what. The bridge's signatures are the only thing left out, since nobody can read them and the bridge checks them.
- **A swap shows its steps.** The amount of a second step is left out, because the router takes whatever the first one paid. What counts is the least that arrives, which is always shown.
- **`uniswap/` and `weth/` are the registry's own files.** WETH's is unchanged. Uniswap's has the calls added that the site makes and it didn't have.

## Before submitting

The registry takes one pull request for each folder. Still to do for that:

- The four files for bridged tokens also need descriptions of the signed approvals (permits) that those tokens support. The registry's checks insist on it, although the site never asks for one.
- `communis/` has no website in it, since it isn't clear which one is official.
- Run the registry's own checks on a copy of it with these files added: `erc7730 lint` (its version is in `.github/requirements.txt`), the scripts in `.github/scripts`, and the test runners listed in `.github/test-runner-docs`.

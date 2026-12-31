<div align="center">

# Heartdapp

### Track, stake and bridge HEX on Ethereum and PulseChain

[Open the site](https://heartdapp.github.io/) · [Read the docs](https://heartdapp.github.io/docs/)

<!-- Each badge shows a result from the latest deploy, and opens the report behind it. .github/reports.mjs writes both. -->

[![Deploy](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fheartdapp%2Fheartdapp.github.io%2Freports%2Fdeploy.json&style=flat-square)](https://github.com/heartdapp/heartdapp.github.io/blob/reports/deploy.md)
[![Unit tests](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fheartdapp%2Fheartdapp.github.io%2Freports%2Ftests.json&style=flat-square)](https://github.com/heartdapp/heartdapp.github.io/blob/reports/tests.md)
[![Test coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fheartdapp%2Fheartdapp.github.io%2Freports%2Fcoverage.json&style=flat-square)](https://github.com/heartdapp/heartdapp.github.io/blob/reports/coverage.md)
[![RPC security audit](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fheartdapp%2Fheartdapp.github.io%2Freports%2Frpc.json&style=flat-square)](https://github.com/heartdapp/heartdapp.github.io/blob/reports/rpc.md)
[![Dependency audit](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fheartdapp%2Fheartdapp.github.io%2Freports%2Fdependencies.json&style=flat-square)](https://github.com/heartdapp/heartdapp.github.io/blob/reports/dependencies.md)
[![OSV-Scanner](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fheartdapp%2Fheartdapp.github.io%2Freports%2Fosv.json&style=flat-square)](https://github.com/heartdapp/heartdapp.github.io/blob/reports/osv.md)
[![Contracts verified](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fheartdapp%2Fheartdapp.github.io%2Freports%2Fcontracts.json&style=flat-square)](https://github.com/heartdapp/heartdapp.github.io/blob/reports/contracts.md)

</div>

## Start

Needs [Bun](https://bun.sh) 1.4+ and [Node](https://nodejs.org) 22.23.4+.

```sh
bun install
bun run dev
```

The site is at http://localhost:5555/ and the docs are at http://localhost:5555/docs.

## Debug

To try anything without a wallet or real money, switch to **Demo** at the bottom of the site's menu.

```sh
bun run test              # all the tests
bun run typecheck
bun run lint              # `bun run format` fixes what it can
bun run verify:contracts  # has a contract changed on the chain?
bun run audit:rpc         # does an RPC endpoint return false data?
```

[Run it](https://heartdapp.github.io/docs/develop/) has the other commands, and more ways to find out what went wrong.

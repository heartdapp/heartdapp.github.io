<div align="center">

# Heartdapp

### Track, stake and bridge HEX on Ethereum and PulseChain

[Open the site](https://heartdapp.github.io/) · [Read the docs](https://heartdapp.github.io/docs/)

<!-- Each check is one job of checks.yml, as it last ran on main. A renamed job needs its new name here. It also sends the coverage to Codecov. -->

[![Deploy](https://img.shields.io/github/actions/workflow/status/heartdapp/heartdapp.github.io/deploy.yml?branch=main&label=deploy&style=flat-square)](https://github.com/heartdapp/heartdapp.github.io/actions/workflows/deploy.yml?query=branch%3Amain)
[![Unit tests](https://img.shields.io/github/check-runs/heartdapp/heartdapp.github.io/main?nameFilter=checks%20%2F%20Lint%2C%20types%2C%20tests%2C%20build&label=unit%20tests&style=flat-square)](https://github.com/heartdapp/heartdapp.github.io/actions/workflows/deploy.yml?query=branch%3Amain)
[![Test coverage](https://img.shields.io/codecov/c/github/heartdapp/heartdapp.github.io/main?label=test%20coverage&style=flat-square)](https://app.codecov.io/gh/heartdapp/heartdapp.github.io)
[![RPC security audit](https://img.shields.io/github/check-runs/heartdapp/heartdapp.github.io/main?nameFilter=checks%20%2F%20RPC%20security%20audit&label=RPC%20security%20audit&style=flat-square)](https://github.com/heartdapp/heartdapp.github.io/actions/workflows/deploy.yml?query=branch%3Amain)
[![Dependency audit](https://img.shields.io/github/check-runs/heartdapp/heartdapp.github.io/main?nameFilter=checks%20%2F%20Dependency%20audit&label=dependency%20audit&style=flat-square)](https://github.com/heartdapp/heartdapp.github.io/actions/workflows/deploy.yml?query=branch%3Amain)
[![OSV-Scanner](https://img.shields.io/github/check-runs/heartdapp/heartdapp.github.io/main?nameFilter=checks%20%2F%20OSV%20scan&label=OSV-Scanner&style=flat-square)](https://google.github.io/osv-scanner/)
[![Contracts and ABIs](https://img.shields.io/github/check-runs/heartdapp/heartdapp.github.io/main?nameFilter=checks%20%2F%20Contracts%20and%20ABIs&label=contracts%20verified&style=flat-square)](https://heartdapp.github.io/docs/contracts/)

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

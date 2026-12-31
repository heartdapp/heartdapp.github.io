---
title: Deploy
description: How a push to main ends up on the site, and what is checked before.
---

Every push to `main` deploys to GitHub Pages once the checks pass. The site is at the top, and these pages are in `/docs`, because `deploy.yml` puts them in the site's folder. Both go out together.

The site URL and base path come from the repository's Pages settings, so custom domains need no code change. For WalletConnect, set the `WALLETCONNECT_PROJECT_ID` repository variable.

## What is checked

Pull requests run the same checks as a deploy, from `checks.yml`:

| Check                     | Fails on                                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Lint, types, tests, build | Any error                                                                                                                              |
| Dependency audit          | A dependency with a known vulnerability of at least moderate severity                                                                  |
| OSV scan                  | One of any severity on [osv.dev](https://osv.dev), which also lists malicious packages. Exceptions are in `osv-scanner.toml`           |
| RPC security audit        | An endpoint that [returns false data](../packages/smart-rpc/#security-audit) or points somewhere unsafe. One that is down is a warning |
| Contracts and ABIs        | A contract or ABI that [differs from the chain](../contracts/verify/). An explorer that doesn't answer is a warning                    |

`contracts.yml` runs the last one every day too. There, a contract that could not be checked fails as well.

Each badge in the README shows a result from the last deploy, and opens the report behind it. After every deploy, `.github/reports.mjs` writes both to the [`reports`](https://github.com/heartdapp/heartdapp.github.io/tree/reports) branch. It goes by the names of the jobs, so a renamed job needs its new name there.

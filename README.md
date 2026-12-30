# heartican

A static site and a terminal app in one Turborepo.

| Path                | What it is                                           |
| ------------------- | ---------------------------------------------------- |
| `apps/web`          | Astro static site, deployed to GitHub Pages          |
| `apps/tui`          | Ink terminal app that reads the site's `status.json` |
| `packages/client`   | Types and fetch code shared by both                  |
| `packages/tsconfig` | Shared TypeScript config                             |

## Develop

Needs Bun 1.4+ and Node 22.23.4+.

```sh
bun install
bun run dev        # site and terminal app in Turborepo's terminal UI
bun run build
bun run test
bun run typecheck
bun run lint       # `bun run format` fixes what it can
```

In `bun run dev`, select the `tui` task and press `i` to type into it. `Ctrl+Z` returns to the task list.

## Terminal app

`bun run build` compiles it to `apps/tui/dist/heartican`. Pass the site to read, or set `HEARTICAN_URL`:

```sh
apps/tui/dist/heartican https://<owner>.github.io/<repo>
```

`react-devtools-core` is installed only because Ink imports it, and `bun build --compile` fails without it.

## Deploy

In the GitHub repository, set **Settings → Pages → Source** to **GitHub Actions**. Every push to `main` then runs the checks and deploys. The site URL and base path come from the Pages settings, so custom domains need no code change.

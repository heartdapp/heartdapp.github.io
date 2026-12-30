# heartican

A static site in a Turborepo, live at https://heartican.github.io/.

| Path                | What it is                                  |
| ------------------- | ------------------------------------------- |
| `apps/web`          | Astro static site, deployed to GitHub Pages |
| `packages/tsconfig` | Shared TypeScript config                    |

## Develop

Needs Bun 1.4+ and Node 22.23.4+.

```sh
bun install
bun run dev        # runs in Turborepo's terminal UI
bun run build
bun run typecheck
bun run lint       # `bun run format` fixes what it can
```

## Deploy

Every push to `main` runs the checks and deploys to GitHub Pages. The site URL and base path come from the repository's Pages settings, so custom domains need no code change.

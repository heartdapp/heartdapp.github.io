import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

const REPOSITORY = "https://github.com/heartdapp/heartdapp.github.io";
/** The site's own dev server, on 5555, sends /docs here. */
const PORT = 5557;

// The deploy workflow puts this into the site's folder, as /docs. Both variables are the site's own.
export default defineConfig({
  site: process.env.SITE_URL || undefined,
  base: `${process.env.BASE_PATH || ""}/docs`,
  server: { port: PORT },
  devToolbar: { enabled: false },
  vite: { server: { strictPort: true } },
  integrations: [
    starlight({
      title: "Heartdapp",
      description: "How Heartdapp works, and how to work on it.",
      logo: { src: "../web/src/assets/heart.svg" },
      social: [{ icon: "github", label: "GitHub", href: REPOSITORY }],
      editLink: { baseUrl: `${REPOSITORY}/edit/main/apps/docs/` },
      customCss: ["./src/styles/theme.css"],
      expressiveCode: {
        defaultProps: { frame: "none" },
        styleOverrides: {
          borderRadius: "1.25rem",
          borderWidth: "0px",
          codePaddingBlock: "1rem",
          codePaddingInline: "1.25rem",
        },
      },
      // GitHub Pages only shows the one of the site itself.
      disable404Route: true,
      sidebar: [
        {
          label: "Start",
          items: ["index", "develop", "deploy", "security"],
        },
        {
          label: "The app",
          items: [
            "app/wallets",
            "app/stakes",
            "app/swap",
            "app/send",
            "app/demo",
          ],
        },
        { label: "Design", items: ["brand"] },
        {
          label: "Contracts",
          items: ["contracts", "contracts/verify", "contracts/package"],
        },
        {
          label: "Packages",
          items: ["packages/clear-signing", "packages/smart-rpc"],
        },
      ],
    }),
  ],
});

import { defineRouteMiddleware } from "@astrojs/starlight/route-data";
import { shareImageTags } from "../../web/src/lib/share";
import shareImage from "./assets/share.jpg";

/** The site, which has these pages in its /docs. While developing, it has a server of its own. */
const SITE = import.meta.env.DEV
  ? "http://localhost:5555/"
  : import.meta.env.BASE_URL.replace(/docs\/?$/, "");

/** The logo goes to the site. "Overview" is the way to the first page of the docs. */
export const onRequest = defineRouteMiddleware(({ locals, site, url }) => {
  locals.starlightRoute.siteTitleHref = SITE;
  const imageTags = shareImageTags(
    shareImage,
    "Heartdapp Documentation. A glass handbook with the Heartdapp heart on its cover.",
    site ?? url,
  );
  for (const attrs of imageTags) {
    locals.starlightRoute.head.push({ tag: "meta", attrs });
  }
});

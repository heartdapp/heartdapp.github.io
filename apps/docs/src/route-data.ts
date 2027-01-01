import { defineRouteMiddleware } from "@astrojs/starlight/route-data";

/** The site, which has these pages in its /docs. While developing, it has a server of its own. */
const SITE = import.meta.env.DEV
  ? "http://localhost:5555/"
  : import.meta.env.BASE_URL.replace(/docs\/?$/, "");

/** The logo goes to the site. "Overview" is the way to the first page of the docs. */
export const onRequest = defineRouteMiddleware(({ locals }) => {
  locals.starlightRoute.siteTitleHref = SITE;
});

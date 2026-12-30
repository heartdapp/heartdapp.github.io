import { afterEach, expect, test } from "bun:test";
import { fetchSiteStatus, parseSiteStatus, statusUrl } from "./index";

const status = {
  name: "heartican",
  version: "0.1.0",
  commit: "abc1234",
  builtAt: "2026-01-01T00:00:00.000Z",
};

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => server?.stop(true));

test("statusUrl keeps the GitHub Pages base path", () => {
  const expected = "https://example.github.io/repo/status.json";
  expect(statusUrl("https://example.github.io/repo").href).toBe(expected);
  expect(statusUrl("https://example.github.io/repo/").href).toBe(expected);
});

test("parseSiteStatus rejects a missing field", () => {
  const { commit: _, ...incomplete } = status;
  expect(() => parseSiteStatus(incomplete)).toThrow('missing "commit"');
});

test("fetchSiteStatus returns the published status", async () => {
  server = Bun.serve({ port: 0, fetch: () => Response.json(status) });
  expect(await fetchSiteStatus(server.url.href)).toEqual(status);
});

test("fetchSiteStatus reports an HTTP failure", async () => {
  server = Bun.serve({
    port: 0,
    fetch: () => new Response("not found", { status: 404 }),
  });
  expect(fetchSiteStatus(server.url.href)).rejects.toThrow("returned 404");
});

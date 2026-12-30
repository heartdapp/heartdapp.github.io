import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "ink-testing-library";
import { App } from "./app";

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => {
  cleanup();
  server?.stop(true);
});

async function waitForText(
  lastFrame: () => string | undefined,
  text: string,
): Promise<void> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (lastFrame()?.includes(text)) return;
    await Bun.sleep(10);
  }
  throw new Error(`Never rendered "${text}". Last frame:\n${lastFrame()}`);
}

test("shows the published status and refreshes on r", async () => {
  let version = "1.0.0";
  server = Bun.serve({
    port: 0,
    fetch: () =>
      Response.json({
        name: "heartican",
        version,
        commit: "abc1234",
        builtAt: "2026-01-01T00:00:00.000Z",
      }),
  });

  const { lastFrame, stdin } = render(<App siteUrl={server.url.href} />);
  await waitForText(lastFrame, "Version 1.0.0");

  version = "2.0.0";
  stdin.write("r");
  await waitForText(lastFrame, "Version 2.0.0");
  expect(lastFrame()).toContain("Online");
});

test("shows the error when the site fails", async () => {
  server = Bun.serve({
    port: 0,
    fetch: () => new Response("nope", { status: 503 }),
  });

  const { lastFrame } = render(<App siteUrl={server.url.href} />);
  await waitForText(lastFrame, "returned 503");
  expect(lastFrame()).toContain("Offline");
});

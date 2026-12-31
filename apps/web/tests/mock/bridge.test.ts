import { expect, it } from "vitest";
import { tryEverything } from "../../mock-chains/everything";
import { openCopies, unclear } from "./setup";

it("gets every token across the mock bridge", { timeout: 60_000 }, async () => {
  const { labs, config, missing, sent } = await openCopies();
  expect(await tryEverything("bridge", labs, config)).toEqual([]);
  expect(missing).toEqual([]);
  expect(await unclear(sent)).toEqual([]);
});

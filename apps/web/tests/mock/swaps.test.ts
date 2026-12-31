import { expect, it } from "vitest";
import { tryEverything } from "../../mock-chains/everything";
import { openCopies, unclear } from "./setup";

it("swaps through every pool on both mock chains", {
  timeout: 120_000,
}, async () => {
  const { labs, config, missing, sent } = await openCopies();
  expect(await tryEverything("swaps", labs, config)).toEqual([]);
  expect(missing).toEqual([]);
  expect(await unclear(sent)).toEqual([]);
});

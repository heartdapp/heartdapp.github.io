import { expect, it } from "vitest";
import { tryEverything } from "../../mock-chains/everything";
import { openCopies, unclear } from "./setup";

it("does everything on mock PulseChain as the page says", {
  timeout: 60_000,
}, async () => {
  const { labs, config, missing, sent } = await openCopies();
  expect(await tryEverything(369, labs, config)).toEqual([]);
  expect(missing).toEqual([]);
  expect(await unclear(sent)).toEqual([]);
});

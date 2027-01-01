import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const STALE_ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045" as const;

const useEnsAddressMock = vi.fn();

vi.mock("wagmi", () => ({
  useEnsAddress: (...args: unknown[]) => useEnsAddressMock(...args),
}));

import { useEnsLookup } from "../src/lib/ens";

function EnsProbe({
  name,
  onResult,
}: {
  name: string | undefined;
  onResult: (value: ReturnType<typeof useEnsLookup>) => void;
}) {
  onResult(useEnsLookup(name));
  return null;
}

function runHook(name: string | undefined) {
  let result: ReturnType<typeof useEnsLookup> | undefined;
  renderToStaticMarkup(
    createElement(EnsProbe, {
      name,
      onResult: (value) => {
        result = value;
      },
    }),
  );
  if (!result) throw new Error("hook did not run");
  return result;
}

describe("useEnsLookup (M70)", () => {
  it("treats isFetching revalidation as pending and hides stale cached addresses", () => {
    useEnsAddressMock.mockReturnValue({
      data: STALE_ADDRESS,
      isError: false,
      isPending: false,
      isFetching: true,
    });
    expect(runHook("vitalik.eth")).toEqual({ pending: true });
  });

  it("never exposes a stale cached address when isError is true", () => {
    useEnsAddressMock.mockReturnValue({
      data: STALE_ADDRESS,
      isError: true,
      isPending: false,
      isFetching: false,
    });
    expect(runHook("vitalik.eth")).toEqual({
      pending: false,
      address: undefined,
      problem: "ensFailed",
    });
  });

  it("returns resolved address when fresh and non-errored", () => {
    useEnsAddressMock.mockReturnValue({
      data: STALE_ADDRESS,
      isError: false,
      isPending: false,
      isFetching: false,
    });
    expect(runHook("vitalik.eth")).toEqual({
      pending: false,
      address: STALE_ADDRESS,
      problem: undefined,
    });
  });

  it("returns ensNotFound when settled lookup resolves null", () => {
    useEnsAddressMock.mockReturnValue({
      data: null,
      isError: false,
      isPending: false,
      isFetching: false,
    });
    expect(runHook("nobody.eth")).toEqual({
      pending: false,
      address: undefined,
      problem: "ensNotFound",
    });
  });
});

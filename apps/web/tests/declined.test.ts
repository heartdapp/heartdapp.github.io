import {
  InternalRpcError,
  SwitchChainError,
  UnknownRpcError,
  UserRejectedRequestError,
} from "viem";
import { describe, expect, it } from "vitest";
import { isDeclined } from "../src/lib/declined";

describe("isDeclined (G2A-3)", () => {
  it("recognizes viem UserRejectedRequestError and nested causes", () => {
    const direct = new UserRejectedRequestError(new Error("nope"));
    expect(isDeclined(direct)).toBe(true);
    expect(isDeclined(new Error("outer", { cause: direct }))).toBe(true);
  });

  it("recognizes EIP-1193 code 4001 and CAIP-25 code 5000 without BaseError wrapper", () => {
    expect(
      isDeclined({ code: 4001, message: "ユーザーにより拒否されました" }),
    ).toBe(true);
    expect(isDeclined({ code: 5000, message: "Disapproved" })).toBe(true);
    expect(
      isDeclined(
        new SwitchChainError({
          code: 4001,
          message: "User rejected the request.",
        } as unknown as Error),
      ),
    ).toBe(true);
  });

  it("recognizes Coinbase WalletLink (-32603) and Safe (UnknownRpcError) rejection messages", () => {
    expect(
      isDeclined(
        new InternalRpcError(new Error("User denied transaction signature")),
      ),
    ).toBe(true);
    expect(
      isDeclined({ code: -32603, message: "User rejected transaction" }),
    ).toBe(true);
    expect(
      isDeclined(new UnknownRpcError(new Error("Transaction was rejected"))),
    ).toBe(true);
    expect(isDeclined(new Error("User closed modal"))).toBe(true);
  });

  it("does not misclassify unrelated RPC errors or malformed inputs", () => {
    expect(isDeclined({ code: 4902, message: "Unrecognized chain ID" })).toBe(
      false,
    );
    expect(isDeclined(new InternalRpcError(new Error("nonce too low")))).toBe(
      false,
    );
    expect(
      isDeclined(new UnknownRpcError(new Error("execution reverted"))),
    ).toBe(false);
    expect(isDeclined(null)).toBe(false);
    expect(isDeclined(undefined)).toBe(false);

    // Guards against circular .cause chains.
    const cyclic: { message: string; cause?: unknown } = {
      message: "rpc failure",
    };
    cyclic.cause = cyclic;
    expect(isDeclined(cyclic)).toBe(false);
  });
});

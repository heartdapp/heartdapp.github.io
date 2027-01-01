# @heartdapp/mock-evm

Audited, zero-dependency, SHA-256-verified WebAssembly EVM wrapper for Demo mock chains.

## Provenance

- **Upstream binary:** `zevm.wasm` vendored from [`@evmts/zevm@0.2.0`](https://github.com/evmts/zevm) under the MIT license (see [LICENSE](LICENSE)).
- **Binary path:** `assets/zevm.wasm`
- **Byte length:** `1,944,001` bytes
- **SHA-256:** `9f1a1ae04fded46a3829ec51aff083ae183ea85984d5dfa284832f5f4dd5144f`

The JavaScript bindings (`src/browser.ts`, `src/browser-fetch.ts`, `src/node-config.ts`) are an audited, strict-TypeScript port of the upstream `@evmts/zevm@0.2.0` browser bindings with the unused light-client and native addon code removed, strict export validation, and HTTP(S)-only upstream URL checks.

## Exports

- `@heartdapp/mock-evm/browser` — `createWasmBackend`, `ZEVM_WASM_SHA256`, `ZEVM_WASM_BYTE_LENGTH`, `sha256Hex`, `verifyZevmWasmIntegrity`, and TypeScript types (`WasmSource`, `WasmBackend`, `WasmBackendOptions`, `WasmHardfork`, `WasmForkOptions`, `WasmPostQuantumOptions`).
- `@heartdapp/mock-evm/zevm.wasm` — Vendored WebAssembly reactor binary.

## Security Properties

- **Zero external runtime dependencies.**
- **Zero dynamic code evaluation** (`eval`, `new Function`).
- **Zero global state mutation.**
- **Sandboxed WASI stubs:** every filesystem descriptor syscall returns `EBADF` (`8`); only monotonic/realtime clocks and no-op stdout/stderr byte counting are wired.
- **Pinned integrity:** `src/integrity.ts` pins the exact SHA-256 digest and byte length of `assets/zevm.wasm`, enforced in `tests/mock-evm.test.ts`.

const timedOut = Symbol("upstream timeout");
const tooLarge = Symbol("upstream response too large");

export interface UpstreamHeader {
  name: string;
  value: string;
}

export interface UpstreamRequest {
  url: string;
  method: string;
  headers?: readonly UpstreamHeader[];
  body?: string;
  total_timeout_ms: number;
  idle_timeout_ms: number;
  max_response_bytes: number;
}

export interface UpstreamResponse {
  status: number;
  headers: UpstreamHeader[];
  body: Uint8Array;
}

const MAX_RESPONSE_HEADER_BYTES = 64 * 1024;

/**
 * Executes a single upstream HTTP(S) exchange requested by the WASM reactor during fork reads.
 * Only called when the caller explicitly configures forking; enforces total/idle timeouts,
 * HTTP(S)-only URLs, no redirects, and strict response-byte bounds.
 */
export async function fetchExchange(
  fetcher: typeof globalThis.fetch,
  request: UpstreamRequest,
  signal: AbortSignal,
): Promise<UpstreamResponse> {
  signal.throwIfAborted();
  const controller = new AbortController();
  const close = () => controller.abort(signal.reason);
  signal.addEventListener("abort", close, { once: true });

  const stop = () => controller.abort(timedOut);
  const deadline: ReturnType<typeof setTimeout> = setTimeout(
    stop,
    request.total_timeout_ms,
  );
  let idle: ReturnType<typeof setTimeout> | undefined;
  const progress = () => {
    if (idle !== undefined) clearTimeout(idle);
    idle = setTimeout(stop, request.idle_timeout_ms);
  };
  progress();

  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(controller.signal.reason);
    controller.signal.addEventListener("abort", onAbort, { once: true });
  });

  try {
    return await Promise.race([
      aborted,
      fetchResponse(fetcher, request, controller.signal, progress),
    ]);
  } catch (error: unknown) {
    if (signal.aborted) throw signal.reason;
    if (onAbort) controller.signal.removeEventListener("abort", onAbort);
    controller.abort(error);
    const status = error === timedOut ? -2 : error === tooLarge ? -1 : 0;
    return { status, headers: [], body: new Uint8Array() };
  } finally {
    clearTimeout(deadline);
    if (idle !== undefined) clearTimeout(idle);
    signal.removeEventListener("abort", close);
    if (onAbort) controller.signal.removeEventListener("abort", onAbort);
  }
}

async function fetchResponse(
  fetcher: typeof globalThis.fetch,
  request: UpstreamRequest,
  signal: AbortSignal,
  progress: () => void,
): Promise<UpstreamResponse> {
  const url = new URL(request.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError("Upstream request URL must use http: or https:");
  }
  const headers = new Headers();
  for (const { name, value } of request.headers ?? []) {
    headers.append(name, value);
  }
  if (!headers.has("accept")) headers.set("accept", "application/json");
  const response = await fetcher(url.href, {
    method: request.method,
    headers,
    body: request.method === "POST" ? request.body : undefined,
    redirect: "error",
    signal,
  });
  signal.throwIfAborted();
  progress();
  if (
    !Number.isInteger(response.status) ||
    response.status < 200 ||
    response.status > 599
  ) {
    throw new Error("Invalid upstream HTTP status");
  }
  const body = await readBody(
    response,
    request.max_response_bytes,
    signal,
    progress,
  );
  const responseHeaders: UpstreamHeader[] = [];
  if (request.method === "GET") {
    let headerBytes = 0;
    response.headers?.forEach((value, name) => {
      const lower = name.toLowerCase();
      if (lower !== "eth-consensus-version" && lower !== "consensus_version") {
        return;
      }
      headerBytes += lower.length + value.length + 16;
      if (headerBytes > MAX_RESPONSE_HEADER_BYTES) throw tooLarge;
      responseHeaders.push({ name: lower, value });
    });
  }
  return { status: response.status, headers: responseHeaders, body };
}

async function readBody(
  response: Response,
  limit: number,
  signal: AbortSignal,
  progress: () => void,
): Promise<Uint8Array> {
  if (!response.body?.getReader) {
    const body = new Uint8Array(await response.arrayBuffer());
    if (body.byteLength > limit) throw tooLarge;
    return body;
  }

  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  let complete = false;
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (value) {
        size += value.byteLength;
        if (size > limit) throw tooLarge;
        progress();
        chunks.push(value);
      }
    }
    complete = true;
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return body;
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!complete) cancel();
    reader.releaseLock();
  }
}

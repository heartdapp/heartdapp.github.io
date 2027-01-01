import { promises as dns, type LookupAddress } from "node:dns";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";

import { readResponseText } from "../src/core/http-util.js";
import type { AuditedEndpoint } from "./chains.js";

export interface AuditOptions {
  /** Known phishing domains. A listed domain also covers its subdomains. */
  readonly blocklist: ReadonlySet<string>;
  readonly fetchFn?: typeof fetch;
  readonly lookup?: (host: string) => Promise<readonly LookupAddress[]>;
  /** Milliseconds before the first retry; the second waits twice as long. Default: 1000. */
  readonly retryDelay?: number;
  /** When set, verifies browser CORS preflight (`OPTIONS`) and `POST` headers allow this origin. */
  readonly corsOrigin?: string;
}

type Reply = { readonly result: unknown } | { readonly error: string };

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 8 * 1024 * 1024;

/** Methods where JSON-RPC `result: null` can legitimately mean "not found" rather than a protocol violation. */
const NULLABLE_METHODS: ReadonlySet<string> = new Set([
  "eth_getBlockByNumber",
  "eth_getTransactionReceipt",
]);

const PRIVATE = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  PRIVATE.addSubnet(network, prefix, "ipv4");
}
PRIVATE.addAddress("::1", "ipv6");
PRIVATE.addAddress("::", "ipv6");
for (const [network, prefix] of [
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
  ["::ffff:0:0:0", 96],
] as const) {
  PRIVATE.addSubnet(network, prefix, "ipv6");
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function hasDisallowedControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Send one HTTPS request pinned to pre-validated IP addresses so DNS rebinding
 * between `checkAddress()` and the TCP connection cannot reach a private IP.
 */
function pinnedHttpsRequest(
  url: string,
  method: "POST" | "OPTIONS",
  extraHeaders: Readonly<Record<string, string>>,
  payload: string | undefined,
  addresses: readonly LookupAddress[],
  signal: AbortSignal,
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const parsed = new URL(url);
    const headers: Record<string, string> = { ...extraHeaders };
    if (payload !== undefined) {
      headers["content-length"] = String(Buffer.byteLength(payload));
    }
    const req = https.request(
      parsed,
      {
        method,
        headers,
        signal,
        lookup: (_host, opts, callback) => {
          if (typeof opts === "object" && opts !== null && opts.all === true) {
            callback(null, [...addresses]);
            return;
          }
          const wanted =
            typeof opts === "object" && opts !== null ? opts.family : undefined;
          const match =
            (wanted === 4 || wanted === 6
              ? addresses.find((entry) => entry.family === wanted)
              : undefined) ?? addresses[0];
          if (!match) {
            callback(new Error("no verified address available"), "", 4);
            return;
          }
          callback(null, match.address, match.family);
        },
      },
      (res) => {
        const status = res.statusCode ?? 500;
        const headers = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            for (const item of value) headers.append(key, item);
          } else {
            headers.set(key, value);
          }
        }
        if (
          method === "OPTIONS" ||
          NULL_BODY_STATUSES.has(status) ||
          (status >= 300 && status < 400)
        ) {
          res.resume();
          resolve(new Response(null, { status, headers }));
          return;
        }
        const stream = Readable.toWeb(res) as ReadableStream<Uint8Array>;
        resolve(new Response(stream, { status, headers }));
      },
    );
    req.on("error", reject);
    if (payload !== undefined) {
      req.end(payload);
    } else {
      req.end();
    }
  });
}

function headerIncludesToken(value: string | null, token: string): boolean {
  if (!value) return false;
  const wanted = token.toLowerCase();
  return value
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .some((part) => part === "*" || part === wanted);
}

function originAllowed(header: string | null, origin: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  return trimmed === "*" || trimmed === origin;
}

/** One RPC under audit. Collects what it did wrong and what it could not answer. */
export class Endpoint {
  /** Evidence of false data or an unsafe address. Any entry fails the audit. */
  readonly malicious: string[] = [];
  /** Calls without an answer. An outage is not evidence of malice. */
  readonly unanswered: string[] = [];
  readonly url: string;
  readonly #blocklist: ReadonlySet<string>;
  #addresses: readonly LookupAddress[] = [];
  #blocked = false;
  #id = 0;

  constructor(
    readonly entry: AuditedEndpoint,
    readonly options: AuditOptions,
  ) {
    this.url = entry.url;
    this.#blocklist = new Set(
      [...options.blocklist].map((domain) =>
        domain.toLowerCase().replace(/\.+$/, ""),
      ),
    );
  }

  flag(detail: string): void {
    if (!this.malicious.includes(detail)) this.malicious.push(detail);
  }

  /** Check the address itself. Nothing is sent to an endpoint that fails. */
  async checkAddress(): Promise<void> {
    let parsed: URL;
    try {
      parsed = new URL(this.url);
    } catch {
      this.flag("the URL is malformed");
      this.#blocked = true;
      return;
    }
    const { protocol, hostname, username, password } = parsed;
    const normalizedHost = hostname.toLowerCase().replace(/\.+$/, "");
    if (protocol !== "https:") this.flag("the URL is not https");
    if (username || password) this.flag("the URL contains credentials");
    if (isIP(normalizedHost.replace(/^\[|\]$/g, "")))
      this.flag("the URL is a bare IP address");
    if (normalizedHost.includes("xn--"))
      this.flag("the hostname uses look-alike characters");
    this.#checkHost(normalizedHost, "the endpoint");
    if (this.malicious.length > 0) {
      this.#blocked = true;
      return;
    }
    const lookup =
      this.options.lookup ?? ((host) => dns.lookup(host, { all: true }));
    let addresses: readonly LookupAddress[];
    try {
      addresses = await lookup(normalizedHost);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      this.unanswered.push(`dns: ${reason}`);
      this.#blocked = true;
      return;
    }
    if (!Array.isArray(addresses) || addresses.length === 0) {
      this.unanswered.push("dns: lookup returned no addresses");
      this.#blocked = true;
      return;
    }
    for (const { address, family } of addresses) {
      const detected = isIP(address);
      const effectiveFamily = detected === 6 ? 6 : detected === 4 ? 4 : family;
      if (
        detected === 0 ||
        PRIVATE.check(address, effectiveFamily === 6 ? "ipv6" : "ipv4")
      ) {
        this.flag(`${hostname} resolves to the private address ${address}`);
      }
    }
    this.#addresses = addresses;
    this.#blocked = this.malicious.length > 0;
  }

  /** Verify browser CORS preflight (`OPTIONS`) for `application/json` POST requests. */
  async checkCors(attempts = 3): Promise<void> {
    const origin = this.options.corsOrigin;
    if (this.#blocked || !origin) return;
    let lastError = "not sent";
    for (let attempt = 0; attempt < attempts && !this.#blocked; attempt += 1) {
      if (attempt > 0)
        await sleep((this.options.retryDelay ?? 1_000) * attempt);
      const signal = AbortSignal.timeout(TIMEOUT_MS);
      const headers = {
        origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      };
      let response: Response;
      try {
        if (this.options.fetchFn) {
          response = await this.options.fetchFn(this.url, {
            method: "OPTIONS",
            redirect: "manual",
            headers,
            signal,
          });
        } else {
          if (this.#addresses.length === 0) return;
          response = await pinnedHttpsRequest(
            this.url,
            "OPTIONS",
            headers,
            undefined,
            this.#addresses,
            signal,
          );
        }
      } catch (cause) {
        lastError = cause instanceof Error ? cause.message : String(cause);
        continue;
      }
      if (response.status === 429 || response.status >= 500) {
        lastError = `HTTP ${response.status}`;
        continue;
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (location !== null) {
          this.flag(`CORS preflight redirects to ${location}`);
        } else {
          this.flag(`CORS preflight returned HTTP ${response.status} redirect`);
        }
        return;
      }
      if (response.status < 200 || response.status >= 300) {
        this.flag(
          `blocks browser CORS preflight for ${origin} (HTTP ${response.status})`,
        );
        return;
      }
      const allowOrigin = response.headers.get("access-control-allow-origin");
      if (!originAllowed(allowOrigin, origin)) {
        this.flag(
          `blocks browser CORS preflight for ${origin} (missing or mismatched Access-Control-Allow-Origin)`,
        );
        return;
      }
      const allowHeaders = response.headers.get("access-control-allow-headers");
      if (!headerIncludesToken(allowHeaders, "content-type")) {
        this.flag(
          `blocks browser CORS preflight for ${origin} (Access-Control-Allow-Headers does not allow content-type)`,
        );
        return;
      }
      const allowMethods = response.headers.get("access-control-allow-methods");
      if (allowMethods !== null && !headerIncludesToken(allowMethods, "POST")) {
        this.flag(
          `blocks browser CORS preflight for ${origin} (Access-Control-Allow-Methods does not allow POST)`,
        );
      }
      return;
    }
    this.unanswered.push(`cors preflight: ${lastError}`);
  }

  /** Call a method the endpoint should serve. `undefined` means it gave no answer. */
  async call(
    method: string,
    params: readonly unknown[] = [],
  ): Promise<unknown> {
    if (this.#blocked || this.entry.unsupportedMethods?.includes(method))
      return undefined;
    const reply = await this.request(method, params);
    if ("result" in reply) {
      if (reply.result === null || reply.result === undefined) {
        if (NULLABLE_METHODS.has(method)) {
          this.unanswered.push(`${method}: returned null`);
        } else {
          this.flag(`${method} returned null`);
        }
        return undefined;
      }
      return reply.result;
    }
    this.unanswered.push(`${method}: ${reply.error}`);
    return undefined;
  }

  /** Send one request, retrying outages and rate limits but never a wrong answer. */
  async request(
    method: string,
    params: readonly unknown[] = [],
    attempts = 3,
  ): Promise<Reply> {
    let error = "not sent";
    for (let attempt = 0; attempt < attempts && !this.#blocked; attempt += 1) {
      if (attempt > 0)
        await sleep((this.options.retryDelay ?? 1_000) * attempt);
      try {
        const reply = await this.#send(method, params);
        if ("result" in reply || !reply.retry) return reply;
        error = reply.error;
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
      }
    }
    return { error };
  }

  async #send(
    method: string,
    params: readonly unknown[],
  ): Promise<{ result: unknown } | { error: string; retry: boolean }> {
    this.#id += 1;
    const id = this.#id;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (this.options.corsOrigin) {
      headers.origin = this.options.corsOrigin;
    }
    let response: Response;
    if (this.options.fetchFn) {
      response = await this.options.fetchFn(this.url, {
        method: "POST",
        redirect: "manual",
        headers,
        body: payload,
        signal,
      });
    } else {
      if (this.#addresses.length === 0) {
        this.#blocked = true;
        return { error: "address not verified", retry: false };
      }
      response = await pinnedHttpsRequest(
        this.url,
        "POST",
        headers,
        payload,
        this.#addresses,
        signal,
      );
    }
    const location = response.headers.get("location");
    if (location !== null) {
      let target: URL;
      try {
        target = new URL(location, this.url);
      } catch {
        this.flag("redirects requests to a malformed Location header");
        this.#blocked = true;
        return {
          error: `HTTP ${response.status} malformed redirect`,
          retry: false,
        };
      }
      if (
        target.protocol !== "https:" ||
        target.origin !== new URL(this.url).origin
      ) {
        this.flag(
          `redirects requests to ${target.origin !== "null" ? target.origin : target.href}`,
        );
        if (target.hostname)
          this.#checkHost(target.hostname, "its redirect target");
        this.#blocked = true;
      }
      return { error: `HTTP ${response.status} redirect`, retry: false };
    }
    if (response.status >= 300 && response.status < 400) {
      this.flag(
        `returned HTTP ${response.status} redirect without a Location header`,
      );
      this.#blocked = true;
      return {
        error: `HTTP ${response.status} redirect without Location`,
        retry: false,
      };
    }
    const text = await readResponseText(response, MAX_BYTES);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      // Outage and bot-check pages are HTML. No JSON-RPC client would use one.
      return { error: `HTTP ${response.status}, not JSON`, retry: true };
    }
    this.#checkBody(body);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return { error: "not a JSON-RPC response", retry: false };
    }
    const envelope = body as {
      id?: unknown;
      result?: unknown;
      error?: unknown;
    };
    if (envelope.error == null && "result" in envelope) {
      if (
        this.options.corsOrigin &&
        !originAllowed(
          response.headers.get("access-control-allow-origin"),
          this.options.corsOrigin,
        )
      ) {
        this.flag(
          `blocks browser CORS on POST for ${this.options.corsOrigin} (missing Access-Control-Allow-Origin)`,
        );
      }
      if (envelope.id === id) return { result: envelope.result };
      this.flag(`answered ${method} with a response to another request`);
      return { error: "mismatched id", retry: false };
    }
    const detail = JSON.stringify(envelope.error ?? envelope).slice(0, 200);
    const retry =
      response.status === 429 ||
      response.status >= 500 ||
      /-32005|rate.?limit|too many/i.test(detail);
    return { error: detail, retry };
  }

  #checkHost(host: string, what: string): void {
    const normalized = host
      .toLowerCase()
      .replace(/[.,;:!?\]})*'"]+$/, "")
      .replace(/\.+$/, "");
    if (!normalized) return;
    const labels = normalized.split(".");
    for (let index = 0; index < labels.length - 1; index += 1) {
      const domain = labels.slice(index).join(".");
      if (this.#blocklist.has(domain)) {
        this.flag(`${what} is on the phishing blocklist: ${domain}`);
      }
    }
  }

  /** Walk decoded JSON keys and strings so RFC-8259 escapes cannot bypass inspection. */
  #checkBody(root: unknown): void {
    const stack: unknown[] = [root];
    while (stack.length > 0) {
      const value = stack.pop();
      if (typeof value === "string") {
        this.#checkString(value);
        continue;
      }
      if (typeof value !== "object" || value === null) continue;
      if (Array.isArray(value)) {
        for (let index = value.length - 1; index >= 0; index -= 1) {
          stack.push(value[index]);
        }
        continue;
      }
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if (key === "__proto__") {
          this.flag("a response tries to alter object prototypes");
        }
        this.#checkString(key);
        stack.push(record[key]);
      }
    }
  }

  /** Error messages reach users and logs, so check what decoded strings carry. */
  #checkString(value: string): void {
    if (/<script|javascript:/i.test(value))
      this.flag("a response contains a script");
    if (hasDisallowedControl(value))
      this.flag("a response contains terminal control codes");
    for (const [rawLink] of value.matchAll(/https?:\/\/[^\s"'\\<>)]+/gi)) {
      const link = rawLink.replace(/[.,;:!?\]})*'^|]+$/, "");
      if (URL.canParse(link))
        this.#checkHost(new URL(link).hostname, "a link it returned");
    }
  }
}

import { promises as dns, type LookupAddress } from "node:dns";
import { BlockList, isIP } from "node:net";

import { readResponseText } from "../src/core/http-util.js";
import type { AuditedEndpoint } from "./chains.js";

export interface AuditOptions {
  /** Known phishing domains. A listed domain also covers its subdomains. */
  readonly blocklist: ReadonlySet<string>;
  readonly fetchFn?: typeof fetch;
  readonly lookup?: (host: string) => Promise<readonly LookupAddress[]>;
  /** Milliseconds before the first retry; the second waits twice as long. Default: 1000. */
  readonly retryDelay?: number;
}

type Reply = { readonly result: unknown } | { readonly error: string };

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 8 * 1024 * 1024;

const PRIVATE = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const) {
  PRIVATE.addSubnet(network, prefix, "ipv4");
}
PRIVATE.addAddress("::1", "ipv6");
PRIVATE.addAddress("::", "ipv6");
PRIVATE.addSubnet("fc00::", 7, "ipv6");
PRIVATE.addSubnet("fe80::", 10, "ipv6");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One RPC under audit. Collects what it did wrong and what it could not answer. */
export class Endpoint {
  /** Evidence of false data or an unsafe address. Any entry fails the audit. */
  readonly malicious: string[] = [];
  /** Calls without an answer. An outage is not evidence of malice. */
  readonly unanswered: string[] = [];
  readonly url: string;
  #blocked = false;
  #id = 0;

  constructor(
    readonly entry: AuditedEndpoint,
    readonly options: AuditOptions,
  ) {
    this.url = entry.url;
  }

  flag(detail: string): void {
    if (!this.malicious.includes(detail)) this.malicious.push(detail);
  }

  /** Check the address itself. Nothing is sent to an endpoint that fails. */
  async checkAddress(): Promise<void> {
    const { protocol, hostname, username, password } = new URL(this.url);
    if (protocol !== "https:") this.flag("the URL is not https");
    if (username || password) this.flag("the URL contains credentials");
    if (isIP(hostname.replace(/^\[|\]$/g, "")))
      this.flag("the URL is a bare IP address");
    if (hostname.includes("xn--"))
      this.flag("the hostname uses look-alike characters");
    this.#checkHost(hostname, "the endpoint");
    const lookup =
      this.options.lookup ?? ((host) => dns.lookup(host, { all: true }));
    const addresses = await lookup(hostname).catch(() => []);
    for (const { address, family } of addresses) {
      if (PRIVATE.check(address, family === 6 ? "ipv6" : "ipv4")) {
        this.flag(`${hostname} resolves to the private address ${address}`);
      }
    }
    this.#blocked = this.malicious.length > 0;
  }

  /** Call a method the endpoint should serve. `undefined` means it gave no answer. */
  async call(
    method: string,
    params: readonly unknown[] = [],
  ): Promise<unknown> {
    if (this.#blocked || this.entry.unsupportedMethods?.includes(method))
      return undefined;
    const reply = await this.request(method, params);
    if ("result" in reply) return reply.result ?? undefined;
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
    const response = await (this.options.fetchFn ?? fetch)(this.url, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const location = response.headers.get("location");
    if (location !== null) {
      const target = new URL(location, this.url);
      if (target.origin !== new URL(this.url).origin) {
        this.flag(`redirects requests to ${target.origin}`);
        this.#checkHost(target.hostname, "its redirect target");
        this.#blocked = true;
      }
      return { error: `HTTP ${response.status} redirect`, retry: false };
    }
    const text = await readResponseText(response, MAX_BYTES);
    let body: { id?: unknown; result?: unknown; error?: unknown };
    try {
      body = JSON.parse(text);
    } catch {
      // Outage and bot-check pages are HTML. No JSON-RPC client would use one.
      return { error: `HTTP ${response.status}, not JSON`, retry: true };
    }
    this.#checkText(text);
    if (typeof body !== "object" || body === null) {
      return { error: "not a JSON-RPC response", retry: false };
    }
    if (body.error == null && "result" in body) {
      if (body.id === id) return { result: body.result };
      this.flag(`answered ${method} with a response to another request`);
      return { error: "mismatched id", retry: false };
    }
    const detail = JSON.stringify(body.error ?? body).slice(0, 200);
    const retry =
      response.status === 429 ||
      response.status >= 500 ||
      /-32005|rate.?limit|too many/i.test(detail);
    return { error: detail, retry };
  }

  #checkHost(host: string, what: string): void {
    const labels = host.toLowerCase().split(".");
    for (let index = 0; index < labels.length - 1; index += 1) {
      const domain = labels.slice(index).join(".");
      if (this.options.blocklist.has(domain)) {
        this.flag(`${what} is on the phishing blocklist: ${domain}`);
      }
    }
  }

  /** Error messages reach users and logs, so check what they carry. */
  #checkText(text: string): void {
    if (text.includes('"__proto__"'))
      this.flag("a response tries to alter object prototypes");
    if (/<script|javascript:/i.test(text))
      this.flag("a response contains a script");
    if (/\\u001b/i.test(text))
      this.flag("a response contains terminal control codes");
    for (const [link] of text.matchAll(/https?:\/\/[^\s"'\\<>)]+/gi)) {
      if (URL.canParse(link))
        this.#checkHost(new URL(link).hostname, "a link it returned");
    }
  }
}

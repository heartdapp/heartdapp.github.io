import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseGwei } from "viem";
import { describe, expect, it } from "vitest";
import { DOCS_CSP_DIRECTIVES } from "../../docs/src/lib/csp";
import webAstroConfig from "../astro.config";
import { parseSent } from "../src/lib/bridge-query";
import {
  BRIDGE_SUBGRAPH_ORIGINS,
  CSP_CONNECT_SOURCES,
  ETHEREUM_MAINNET_ENDPOINTS,
  PULSECHAIN_MAINNET_ENDPOINTS,
  WALLET_CONNECT_ORIGINS,
} from "../src/lib/endpoints";
import {
  computePulsechainFees,
  MAX_PULSECHAIN_BASE_FEE,
  MAX_PULSECHAIN_PRIORITY_FEE,
} from "../src/lib/gas";
import { tokenColor } from "../src/lib/token-colors";
import { priceBySymbol } from "../src/lib/valuation";
import { savedSource } from "../src/mock/chain";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

const readRepoFile = (relativePath: string) =>
  readFileSync(resolve(REPO_ROOT, relativePath), "utf8");

function walkFiles(
  dirRelative: string,
  predicate: (relPath: string) => boolean,
): string[] {
  const root = resolve(REPO_ROOT, dirRelative);
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.replaceAll("\\", "/"))
    .filter((entry) => predicate(entry))
    .map((entry) => `${dirRelative}/${entry}`);
}

/**
 * Exact direct dependency allowlist across every workspace package.
 * Adding any new dependency or plugin requires deliberate owner review under `.github/CODEOWNERS`
 * and an explicit update here.
 */
const ALLOWED_PACKAGES: Record<
  string,
  { deps: readonly string[]; devDeps: readonly string[] }
> = {
  "package.json": {
    deps: [],
    devDeps: ["@biomejs/biome", "@vitest/coverage-istanbul", "turbo", "vitest"],
  },
  "apps/web/package.json": {
    deps: [
      "@astrojs/react",
      "@heartdapp/avatar",
      "@heartdapp/coinbase-wallet",
      "@heartdapp/contracts",
      "@heartdapp/drawer",
      "@heartdapp/mock-evm",
      "@heartdapp/number-flow",
      "@heartdapp/qr",
      "@heartdapp/safe",
      "@heartdapp/smart-rpc",
      "@heartdapp/walletconnect",
      "@tanstack/react-query",
      "@wagmi/connectors",
      "@wagmi/core",
      "astro",
      "react",
      "react-dom",
      "viem",
      "wagmi",
    ],
    devDeps: [
      "@astrojs/check",
      "@heartdapp/clear-signing",
      "@heartdapp/tsconfig",
      "@types/node",
      "@types/react",
      "@types/react-dom",
      "typescript",
      "vitest",
    ],
  },
  "apps/docs/package.json": {
    deps: [
      "@astrojs/markdown-remark",
      "@astrojs/starlight",
      "@heartdapp/contracts",
      "astro",
    ],
    devDeps: [
      "@astrojs/check",
      "@heartdapp/tsconfig",
      "@types/node",
      "typescript",
      "vitest",
    ],
  },
  "packages/avatar/package.json": {
    deps: [],
    devDeps: [
      "@heartdapp/tsconfig",
      "@types/react",
      "@types/react-dom",
      "react",
      "react-dom",
      "typescript",
      "vitest",
    ],
  },
  "packages/coinbase-wallet/package.json": {
    deps: [],
    devDeps: [
      "@heartdapp/tsconfig",
      "@types/node",
      "@wagmi/core",
      "typescript",
      "viem",
      "vitest",
    ],
  },
  "packages/contracts/package.json": {
    deps: [],
    devDeps: [
      "@heartdapp/tsconfig",
      "@types/node",
      "typescript",
      "viem",
      "vitest",
    ],
  },
  "packages/clear-signing/package.json": {
    deps: ["@ethereum-sourcify/clear-signing", "@heartdapp/contracts"],
    devDeps: [
      "@heartdapp/tsconfig",
      "@types/node",
      "ajv",
      "typescript",
      "viem",
      "vitest",
    ],
  },
  "packages/drawer/package.json": {
    deps: [],
    devDeps: [
      "@heartdapp/tsconfig",
      "@types/react",
      "@types/react-dom",
      "react",
      "react-dom",
      "typescript",
      "vitest",
    ],
  },
  "packages/mock-evm/package.json": {
    deps: [],
    devDeps: ["@heartdapp/tsconfig", "@types/node", "typescript", "vitest"],
  },
  "packages/number-flow/package.json": {
    deps: [],
    devDeps: [
      "@heartdapp/tsconfig",
      "@types/react",
      "@types/react-dom",
      "react",
      "react-dom",
      "typescript",
      "vitest",
    ],
  },
  "packages/qr/package.json": {
    deps: [],
    devDeps: ["@heartdapp/tsconfig", "@types/node", "typescript", "vitest"],
  },
  "packages/safe/package.json": {
    deps: [],
    devDeps: [
      "@heartdapp/tsconfig",
      "@types/node",
      "@wagmi/core",
      "typescript",
      "viem",
      "vitest",
    ],
  },
  "packages/smart-rpc/package.json": {
    deps: ["viem"],
    devDeps: ["@heartdapp/tsconfig", "@types/node", "typescript", "vitest"],
  },
  "packages/walletconnect/package.json": {
    deps: ["@noble/ciphers", "@noble/curves", "@noble/hashes"],
    devDeps: ["@heartdapp/tsconfig", "@types/node", "typescript", "vitest"],
  },
};

const FORBIDDEN_HOST_PATTERNS = [
  /privy\.io/i,
  /pulse\.walletconnect\.org/i,
  /explorer-api\.walletconnect\.com/i,
  /google-analytics\.com/i,
  /googletagmanager\.com/i,
  /doubleclick\.net/i,
  /segment\.(com|io)/i,
  /mixpanel\.com/i,
  /amplitude\.com/i,
  /sentry\.io/i,
  /posthog\.com/i,
  /datadoghq\.com/i,
  /cloudflareinsights\.com/i,
  /hotjar\.com/i,
  /facebook\.(com|net)/i,
];

describe("CSP, privacy, and content-source allowlist lockdown", () => {
  it("keeps apps/web CSP strictly scoped with hash-only scripts and exact connect-src allowlist", () => {
    const csp = webAstroConfig.security?.csp;
    expect(csp && typeof csp === "object").toBe(true);
    if (!csp || typeof csp !== "object") throw new Error("Missing web CSP");

    expect(csp.directives).toEqual([
      "default-src 'none'",
      `connect-src ${CSP_CONNECT_SOURCES.join(" ")}`,
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "manifest-src 'self'",
      "worker-src 'self'",
      "frame-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ]);
    expect(csp.scriptDirective?.resources).toEqual([
      "'self'",
      "'wasm-unsafe-eval'",
    ]);
    expect(csp.scriptDirective?.resources).not.toContain("'unsafe-inline'");
    expect(csp.scriptDirective?.resources).not.toContain("'unsafe-eval'");
    expect((csp.scriptDirective?.hashes ?? []).length).toBeGreaterThanOrEqual(
      2,
    );
    for (const hash of csp.scriptDirective?.hashes ?? []) {
      expect(hash).toMatch(/^sha256-[A-Za-z0-9+/=]{43,44}$/);
    }
  });

  it("strictly scopes every connect-src origin and forbids wildcards, insecure schemes, Privy, and telemetry", () => {
    const expected = [
      "'self'",
      ...ETHEREUM_MAINNET_ENDPOINTS,
      ...PULSECHAIN_MAINNET_ENDPOINTS,
      ...BRIDGE_SUBGRAPH_ORIGINS,
      ...WALLET_CONNECT_ORIGINS,
    ];
    expect(CSP_CONNECT_SOURCES).toEqual(expected);

    for (const source of [...CSP_CONNECT_SOURCES, ...DOCS_CSP_DIRECTIVES]) {
      expect(source, `wildcard forbidden: ${source}`).not.toContain("*");
      for (const pattern of FORBIDDEN_HOST_PATTERNS) {
        expect(source, `forbidden host in ${source}`).not.toMatch(pattern);
      }
    }

    for (const source of CSP_CONNECT_SOURCES) {
      if (source === "'self'") continue;
      const parsed = new URL(source);
      expect(["https:", "wss:"]).toContain(parsed.protocol);
      expect(parsed.username).toBe("");
      expect(parsed.password).toBe("");
    }
  });

  it("allows only audited Astro integrations with zero unauthorized plugins", () => {
    const webConfig = readRepoFile("apps/web/astro.config.ts");
    const docsConfig = readRepoFile("apps/docs/astro.config.ts");
    expect(webConfig).toContain("integrations: [react()]");
    expect(webConfig).not.toMatch(/\bplugins\s*:/);
    expect(docsConfig).toContain("integrations: [");
    expect(docsConfig).not.toMatch(/\bplugins\s*:/);
  });
});

describe("dependency, package, and supply-chain lockdown", () => {
  it("matches the exact direct dependency allowlist with zero lifecycle scripts or untrusted specifiers", () => {
    for (const [manifestPath, allowed] of Object.entries(ALLOWED_PACKAGES)) {
      const pkg = JSON.parse(readRepoFile(manifestPath)) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        trustedDependencies?: unknown;
        scripts?: Record<string, string>;
      };

      expect(
        Object.keys(pkg.dependencies ?? {}).sort(),
        `${manifestPath} dependencies changed`,
      ).toEqual([...allowed.deps].sort());
      expect(
        Object.keys(pkg.devDependencies ?? {}).sort(),
        `${manifestPath} devDependencies changed`,
      ).toEqual([...allowed.devDeps].sort());

      // Forbid lifecycle install hooks and trustedDependencies.
      expect(pkg.trustedDependencies, manifestPath).toBeUndefined();
      for (const hook of [
        "preinstall",
        "install",
        "postinstall",
        "prepare",
        "prepublishOnly",
      ]) {
        expect(
          pkg.scripts?.[hook],
          `${manifestPath} script ${hook}`,
        ).toBeUndefined();
      }

      // Forbid direct git/http/https/github/file dependency specifiers.
      for (const [dep, spec] of Object.entries({
        ...pkg.dependencies,
        ...pkg.devDependencies,
      })) {
        expect(
          spec,
          `${manifestPath} disallowed specifier for ${dep}: ${spec}`,
        ).not.toMatch(/^(?:git\+|https?:|github:|file:|link:)/i);
      }
    }
  });

  it("enforces ignoreScripts=true in bunfig.toml, SHA-512 lockfile hygiene, and credential gitignore rules", () => {
    const bunfig = readRepoFile("bunfig.toml");
    expect(bunfig).toMatch(/^\s*ignoreScripts\s*=\s*true\b/m);

    const lockfile = readRepoFile("bun.lock");
    expect(lockfile).not.toMatch(/"(?:git\+|github:|https?:\/\/[^"]+\.tgz)"/i);

    const gitignore = readRepoFile(".gitignore");
    for (const pattern of [
      ".env",
      ".env.*",
      ".npmrc",
      "*.pem",
      "*.key",
      "*.p12",
      "*.pfx",
      "secrets.*",
    ]) {
      expect(gitignore, `.gitignore missing ${pattern}`).toContain(pattern);
    }
  });

  it("locks down security-critical files and packages in .github/CODEOWNERS", () => {
    const codeowners = readRepoFile(".github/CODEOWNERS");
    const requiredProtected = [
      "/.github/",
      "/package.json",
      "/bun.lock",
      "/bunfig.toml",
      "/osv-scanner.toml",
      "/turbo.json",
      "/apps/*/package.json",
      "/packages/*/package.json",
      "/apps/web/astro.config.ts",
      "/apps/docs/astro.config.ts",
      "/apps/docs/src/lib/csp.ts",
      "/apps/web/src/lib/endpoints.ts",
      "/apps/web/src/lib/frame.ts",
      "/apps/web/src/lib/wallet.ts",
      "/apps/web/src/lib/wagmi.ts",
      "/apps/web/src/lib/walletconnect.ts",
      "/apps/web/src/lib/history-cache.ts",
      "/apps/web/src/lib/bridge.ts",
      "/apps/web/src/lib/gas.ts",
      "/apps/web/tests/wallet.test.ts",
      "/apps/web/tests/security-lockdown.test.ts",
      "/apps/docs/tests/security.test.ts",
      "/packages/avatar/",
      "/packages/clear-signing/",
      "/packages/coinbase-wallet/",
      "/packages/contracts/",
      "/packages/drawer/",
      "/packages/mock-evm/",
      "/packages/number-flow/",
      "/packages/qr/",
      "/packages/safe/",
      "/packages/smart-rpc/",
      "/packages/walletconnect/",
    ];
    for (const entry of requiredProtected) {
      expect(codeowners, `CODEOWNERS missing ${entry}`).toContain(entry);
    }
  });
});

describe("static injection, SVG hygiene, and secret-leakage lockdown", () => {
  const sourceRoots = [
    "apps/web/src",
    "apps/docs/src",
    "packages/avatar/src",
    "packages/clear-signing/src",
    "packages/coinbase-wallet/src",
    "packages/contracts/src",
    "packages/drawer/src",
    "packages/mock-evm/src",
    "packages/number-flow/src",
    "packages/qr/src",
    "packages/safe/src",
    "packages/smart-rpc/src",
    "packages/walletconnect/src",
  ];

  it("contains zero unsafe dynamic code execution or raw HTML injection sinks", () => {
    const bannedPatterns: Array<{ label: string; regex: RegExp }> = [
      { label: "eval()", regex: /\beval\s*\(/ },
      { label: "new Function()", regex: /\bnew\s+Function\s*\(/ },
      {
        label: "dangerouslySetInnerHTML",
        regex: /\bdangerouslySetInnerHTML\b/,
      },
      { label: "innerHTML", regex: /\.innerHTML\b/ },
      { label: "outerHTML", regex: /\.outerHTML\b/ },
      { label: "document.write", regex: /\bdocument\.write\s*\(/ },
      { label: "insertAdjacentHTML", regex: /\.insertAdjacentHTML\s*\(/ },
      { label: "Astro set:html", regex: /\bset:html\s*=/ },
      { label: "javascript: URL", regex: /["'`]\s*javascript:/i },
    ];

    const files = sourceRoots.flatMap((dir) =>
      walkFiles(dir, (f) => /\.(tsx?|mjs|cjs|js|astro)$/.test(f)),
    );
    expect(files.length).toBeGreaterThan(20);

    const violations: string[] = [];
    for (const file of files) {
      const content = readRepoFile(file);
      for (const { label, regex } of bannedPatterns) {
        if (!regex.test(content)) continue;
        // Allow ONLY the two audited static CSP-hashed head scripts:
        // 1. frame.ts's anti-clickjacking documentElement.innerHTML replacement
        // 2. page.astro's <script is:inline set:html={FRAME_SCRIPT|THEME_SCRIPT} />
        if (
          file === "apps/web/src/lib/frame.ts" &&
          label === "innerHTML" &&
          content.includes(
            'document.documentElement.innerHTML=\'<a href="" target="_blank" rel="noopener">Heartdapp</a>\'',
          )
        ) {
          continue;
        }
        if (
          file === "apps/web/src/layouts/page.astro" &&
          label === "Astro set:html"
        ) {
          const matches = [
            ...content.matchAll(/\bset:html\s*=\s*\{([^}]+)\}/g),
          ].map(([, expr = ""]) => expr.trim());
          if (
            matches.length > 0 &&
            matches.every(
              (expr) => expr === "FRAME_SCRIPT" || expr === "THEME_SCRIPT",
            )
          ) {
            continue;
          }
        }
        violations.push(`${file}: ${label}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps every SVG asset strictly static with no scripts, handlers, foreignObject, or external links", () => {
    const svgs = [
      ...walkFiles("apps/web/src", (f) => f.endsWith(".svg")),
      ...walkFiles("apps/web/public", (f) => f.endsWith(".svg")),
      ...walkFiles("apps/docs/src", (f) => f.endsWith(".svg")),
      ...walkFiles("apps/docs/public", (f) => f.endsWith(".svg")),
    ];
    expect(svgs.length).toBeGreaterThan(0);

    const forbiddenSvg =
      /<script\b|<foreignObject\b|<iframe\b|<object\b|<embed\b|\bon[a-z]+\s*=|javascript:|(?:xlink:)?href\s*=\s*["']\s*https?:/i;
    const violations = svgs.filter((file) =>
      forbiddenSvg.test(readRepoFile(file)),
    );
    expect(violations).toEqual([]);
  });

  it("contains zero hardcoded private keys, API keys, cloud tokens, or tracked .env files", () => {
    const secretPatterns: Array<{ label: string; regex: RegExp }> = [
      { label: "PEM private key", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
      {
        label: "GitHub PAT",
        regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/,
      },
      {
        label: "GitHub fine-grained PAT",
        regex: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/,
      },
      { label: "AWS access key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
      { label: "Stripe live key", regex: /\bsk_live_[0-9a-zA-Z]{20,}\b/ },
      {
        label: "Privy SDK/domain reference",
        regex: /@privy-io\/|auth\.privy\.io/i,
      },
    ];

    const files = [
      ...sourceRoots.flatMap((dir) =>
        walkFiles(
          dir,
          (f) =>
            /\.(tsx?|mjs|cjs|js|astro|json)$/.test(f) &&
            !f.includes("mock/state/"),
        ),
      ),
      ".github/reports.mjs",
      "apps/web/astro.config.ts",
      "apps/docs/astro.config.ts",
    ];

    const violations: string[] = [];
    for (const file of files) {
      const content = readRepoFile(file);
      for (const { label, regex } of secretPatterns) {
        if (regex.test(content)) violations.push(`${file}: ${label}`);
      }
    }
    expect(violations).toEqual([]);
    // Verify zero .env / key files are tracked in git (local untracked dev .env files are ignored by .gitignore).
    const trackedSecrets = execFileSync(
      "git",
      [
        "ls-files",
        "--",
        ".env",
        "**/.env",
        "**/.env.*",
        "*.pem",
        "*.key",
        "*.p12",
        "*.pfx",
      ],
      { cwd: REPO_ROOT, encoding: "utf8" },
    )
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.endsWith(".env.example"));
    expect(trackedSecrets).toEqual([]);
  });
});

describe("hardening regression invariants", () => {
  it("caps PulseChain priority fee and base fee from an adversarial public RPC", () => {
    const fees = computePulsechainFees({
      latestBaseFee: parseGwei("500000"),
      feeHistory: {
        baseFeePerGas: Array(21).fill(parseGwei("500000")),
        gasUsedRatio: Array(20).fill(0.7),
        reward: Array(20).fill([parseGwei("10000000000")]), // 10 PLS / gas attack
      },
    });
    expect(fees.maxPriorityFeePerGas).toBeLessThanOrEqual(
      parseGwei("500000") * 2n,
    );
    expect(fees.maxPriorityFeePerGas).toBeLessThanOrEqual(
      MAX_PULSECHAIN_PRIORITY_FEE,
    );

    const inflatedBoth = computePulsechainFees({
      latestBaseFee: parseGwei("999999999999"),
      feeHistory: {
        baseFeePerGas: Array(21).fill(parseGwei("999999999999")),
        gasUsedRatio: Array(20).fill(0.7),
        reward: Array(20).fill([parseGwei("999999999999")]),
      },
    });
    expect(inflatedBoth.maxPriorityFeePerGas).toBeLessThanOrEqual(
      MAX_PULSECHAIN_PRIORITY_FEE,
    );
    expect(inflatedBoth.maxFeePerGas).toBeLessThanOrEqual(
      MAX_PULSECHAIN_BASE_FEE * 2n + MAX_PULSECHAIN_PRIORITY_FEE,
    );
  });

  it("prevents a newer pool-less partial snapshot from wiping valid chain prices", () => {
    const valid = {
      chainId: 1,
      native: {
        symbol: "ETH",
        wrapped: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        balance: 0n,
      },
      balances: new Map(),
      pools: new Map([
        [
          "0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640",
          {
            sqrtPriceX96: 1_584_563_250_285_286_751_870_879_006_720n,
            liquidity: 1n,
          },
        ],
      ]),
      updatedAt: 1_000,
    };
    const emptyNewer = {
      ...valid,
      pools: new Map(),
      updatedAt: 2_000,
    };
    const priceOf = priceBySymbol([valid, emptyNewer]);
    expect(priceOf(1, "ETH")).toBeDefined();
  });

  it("rejects duplicate mixed-case accounts and duplicate storage slots in Demo savedSource", () => {
    const base = {
      block: {
        number: "0x1",
        hash: `0x${"11".repeat(32)}`,
        timestamp: "0x1",
        gasLimit: "0x1c9c380",
        baseFeePerGas: "0x1",
      },
      codes: ["0x6000"],
      hexDays: [],
    };
    expect(() =>
      savedSource({
        ...base,
        accounts: {
          "0x1111111111111111111111111111111111111111": {
            balance: "0x0",
            nonce: "0x0",
            code: 0,
          },
          "0x111111111111111111111111111111111111111A": {
            balance: "0x0",
            nonce: "0x0",
            code: 0,
          },
          "0x111111111111111111111111111111111111111a": {
            balance: "0x0",
            nonce: "0x0",
            code: 0,
          },
        },
      } as never),
    ).toThrow(/Duplicate account/);
  });

  it("keeps tokenColor prototype-safe and parseSent bounded against future/negative records", () => {
    expect(tokenColor("toString")).toBe("var(--coral)");
    expect(tokenColor("__proto__")).toBe("var(--coral)");
    expect(tokenColor("constructor")).toBe("var(--coral)");

    const now = 1_700_000_000_000;
    const futureOrNegative = JSON.stringify([
      {
        account: "0x1111111111111111111111111111111111111111",
        hash: `0x${"aa".repeat(32)}`,
        from: 369,
        symbol: "DAI",
        arrives: "DAI",
        amount: 10,
        sentAt: now + 3_600_000, // 1h in the future -> rejected
      },
      {
        account: "0x1111111111111111111111111111111111111111",
        hash: `0x${"bb".repeat(32)}`,
        from: 369,
        symbol: "DAI",
        arrives: "DAI",
        amount: -5, // negative -> rejected
        sentAt: now - 1_000,
      },
    ]);
    expect(parseSent(futureOrNegative, now)).toEqual([]);
  });
});

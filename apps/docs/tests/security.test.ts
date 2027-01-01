import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { FRAME_SCRIPT } from "../../web/src/lib/frame";
import astroConfig from "../astro.config";
import {
  DOCS_CSP_DIRECTIVES,
  docsScriptHashes,
  inlineScriptsIn,
  scriptHash,
} from "../src/lib/csp";

const require = createRequire(import.meta.url);
const WORKFLOWS_DIR = new URL("../../../.github/workflows/", import.meta.url);

describe("docs CSP and framing protection (G3-5)", () => {
  it("extracts non-empty <script is:inline> bodies and ignores module scripts", () => {
    const sample = `
      <script>const bundled = 1;</script>
      <script is:inline>const a = 1;</script>
      <script is:inline aria-hidden="true">   </script>
      <script type="text/javascript" is:inline>const b = 2;</script>
    `;
    expect(inlineScriptsIn(sample)).toEqual(["const a = 1;", "const b = 2;"]);
  });

  it("computes sha256 CSP digests matching node:crypto", () => {
    const expected = `sha256-${createHash("sha256").update(FRAME_SCRIPT).digest("base64")}`;
    expect(scriptHash(FRAME_SCRIPT)).toBe(expected);
  });

  it("hashes FRAME_SCRIPT and every inline script from theme-switch and Starlight", () => {
    const hashes = docsScriptHashes();
    expect(hashes).toContain(scriptHash(FRAME_SCRIPT));
    const sources = [
      new URL("../src/components/theme-switch.astro", import.meta.url),
      require.resolve("@astrojs/starlight/components/ThemeProvider.astro"),
      require.resolve("@astrojs/starlight/components/Search.astro"),
      require.resolve("@astrojs/starlight/components/SidebarPersister.astro"),
    ];
    for (const source of sources) {
      const scripts = inlineScriptsIn(readFileSync(source, "utf8"));
      expect(scripts.length).toBeGreaterThan(0);
      for (const script of scripts) {
        expect(hashes).toContain(scriptHash(script));
      }
    }
  });

  it("enforces a restrictive same-origin CSP in astro.config.ts", () => {
    expect(DOCS_CSP_DIRECTIVES).toEqual(
      expect.arrayContaining([
        "default-src 'none'",
        "connect-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "worker-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
      ]),
    );
    const csp = astroConfig.security?.csp;
    expect(csp).toBeTruthy();
    if (!csp || typeof csp !== "object") {
      throw new Error(
        "Expected security.csp object in apps/docs/astro.config.ts",
      );
    }
    expect(csp.directives).toEqual([...DOCS_CSP_DIRECTIVES]);
    expect(csp.scriptDirective?.resources).toEqual([
      "'self'",
      "'wasm-unsafe-eval'",
    ]);
    expect(csp.scriptDirective?.resources).not.toContain("'unsafe-inline'");
    expect(csp.scriptDirective?.resources).not.toContain("'unsafe-eval'");
    expect(csp.scriptDirective?.hashes).toContain(scriptHash(FRAME_SCRIPT));
    expect(csp.styleDirective?.resources).toEqual([
      { resource: "'unsafe-inline'", kind: "attribute" },
    ]);
  });

  it("injects apps/web's Safe-only FRAME_SCRIPT into Starlight head config", () => {
    const configSource = readFileSync(
      new URL("../astro.config.ts", import.meta.url),
      "utf8",
    );
    expect(FRAME_SCRIPT).toContain("https://app.safe.global");
    expect(configSource).toContain(
      'head: [{ tag: "script", content: FRAME_SCRIPT }]',
    );
  });
});

describe("CI workflow supply-chain & verification invariants (G3-3, M90)", () => {
  const workflowFiles = readdirSync(WORKFLOWS_DIR)
    .filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"))
    .sort();

  const readWorkflow = (name: string) =>
    readFileSync(new URL(name, WORKFLOWS_DIR), "utf8");

  it("pins every external GitHub Action to a 40-char commit SHA", () => {
    expect(workflowFiles).toEqual([
      "checks.yml",
      "contracts.yml",
      "deploy.yml",
    ]);
    const pinnedAction = /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}(?:\s+#\s+\S.*)?$/;
    for (const file of workflowFiles) {
      const content = readWorkflow(file);
      const uses = [...content.matchAll(/^\s*-?\s*uses:\s*(.+)$/gm)].map(
        ([, value = ""]) => value.trim(),
      );
      expect(uses.length, file).toBeGreaterThan(0);
      for (const action of uses) {
        if (action.startsWith("./")) continue;
        expect(action, `${file}: ${action}`).toMatch(pinnedAction);
      }
    }
  });

  it("uses --frozen-lockfile and --ignore-scripts on every bun install", () => {
    for (const file of workflowFiles) {
      const content = readWorkflow(file);
      const installs = [...content.matchAll(/bun install[^\n]*/g)].map(
        ([cmd]) => cmd,
      );
      for (const cmd of installs) {
        expect(cmd, `${file}: ${cmd}`).toContain("--frozen-lockfile");
        expect(cmd, `${file}: ${cmd}`).toContain("--ignore-scripts");
      }
    }
  });

  it("gates deploy.yml build behind checks and verifies HTML CSP/frame guard before upload", () => {
    const deploy = readWorkflow("deploy.yml");
    const buildJob = deploy.match(/\n {2}build:\n([\s\S]*?)\n {2}deploy:/)?.[1];
    const deployJob = deploy.match(
      /\n {2}deploy:\n([\s\S]*?)\n {2}reports:/,
    )?.[1];
    const reportsJob = deploy.match(/\n {2}reports:\n([\s\S]*)$/)?.[1];
    expect(buildJob).toBeDefined();
    expect(deployJob).toBeDefined();
    expect(reportsJob).toBeDefined();
    expect(buildJob).toMatch(/^\s+needs:\s*\[checks\]/m);
    expect(buildJob).toContain("github.ref == 'refs/heads/main'");
    expect(buildJob).toContain("persist-credentials: false");
    expect(deployJob).toMatch(/^\s+needs:\s*\[checks,\s*build\]/m);
    expect(deployJob).toContain("github.ref == 'refs/heads/main'");
    // Ensure reports.mjs executes in a separate step without GH_TOKEN in its env.
    const reportStep = reportsJob?.match(
      /node "\$GITHUB_WORKSPACE\/\.github\/reports\.mjs"[\s\S]*?(?=\n {6}- |$)/,
    )?.[0];
    expect(reportStep).toBeDefined();
    expect(reportStep).not.toContain("GH_TOKEN");
    const mvIdx =
      buildJob?.indexOf("mv apps/docs/dist apps/web/dist/docs") ?? -1;
    const cspIdx = buildJob?.indexOf("content-security-policy") ?? -1;
    const frameIdx = buildJob?.indexOf("app.safe.global") ?? -1;
    const uploadIdx = buildJob?.indexOf("actions/upload-pages-artifact@") ?? -1;
    expect(mvIdx).toBeGreaterThan(-1);
    expect(cspIdx).toBeGreaterThan(mvIdx);
    expect(frameIdx).toBeGreaterThan(mvIdx);
    expect(uploadIdx).toBeGreaterThan(cspIdx);
    expect(uploadIdx).toBeGreaterThan(frameIdx);
  });

  it("enforces persist-credentials: false on all read-only checkouts and CODEOWNERS/bunfig/turbo guards", () => {
    for (const file of ["checks.yml", "contracts.yml"]) {
      const content = readWorkflow(file);
      const checkouts = content.match(/actions\/checkout@[0-9a-f]{40}/g) ?? [];
      const noPersist = content.match(/persist-credentials:\s*false/g) ?? [];
      expect(noPersist.length, file).toBe(checkouts.length);
    }

    const codeowners = readFileSync(
      new URL("../../../.github/CODEOWNERS", import.meta.url),
      "utf8",
    );
    for (const protectedPath of [
      "/.github/",
      "/package.json",
      "/bun.lock",
      "/bunfig.toml",
      "/apps/*/package.json",
      "/packages/*/package.json",
      "/apps/web/astro.config.ts",
      "/apps/docs/astro.config.ts",
      "/apps/docs/src/lib/csp.ts",
      "/apps/web/src/lib/wallet.ts",
      "/apps/web/src/lib/wagmi.ts",
      "/apps/web/src/lib/endpoints.ts",
      "/apps/web/src/lib/frame.ts",
      "/packages/contracts/",
      "/packages/clear-signing/",
      "/packages/smart-rpc/",
    ]) {
      expect(codeowners, `CODEOWNERS missing ${protectedPath}`).toContain(
        protectedPath,
      );
    }

    const bunfig = readFileSync(
      new URL("../../../bunfig.toml", import.meta.url),
      "utf8",
    );
    expect(bunfig).toMatch(/^\s*ignoreScripts\s*=\s*true\b/m);

    const turbo = JSON.parse(
      readFileSync(new URL("../../../turbo.json", import.meta.url), "utf8"),
    ) as { tasks: Record<string, { inputs?: string[] }> };
    expect(turbo.tasks["@heartdapp/docs#build"]?.inputs).toContain(
      "$TURBO_ROOT$/apps/web/src/lib/frame.ts",
    );
    expect(turbo.tasks["@heartdapp/docs#test"]?.inputs).toContain(
      "$TURBO_ROOT$/apps/web/src/lib/frame.ts",
    );
  });

  it("gates checks.yml code-executing jobs behind osv-scan and dependency-audit and checks contract floor", () => {
    const checks = readWorkflow("checks.yml");
    for (const job of ["test", "rpc-audit", "contracts"]) {
      const section = checks.match(
        new RegExp(`\\n  ${job}:\\n([\\s\\S]*?)(?:\\n  [a-z-]+:|\\s*$)`),
      )?.[1];
      expect(section, job).toBeDefined();
      expect(section, job).toMatch(
        /^\s+needs:\s*\[osv-scan,\s*dependency-audit\]/m,
      );
    }
    const contractsJob =
      checks.match(/\n {2}contracts:\n([\s\S]*)$/)?.[1] ?? "";
    expect(contractsJob).toContain("set -o pipefail");
    expect(contractsJob).toContain("c.ok === 0");
    expect(contractsJob).toContain("serves chain");
  });
});

/**
 * Turns what the checks found into the README's badges, and the report that each badge opens.
 * deploy.yml runs it: `node .github/reports.mjs <folder with the results> <folder for the reports>`
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [from = "", to = ""] = process.argv.slice(2);
const { GITHUB_REPOSITORY, GITHUB_SHA = "", GITHUB_RUN_ID } = process.env;
const repo = `https://github.com/${GITHUB_REPOSITORY}`;
const commit = `[${GITHUB_SHA.slice(0, 7)}](${repo}/commit/${GITHUB_SHA})`;

const read = (file) => readFileSync(join(from, file), "utf8");
const readJson = (file) => JSON.parse(read(file));
const source = (path) => `${repo}/blob/${GITHUB_SHA}/${path}`;
const number = (value) => value.toLocaleString("en-US");
const count = (value, one, many = `${one}s`) =>
  `${number(value)} ${value === 1 ? one : many}`;
const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);
const ADVISORY_HOSTS = new Set([
  "github.com",
  "advisories.npmjs.com",
  "npmjs.com",
  "www.npmjs.com",
  "nvd.nist.gov",
  "cve.org",
  "www.cve.org",
  "osv.dev",
  "deps.dev",
]);
const safeAdvisoryUrl = (value) => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || /[\s()<>|]/.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      !ADVISORY_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      return undefined;
    }
    return parsed.href.replace(/[()]/g, encodeURIComponent);
  } catch {
    return undefined;
  }
};
const safeWarning = (value) =>
  String(value)
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
const text = (value) =>
  String(value)
    .replace(/\s+/g, " ")
    .replace(/[\\`*_[\]|~]/g, "\\$&")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replace(/\b(https?):\/\//gi, "$1&#58;//");
const table = (head, rows) =>
  [head, head.map(() => "---"), ...rows]
    .map((cells) => `| ${cells.join(" | ")} |`)
    .join("\n");
const details = (summary, body) =>
  `<details>\n<summary>${summary}</summary>\n\n${body}\n\n</details>`;
/** From the runner's path to the repo's. */
const inRepo = (path) =>
  path.match(/(?:apps|packages)\/[^/]+\/(?:src|tests)\/.*$/)?.[0] ?? path;
const packageOf = (path) => path.split("/").slice(0, 2).join("/");

function tests() {
  const { success, testResults, ...found } = readJson("tests.json");
  const files = testResults.map(
    ({ name, status, message, assertionResults }) => {
      const failed = assertionResults.filter(
        (test) => test.status === "failed",
      );
      return {
        path: inRepo(name),
        tests: assertionResults,
        passed: assertionResults.filter((test) => test.status === "passed")
          .length,
        failed,
        // A file that could not even start has no failed tests.
        broken: status === "failed" && !failed.length ? message : undefined,
      };
    },
  );
  files.sort((a, b) => a.path.localeCompare(b.path));
  const failed = sum(
    files,
    (file) => file.failed.length + (file.broken ? 1 : 0),
  );
  const passed = `${number(found.numPassedTests)} passed`;
  const marks = { passed: "✅", failed: "❌" };
  return {
    message: success ? passed : `${number(failed)} failed, ${passed}`,
    color: success ? "brightgreen" : "red",
    summary: `${count(found.numTotalTests, "test")} in ${count(files.length, "file")}.`,
    body: [
      ...files.flatMap(({ path, failed, broken }) => [
        ...(broken ? [`- ❌ ${text(path)}: ${text(broken)}`] : []),
        ...failed.map(
          (test) =>
            `- ❌ ${text(path)}: ${text(test.fullName)}: ${text(test.failureMessages[0]?.split("\n")[0])}`,
        ),
      ]),
      table(
        ["Package", "Passed", "Failed", "Skipped"],
        [...Map.groupBy(files, ({ path }) => packageOf(path))].map(
          ([name, list]) => {
            const passed = sum(list, (file) => file.passed);
            const failed = sum(list, (file) => file.failed.length);
            const all = sum(list, (file) => file.tests.length);
            return [name, passed, failed, all - passed - failed].map(String);
          },
        ),
      ),
      ...files.map((file) =>
        details(
          `${file.path}: ${number(file.passed)} of ${number(file.tests.length)} passed`,
          [
            `[Open the file](${source(file.path)})\n`,
            ...file.tests.map(
              (test) =>
                `- ${marks[test.status] ?? "➖"} ${text(test.fullName)}`,
            ),
          ].join("\n"),
        ),
      ),
    ],
  };
}

function coverage() {
  const { total, ...byFile } = readJson("coverage-summary.json");
  const percent = (covered, all) =>
    `${all ? ((100 * covered) / all).toFixed(1) : "100.0"}%`;
  const files = Object.entries(byFile)
    .map(([path, { lines }]) => ({ path: inRepo(path), ...lines }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const { covered, total: all } = total.lines;
  if (!all) throw new Error("no lines were measured");
  const share = (100 * covered) / all;
  return {
    message: percent(covered, all),
    color: share < 50 ? "red" : share < 80 ? "yellow" : "green",
    summary: `The unit tests run ${number(covered)} of ${number(all)} lines.`,
    body: [
      table(
        ["Package", "Coverage", "Lines run", "Lines"],
        [...Map.groupBy(files, ({ path }) => packageOf(path))].map(
          ([name, list]) => {
            const covered = sum(list, (file) => file.covered);
            const all = sum(list, (file) => file.total);
            return [name, percent(covered, all), number(covered), number(all)];
          },
        ),
      ),
      details(
        "Every file",
        table(
          ["File", "Coverage", "Lines run", "Lines"],
          files.map(({ path, covered, total }) => [
            `[${path}](${source(path)})`,
            percent(covered, total),
            number(covered),
            number(total),
          ]),
        ),
      ),
    ],
  };
}

function rpc() {
  const { success, testResults } = readJson("rpc.json");
  const all = testResults.flatMap((file) => file.assertionResults);
  const endpoints = all.filter((test) => test.title.startsWith("https://"));
  if (!endpoints.length) throw new Error("no endpoint was checked");
  const results = {
    passed: "✅ Nothing malicious",
    failed: "❌ Failed",
  };
  const safe = endpoints.filter(({ status }) => status === "passed").length;
  const failed = endpoints.filter(({ status }) => status === "failed").length;
  const unreachable = endpoints.length - safe - failed;
  const problems = [
    ...testResults.map(({ message }) => message),
    ...all.flatMap((test) =>
      test.failureMessages.map((message) => `${test.fullName}: ${message}`),
    ),
  ].filter(Boolean);
  if (!success && !problems.length)
    problems.push("The audit could not run. Its log says why.");
  return {
    message: !success
      ? failed
        ? `${failed} failed`
        : "failed"
      : unreachable
        ? `${safe} safe, ${unreachable} unreachable`
        : `${count(safe, "endpoint")} safe`,
    color: !success ? "red" : unreachable ? "yellow" : "brightgreen",
    summary:
      "Asks every default RPC endpoint the same questions, and fails on false data or an unsafe address. An endpoint that does not answer is not checked.",
    body: [
      ...problems.map((problem) => `- ❌ ${text(problem.split("\n")[0])}`),
      table(
        ["Chain", "Endpoint", "Result"],
        endpoints.map((test) => [
          test.ancestorTitles[0].split(" ")[0],
          `\`${test.title.split(" ")[0]}\``,
          results[test.status] ?? "➖ Not checked",
        ]),
      ),
    ],
  };
}

function dependencies() {
  const found = Object.entries(readJson("dependencies.json")).flatMap(
    ([name, advisories]) =>
      advisories.map((advisory) => ({ name, ...advisory })),
  );
  const serious = found.some(({ severity }) => severity !== "low");
  return {
    message: count(found.length, "vulnerability", "vulnerabilities"),
    color: serious ? "red" : found.length ? "yellow" : "brightgreen",
    summary: `Compares every package in [bun.lock](${source("bun.lock")}) with npm's [security advisories](https://github.com/advisories?query=ecosystem%3Anpm), using \`bun audit\`. Fails from moderate severity up.`,
    body: found.length
      ? [
          table(
            ["Package", "Severity", "Vulnerability", "Versions"],
            found.map(({ name, severity, title, url, vulnerable_versions }) => {
              const href = safeAdvisoryUrl(url);
              return [
                text(name),
                text(severity),
                href ? `[${text(title)}](${href})` : text(title),
                text(vulnerable_versions),
              ];
            }),
          ),
        ]
      : [],
  };
}

function osv() {
  const packages = readJson("osv.json").results.flatMap(
    (result) => result.packages,
  );
  if (!packages.length) throw new Error("no package was checked");
  const found = packages.flatMap(({ package: { name, version }, ...rest }) =>
    (rest.groups ?? []).map(({ ids, max_severity }) => ({
      name,
      version,
      id: ids[0],
      severity: max_severity,
      title: rest.vulnerabilities.find(({ id }) => id === ids[0])?.summary,
    })),
  );
  const link = (name, version) =>
    `[${text(version)}](https://deps.dev/npm/${encodeURIComponent(String(name))}/${encodeURIComponent(String(version))})`;
  return {
    message: count(found.length, "vulnerability", "vulnerabilities"),
    color: found.length ? "red" : "brightgreen",
    summary: `Compares ${count(packages.length, "package")} in [bun.lock](${source("bun.lock")}) with [OSV.dev](https://osv.dev), which also lists malicious packages, using Google's [OSV-Scanner](https://google.github.io/osv-scanner/). Leaves out what [osv-scanner.toml](${source("osv-scanner.toml")}) lists. Fails on any severity.`,
    body: [
      ...(found.length
        ? [
            table(
              ["Package", "Version", "CVSS", "Vulnerability"],
              found.map(({ name, version, severity, id, title }) => [
                text(name),
                link(name, version),
                text(severity || "none"),
                `[${text(id)}](https://osv.dev/vulnerability/${encodeURIComponent(String(id))}) ${text(title ?? "")}`,
              ]),
            ),
          ]
        : []),
      details(
        "Every package, with what deps.dev knows about that version",
        table(
          ["Package", "Version"],
          packages.map(({ package: { name, version } }) => [
            text(name),
            link(name, version),
          ]),
        ),
      ),
    ],
  };
}

const explorers = {
  "PulseChain explorer": (address) =>
    `https://scan.pulsechain.com/address/${address}`,
  Etherscan: (address) => `https://etherscan.io/address/${address}#code`,
  Sourcify: (address) => `https://repo.sourcify.dev/1/${address}`,
  Routescan: (address) => `https://1.routescan.io/address/${address}`,
};

function contracts() {
  const chains = [];
  // The format is in packages/contracts/verify/cli.ts.
  for (const line of read("contracts.txt").split("\n")) {
    const chain = line.match(/^(\w+): (\d+) contracts$/);
    const contract = line.match(
      /^ {2}(ok|FAIL|\?{4}) +(0x[0-9a-f]{40}) {2}(.*?) {2}\((.*)\)$/i,
    );
    const note = line.match(/^ {9}(\S.*)$/);
    const list = chains.at(-1)?.list;
    if (chain) chains.push({ name: chain[1], size: +chain[2], list: [] });
    else if (contract) {
      const [, status, address, name, by] = contract;
      const [explorer = "", ...origin] = by.split("; ");
      list?.push({
        address,
        name,
        explorer,
        origin: origin.join("; "),
        state:
          status === "FAIL"
            ? "failed"
            : status !== "ok"
              ? "unchecked"
              : explorer.startsWith("not verified")
                ? "unpublished"
                : "verified",
        notes: [],
      });
    } else if (note) list?.at(-1)?.notes.push(note[1]);
  }
  if (
    chains.length !== 2 ||
    chains.some(({ size, list }) => !size || size !== list.length)
  )
    throw new Error("the list of contracts is incomplete");

  const all = chains.flatMap(({ list }) => list);
  const of = (state) => all.filter((contract) => contract.state === state);
  const states = {
    verified: "✅ Verified",
    unpublished: "➖ No published source",
    unchecked: "➖ Not fully checked",
    failed: "❌ Differs",
  };
  const link = ({ explorer, address }) =>
    Object.entries(explorers).reduce(
      (linked, [name, url]) =>
        linked.replace(name, `[${name}](${url(address)})`),
      explorer,
    );
  const failed = of("failed").length;
  const unchecked = of("unchecked").length;
  return {
    message: failed
      ? `${failed} failed`
      : `${of("verified").length} of ${all.length}`,
    color: failed ? "red" : unchecked ? "yellow" : "brightgreen",
    summary:
      "Compares every contract and ABI that the site uses with the chain and with the source on a block explorer.",
    body: [
      table(
        ["Result", "Contracts", "Meaning"],
        [
          ["verified", "The chain and the published source both match."],
          [
            "unpublished",
            "The chain matches, but nobody has published the source on the explorer.",
          ],
          [
            "unchecked",
            "An endpoint or explorer did not answer, or had no source.",
          ],
          ["failed", "Something differs."],
        ].map(([state, meaning]) => [
          states[state],
          String(of(state).length),
          meaning,
        ]),
      ),
      ...[...of("failed"), ...of("unchecked")].map(
        ({ name, address, state, notes }) =>
          `- ${states[state]}: ${text(name)} \`${address}\`\n${notes.map((note) => `  - ${text(note)}`).join("\n")}`,
      ),
      ...chains.map(
        ({ name, list }) =>
          `## ${{ ethereum: "Ethereum", pulsechain: "PulseChain" }[name] ?? name}\n\n${table(
            ["Contract", "Address", "Result", "Explorer", "The project's own"],
            list.map((contract) => [
              text(contract.name),
              `\`${contract.address}\``,
              states[contract.state],
              link(contract),
              text(contract.origin),
            ]),
          )}`,
      ),
    ],
  };
}

function deploy(conclusion) {
  const site = `[the site](https://${GITHUB_REPOSITORY?.split("/")[1]}/)`;
  return conclusion === "success"
    ? {
        message: `live at ${GITHUB_SHA.slice(0, 7)}`,
        color: "brightgreen",
        summary: `This commit is on ${site}. It passed all the checks first.`,
        body: [],
      }
    : {
        message: "not deployed",
        color: "red",
        summary: `This commit is not on ${site}, because a check or the deploy itself failed.`,
        body: [],
      };
}

const reports = [
  ["deploy", "Deploy", "deploy", deploy],
  ["tests", "Unit tests", "checks / Lint, types, tests, build", tests],
  ["coverage", "Test coverage", "checks / Lint, types, tests, build", coverage],
  ["rpc", "RPC security audit", "checks / RPC security audit", rpc],
  [
    "dependencies",
    "Dependency audit",
    "checks / Dependency audit",
    dependencies,
  ],
  ["osv", "OSV-Scanner", "checks / OSV scan", osv],
  ["contracts", "Contracts verified", "checks / Contracts and ABIs", contracts],
];

const { jobs } = readJson("jobs.json");
mkdirSync(to, { recursive: true });
const rows = reports.map(([file, title, jobName, make]) => {
  const job = jobs.find(({ name }) => name === jobName);
  const conclusion = job?.conclusion ?? "missing";
  let report;
  try {
    report = make(conclusion);
  } catch (error) {
    console.log(
      `::warning::No result for ${safeWarning(title)}: ${safeWarning(error.message)}`,
    );
    report = {
      message: "no result",
      color: "red",
      summary: "The job left no result. Its log says why.",
      body: [],
    };
  }
  // Only a job that passed gets a good badge.
  if (conclusion !== "success" && report.color !== "red") {
    const message =
      conclusion === "failure" ? "job failed" : `job ${conclusion}`;
    const summary = `The job did not pass, whatever it found. Its log says why. ${report.summary}`;
    report = { ...report, message, summary, color: "red" };
  }

  const { message, color, summary, body } = report;
  // "RPC security audit" and "OSV-Scanner" keep their capitals.
  const label = title.replace(/^[A-Z](?=[a-z])/, (letter) =>
    letter.toLowerCase(),
  );
  writeFileSync(
    join(to, `${file}.json`),
    `${JSON.stringify({ schemaVersion: 1, label, message, color })}\n`,
  );
  const time = job?.completed_at?.slice(0, 16).replace("T", " ");
  writeFileSync(
    join(to, `${file}.md`),
    `${[
      `# ${title}: ${message}`,
      summary,
      [
        `- Commit: ${commit}`,
        ...(time ? [`- Finished: ${time} UTC`] : []),
        `- Generated by: [${jobName}](${job?.html_url ?? `${repo}/actions/runs/${GITHUB_RUN_ID}`}) on GitHub Actions. To read its log, sign in to GitHub.`,
      ].join("\n"),
      ...body,
    ].join("\n\n")}\n`,
  );
  return [`[${title}](${file}.md)`, message];
});
writeFileSync(
  join(to, "README.md"),
  `# Reports\n\nWhat the checks found on ${commit}, the latest commit on \`main\`. Every deploy writes these files again.\n\n${table(["Report", "Result"], rows)}\n`,
);
console.log(rows.map((row) => row.join(": ")).join("\n"));

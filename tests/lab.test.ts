import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { check, runLab } from "../packages/lab/src/lab";
import { SCENARIOS } from "../packages/lab/src/scenarios";

const ROOT = resolve(import.meta.dir, "..");

// admits: integration: a change to any rule can turn a public model green before its fix, or leave it red after; only running the verifiers over the models shows it
test("every model goes from its one expected finding to none, within 50 ms", () => {
  const { scenarios } = runLab();
  expect(scenarios.map((s) => [s.id, s.vulnerable.findings.map((f) => f.rule), s.hardened.findings])).toEqual(
    SCENARIOS.map((s) => [s.id, [s.expect], []]),
  );
  for (const { id } of SCENARIOS) {
    // The fastest of several runs: a busy machine can only slow a run down.
    const times = Array.from({ length: 5 }, () => {
      const started = performance.now();
      runLab(id);
      return performance.now() - started;
    });
    expect(Math.min(...times), id).toBeLessThan(50);
  }
});

// admits: integration: the lab tells readers this gap exists; if the check learns to see it, the published text is wrong
test("the toJSON(secrets) gap the lab describes is real", () => {
  const redis = SCENARIOS.find((s) => s.id === "redis-branch-secrets")!;
  expect(redis.ends).toContain("toJSON(secrets)");
  const path = ".github/workflows/build.yml";
  expect(check({ [path]: redis.vulnerable[path]!.replace("secrets.SIGNING_KEY", "toJSON(secrets)") }).status, "gap closed: drop it from the scenario text and this test").toBe("green");
});

// admits: boundary-io: the packed tarball must install with no other package and run under Node; an import the bundler left out only fails there
test("the packed CLI installs alone and prints the same report every time", () => {
  const scratch = join(ROOT, "data/scratch");
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, "lab-"));
  const run = (cmd: string, args: readonly string[], cwd = dir) => spawnSync(cmd, [...args], { cwd, encoding: "utf8", timeout: 30_000 });
  try {
    expect(run(process.execPath, ["scripts/build-lab.ts"], ROOT).status).toBe(0);
    const pack = run("npm", ["pack", "--ignore-scripts", "--silent", "--pack-destination", dir], join(ROOT, "packages/lab"));
    expect(pack.status).toBe(0);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "lab-consumer", private: true }));
    const install = run("npm", ["install", "--ignore-scripts", "--offline", "--no-audit", "--no-fund", `./${pack.stdout.trim()}`]);
    expect(install.status, install.stderr).toBe(0);

    const bin = join(dir, "node_modules/.bin/pragma-lab");
    const json = run(bin, ["--json"]);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual(JSON.parse(JSON.stringify(runLab())));
    expect(run(bin, ["--json"]).stdout).toBe(json.stdout);

    const text = run(bin, []);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain(`${SCENARIOS.length}/${SCENARIOS.length} green after it`);
    expect(run(bin, ["--scenario", "nope"]).status).toBe(2);

    const licences = readFileSync(join(dir, "node_modules/@sibylline-labs/pragma-lab/dist/THIRD-PARTY-LICENSES.txt"), "utf8");
    expect(licences).toContain("Copyright Eemeli Aro");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);

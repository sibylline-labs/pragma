import { describe, expect, test } from "bun:test";
import { assembleV1Graph } from "../src/core/graph/index";
import { parseV1Sources, type SourceFileInput } from "../src/core/parse/index";
import { verifyV1 } from "../src/core/verify/index";

const declaringBilling: SourceFileInput = {
  path: "apps/acme-accounts/src/a.ts",
  service: "acme-accounts",
  lang: "ts",
  source: `
    export const S = defineObject({
      id: "srn:obj:acme/s@1",
      states: { raw: "entry", ctx: { kind: "minted", owner: "acme-billing" } },
    });
    export const mintCtx = defineTransition({
      name: "mint-ctx",
      from: "srn:obj:acme/s#raw",
      to: "srn:obj:acme/s#ctx",
      anchor: null,
    });
  `,
};
const declaringAccounts: SourceFileInput = {
  path: "apps/acme-billing/src/b.ts",
  service: "acme-billing",
  lang: "ts",
  source: `
    export const S = defineObject({
      id: "srn:obj:acme/s@1",
      states: { raw: "entry", ctx: { kind: "minted", owner: "acme-accounts" } },
    });
  `,
};

function run(files: SourceFileInput[]) {
  const ws = parseV1Sources(files);
  return verifyV1(ws, assembleV1Graph(ws)).findings;
}

describe("one object id declared with two state owners", () => {
  // admits: regression: last-write-wins merge let file order decide the owner and silence mint-owner-violation
  test.each([
    ["[a, b]", [declaringBilling, declaringAccounts]],
    ["[b, a]", [declaringAccounts, declaringBilling]],
  ])("conflicting owners are a finding and mint-owner-violation stays on, order %s", (_label, files) => {
    const findings = run(files);
    const slugs = findings.map((f) => f.slug);
    expect(slugs).toContain("obj-state-owner-conflict");
    expect(slugs).toContain("mint-owner-violation");
  });

  // admits: regression: the conflict finding must not depend on which file was read first
  test("findings are identical across file orders", () => {
    const pick = (fs: SourceFileInput[]) =>
      run(fs).filter((f) => f.slug === "obj-state-owner-conflict" || f.slug === "mint-owner-violation");
    expect(pick([declaringBilling, declaringAccounts])).toEqual(pick([declaringAccounts, declaringBilling]));
  });

  // admits: guards against false positives: identical owners across declarations stay clean
  test("same owner in both declarations raises no conflict", () => {
    const same: SourceFileInput = {
      ...declaringAccounts,
      source: declaringAccounts.source.replace("acme-accounts", "acme-billing"),
    };
    const slugs = run([declaringBilling, same]).map((f) => f.slug);
    expect(slugs).not.toContain("obj-state-owner-conflict");
  });
});

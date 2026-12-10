/**
 * Estate-level lint coordinator over lifted pragmas, manifests, and wrangler configs.
 */

import type { ErrorSlug } from "../../contracts/errors";
import type { LoadedManifest } from "../../contracts/manifest-schema";
import { serviceSrn } from "../../contracts/srn";
import { buildServiceScopes, owningService, type ServiceScope } from "../graph/read-scope";
import { summarizeQueueBindings, type ServiceWranglerConfig } from "../graph/wrangler-facts";
import type { DescriptorRead, EventDescriptor } from "../events/descriptors";
import type { CatalogueSet } from "../events/catalogue-set";
import { collectFlowSites, transportId } from "../events/flows";
import { checkEventFlows } from "../events/gates";
import type { LiftedPragmas } from "../pragma/index";
import { checkEstateKeys } from "./key-checks";
import type { DoorDescriptorRead } from "../entrypoints/descriptor";
import { checkEntrypoints } from "../entrypoints/gates";
import { resolveDoors } from "../entrypoints/doors";

export type LintSeverity = "error" | "warning";

export interface LintFinding {
  readonly severity: LintSeverity;
  readonly slug: ErrorSlug;
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly message: string;
}

export interface EstateLintInput {
  readonly manifests: readonly LoadedManifest[];
  readonly lifted: LiftedPragmas;
  readonly wranglers?: readonly ServiceWranglerConfig[];
  /** Event catalogues per transport (`discover.kinds`). */
  readonly catalogues?: CatalogueSet;
  /** Declarative descriptors read from code, with the ones that could not be read. */
  readonly descriptors?: DescriptorRead | readonly EventDescriptor[];
  /** Door descriptors read from code (`defineEntrypoint`). */
  readonly doors?: DoorDescriptorRead;
}

function pushPragmaErrors(findings: LintFinding[], lifted: LiftedPragmas): void {
  const groups = [
    lifted.seam_errors,
    lifted.key_errors,
    lifted.uses_errors,
    lifted.emits_errors,
    lifted.queue_errors,
    lifted.acts_errors,
    lifted.consumes_errors,
    lifted.entry_errors,
  ];
  for (const errs of groups) {
    for (const e of errs) {
      findings.push({
        severity: "error",
        slug: e.slug,
        file: e.file,
        line: e.marker_line,
        symbol: e.symbol,
        message: e.message,
      });
    }
  }
}

function checkSeamsUsesActsQueues(
  findings: LintFinding[],
  manifests: readonly LoadedManifest[],
  lifted: LiftedPragmas,
  scopes: readonly ServiceScope[],
  wranglers: readonly ServiceWranglerConfig[],
  descriptors: readonly EventDescriptor[] = [],
): void {
  const byService = new Map(manifests.map((m) => [m.manifest.service, m]));

  for (const seam of lifted.seams) {
    const svc = owningService(seam.file, scopes);
    if (!svc) continue;
    const doc = byService.get(svc);
    if ((doc?.manifest.seams?.calls ?? []).some((c) => c.srn === seam.calls)) {
      findings.push({
        severity: "error",
        slug: "seam-declared-twice",
        file: seam.file,
        line: seam.marker_line,
        symbol: seam.symbol,
        message: `call to ${seam.calls} is declared in both code and ${doc!.file} seams.calls`,
      });
    }
  }

  for (const u of lifted.uses) {
    const svc = owningService(u.file, scopes);
    if (!svc) continue;
    const doc = byService.get(svc);
    for (const target of u.uses) {
      if ((doc?.manifest.seams?.consumes ?? []).some((c) => c.srn === target)) {
        findings.push({
          severity: "error",
          slug: "uses-declared-twice",
          file: u.file,
          line: u.marker_line,
          symbol: u.symbol,
          message: `consumption of ${target} is declared in both code and ${doc!.file} seams.consumes`,
        });
      }
    }
  }

  for (const a of lifted.acts) {
    if (a.object_unresolved) {
      findings.push({
        severity: "error",
        slug: "acts-object-unresolved",
        file: a.file,
        line: a.marker_line,
        symbol: a.symbol,
        message: `bare object \`${a.object_unresolved}\` is not declared in any manifest discover.objects`,
      });
    }
    if (a.fail === "open" && (!a.because || a.because.trim() === "")) {
      findings.push({
        severity: "error",
        slug: "acts-fail-open-unreasoned",
        file: a.file,
        line: a.marker_line,
        symbol: a.symbol,
        message: "`fail: open` requires a non-empty `because:` justification",
      });
    }
    if (a.restates && a.restates.length > 0) {
      findings.push({
        severity: "error",
        slug: "acts-restates-derived",
        file: a.file,
        line: a.marker_line,
        symbol: a.symbol,
        message: `acts block restates default fail floor (${a.restates.join(", ")})`,
      });
    }
  }

  const emitted = new Map<string, Set<string>>();
  const consumed = new Map<string, Set<string>>();
  const dlqs = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, svc: string, q: string) => {
    const s = m.get(svc) ?? new Set<string>();
    s.add(q);
    m.set(svc, s);
  };

  for (const e of lifted.emits) {
    if (e.transport !== "queue") continue;
    const svc = owningService(e.file, scopes);
    if (svc) add(emitted, svc, e.queue);
  }
  for (const q of lifted.queues) {
    const svc = owningService(q.file, scopes);
    if (!svc) continue;
    add(q.role === "producer" ? emitted : consumed, svc, q.queue);
    if (q.dead_letter_queue) add(dlqs, svc, q.dead_letter_queue);
  }
  for (const c of lifted.consumes) {
    const svc = owningService(c.file, scopes);
    if (!svc) continue;
    if ("queue" in c.transport) add(consumed, svc, c.transport.queue);
    if (c.dead_letter_queue) add(dlqs, svc, c.dead_letter_queue);
  }
  for (const d of descriptors) {
    const svc = owningService(d.file, scopes);
    if (!svc || !("queue" in d.transport)) continue;
    add(d.direction === "emit" ? emitted : consumed, svc, transportId(d.transport));
    if (d.dead_letter_queue) add(dlqs, svc, d.dead_letter_queue);
  }

  for (const cfg of wranglers) {
    const summary = summarizeQueueBindings(cfg);
    const decProd = emitted.get(cfg.service) ?? new Set<string>();
    const decCons = consumed.get(cfg.service) ?? new Set<string>();
    const decDlq = dlqs.get(cfg.service) ?? new Set<string>();

    for (const q of [...summary.producers].sort()) {
      if (!decProd.has(q)) {
        findings.push({
          severity: "error",
          slug: "queue-producer-undeclared",
          file: cfg.file,
          line: 1,
          symbol: serviceSrn(cfg.service),
          message: `wrangler binds queue producer ${q} on ${cfg.service}, but no @pragma:emits, @pragma:queue or producer descriptor declares it`,
        });
      }
    }
    for (const q of [...decProd].sort()) {
      if (!summary.producers.has(q)) {
        findings.push({
          severity: "error",
          slug: "emits-queue-unbound",
          file: cfg.file,
          line: 1,
          symbol: serviceSrn(cfg.service),
          message: `${cfg.service} declares sending to ${q}, but ${cfg.file} binds no matching producer`,
        });
      }
    }
    for (const q of [...summary.consumers].sort()) {
      if (!decCons.has(q)) {
        findings.push({
          severity: "error",
          slug: "queue-consumer-undeclared",
          file: cfg.file,
          line: 1,
          symbol: serviceSrn(cfg.service),
          message: `wrangler consumes ${q} on ${cfg.service}, but no @pragma:queue, @pragma:consumes or consumer descriptor declares it`,
        });
      }
    }
    for (const q of [...decCons].sort()) {
      if (!summary.consumers.has(q)) {
        findings.push({
          severity: "error",
          slug: "queue-consumer-unbound",
          file: cfg.file,
          line: 1,
          symbol: serviceSrn(cfg.service),
          message: `${cfg.service} declares consuming ${q}, but ${cfg.file} binds no matching consumer`,
        });
      }
    }
    for (const d of [...summary.dlqs].sort()) {
      if (!decDlq.has(d)) {
        findings.push({
          severity: "error",
          slug: "queue-dlq-undeclared",
          file: cfg.file,
          line: 1,
          symbol: serviceSrn(cfg.service),
          message: `wrangler configures dead_letter_queue ${d} on ${cfg.service}, but no @pragma:queue declares it`,
        });
      }
    }
  }
}

export function lintEstate(input: EstateLintInput): LintFinding[] {
  const findings: LintFinding[] = [];
  const scopes = buildServiceScopes(input.manifests);
  pushPragmaErrors(findings, input.lifted);
  checkEstateKeys(findings, input.manifests, input.lifted, scopes);
  const read: DescriptorRead =
    input.descriptors === undefined
      ? { descriptors: [], errors: [] }
      : "descriptors" in input.descriptors
        ? input.descriptors
        : { descriptors: [...input.descriptors], errors: [] };
  checkSeamsUsesActsQueues(findings, input.manifests, input.lifted, scopes, input.wranglers ?? [], read.descriptors);
  const owner = (f: string) => owningService(f, scopes);
  findings.push(
    ...checkEventFlows({
      set: input.catalogues ?? { catalogues: [], failures: [] },
      sites: collectFlowSites(input.lifted, read.descriptors, owner),
      descriptorErrors: read.errors,
      queues: input.lifted.queues,
      owningService: owner,
    }),
  );

  for (const e of input.doors?.errors ?? []) {
    findings.push({ severity: "error", slug: e.slug, file: e.file, line: e.line, symbol: e.symbol, message: e.message });
  }
  findings.push(...checkEntrypoints(resolveDoors([...(input.doors?.doors ?? []), ...input.lifted.entries], owner, input.wranglers ?? [])));

  findings.sort((a, b) =>
    a.file !== b.file
      ? a.file < b.file
        ? -1
        : 1
      : a.line !== b.line
        ? a.line - b.line
        : a.slug < b.slug
          ? -1
          : a.slug > b.slug
            ? 1
            : 0,
  );
  return findings;
}

/** Writes a bounded-context Worker directory that passes the `pragma.ts` and boundary gates, or leaves nothing behind. */

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseSrn } from "../contracts/index";
import { assembleV1Graph, verifyBoundary, verifyV2 } from "../core/index";
import { redirectFor, type AuthoringResult } from "./authoring";
import { loadV2Workspace } from "./v2-workspace";
import { loadV1Workspace } from "./workspace";

const DEFAULT_QUEUE = "srn:res:cloudflare/queue/events";

export interface ScaffoldInput {
  readonly name: string;
  readonly archetype: "DomainWorker" | "IngestWorker";
  /** Defaults to `apps/<name>`. */
  readonly dir?: string;
  /** Object domain; defaults to the name without its first dash-separated segment when it has one. */
  readonly domain?: string;
  /** Queue an IngestWorker terminates on. */
  readonly queue?: string;
}

const pascal = (s: string): string => s.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");

function queueNameOf(srn: string): string | null {
  const parsed = parseSrn(srn);
  if (!parsed || parsed.kind !== "res" || parsed.provider !== "cloudflare" || parsed.resourceType !== "queue") return null;
  return parsed.resourceId && parsed.resourceId.length > 0 ? parsed.resourceId : null;
}

function pragmaText(i: ScaffoldInput, domain: string): string {
  const sym = pascal(domain);
  const q = JSON.stringify;
  if (i.archetype === "IngestWorker") {
    return `import { defineClient, defineDoor, defineObject, defineService } from "@sibylline-labs/pragma";
import { IngestWorker } from "@sibylline-labs/pragma/arch";

export const ${sym}Event = defineObject({
  id: ${q(`srn:obj:${domain}/event`)},
  domain: ${q(domain)},
  states: { raw: "entry", verified: "minted" },
});

export default defineService(${q(i.name)}, {
  archetype: IngestWorker,
  owns: { objects: [${sym}Event] },
  doors: {
    webhook: defineDoor({
      door: ${q(`srn:door:${i.name}/webhook`)},
      exposure: "webhook",
      accepts: [${q(`srn:obj:${domain}/event#raw`)}],
    }),
  },
  clients: {
    events: defineClient({ to: ${q(i.queue ?? DEFAULT_QUEUE)}, via: "queue:push" }),
  },
});
`;
  }
  const cls = `${sym}Tenant`;
  return `import { defineDoor, defineDurableObject, defineObject, defineService } from "@sibylline-labs/pragma";
import { DomainWorker, OrgTenant } from "@sibylline-labs/pragma/arch";

export const ${sym}Record = defineObject({
  id: ${q(`srn:obj:${domain}/record`)},
  domain: ${q(domain)},
  states: { raw: "entry", stored: "minted" },
});

export default defineService(${q(i.name)}, {
  archetype: DomainWorker,
  tenant: OrgTenant,
  owns: {
    objects: [${sym}Record],
    durableObjects: [defineDurableObject({ binding: ${q(cls)}, className: ${q(cls)}, jurisdiction: "us" })],
  },
  doors: {
    rpc: defineDoor({
      door: ${q(`srn:door:${i.name}/rpc`)},
      entrypoint: ${q(`${sym}Entrypoint`)},
      accepts: [${q(`srn:obj:${domain}/record#raw`)}],
    }),
  },
});
`;
}

function configText(i: ScaffoldInput, domain: string, queueName: string | null): string {
  const q = JSON.stringify;
  if (i.archetype === "IngestWorker") {
    return `import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: ${q(i.name)},
    // Replace with a hostname on your zone.
    domains: [${q(`${i.name}.example.com`)}],
    workersDev: false,
    previewUrls: false,
    env: {
      EVENTS: bindings.queue({ name: ${q(queueName!)} }),
    },
  },
});
`;
  }
  const cls = `${pascal(domain)}Tenant`;
  return `import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: ${q(i.name)},
    workersDev: false,
    previewUrls: false,
    env: {
      ${cls}: bindings.durableObject({ worker: ${q(i.name)}, exportName: ${q(cls)} }),
    },
  },
});
`;
}

export function scaffoldService(rootDir: string, input: ScaffoldInput): AuthoringResult {
  const fail = (redirect: string): AuthoringResult => ({ ok: false, findings: [], redirect });
  if (!/^[a-z][a-z0-9-]*$/.test(input.name)) return fail(`service name '${input.name}' must be lowercase letters, digits and dashes`);
  const queueSrn = input.queue ?? DEFAULT_QUEUE;
  const queueName = input.archetype === "IngestWorker" ? queueNameOf(queueSrn) : null;
  if (input.archetype === "IngestWorker" && queueName === null) {
    return fail(`queue '${queueSrn}' must be a Cloudflare queue SRN (srn:res:cloudflare/queue/<name>)`);
  }
  const dir = (input.dir ?? `apps/${input.name}`).replace(/^\.?\/+|\/+$/g, "");
  if (dir.split("/").includes("..")) return fail(`dir '${dir}' must stay inside the repository`);
  if (loadV2Workspace(rootDir).services.some((s) => s.name === input.name)) return fail(`service '${input.name}' already exists`);
  const pragmaPath = join(rootDir, dir, "pragma.ts");
  if (existsSync(pragmaPath)) return fail(`${dir}/pragma.ts already exists; refusing to overwrite`);

  const domain = input.domain ?? (input.name.includes("-") ? input.name.slice(input.name.indexOf("-") + 1) : input.name);
  const files: Record<string, string> = {
    [`${dir}/pragma.ts`]: pragmaText(input, domain),
    [`${dir}/cloudflare.config.ts`]: configText(input, domain, queueName),
  };
  const created: string[] = [];
  const firstNewDir = [...Array(dir.split("/").length)].map((_, i) => dir.split("/").slice(0, i + 1).join("/")).find((d) => !existsSync(join(rootDir, d)));
  const undo = (): void => {
    if (firstNewDir) rmSync(join(rootDir, firstNewDir), { recursive: true, force: true });
    else for (const f of created) rmSync(join(rootDir, f), { force: true });
  };
  const inDir = (file: string): boolean => (dir === "" ? !file.includes("/") : file.startsWith(`${dir}/`));
  try {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(rootDir, rel)), { recursive: true });
      writeFileSync(join(rootDir, rel), text, "utf8");
      created.push(rel);
    }
    const errors = verifyV2(loadV2Workspace(rootDir)).errors.filter((f) => f.service === input.name || inDir(f.file));
    if (errors.length > 0) {
      undo();
      return { ok: false, findings: errors, redirect: redirectFor(errors[0]!) };
    }
    const v1Ws = loadV1Workspace(rootDir, { onlyDirs: dir ? [dir] : undefined });
    const boundaryErrors = verifyBoundary(v1Ws, assembleV1Graph(v1Ws)).filter((f) => f.tier === "error" && inDir(f.file));
    if (boundaryErrors.length > 0) {
      undo();
      const first = boundaryErrors[0]!;
      return { ok: false, findings: [], redirect: `${first.message}; ${first.fix} (${first.slug})` };
    }
  } catch (err) {
    undo();
    throw err;
  }
  return { ok: true, file: `${dir}/pragma.ts`, snippet: files[`${dir}/pragma.ts`], findings: [] };
}

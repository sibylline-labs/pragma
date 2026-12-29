/** `inspect`, `add door|client` and `scaffold service`: the verbs a coding agent authors `pragma.ts` with. */

import { parseArgs } from "node:util";
import { inspectTargets, inspectV2 } from "../core/index";
import { addClient, addDoor, loadV2Workspace, scaffoldService, type AuthoringResult } from "../io/index";

const csv = (v: string | undefined): string[] | undefined => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined);

export const AUTHORING_USAGE = `  pragma inspect <service|door|object> [--cwd <dir>]
  pragma add door <service> --key <k> --accepts <srn,...> [--door <srn>] [--entrypoint <E>] [--exposure public|webhook|binding|queue|cron] [--callers <svc,...>] [--guards <g,...>] [--cwd <dir>]
  pragma add client <service> --key <k> --to <srn> [--via binding|https|queue:push|ws] [--entrypoint <E>] [--cwd <dir>]
  pragma scaffold service <name> --archetype DomainWorker|IngestWorker [--dir <dir>] [--domain <d>] [--queue <srn>] [--cwd <dir>]
`;

function report(res: AuthoringResult): number {
  if (res.ok) {
    process.stdout.write(`${res.snippet}\n`);
    return 0;
  }
  process.stderr.write(`refused: ${res.redirect}\n`);
  return 1;
}

const OPTS = {
  cwd: { type: "string" }, key: { type: "string" }, door: { type: "string" }, accepts: { type: "string" },
  entrypoint: { type: "string" }, exposure: { type: "string" }, callers: { type: "string" }, guards: { type: "string" },
  to: { type: "string" }, via: { type: "string" }, archetype: { type: "string" }, dir: { type: "string" },
  domain: { type: "string" }, queue: { type: "string" },
} as const;

/** Runs one of the authoring commands; null when `cmd` is not one. */
export function runAuthoringCommand(cmd: string, rest: readonly string[]): number | null {
  if (cmd !== "inspect" && cmd !== "add" && cmd !== "scaffold") return null;
  const { values, positionals } = parseArgs({ args: [...rest], options: OPTS, allowPositionals: true, strict: true });
  const root = values.cwd ?? process.cwd();
  const need = (name: string, v: string | undefined): string => {
    if (!v) throw new Error(`missing --${name}`);
    return v;
  };

  if (cmd === "inspect") {
    const target = need("<service|door|object>", positionals[0]);
    const ws = loadV2Workspace(root);
    const slice = inspectV2(ws, target);
    if (slice === null) {
      process.stderr.write(`refused: '${target}' not found (services: ${inspectTargets(ws).join(", ") || "none"})\n`);
      return 1;
    }
    process.stdout.write(`${slice}\n`);
    return 0;
  }

  const [kind, name] = positionals;
  if (cmd === "add" && kind === "door") {
    return report(addDoor(root, need("<service>", name), {
      key: need("key", values.key), door: values.door, entrypoint: values.entrypoint,
      accepts: csv(need("accepts", values.accepts))!, allowedCallers: csv(values.callers), guards: csv(values.guards),
      exposure: values.exposure as "public" | undefined,
    }));
  }
  if (cmd === "add" && kind === "client") {
    return report(addClient(root, need("<service>", name), {
      key: need("key", values.key), to: need("to", values.to), via: values.via as "https" | undefined, entrypoint: values.entrypoint,
    }));
  }
  if (cmd === "scaffold" && kind === "service") {
    const archetype = need("archetype", values.archetype);
    if (archetype !== "DomainWorker" && archetype !== "IngestWorker") throw new Error(`--archetype must be DomainWorker or IngestWorker, got ${archetype}`);
    return report(scaffoldService(root, {
      name: need("<name>", name), archetype, dir: values.dir, domain: values.domain, queue: values.queue,
    }));
  }
  throw new Error(`usage:\n${AUTHORING_USAGE}`);
}

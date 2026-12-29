/**
 * Bundles packages/lab into one Node file. Pragma and its dependencies are inlined, so
 * `bunx @sibylline-labs/pragma-lab` installs one package and runs the checks it was tested with.
 */
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const DIST = join(ROOT, "packages/lab/dist");

const result = await Bun.build({
  entrypoints: [join(ROOT, "packages/lab/src/bin.ts")],
  outdir: DIST,
  target: "node",
  format: "esm",
  metafile: true,
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
// The licence of every inlined package has to travel with the bundle.
const inlined = new Set(
  Object.keys(result.metafile!.inputs).flatMap((path) => /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path)?.[1] ?? []),
);
const licences = await Promise.all(
  [...inlined].sort().map(async (name) => `${name}\n\n${await Bun.file(join(ROOT, "node_modules", name, "LICENSE")).text()}`),
);
await Bun.write(join(DIST, "THIRD-PARTY-LICENSES.txt"), licences.join(`\n${"-".repeat(72)}\n\n`));
console.log(`lab: built packages/lab/dist/bin.js (${result.outputs[0]!.size} bytes)`);

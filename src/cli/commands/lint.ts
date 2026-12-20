/**
 * `pragma lint` — scans inline pragmas and manifests, reporting all findings.
 */

import { parseArgs } from "node:util";
import { PragmaCliError } from "../../contracts/errors";
import { lintEstate } from "../../core/lint/checks";
import { loadEstate } from "../../io/workspace";

export async function runLintCommand(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      cwd: { type: "string" },
      format: { type: "string", default: "text" },
      "github-annotations": { type: "boolean", default: false },
      "wrangler-json": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    process.stdout.write(
      "Usage: pragma lint [--cwd <dir>] [--wrangler-json <file>] [--format text|json] [--github-annotations]\n",
    );
    return 0;
  }
  if (values.format !== "text" && values.format !== "json") {
    throw new PragmaCliError({
      slug: "cli-usage",
      what: `unsupported --format "${values.format}" for pragma lint`,
      fix: "use --format text or --format json",
    });
  }

  const estate = loadEstate(values.cwd ?? process.cwd(), { wranglerJson: values["wrangler-json"] });
  const findings = lintEstate({
    manifests: estate.manifests,
    lifted: estate.lifted,
    wranglers: estate.wranglers,
    catalogues: estate.catalogues,
    descriptors: estate.descriptors,
    doors: estate.doors,
  });
  const errors = findings.filter((f) => f.severity === "error");
  const warnings = findings.filter((f) => f.severity === "warning");

  if (values.format === "json") {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: errors.length === 0,
          errors: errors.length,
          warnings: warnings.length,
          findings,
        },
        null,
        2,
      )}\n`,
    );
    return errors.length > 0 ? 1 : 0;
  }

  const gh = values["github-annotations"] || process.env.GITHUB_ACTIONS === "true";
  for (const f of findings) {
    const line = `${f.severity} [${f.slug}] ${f.file}:${f.line}${f.symbol ? ` (${f.symbol})` : ""}: ${f.message}`;
    process.stdout.write(`${line}\n`);
    if (gh) {
      const level = f.severity === "error" ? "error" : "warning";
      const esc = f.message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
      process.stdout.write(`::${level} file=${f.file},line=${f.line}::[${f.slug}] ${esc}\n`);
    }
  }
  if (errors.length === 0) {
    process.stdout.write(
      `pragma lint: clean (${estate.manifests.length} manifest(s), ${warnings.length} warning(s)).\n`,
    );
    return 0;
  }
  process.stdout.write(
    `\npragma lint: ${errors.length} error(s), ${warnings.length} warning(s).\n`,
  );
  return 1;
}

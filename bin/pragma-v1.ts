#!/usr/bin/env -S bun --no-env-file --config=/dev/null
/**
 * Executable entrypoint for `@sibylline-labs/pragma` `1.0.0-alpha1` CLI (`pragma-v1`).
 * Refuses `BUN_CONFIG_VERBOSE_FETCH` before importing the CLI so bearer tokens
 * are never echoed to stderr.
 */

import { formatFailureBlock } from "../src/cli/output";

if (process.env.BUN_CONFIG_VERBOSE_FETCH !== undefined) {
  process.stderr.write(
    formatFailureBlock({
      slug: "verbose-fetch-set",
      what: "BUN_CONFIG_VERBOSE_FETCH is set, which prints HTTP headers and bearer tokens to stderr",
      fix: "unset BUN_CONFIG_VERBOSE_FETCH or run: env -u BUN_CONFIG_VERBOSE_FETCH pragma-v1 <command>",
    }),
  );
  process.exitCode = 1;
} else {
  const { runPragmaV1Cli } = await import("../src/cli/v1/main");
  process.exitCode = runPragmaV1Cli(process.argv.slice(2));
}

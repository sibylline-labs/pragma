/**
 * CLI error formatting and exit-code rendering.
 */

import { PragmaCliError, sanitizeDisplay, type PragmaFailure } from "../contracts/errors";

export function formatFailureBlock(failure: PragmaFailure): string {
  const lines = [`error [${failure.slug}]: ${sanitizeDisplay(failure.what)}`];
  if (failure.fix) lines.push(`  fix: ${sanitizeDisplay(failure.fix)}`);
  return `${lines.join("\n")}\n`;
}

export function reportCliError(err: unknown, stderr: NodeJS.WriteStream = process.stderr): number {
  if (err instanceof PragmaCliError) {
    stderr.write(formatFailureBlock(err.failure));
    return 1;
  }
  const msg = err instanceof Error ? err.message : String(err);
  stderr.write(`error: ${sanitizeDisplay(msg)}\n`);
  return 1;
}

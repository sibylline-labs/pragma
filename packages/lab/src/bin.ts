#!/usr/bin/env node
import { runLabCli } from "./cli";

process.exitCode = runLabCli(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
});

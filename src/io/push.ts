/**
 * Optional HTTP graph ingest client (`pragma push`).
 * Strictly requires an explicit target URL before reading any bearer token or
 * issuing a network request, and never prints credentials in error messages.
 */

import { PragmaCliError, sanitizeDisplay } from "../contracts/errors";
import type { GraphIngest } from "../contracts/graph-schema";
import { readEnv } from "./env";

const DEFAULT_PUSH_TIMEOUT_MS = 30_000;

export interface ResolvePushOptions {
  readonly cliUrl?: string;
  readonly manifestUrl?: string;
  readonly tokenEnv?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface PushConfig {
  readonly url: string;
  readonly token: string | undefined;
}

/**
 * Resolve target URL first; refuse (`push-url-missing`) before reading any
 * token from the environment if no explicit URL is configured.
 */
export function resolvePushConfig(options: ResolvePushOptions): PushConfig {
  const env = options.env ?? process.env;
  const rawUrl = (options.cliUrl ?? readEnv(env, "PRAGMA_URL") ?? options.manifestUrl ?? "").trim();
  if (rawUrl === "") {
    throw new PragmaCliError({
      slug: "push-url-missing",
      what: "no ingest target URL configured for `pragma push`",
      fix: "pass --url <https://...>, set PRAGMA_URL, or configure registry.url in pragma.yaml",
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new PragmaCliError({
      slug: "push-url-missing",
      what: `invalid target URL "${sanitizeDisplay(rawUrl)}"`,
      fix: "provide a full http:// or https:// base URL",
    });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new PragmaCliError({
      slug: "push-url-missing",
      what: `unsupported URL protocol "${parsed.protocol}"`,
      fix: "use https:// (or http:// for local loopback testing)",
    });
  }
  const cleanBase = rawUrl.replace(/\/+$/, "");
  const endpoint = cleanBase.endsWith("/ingest") ? cleanBase : `${cleanBase}/v1/graph/ingest`;
  const tokenVar = options.tokenEnv?.trim() || "PRAGMA_TOKEN";
  const token = readEnv(env, tokenVar)?.trim() || undefined;
  return { url: endpoint, token };
}

export interface PushResult {
  readonly status: number;
  readonly url: string;
  readonly body: unknown;
}

export async function pushGraph(
  graph: GraphIngest,
  config: PushConfig,
  timeoutMs: number = DEFAULT_PUSH_TIMEOUT_MS,
): Promise<PushResult> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "@sibylline-labs/pragma",
  };
  if (config.token) headers.authorization = `Bearer ${config.token}`;

  let res: Response;
  try {
    res = await fetch(config.url, {
      method: "POST",
      headers,
      body: JSON.stringify(graph),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new PragmaCliError({
      slug: "push-failed",
      what: `failed to reach ingest endpoint ${sanitizeDisplay(config.url)}: ${sanitizeDisplay((err as Error).message)}`,
    });
  }

  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text.slice(0, 256);
  }

  if (!res.ok) {
    throw new PragmaCliError({
      slug: "push-failed",
      what: `ingest endpoint ${sanitizeDisplay(config.url)} returned HTTP ${res.status}`,
      fix: "check endpoint URL, auth scope, and graph payload schema",
    });
  }
  return { status: res.status, url: config.url, body };
}

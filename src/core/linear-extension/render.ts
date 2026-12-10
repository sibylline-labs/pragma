/**
 * Pure, zero-dependency protocol encoder and validator for Linear Reviews
 * `linear:extension` v1 GitHub pull-request HTML comments (`riskScore` and `onBehalfOf`).
 */

export const LINEAR_EXTENSION_VERSION = 1 as const;
export const LINEAR_RISK_MAX_EXPLANATIONS = 8;
export const LINEAR_RISK_MAX_AREAS = 8;
export const LINEAR_RISK_MAX_AREA_NAME = 60;
export const LINEAR_RISK_MAX_EXPLANATION = 200;
export const LINEAR_ON_BEHALF_OF_MAX_TEXT = 200;

export type LinearRiskLevel = 1 | 2 | 3 | 4;

export interface LinearRiskArea {
  readonly name: string;
  readonly level: LinearRiskLevel;
  readonly explanation?: string;
}

export interface LinearRiskScorePlugin {
  readonly plugin: "riskScore";
  readonly level: LinearRiskLevel;
  readonly sha?: string;
  readonly override?: boolean;
  readonly explanations?: readonly string[];
  readonly areas?: readonly LinearRiskArea[];
}

export type LinearKnownAgent = "claude" | "codex" | "linear" | "pi" | "opencode";

export interface LinearOnBehalfOfPlugin {
  readonly plugin: "onBehalfOf";
  readonly agent: LinearKnownAgent | (string & {});
  readonly model?: string;
}

export type LinearExtensionPlugin = LinearRiskScorePlugin | LinearOnBehalfOfPlugin;

export interface LinearExtensionEnvelope {
  readonly version: typeof LINEAR_EXTENSION_VERSION;
  readonly visible?: boolean;
  readonly plugins: readonly LinearExtensionPlugin[];
}

const ENVELOPE_KEYS: ReadonlySet<string> = new Set(["version", "visible", "plugins"]);
const RISK_SCORE_KEYS: ReadonlySet<string> = new Set([
  "plugin",
  "level",
  "sha",
  "override",
  "explanations",
  "areas",
]);
const RISK_AREA_KEYS: ReadonlySet<string> = new Set(["name", "level", "explanation"]);
const ON_BEHALF_OF_KEYS: ReadonlySet<string> = new Set(["plugin", "agent", "model"]);
const HEX_SHA_40 = /^[0-9a-f]{40}$/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, where: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`linear:extension ${where} contains unknown field "${key}"`);
    }
  }
}

export function isLinearRiskLevel(value: unknown): value is LinearRiskLevel {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 4;
}

function isLeadSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * Collapse newlines, tabs, and ASCII control bytes into single spaces, trim,
 * and clamp to `maxLength` UTF-16 code units without splitting surrogate pairs.
 */
export function clampRiskText(text: string, maxLength: number): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: deliberate control-character normalization
  const clean = text.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();
  if (maxLength <= 0) return "";
  if (clean.length <= maxLength) return clean;
  if (maxLength <= 3) {
    let end = maxLength;
    if (end > 0 && isLeadSurrogate(clean.charCodeAt(end - 1))) end -= 1;
    return clean.slice(0, end);
  }
  let sliceEnd = maxLength - 3;
  if (sliceEnd > 0 && isLeadSurrogate(clean.charCodeAt(sliceEnd - 1))) sliceEnd -= 1;
  return `${clean.slice(0, sliceEnd).trimEnd()}...`;
}

/**
 * Normalize, drop empty entries, and cap a string list to `maxItems`,
 * preserving an explicit `(+N more)` count on the final item when truncated.
 */
export function clampRiskList(
  items: readonly string[],
  maxItems: number,
  maxLength: number,
  overflowNoun = "more",
): string[] {
  const cleaned = items.map((item) => clampRiskText(item, maxLength)).filter((item) => item.length > 0);
  if (maxItems <= 0) return [];
  if (cleaned.length <= maxItems) return cleaned;
  const head = cleaned.slice(0, maxItems - 1);
  const overflow = cleaned.length - maxItems;
  const suffix = ` (+${overflow} ${overflowNoun})`;
  if (suffix.length >= maxLength) {
    return [...head, clampRiskText(`+${overflow + 1} ${overflowNoun}`, maxLength)];
  }
  const lastPrefix = clampRiskText(cleaned[maxItems - 1]!, maxLength - suffix.length);
  return [...head, `${lastPrefix}${suffix}`];
}

function validateArea(raw: unknown, index: number): LinearRiskArea {
  const where = `areas[${index}]`;
  if (!isPlainObject(raw)) throw new Error(`linear:extension ${where} must be an object`);
  assertAllowedKeys(raw, RISK_AREA_KEYS, where);

  if (typeof raw.name !== "string" || /[\r\n]/.test(raw.name)) {
    throw new Error(`linear:extension ${where}.name must be a single-line string`);
  }
  const name = raw.name.trim();
  if (name.length === 0 || name.length > LINEAR_RISK_MAX_AREA_NAME) {
    throw new Error(`linear:extension ${where}.name must be 1..${LINEAR_RISK_MAX_AREA_NAME} characters`);
  }
  if (!isLinearRiskLevel(raw.level)) {
    throw new Error(`linear:extension ${where}.level must be an integer from 1 to 4`);
  }
  if (raw.explanation === undefined) {
    return { name, level: raw.level };
  }
  if (typeof raw.explanation !== "string") {
    throw new Error(`linear:extension ${where}.explanation must be a string`);
  }
  const explanation = raw.explanation.trim();
  if (explanation.length === 0 || explanation.length > LINEAR_RISK_MAX_EXPLANATION) {
    throw new Error(
      `linear:extension ${where}.explanation must be 1..${LINEAR_RISK_MAX_EXPLANATION} characters`,
    );
  }
  return { name, level: raw.level, explanation };
}

function validateRiskScorePlugin(raw: Record<string, unknown>, index: number): LinearRiskScorePlugin {
  const where = `plugins[${index}] (riskScore)`;
  assertAllowedKeys(raw, RISK_SCORE_KEYS, where);

  if (!isLinearRiskLevel(raw.level)) {
    throw new Error(`linear:extension ${where}.level must be an integer from 1 to 4`);
  }
  let sha: string | undefined;
  if (raw.sha !== undefined) {
    if (typeof raw.sha !== "string" || !HEX_SHA_40.test(raw.sha)) {
      throw new Error(`linear:extension ${where}.sha must be a 40-character hexadecimal SHA`);
    }
    sha = raw.sha.toLowerCase();
  }
  if (raw.override !== undefined && typeof raw.override !== "boolean") {
    throw new Error(`linear:extension ${where}.override must be a boolean`);
  }

  let explanations: string[] | undefined;
  if (raw.explanations !== undefined) {
    if (!Array.isArray(raw.explanations) || raw.explanations.length > LINEAR_RISK_MAX_EXPLANATIONS) {
      throw new Error(
        `linear:extension ${where}.explanations must be an array of at most ${LINEAR_RISK_MAX_EXPLANATIONS} strings`,
      );
    }
    const items = raw.explanations.map((entry, j) => {
      if (typeof entry !== "string") {
        throw new Error(`linear:extension ${where}.explanations[${j}] must be a string`);
      }
      const trimmed = entry.trim();
      if (trimmed.length === 0 || trimmed.length > LINEAR_RISK_MAX_EXPLANATION) {
        throw new Error(
          `linear:extension ${where}.explanations[${j}] must be 1..${LINEAR_RISK_MAX_EXPLANATION} characters`,
        );
      }
      return trimmed;
    });
    if (items.length > 0) explanations = items;
  }

  let areas: LinearRiskArea[] | undefined;
  if (raw.areas !== undefined) {
    if (!Array.isArray(raw.areas) || raw.areas.length > LINEAR_RISK_MAX_AREAS) {
      throw new Error(
        `linear:extension ${where}.areas must be an array of at most ${LINEAR_RISK_MAX_AREAS} objects`,
      );
    }
    const items = raw.areas.map((area, j) => validateArea(area, j));
    if (items.length > 0) areas = items;
  }

  return {
    plugin: "riskScore",
    ...(sha !== undefined ? { sha } : {}),
    level: raw.level,
    ...(raw.override !== undefined ? { override: raw.override } : {}),
    ...(explanations !== undefined ? { explanations } : {}),
    ...(areas !== undefined ? { areas } : {}),
  };
}

function validateOnBehalfOfPlugin(raw: Record<string, unknown>, index: number): LinearOnBehalfOfPlugin {
  const where = `plugins[${index}] (onBehalfOf)`;
  assertAllowedKeys(raw, ON_BEHALF_OF_KEYS, where);

  if (typeof raw.agent !== "string" || /[\r\n]/.test(raw.agent)) {
    throw new Error(`linear:extension ${where}.agent must be a single-line string`);
  }
  const agent = raw.agent.trim();
  if (agent.length === 0 || agent.length > LINEAR_ON_BEHALF_OF_MAX_TEXT) {
    throw new Error(`linear:extension ${where}.agent must be 1..${LINEAR_ON_BEHALF_OF_MAX_TEXT} characters`);
  }
  if (raw.model === undefined) {
    return { plugin: "onBehalfOf", agent };
  }
  if (typeof raw.model !== "string" || /[\r\n]/.test(raw.model)) {
    throw new Error(`linear:extension ${where}.model must be a single-line string`);
  }
  const model = raw.model.trim();
  if (model.length === 0 || model.length > LINEAR_ON_BEHALF_OF_MAX_TEXT) {
    throw new Error(`linear:extension ${where}.model must be 1..${LINEAR_ON_BEHALF_OF_MAX_TEXT} characters`);
  }
  return { plugin: "onBehalfOf", agent, model };
}

/** Strictly validate and normalize a `linear:extension` v1 envelope. */
export function validateLinearExtension(input: unknown): LinearExtensionEnvelope {
  if (!isPlainObject(input)) {
    throw new Error("linear:extension envelope must be a plain object");
  }
  assertAllowedKeys(input, ENVELOPE_KEYS, "envelope");
  if (input.version !== LINEAR_EXTENSION_VERSION) {
    throw new Error(`linear:extension envelope.version must be ${LINEAR_EXTENSION_VERSION}`);
  }
  if (input.visible !== undefined && typeof input.visible !== "boolean") {
    throw new Error("linear:extension envelope.visible must be a boolean");
  }
  if (!Array.isArray(input.plugins) || input.plugins.length === 0) {
    throw new Error("linear:extension envelope.plugins must be a non-empty array");
  }
  const plugins = input.plugins.map((raw, i) => {
    if (!isPlainObject(raw)) {
      throw new Error(`linear:extension plugins[${i}] must be an object`);
    }
    if (raw.plugin === "riskScore") return validateRiskScorePlugin(raw, i);
    if (raw.plugin === "onBehalfOf") return validateOnBehalfOfPlugin(raw, i);
    throw new Error(`linear:extension plugins[${i}].plugin must be "riskScore" or "onBehalfOf"`);
  });

  return {
    version: LINEAR_EXTENSION_VERSION,
    ...(input.visible !== undefined ? { visible: input.visible } : {}),
    plugins,
  };
}

/** Escape HTML comment delimiters using lossless RFC 8259 Unicode escapes. */
export function escapeHtmlCommentJson(json: string): string {
  return json.replace(/--(!?)>/g, "--$1\\u003e").replace(/<!--/g, "\\u003c!--");
}

/** Render a validated `linear:extension` v1 HTML comment block. */
export function formatLinearExtension(envelope: LinearExtensionEnvelope): string {
  const normalized = validateLinearExtension(envelope);
  return `<!-- linear:extension ${escapeHtmlCommentJson(JSON.stringify(normalized))} -->`;
}

export interface FormatRiskScoreOptions extends Omit<LinearRiskScorePlugin, "plugin"> {
  readonly plugin?: "riskScore";
  readonly visible?: boolean;
}

/** Render a single `riskScore` plugin inside a `linear:extension` v1 HTML comment block. */
export function formatRiskScoreExtension(options: FormatRiskScoreOptions): string {
  const { visible, plugin: _p, ...rest } = options;
  return formatLinearExtension({
    version: LINEAR_EXTENSION_VERSION,
    ...(visible !== undefined ? { visible } : {}),
    plugins: [{ plugin: "riskScore", ...rest }],
  });
}

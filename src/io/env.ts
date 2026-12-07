/**
 * Own-property environment variable reader. Prevents prototype properties
 * (`__proto__`, `constructor`, `toString`) from reading as configured values.
 */

export function readEnv(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  return Object.hasOwn(env, name) ? env[name] : undefined;
}

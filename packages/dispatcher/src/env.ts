/** A positive integer variable; unset or empty yields `fallback`, or NaN when there is none. */
export function positiveInt(env: NodeJS.ProcessEnv, key: string, fallback?: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback ?? Number.NaN;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${key} must be a positive integer, got "${raw}"`);
  return value;
}

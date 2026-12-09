export const REDACTED = "[redacted]";

/**
 * Shorter values are flags and switches (`1`, `true`, `off`), never credentials: replacing them would
 * garble every line they happen to appear in.
 */
const MIN_SECRET_LENGTH = 8;

/** Replaces exact secret values by `[redacted]`. */
export class Redactor {
  /** Longest first, so a secret containing another one is replaced whole. */
  private secrets: string[] = [];

  constructor(values: Iterable<string>) {
    this.add(values);
  }

  add(values: Iterable<string>): void {
    const kept = [...values].filter((value) => value.length >= MIN_SECRET_LENGTH);
    this.secrets = [...new Set([...this.secrets, ...kept])].sort((a, b) => b.length - a.length);
  }

  redact(text: string): string {
    return this.secrets.reduce((redacted, secret) => redacted.replaceAll(secret, REDACTED), text);
  }
}

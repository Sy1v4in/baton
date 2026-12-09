export const REDACTED = "[redacted]";

/** Replaces exact secret values by `[redacted]`. */
export class Redactor {
  /** Longest first, so a secret containing another one is replaced whole. */
  private secrets: string[] = [];

  constructor(values: Iterable<string>) {
    this.add(values);
  }

  /** An empty value (a credential left unset) is no secret: replacing it would put `[redacted]` between every character. */
  add(values: Iterable<string>): void {
    const kept = [...values].filter((value) => value !== "");
    this.secrets = [...new Set([...this.secrets, ...kept])].sort((a, b) => b.length - a.length);
  }

  redact(text: string): string {
    return this.secrets.reduce((redacted, secret) => redacted.replaceAll(secret, REDACTED), text);
  }
}

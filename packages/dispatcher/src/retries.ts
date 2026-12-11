export type Sleep = (ms: number) => Promise<void>;

export const sleepFor: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `fn` up to `attempts` times, backing off between failures, and rethrows the last failure. */
export async function withRetries<T>(fn: () => Promise<T>, attempts: number, sleep: Sleep): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) await sleep(backoffMs(attempt));
    }
  }
  throw lastError;
}

function backoffMs(attempt: number): number {
  return Math.min(500 * 2 ** attempt, 10_000);
}

import { useEffect, useState } from "react";

/** The current time, re-rendering every `intervalMs`: for "12s ago" labels only, never to judge anything. */
export function useNow(intervalMs = 1_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

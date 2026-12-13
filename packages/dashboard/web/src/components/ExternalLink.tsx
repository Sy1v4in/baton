import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";

/** A page outside the dashboard (the board, a pull request), opened in a new tab. */
export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className="inline-flex items-center gap-0.5 text-live underline-offset-4 hover:underline"
      href={href}
      target="_blank"
      rel="noreferrer"
    >
      {children}
      <ArrowUpRight className="size-3 shrink-0" aria-hidden />
    </a>
  );
}

/** `#7` for a GitHub pull request URL, else the URL itself. */
export function PullRequestLink({ url }: { url: string }) {
  const number = /\/pull\/(\d+)\/?$/.exec(url)?.[1];
  return <ExternalLink href={url}>{number ? `#${number}` : url}</ExternalLink>;
}

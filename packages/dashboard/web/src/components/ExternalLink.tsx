import type { ReactNode } from "react";

/** A page outside the dashboard (the board, a pull request), opened in a new tab. */
export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="text-sky-600 hover:underline dark:text-sky-400" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** `#7` for a GitHub pull request URL, else the URL itself. */
export function PullRequestLink({ url }: { url: string }) {
  const number = /\/pull\/(\d+)\/?$/.exec(url)?.[1];
  return <ExternalLink href={url}>{number ? `#${number}` : url}</ExternalLink>;
}

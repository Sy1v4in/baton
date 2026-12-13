import { useRunList } from "@/api/run-list";
import { ExternalLink } from "@/components/ExternalLink";
import { Mono } from "@/components/Mono";
import { PageMessage } from "@/components/PageMessage";
import { RunTable } from "@/components/RunTable";
import { Card } from "@/components/ui/card";

/** `/cards/<owner>/<repo>/<card-key>`: the card's runs, newest first, with a link back to the board. */
export function CardPage({ repository, cardKey }: { repository: string; cardKey: string }) {
  const state = useRunList({ repository, cardKey });
  if (state.status === "loading") return <PageMessage title="Loading the card's runs…" />;
  if (state.status === "error") {
    return (
      <PageMessage title="Could not load the card's runs" tone="error">
        {state.error.message}
      </PageMessage>
    );
  }
  const { runs } = state.data;
  // The title and URL the card had at its latest run: the records hold nothing else about the card.
  const latest = runs[0];
  if (latest === undefined) {
    return (
      <PageMessage title="No recorded run">
        No run of <Mono>{`${repository}#${cardKey}`}</Mono> is recorded.
      </PageMessage>
    );
  }
  return (
    <div className="space-y-8">
      <div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="eyebrow text-live">card</span>
          <Mono className="text-dim">{`${repository}#${cardKey}`}</Mono>
          {latest.cardUrl && (
            <>
              <span className="text-dim">·</span>
              <ExternalLink href={latest.cardUrl}>open on board</ExternalLink>
            </>
          )}
        </div>
        <h1 className="mt-2 text-2xl leading-tight font-semibold sm:text-3xl">{latest.cardTitle}</h1>
      </div>
      <Card className="gap-0 py-0">
        <RunTable runs={runs} />
      </Card>
    </div>
  );
}

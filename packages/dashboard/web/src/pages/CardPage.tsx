import { Mono } from "@/components/Mono";
import { PageMessage } from "@/components/PageMessage";

/** `/cards/<owner>/<repo>/<card-key>`: the card's runs land here. */
export function CardPage({ repository, cardKey }: { repository: string; cardKey: string }) {
  return (
    <PageMessage title="Card">
      <Mono>
        {repository}#{cardKey}
      </Mono>
      : the list of its runs is not built yet.
    </PageMessage>
  );
}

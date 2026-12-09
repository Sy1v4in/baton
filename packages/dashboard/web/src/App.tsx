import { Route, Switch } from "wouter";
import { Layout } from "@/components/Layout";
import { decodeSegments } from "@/links";
import { CardPage } from "@/pages/CardPage";
import { HomePage } from "@/pages/HomePage";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { RunPage } from "@/pages/RunPage";

/** The SPA's routes. The server answers each of them with the SPA (see server/spa.ts). One page per file. */
export function App() {
  return (
    <Layout>
      <Switch>
        <Route path="/">
          <HomePage />
        </Route>
        <Route path="/cards/:owner/:repo/:cardKey">
          {(params) => (
            <CardPage repository={decodeSegments(`${params.owner}/${params.repo}`)} cardKey={decodeSegments(params.cardKey)} />
          )}
        </Route>
        <Route path="/runs/*">{(params) => <RunPage key={params["*"]} id={decodeSegments(params["*"])} />}</Route>
        <Route>
          <NotFoundPage />
        </Route>
      </Switch>
    </Layout>
  );
}

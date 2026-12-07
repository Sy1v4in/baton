/** One GraphQL call against GitHub's API. Shared by the board adapter and the pull request publisher. */
export async function graphqlRequest<T>(
  fetchImpl: typeof fetch,
  token: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const response = await fetchImpl("https://api.github.com/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }),
  });
  const payload = (await response.json().catch(() => ({}))) as { data?: T; errors?: { message: string }[] };
  if (!response.ok || payload.errors?.length || payload.data === undefined) {
    const messages = payload.errors?.map((error) => error.message).join("; ") ?? "no data returned";
    throw new Error(`GitHub API error (HTTP ${response.status}): ${messages}`);
  }
  return payload.data;
}

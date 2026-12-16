# Development

The repository is an npm workspace:

| Package | Content |
|---|---|
| `packages/dispatcher/` | the dispatcher: code, tests, prompts, skills and extensions |
| `packages/dispatcher-records/` | the dispatcher records contract: zod schemas, writer, reader |
| `packages/dashboard/` | the dashboard: frameworkless Node server, React 19 + Tailwind v4 + shadcn/ui SPA built by Vite |

Commands run from the root, where `.env` and `.env.pi` stay; `npm test`, `npm run typecheck` and `npm run build` delegate to each package.

```bash
npm test           # vitest
npm run typecheck
npm run build      # the dashboard SPA, into packages/dashboard/dist/
```

shadcn/ui components are added with its CLI, from the package: `cd packages/dashboard && npx shadcn add <component>`.

## Where to read next

- Glossary: [`CONTEXT.md`](../../CONTEXT.md).
- Design decisions: [`docs/adr/`](../adr/).
- Feature specs: [`docs/specs/`](../specs/).
- Agent conventions (issue tracker, triage labels, domain docs): [`docs/agents/`](../agents/).

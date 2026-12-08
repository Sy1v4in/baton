# Plan de refactor : chaque harnais prépare son propre run

Statut : commits 1 à 7 faits (branche `refactor/harness-prepare`) ; commit 8 non fait

## Problème

`HarnessDescriptor` (`src/harnesses.ts`) est un sac de données que le runner interprète. Résultat :

- `src/runner.ts` porte des connaissances propres à chaque harnais : seeds litellm, extensions, `thinking`,
  destination du bearer, champ de session Sandcastle, refus du cloud pour non-claude.
- `src/seeds.ts` a un nom générique alors qu'il produit des fichiers de config pi (`models.json`, `settings.json`).
- `src/config.ts` parse `LITELLM_*` et `AGENT_THINKING`, deux réglages qui ne servent qu'à pi.
- Ajouter un mécanisme propre à un harnais coûte un champ de descripteur et une branche dans le runner.
- Le staging (skills, extensions, seeds) n'est testé nulle part : il n'est accessible que via `SandcastleRunner.run`.
  `test/harnesses.test.ts` vérifie la forme de la table, pas un comportement.
- `parseUsage` n'est lu nulle part (champ mort).

## Cible

Le seam reste `Harness`, avec deux adapters (claude, pi). Il expose un comportement plutôt que des données :

```ts
// src/harnesses/harness.ts
export type HarnessName = "claude" | "pi";

export type HarnessModule = {
  name: HarnessName;
  /** Env forwardée à la sandbox ; sert aussi au leak check de config.ts. */
  envKeys: readonly string[];
  /** Parse la config host propre au harnais au démarrage (fail-fast). */
  fromEnv(env: NodeJS.ProcessEnv): Harness;
};

export type Harness = {
  name: HarnessName;
  sandboxes: readonly SandboxTarget[];
  prepare(job: { rule: Rule; skills: string[]; bearer?: string }): Promise<PreparedRun>;
};

export type PreparedRun = {
  mounts: SandboxMount[];
  env: Record<string, string>;
  agent(env: Record<string, string>): AgentProvider;
  dispose(): Promise<void>;
};
```

Arborescence cible :

```
src/harnesses/
  harness.ts       # types du seam
  index.ts         # registre HARNESS_MODULES
  staging.ts       # config home jetable + copie d'entrées de pool (ex-stageSkills/stageExtensions)
  claude/index.ts
  pi/index.ts
  pi/litellm.ts    # ex-seeds.ts + parsing LITELLM_* / ANTHROPIC_CUSTOM_HEADERS sorti de config.ts
```

Ce qui ne bouge pas : `loadManifest` reste dans `src/skills.ts` (c'est un sujet de rôle, pas de harnais).
Le bearer reste récupéré par le runner (le helper tourne sur l'hôte), mais c'est le harnais qui décide où il va.
`extensions/pool/` reste à sa place tant que pi est le seul harnais à extensions.

## Règles de conduite

- Chaque commit laisse `npm test` et `npm run typecheck` verts.
- Les commits 1 à 4 ne changent aucun comportement observable. Le commit 5 en change un, signalé plus bas.
- Les tests passent par l'interface publique (`prepare`, `fromEnv`). La factory Sandcastle (`claudeCode`, `pi`) est
  injectable comme seam interne pour observer `(model, options)` sans lancer d'agent.

## Commits

### 1. Renommer le type `Harness` en `HarnessName`, supprimer `parseUsage`

Libère le nom `Harness` pour l'interface. Renommage mécanique dans `src/harnesses.ts`, `src/rules.ts`,
`src/config.ts`, `src/runner.ts`. Suppression de `parseUsage` (jamais lu) et du test associé.

### 2. Introduire `src/harnesses/harness.ts` et `src/harnesses/staging.ts`

- Types `HarnessModule`, `Harness`, `PreparedRun` (le registre reste vide à ce stade).
- `staging.ts` : `createConfigHome()` (mkdtemp + realpath, renvoie `{ root, dispose }`) et
  `copyPoolEntries(pool, names, target, label)` qui fusionne `stageSkills` et `stageExtensions` (même code,
  seul le message d'erreur diffère).
- `src/skills.ts` et `src/extensions.ts` délèguent à `copyPoolEntries` ; `test/skills.test.ts` et
  `test/extensions.test.ts` restent verts sans modification.

### 3. Adapter claude

`src/harnesses/claude/index.ts`, module `claude` :

- `envKeys` = `CLAUDE_ENV_KEYS` actuels, `sandboxes` = `["local", "cloud"]`, `fromEnv` sans config propre.
- `prepare` : si `skills` est vide, pas de config home, `env` sans `CLAUDE_CONFIG_DIR`, pas de `sessionStorage`
  (comportement actuel). Sinon, skills sous `<root>/.claude/skills`, `CLAUDE_CONFIG_DIR=<root>/.claude`.
  Le bearer devient `ANTHROPIC_AUTH_TOKEN` dans `env`.
- `agent(env)` → `claudeCode(model, { env, captureSessions: true, sessionStorage: { sandboxProjectsDir } })`.

Tests (`test/harnesses/claude.test.ts`) :
- [ ] les skills sont copiées sous le config home et `CLAUDE_CONFIG_DIR` le désigne
- [ ] sans skills, rien n'est créé sur disque et aucun override de session n'est passé
- [ ] le bearer arrive dans `ANTHROPIC_AUTH_TOKEN`
- [ ] `agent()` passe `sandboxProjectsDir = <configDir>/projects` et `captureSessions: true`
- [ ] `dispose()` supprime le config home

Le runner n'utilise pas encore cet adapter.

### 4. Adapter pi, déplacement de `seeds.ts`

- `src/seeds.ts` est déplacé vers `src/harnesses/pi/litellm.ts`, avec `litellmConfig`, `parseJsonHeaders`
  et `parseCustomHeaders` sortis de `src/config.ts`. `config.ts` les importe depuis là pour l'instant
  (`AppConfig.litellm` existe encore).
- `src/harnesses/pi/index.ts`, module `pi` :
  - `envKeys` = `PI_ENV_KEYS`, `sandboxes` = `["local"]`.
  - `fromEnv` parse `AGENT_THINKING` (schéma déplacé ici) et `LITELLM_*`.
  - `prepare` crée toujours un config home (les extensions l'imposent) : skills sous `<root>/skills`,
    extensions `pi-provider-litellm` et `pi-subagents` sous `<root>/extensions`, et `models.json`/`settings.json`
    si une config litellm existe (avec le bearer en `apiKey`). `env` = `PI_CODING_AGENT_DIR=<root>` plus
    `ANTHROPIC_AUTH_TOKEN` si un bearer existe.
  - `agent(env)` → `pi(model, { env, captureSessions: true, sessionStorage: { sandboxSessionsDir }, thinking })`.

Tests (`test/harnesses/pi.test.ts`, qui reprend `test/seeds.test.ts` et les cas litellm/thinking de `test/config.test.ts`) :
- [ ] skills, extensions et seeds atterrissent dans le même config home
- [ ] `models.json` porte le bearer et les headers ; sans bearer, pas d'`apiKey`
- [ ] sans config litellm, aucun seed n'est écrit mais les extensions sont posées
- [ ] la chaîne de fallback des headers (`LITELLM_HEADERS` → `ANTHROPIC_CUSTOM_HEADERS` → `LITELLM_API_KEY`) est conservée
- [ ] `AGENT_THINKING` vaut `off` par défaut, une valeur invalide fait échouer `fromEnv`
- [ ] `agent()` passe `sandboxSessionsDir = <configDir>/sessions` et `thinking`

### 5. Pivot : config et runner consomment les instances `Harness`

C'est le seul commit qui touche au comportement. Il est groupé parce que la config produit ce que le runner consomme.

- `src/config.ts` : `AppConfig` perd `litellm` et `thinking` et gagne
  `harnesses: Partial<Record<HarnessName, Harness>>`, construit via `HARNESS_MODULES[name].fromEnv(env)`
  pour chaque harnais référencé par une règle. Le leak check lit `HARNESS_MODULES[*].envKeys`.
- `src/runner.ts` : les options perdent `thinking`, `litellm` et `extensionsPath` et gagnent `harnesses`.
  `prepareSkills`, le test `rule.harness !== "claude"` et `agentEnv.ANTHROPIC_AUTH_TOKEN = token` disparaissent :

  ```ts
  const harness = this.options.harnesses[rule.harness];       // absent → erreur explicite
  if (!harness.sandboxes.includes(target)) throw ...;
  const bearer = helper ? await bearerToken(helper) : undefined;
  const prepared = await harness.prepare({ rule, skills: await loadManifest(...), bearer });
  const sandbox = await this.options.sandboxes[target]({ mounts: prepared.mounts, env: prepared.env });
  try { run({ agent: prepared.agent({ ...agentEnv, ...sandbox.agentEnv, ...prepared.env }), ... }) }
  finally { await sandbox.dispose?.(); await prepared.dispose(); }
  ```
- `src/main.ts` : passe `config.harnesses` au runner.
- `test/config.test.ts` : les cas litellm/thinking partent dans `pi.test.ts` (commit 4). Ajouter un cas : la config
  ne contient que les harnais référencés par les règles.

Changement de comportement : une valeur invalide de `AGENT_THINKING` ne fait plus échouer le démarrage quand
`AGENT_HARNESS=claude`, puisque seul `pi.fromEnv` la lit (`LITELLM_HEADERS` invalide était déjà ignoré). C'est voulu (ce sont des réglages pi),
mais il faut le documenter dans le README.

Test du runner (facultatif, à décider) : `run()` appelle `run` de Sandcastle en import direct. Pour tester
l'orchestration (ordre prepare → sandbox → agent, `dispose` appelé même en cas d'échec, refus du cloud), il faut
soit `vi.mock("@ai-hero/sandcastle")` (mock à la frontière), soit injecter `run` dans les options. Je recommande
l'injection, cohérente avec `sandboxes`.

### 6. Nettoyage

Suppression de `src/harnesses.ts` (l'ancien descripteur), `src/seeds.ts`, `src/extensions.ts` si `skills.ts` et
`pi/index.ts` appellent directement `copyPoolEntries`, plus `test/harnesses.test.ts`, `test/seeds.test.ts` et
`test/extensions.test.ts` (leurs cas sont couverts par `staging` et les adapters). `defaultExtensionsPath` passe
dans `pi/index.ts`.

### 7. Docs

- `docs/adr/0003-harness-prepares-its-own-run.md` : le harnais prépare son run et rend un agent prêt à l'emploi ;
  le runner n'interprète plus de descripteur. Alternative rejetée : un seam « seeds » générique (un seul adapter,
  donc hypothétique).
- `docs/specs/harness-seam.md` : marquer les sections « Harness descriptor » et « Extensions and config seeds »
  comme remplacées par l'ADR 0003.
- `README.md` (section « Harness et accès au modèle ») : pointer vers `src/harnesses/pi/` et noter le changement
  de validation du commit 5.

### 8. (Facultatif) Sortir `CLAUDE_CODE_TMPDIR` de la factory sandbox locale

`defaultSandboxes.local` crée un tmp inscriptible (c'est une préoccupation sandbox : seatbelt garde `/tmp` en lecture
seule) mais lui donne un nom de variable claude. Piste : la sandbox expose `scratchDir`, et `PreparedRun.agent`
reçoit `{ env, scratchDir }` ; claude le mappe sur `CLAUDE_CODE_TMPDIR`. À valider : pi a-t-il besoin d'un équivalent
(`TMPDIR`) ? Non vérifié.

## Questions ouvertes

1. ~~Test du runner : injecter `run` ou `vi.mock` (commit 5) ?~~ Tranché : `runAgent` injectable.
2. Le commit 8 vaut-il la peine maintenant, ou attend-il un troisième harnais ?

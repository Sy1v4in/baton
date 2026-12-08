# Plan de refactor : l'accès au modèle devient explicite et neutre vis-à-vis du harnais

Statut : commits 1 à 6 faits (branche `refactor/model-access`) ; vérification manuelle (7) à faire par l'opérateur

## Problème

On atteint un modèle via une **passerelle** (Anthropic en direct, OpenRouter, LiteLLM) avec n'importe quel
**harnais** (claude, pi). Ce sont deux dimensions indépendantes, mais le code n'en modélise qu'une :

- L'opérateur décrit l'accès dans le dialecte de Claude Code (`ANTHROPIC_BASE_URL`, `ANTHROPIC_CUSTOM_HEADERS`,
  `ANTHROPIC_AUTH_TOKEN_HELPER`), forwardé tel quel. Le nom de la passerelle n'apparaît nulle part.
- pi déduit LiteLLM dès qu'une base URL existe et re-parse l'en-tête Claude (`src/harnesses/pi/litellm.ts:16`).
  D'après le code (non exécuté), pi configuré sur OpenRouter via `ANTHROPIC_BASE_URL` écrirait un provider
  `litellm` pointant vers OpenRouter, sans clé, et l'épinglerait par défaut.
- `.env.example` documente OpenRouter pour Claude avec `.../api/v1` et `ANTHROPIC_API_KEY` ; la doc OpenRouter
  demande `https://openrouter.ai/api`, la clé dans `ANTHROPIC_AUTH_TOKEN` et `ANTHROPIC_API_KEY=""`
  (https://openrouter.ai/docs/guides/guides/claude-code-integration).
- `envKeys` et le leak check de `config.ts` n'existent que parce qu'on forwarde un env brut dont on ignore le sens.

## Cible

Une valeur `ModelAccess` neutre, parsée une fois au démarrage, que chaque harnais traduit dans son propre
format avec un `switch` exhaustif. Le runner ne sait plus rien de l'accès au modèle.

```ts
// src/model-access.ts
export type ModelAccess =
  | { gateway: "anthropic"; credential: { apiKey: string } | { oauthToken: string } }
  | { gateway: "openrouter"; apiKey: string }
  | { gateway: "litellm"; baseUrl: string; virtualKey?: string; bearerHelper?: string };

/** Ce qu'un run voit : l'accès avec le bearer frais déjà récupéré sur l'hôte. */
export type ResolvedAccess =
  | Exclude<ModelAccess, { gateway: "litellm" }>
  | { gateway: "litellm"; baseUrl: string; virtualKey?: string; bearer?: string };

export function modelAccessFromEnv(env: NodeJS.ProcessEnv): ModelAccess;
export function resolveAccess(access: ModelAccess): Promise<ResolvedAccess>;
```

Configuration opérateur :

```bash
MODEL_GATEWAY=litellm            # anthropic | openrouter | litellm, obligatoire
# anthropic : ANTHROPIC_API_KEY ou CLAUDE_CODE_OAUTH_TOKEN (exactement un)
# openrouter : OPENROUTER_API_KEY
# litellm : LITELLM_BASE_URL, LITELLM_API_KEY (clé virtuelle brute, sans « Bearer »), LITELLM_BEARER_HELPER
#           au moins l'un des deux derniers
```

Règle d'authentification LiteLLM, commune aux deux harnais (portée par `model-access.ts`) :

- avec un bearer IAP : `Authorization: Bearer <bearer IAP>` et `x-litellm-api-key: Bearer <clé virtuelle>` ;
- sans IAP : `Authorization: Bearer <clé virtuelle>`, rien d'autre (en-tête par défaut de LiteLLM,
  https://docs.litellm.ai/docs/proxy/virtual_keys).

Claude Code envoie `ANTHROPIC_AUTH_TOKEN` en `Authorization: Bearer` et `ANTHROPIC_API_KEY` en `x-api-key`
(https://code.claude.com/docs/en/llm-gateway-connect.md) ; sans l'un des deux, il n'a pas de credential.

Matrice des traductions :

| | anthropic | openrouter | litellm |
|---|---|---|---|
| **claude** (`claude/access.ts`) | `ANTHROPIC_API_KEY` ou `CLAUDE_CODE_OAUTH_TOKEN` | `ANTHROPIC_BASE_URL=https://openrouter.ai/api`, `ANTHROPIC_AUTH_TOKEN=<clé>`, `ANTHROPIC_API_KEY=""` | `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN=<bearer ou clé>`, `ANTHROPIC_CUSTOM_HEADERS` si IAP |
| **pi** (`pi/access.ts`) | `ANTHROPIC_API_KEY`, modèle `anthropic/<model>` ; jeton OAuth refusé au démarrage | `OPENROUTER_API_KEY`, modèle `openrouter/<model>` | `models.json`/`settings.json` (`apiKey` = bearer ou clé, en-tête si IAP), aucun env |

Interface du harnais après refactor :

```ts
export type HarnessModule = {
  name: HarnessName;
  /** Parse ses propres réglages et refuse une passerelle qu'il ne sait pas atteindre. */
  fromEnv(env: NodeJS.ProcessEnv, access: ModelAccess): Harness;
};
export type HarnessJob = { rule: Rule; skills: { pool: string; names: string[] } };   // plus de bearer
```

Ce qui disparaît : `AppConfig.agentEnv`, `AppConfig.authTokenHelper`, `HarnessModule.envKeys`, le leak check
(`agentEnvFor`), les options `agentEnv`/`authTokenHelper` du runner, `bearerToken` dans `runner.ts` (déplacé),
`litellmConfigFromEnv`, `parseCustomHeaders`, `parseJsonHeaders`, `LITELLM_HEADERS`, et l'avertissement
« No model credentials » de `main.ts`, remplacé par une erreur de parsing.

Ce qui reste : les réglages propres à claude qui ne sont pas de l'accès (`ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`)
sont lus par `claude.fromEnv` et forwardés par le seul harnais claude.

## Règles de conduite

- Chaque commit laisse `npm test` et `npm run typecheck` verts.
- Les commits 1 à 3 n'ont aucun effet observable. Le commit 4 change la configuration opérateur (rupture assumée).
- Tests par l'interface publique : `modelAccessFromEnv`, `resolveAccess`, les traductions, `prepare`.

## Commits

### 1. `src/model-access.ts` : la passerelle devient une valeur

- Type `ModelAccess`/`ResolvedAccess`, `modelAccessFromEnv` (zod, union discriminée sur `MODEL_GATEWAY`,
  premier message d'erreur remonté comme le fait `config.ts`), `resolveAccess` qui exécute `LITELLM_BEARER_HELPER`
  sur l'hôte (le `bearerToken` actuel déplacé ici, avec son test).
- Garde de migration : `MODEL_GATEWAY` absent fait échouer avec un renvoi vers `.env.example`, et les variables
  propres à ce projet devenues obsolètes (`ANTHROPIC_AUTH_TOKEN_HELPER`) font échouer en nommant
  leur remplaçante. `LITELLM_HEADERS` n'est pas bloquée : pi-provider-litellm lit ce même nom, que le shell de
  l'hôte exporte pour son propre pi (constaté au premier `start:pi`). Les `ANTHROPIC_*` génériques ne sont pas bloquées : le shell de l'hôte peut légitimement les
  porter pour son propre Claude Code, et rien ne les forwarde plus.

Tests (`test/model-access.test.ts`) :
- [ ] chaque passerelle se parse avec ses variables ; `MODEL_GATEWAY` absent ou inconnu est refusé et nommé
- [ ] une variable manquante est nommée (`OPENROUTER_API_KEY` pour openrouter, `LITELLM_BASE_URL` pour litellm)
- [ ] anthropic exige exactement un de `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN`
- [ ] une variable obsolète présente fait échouer avec le nom de sa remplaçante
- [ ] litellm exige `LITELLM_API_KEY` ou `LITELLM_BEARER_HELPER`
- [ ] la règle d'authentification LiteLLM (avec et sans bearer)
- [ ] `resolveAccess` renvoie le stdout trimé du helper, rien s'il est vide, et laisse les autres passerelles intactes

Non branché.

### 2. Traduction claude : `src/harnesses/claude/access.ts`

`claudeAccessEnv(access: ResolvedAccess): Record<string, string>`, `switch` exhaustif (un `never` en défaut,
pour qu'une passerelle ajoutée casse la compilation).

Tests (`test/harnesses/claude.test.ts`, nouveau `describe`) :
- [ ] anthropic par clé et par jeton OAuth
- [ ] openrouter selon la doc OpenRouter (base URL sans `/v1`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` vide)
- [ ] litellm avec IAP : bearer en `ANTHROPIC_AUTH_TOKEN`, clé en `ANTHROPIC_CUSTOM_HEADERS`
- [ ] litellm sans IAP : clé en `ANTHROPIC_AUTH_TOKEN`, pas d'`ANTHROPIC_CUSTOM_HEADERS`

Non branché.

### 3. Traduction pi : `src/harnesses/pi/access.ts`

`piAccess(access: ResolvedAccess, model: string): { env: Record<string, string>; files: Record<string, string>; model: string }`,
`switch` exhaustif. litellm réutilise `litellmSeedFiles` (signature ramenée à `{ baseUrl, virtualKey, bearer }`).
`piSupports(access: ModelAccess)` refuse le jeton OAuth Claude avec un message clair.

Tests (`test/harnesses/pi.test.ts`) :
- [ ] anthropic : env `ANTHROPIC_API_KEY`, modèle `anthropic/<model>`, aucun fichier
- [ ] openrouter : env `OPENROUTER_API_KEY`, modèle `openrouter/<model>`, aucun fichier
- [ ] litellm : aucun env, `models.json` avec bearer et en-tête `x-litellm-api-key`, `settings.json` épinglé
- [ ] un modèle déjà qualifié (`openrouter/x`) n'est pas re-préfixé
- [ ] le jeton OAuth est refusé

Non branché.

### 4. Pivot : config, harnais et runner passent par `ModelAccess`

- `config.ts` : parse `access = modelAccessFromEnv(env)` et construit les harnais via
  `HARNESS_MODULES[name].fromEnv(env, access)`. Suppression de `agentEnv`, `authTokenHelper` et `agentEnvFor`.
- `harness.ts` : `HarnessModule` perd `envKeys` et prend `fromEnv(env, access)` ; `HarnessJob` perd `bearer`.
- claude : `fromEnv` lit les `ANTHROPIC_DEFAULT_*_MODEL` ; `prepare` appelle `resolveAccess` puis fusionne
  `claudeAccessEnv` dans `agent(env)` (l'accès a priorité sur l'env de la sandbox).
- pi : `fromEnv` refuse via `piSupports` ; `prepare` appelle `resolveAccess`, écrit `files` dans le config home,
  passe `model` qualifié et `env` au provider. `PiSettings.litellm` disparaît.
- `runner.ts` : options `agentEnv` et `authTokenHelper` supprimées, `agent(sandbox.agentEnv ?? {})`.
- `main.ts` : plus d'avertissement sur des credentials absentes.
- Tests : les cas `agentEnv`/leak de `test/config.test.ts` sont remplacés par « la config porte l'accès parsé » et
  « pi + jeton OAuth échoue au démarrage » ; les tests `prepare` de claude et pi vérifient l'env/les fichiers issus
  de l'accès ; le runner perd ses fixtures `agentEnv`/`authTokenHelper`.

Rupture : la `.env` doit passer à `MODEL_GATEWAY` + variables de la passerelle (voir commit 6). La garde du commit 1
nomme ce qu'il faut changer.

### 5. Nettoyage de `pi/litellm.ts`

Suppression de `litellmConfigFromEnv`, `parseCustomHeaders`, `parseJsonHeaders` et de leurs tests. Il ne reste que
`litellmSeedFiles`, qui peut rejoindre `pi/access.ts` si le fichier n'a plus de raison d'exister seul.

### 6. Docs

- `docs/adr/0004-model-access-is-explicit.md` : la passerelle est une valeur nommée et neutre ; chaque harnais la
  traduit (matrice exhaustive vérifiée par le compilateur) ; plus d'env brut forwardé, donc plus de leak check.
  Alternative rejetée : la traduction côté passerelle (les formats `ANTHROPIC_*` et `models.json` sont des
  connaissances de harnais, une passerelle n'est qu'une URL et des credentials).
- `.env.example` : bloc « Model access » réécrit par passerelle, OpenRouter corrigé selon la doc.
- `README.md` (section « Harness et accès au modèle ») et `docs/specs/harness-seam.md` (sections « Env isolation and
  the leak check » et « Extensions and config seeds » marquées remplacées par l'ADR 0004).
- Note de migration pour la `.env` actuelle (LiteLLM derrière IAP) :
  `ANTHROPIC_BASE_URL` → `LITELLM_BASE_URL`, `ANTHROPIC_CUSTOM_HEADERS=x-litellm-api-key: Bearer <k>` → `LITELLM_API_KEY=<k>`,
  `ANTHROPIC_AUTH_TOKEN_HELPER` → `LITELLM_BEARER_HELPER`, plus `MODEL_GATEWAY=litellm`.

### 7. Vérification manuelle (opérateur)

Une carte en sandbox locale pour chaque combinaison utilisée : claude × litellm et pi × litellm au minimum.
Les autres cases de la matrice ne sont couvertes que par les tests unitaires.

## Décisions

1. `LITELLM_HEADERS` est supprimé pour le moment.
2. Rupture de la `.env` acceptée.
3. claude × litellm sans IAP : la clé virtuelle part en `ANTHROPIC_AUTH_TOKEN` (règle ci-dessus).

## Reste à vérifier

- pi × anthropic/openrouter : qualifier le modèle (`openrouter/<model>`) suit la doc CLI de pi
  (https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/coding-agent/docs/cli.md) mais n'a pas été
  essayé en run réel.

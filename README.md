# baton

Un dispatcher qui lance des agents de code quand une carte de kanban change d'état. Les agents tournent dans une sandbox [Sandcastle](https://github.com/mattpocock/sandcastle) : Seatbelt sur le Mac, E2B dans le cloud.

```
Kanban (Linear ou GitHub Projects v2 aujourd'hui, n'importe lequel demain)
   │  lecture toutes les 30 s (pull)
   ▼
Dispatcher ── règles : état déclencheur → rôle d'agent
   │          concurrence, annulation si la carte bouge, stale claim → Blocked
   ▼
Sandcastle run()  →  sandbox locale (Seatbelt) ou cloud (E2B, label `agent:cloud`)
   │  l'agent rend {status, summary} ; il n'a aucun accès au kanban
   ▼
[dépôt sur GitHub] l'hôte pousse la branche et ouvre la PR (Part of #N, Part of MEN-123)
   ▼
Le dispatcher commente la carte et la déplace
```

## Principes

- **Le kanban est interchangeable.** Le cœur ne connaît que l'interface `Board` (`packages/dispatcher/src/board.ts`) : `states`, `listCards`, `moveCard`, `comment`. Linear est un adaptateur (`packages/dispatcher/src/boards/linear.ts`), GitHub Projects v2 un autre (`packages/dispatcher/src/boards/github.ts`) ; `packages/dispatcher/src/boards/memory.ts` sert aux tests et d'amorce pour un kanban interne. `BOARD=linear|github` choisit l'adaptateur au démarrage dans `BOARD_MODULES` (`packages/dispatcher/src/boards/index.ts`) : chaque module lit ses propres variables, ses états et son label par défaut, dit où atterrissent ses cartes et comment une PR les cite. Ajouter un kanban, c'est un adaptateur, un module et une entrée dans ce registre.
- **Pull plutôt que push.** Le dispatcher lit l'état courant des cartes à chaque tick (level-triggered). Un redémarrage ou un poll manqué se rattrape au tick suivant, sans base de données ni URL publique. Un webhook pourra s'ajouter plus tard comme simple signal de réveil.
- **Les agents ne touchent pas au kanban.** Ils reçoivent le titre et la description de la carte et rendent un résultat structuré. Pas de token de kanban ni de token GitHub dans la sandbox : le push de la branche et l'ouverture de la PR sont faits par l'hôte (`packages/dispatcher/src/publisher.ts`), après le rapport `done`. La publication suit l'hébergeur du remote `origin` de `REPO_PATH`, pas le board (ADR 0008) : sur github.com, avec `GITHUB_TOKEN`, une carte Linear ouvre aussi sa PR. Sans token ou sur un autre hébergeur, rien n'est publié et le log de démarrage le dit.
- **Jamais de re-run automatique.** Une carte laissée dans un état claim sans agent vivant (redémarrage, échec de mise à jour) est commentée et déplacée en `Blocked` (stale claim). Le seul chemin de re-dispatch est volontaire : remettre la carte dans son état déclencheur.

## Cycle d'une carte (règle `builder` par défaut)

| État | Qui | Effet |
|---|---|---|
| `Ready` + label + non-propriété | humain | le dispatcher la passe en `In progress`, ouvre un run, commente « Run started » et lance le builder |
| `In progress` | agent | sortir la carte de cet état annule l'agent |
| `In review` | dispatcher | l'agent a rendu `done` ; commentaire avec PR, branche, commits et résumé |
| `Blocked` | dispatcher | l'agent a rendu `blocked`, a planté, ou la publication a échoué ; commentaire avec la raison |

Chaque exécution d'un agent sur une carte est un **run**, identifié par `<owner>/<repo>/<clé-carte>/<n>` (`n` compte les runs déjà enregistrés de la carte, donc un re-dispatch ou une règle chaînée en ouvre un nouveau). Au claim, le commentaire « Run started » donne l'id du run, le driver (`model@harness`) et la sandbox ; sur Linear il remplace l'ancien commentaire de claim. Chaque run se termine par un résultat : `done`, `blocked`, `failed` (l'agent a planté ou la publication a échoué), `stopped` (la carte a bougé, ou arrêt propre du dispatcher) ou `interrupted` (le dispatcher est mort sous le run : crash, processus tué, redémarrage de la machine ; enregistré à son démarrage suivant).

La condition « non-propriété » s'applique à GitHub : la carte n'a ni assignee ni valeur `Driver`. Une carte dans un état déclencheur que le dispatcher ne prend pas est une **carte ignorée**, avec la condition qui lui manque : `no label gate`, `unwatched repository` (issue d'un autre dépôt sur le projet GitHub), `Driver present`, `assignee present` (dans cet ordre quand plusieurs manquent), `open blocker` (une carte la bloque, et elle n'est pas encore dans l'état `Done` du board), `nested spec` (une sous-carte qui a elle-même des sous-cartes), `spec without autopilot` (une spec en `Ready` sans le label qui la chaîne), `publishing disabled` (une spec ou une sous-carte sur un dépôt qui ne publie pas), ou `sandbox target not supported by the rule's harness` : le harnais de la règle ne tourne pas sur la sandbox de la carte (une règle `pi` sur une carte `agent:cloud`), vérifié avant le claim, donc la carte reste dans son état déclencheur. Une carte dont un bloqueur est ouvert est claimée au tick suivant la passe de son dernier bloqueur à `Done`. Une spec en `Ready` portant le label `autopilot` (configurable, `AUTOPILOT_LABEL`) est claimée dans son état de claim sans marqueur de propriété et sans builder : elle n'est jamais construite comme une unité, et elle n'est jamais un stale claim. Quand la carte d'un agent en cours quitte son état de claim, l'agent est arrêté et le commentaire nomme l'état où elle est allée et, si le board l'y ignore, la raison (`card was moved to "Ready" (ignored: Driver present)`, `card was moved to "Done"`) ; une carte restée dans son état de claim mais privée du label gate le dit (`card in "In Progress" no longer carries the label gate "agent"`). Pour cela, le dispatcher passe à `listCards` les cartes de ses agents en cours (`running`) et le board rend celles qui ne qualifient plus, où qu'elles soient (`departed`) ; une carte que le board ne trouve plus donne `card left the states the dispatcher watches`. Les règles sont dans `packages/dispatcher/src/config.ts` (noms d'états calibrés sur les options réelles du board) ; on peut les chaîner : le `success` d'une règle peut être le `trigger` d'une autre (builder, puis reviewer). `validateConfig` refuse au démarrage les configurations ambiguës ou qui boucleraient, ou un board sans état `Done`.

## Board GitHub (Projects v2)

- **Carte** = une issue du repo ; les draft items et les pull requests ne sont jamais dispatchés. L'état est la valeur du champ **Status** du projet — pas l'état open/closed de l'issue.
- **Noms d'états** : les options réelles du champ Status, casse sensible (`Backlog`, `Ready`, `In progress`, `In review`, `Blocked`, `Done`). `states()` les lit au démarrage et valide les règles.
- **Garde-fou** : label `ready-for-agent` (défaut GitHub) + carte en `Ready` sans assignee ni `Driver` + pas de bloqueur ouvert (une carte qui la bloque, via les dépendances d'issues GitHub, doit être en `Done`). L'état `Done` fait partie des défauts du board et sa présence est validée au démarrage.
- **Claim** : `In progress`, assignee = propriétaire du token, `Driver` = `model@harness` (champ texte du projet, nom configurable).
- **Succès** : l'hôte pousse `agent/<numéro>` vers `origin` et ouvre la PR (« Part of #N », jamais `Closes`) puis passe la carte en `In review`. Échec de publication : 3 tentatives avec backoff, puis `Blocked`.
- **Un prompt par rôle** : le builder suit `/implement` sur toute carte qu'il prend, quels que soient ses labels : les anciens labels `spec` et `task` ne changent plus rien.
- **Un processus par repo** : pour un board possédé par un compte utilisateur, un **PAT classic** avec les scopes `project` (Projects v2 lecture/écriture) et `repo` (issues, pull requests, push) — les fine-grained PATs ne peuvent pas accéder aux projets user-owned (gap documenté GitHub) ; pour un board d'organisation, fine-grained avec *Projects* (read/write) + *Issues/Pull requests* (read/write).

## Harness et accès au modèle

Le harnais d'agent est configurable via `AGENT_HARNESS` (défaut `claude`), par règle via le champ `Rule.harness`. En plus de Claude Code, le seam fournit `pi` (mêmes skills `SKILL.md`, reasoning via `AGENT_THINKING`).

L'accès au modèle est indépendant du harnais : `MODEL_GATEWAY` nomme la passerelle (`anthropic`, `openrouter` ou `litellm`) et ses propres variables la décrivent (voir `.env.example`). Chaque harnais la traduit dans son format (`packages/dispatcher/src/harnesses/<nom>/access.ts`) ; aucune autre variable de l'hôte n'entre dans la sandbox, et une combinaison qu'un harnais ne sait pas servir (pi avec un jeton d'abonnement Claude) fait échouer le démarrage (voir `docs/adr/0004-model-access-is-explicit.md`). Chaque harnais est un adapter sous `packages/dispatcher/src/harnesses/<nom>/` qui prépare lui-même son run (config home, skills, capture de session, réglages propres) ; le runner n'en connaît que l'interface (voir `docs/adr/0003-harness-prepares-its-own-run.md`). Les réglages d'un harnais ne sont lus que si une règle tourne dessus : `AGENT_THINKING` invalide ne bloque donc pas un déploiement `claude`.

Pour un LiteLLM derrière un IAP, `LITELLM_BEARER_HELPER` est exécuté sur l'hôte (qui a gcloud et les droits) avant chaque run ; son bearer occupe `Authorization` et la clé virtuelle part en `x-litellm-api-key`. Sans IAP, la clé virtuelle est le bearer. Côté Claude Code, un `managed-settings.json` système peut imposer un `apiKeyHelper` via un chemin relatif à `$HOME` : dans la sandbox ce script n'existe pas, mais le credential fourni par la passerelle suffit pour que Claude Code ne l'invoque plus.

**Migration d'une `.env` antérieure (LiteLLM + IAP)** : `MODEL_GATEWAY=litellm`, `ANTHROPIC_BASE_URL` → `LITELLM_BASE_URL`, `ANTHROPIC_CUSTOM_HEADERS=x-litellm-api-key: Bearer <clé>` → `LITELLM_API_KEY=<clé>` (sans « Bearer »), `ANTHROPIC_AUTH_TOKEN_HELPER` → `LITELLM_BEARER_HELPER`. Les anciennes variables propres à ce projet font échouer le démarrage en nommant leur remplaçante.

## Lancer

```bash
npm install
cp .env.example .env   # BOARD, LINEAR_* ou GITHUB_*, REPO_PATH
npm start              # harnais par défaut (claude)
npm run start:pi       # passe AGENT_HARNESS=pi via un .env.pi optionnel superposé à .env
```

`REPO_PATH` est un checkout local du dépôt dont les issues sont sur le board : chaque run y reçoit son worktree, dans `.sandcastle/`, sur la branche et depuis la base que le dispatcher lui donne : pour une carte, sa branche `agent/<clé-carte>`. Avec un board Linear, dont les issues ne nomment pas de dépôt, chaque carte porte le dépôt (`owner/repo`) lu dans le remote `origin` de `REPO_PATH` (URL SSH ou HTTPS) : le dispatcher refuse de démarrer si ce remote manque ou ne se lit pas ainsi. Une nouvelle branche part de `origin/<BASE_BRANCH>` (`main` par défaut), fetché au démarrage puis avant chaque poll qui lance un agent : une PR mergée est donc visible du prochain agent sans toucher au checkout de `REPO_PATH` (ADR 0005). Si le fetch échoue, aucun agent ne démarre et les cartes restent dans leur état déclencheur jusqu'au poll suivant. Une branche `agent/<clé-carte>` qui existe déjà garde son historique : pour relancer une carte sur le code à jour, supprimez-la d'abord. Le label d'activation doit exister sur le board, sinon le dispatcher ne voit aucune carte — le comportement sûr. Pour un dépôt en bare repo + worktrees, ajoutez `.sandcastle/` à `.bare/info/exclude`.

### Dispatcher records

Le dispatcher enregistre chaque run sur disque, sous `RECORDS_DIR` (défaut : `$XDG_DATA_HOME/baton`, sinon `~/.local/share/baton`) : hors de tout dépôt, pour qu'un `git clean` ou un nouveau clone n'efface pas l'historique. Chaque run a son répertoire `runs/<owner>/<repo>/<clé-carte>/<n>/` avec ses métadonnées, sa timeline (côté dispatcher : claim, commentaires, annulation, publication, résultat, déplacements ; côté agent : son texte, ses appels d'outils et ses lignes brutes, transmis en direct par Sandcastle ; Sandcastle ne type que `Bash`, `WebSearch`, `WebFetch` et `Agent`, alors chaque harnais lit aussi ses propres lignes brutes pour y trouver les lectures, éditions, écritures et recherches de fichiers, enregistrées comme appels d'outils juste après leur ligne brute) le log Sandcastle du run (`sandcastle.log`) et son transcript (`transcript/`, le fichier de session du harnais) : chaque harnais y dirige son stockage de session côté hôte (`hostProjectsDir` pour Claude Code, `hostSessionsDir` pour pi), si bien que rien de nouveau n'arrive dans `~/.claude/projects` ni `~/.pi/agent/sessions`. Avant d'écrire une ligne de timeline, le writer remplace par `[redacted]` les valeurs exactes que l'hôte injecte dans la sandbox : le credential du gateway et chaque credential que le harnais du run injecte (dans l'env ou dans ses fichiers de config, bearer IAP du run compris), que le harnais déclare (`prepared.secrets`) ; le reste de l'env de la sandbox (chemins, alias de modèles, URL de base) n'est pas secret et reste lisible. Le log Sandcastle et le transcript, écrits par Sandcastle pendant le run, sont expurgés de la même façon à la fermeture du run, avant que son résultat soit écrit ; un fichier qui ne peut pas être expurgé est supprimé plutôt que laissé en clair. Le transcript n'est servi qu'une fois le run fermé. Un run que le démarrage ferme comme `interrupted` n'est expurgé que des secrets connus au démarrage : ceux que le run avait ajoutés (bearer IAP) sont perdus avec le processus qui l'exécutait. Son `run.json` le dit (`redactedWithRunSecrets: false`, `true` pour un run fermé par son dispatcher) et le dashboard refuse alors de servir son transcript (409, avec la raison, affichée dans l'onglet). Le dashboard lit ces fichiers (ADR 0006) ; seul le package `packages/dispatcher-records/` (schémas, writer, reader) connaît leur format. Un échec d'écriture des records est journalisé et ne perd jamais le run.

À chaque poll, y compris un poll en échec, le dispatcher réécrit aussi le **dispatcher status** du board dans `status/<id du board>.json` : dépôts, machine et pid, heure du dernier tick, intervalle de poll, slots occupés sur le maximum, état du fetch de la base, dernier échec de poll (message et nombre d'échecs consécutifs, effacé au premier poll réussi), et le verdict de chaque carte : `running` (avec son run), `waiting` (`no free slot`, `base fetch failing`) ou `ignored` (avec la condition qui lui manque). L'id du board est `github:<owner>/projects/<numéro>` ou `linear:<clé d'équipe>`. Au démarrage, avant tout appel au board ou au remote, un dispatcher refuse un board dont le status a moins de deux intervalles de poll et a été écrit par un autre processus vivant de la même machine (ADR 0007) : arrêtez l'autre dispatcher, ou attendez que son status vieillisse. Une fois le board pris, et avant son premier tick, il ferme comme `interrupted` chaque run de ce board encore ouvert dans les records, quel que soit l'état actuel de sa carte, avec un événement de timeline qui le dit : aucun agent ne survit à son dispatcher, et lui seul pouvait publier son travail. Les runs des autres boards sont laissés à leur dispatcher.

`DASHBOARD_URL` (optionnel, par ex. `http://localhost:4300`) active les liens : « Run started » et chaque commentaire suivant sur le run (résultat, arrêt, échec, échec de publication) se terminent par un lien vers `<DASHBOARD_URL>/runs/<id du run>`. Le commentaire d'un stale claim, qui ne ferme aucun run (le démarrage l'a déjà fermé comme `interrupted`), pointe vers le dernier run de la carte. Sans elle, aucun lien n'est posté, pour qu'une carte ne porte jamais de lien mort.

### Dashboard

Le dashboard (`packages/dashboard/`) est un processus séparé, en lecture seule, qui sert une SPA et une API JSON à partir des seuls dispatcher records (ADR 0006) : il continue de montrer les runs enregistrés quand le dispatcher est arrêté. Il écoute uniquement sur `127.0.0.1`, sur `DASHBOARD_PORT` (défaut 4300), et refuse toute requête dont le header `Host` n'est pas `127.0.0.1:<port>` ou `localhost:<port>` (protection contre le DNS rebinding). Il lit le même `RECORDS_DIR` que le dispatcher, depuis le `.env` de la racine.

```bash
npm run dashboard   # build la SPA puis démarre le serveur : http://127.0.0.1:4300
npm run dev         # dispatcher + serveur du dashboard + serveur Vite (http://127.0.0.1:4301, qui proxifie /api vers le serveur)
```

La page d'un run, `/runs/<id du run>`, est celle que vise le lien posté sur la carte : en-tête (carte, dépôt, rôle, harnais, modèle, sandbox, début, fin, durée, résultat, branche, commits, PR, résumé) puis deux onglets, la timeline et le transcript. Tant que le run est ouvert, la page le suit en direct (Server-Sent Events, `GET /api/runs/<id du run>/events`, environ une demi-seconde de retard sur le fichier) : les nouveaux événements s'ajoutent, et l'en-tête prend le résultat quand le run se ferme ; une connexion perdue reprend là où elle s'était arrêtée. La timeline se filtre par source (agent, dispatcher) ; les lignes brutes de l'agent ne s'affichent que sur demande. L'onglet transcript montre le fichier de session du harnais ligne à ligne une fois le run terminé (`GET /api/runs/<id du run>/transcript`), avec les résultats d'outils et le raisonnement qui ne sont pas sur la timeline ; avant, il indique que le run est en cours, et pour un run sans transcript (agent arrêté avant la capture de sa session), qu'il n'y en a pas. Un run encore ouvert dont le board n'avait plus de status frais au chargement de la page y est affiché comme « presumed interrupted » : personne ne l'exécute plus ; au redémarrage du dispatcher, il devient `interrupted`. La page d'accueil ouvre sur un panneau par board, mis à jour en direct (`GET /api/boards/events`) : vivacité du dispatcher (« stopped or stuck » après deux intervalles de poll sans tick), machine et pid, slots, dernier échec de poll et fetch de la base en échec, puis les colonnes Running (chaque carte mène à son run), Waiting (avec la raison) et Ignored (un groupe replié par raison, avec son nombre de cartes, qui se déplie sur les cartes et leur page). Elle se termine par le tableau des runs récents (run, carte, agent, résultat, début, durée, PR), et la page d'une carte, `/cards/<owner>/<repo>/<clé-carte>`, liste tous ses runs, du plus récent au plus ancien, avec un lien vers le board. Chaque run et chaque carte mène à sa page. Un run dont les fichiers sont illisibles est journalisé et omis des listes ; sa propre page répond par une erreur. Pour que les liens des cartes ouvrent le dashboard, `DASHBOARD_URL` doit viser le même port (`http://localhost:4300`) ; en `npm run dev`, la SPA du port 4300 n'est servie qu'après un `npm run build`, sinon ouvrez le port 4301. Dans `npm run dev`, un dispatcher qui s'arrête (configuration manquante par exemple) laisse tourner les deux autres processus.

## Skills des agents

Les skills montés dans la sandbox sont **vendus dans ce repo**, pas copiés depuis le poste : une copie canonique par skill sous `packages/dispatcher/skills/pool/<name>/`, et un manifest par rôle d'agent (`packages/dispatcher/skills/<role>.json`) qui liste exactement les skills que la sandbox expose. Le rôle `builder` est actif, avec un seul prompt (`packages/dispatcher/prompts/builder.md`) qui délègue à `/implement` ; `griller` et `reviewer` sont prêts (manifests et pool) mais sans règle de dispatch encore.

Le harnais `pi` embarque en plus ses **extensions vendues** (`packages/dispatcher/extensions/pool/`) — le provider LiteLLM et les sous-agents — posées dans `<configDir>/extensions/` (les dépendances runtime des sous-agents sont installées par `npm install`, via le `postinstall` du workspace), et, avec `MODEL_GATEWAY=litellm`, ses **seeds de config** (`models.json`/`settings.json`) rédigés sur l'hôte depuis `LITELLM_*` + le bearer IAP frais par run : pi lit son config dir, pas l'env, pour ce provider. Tout ce code vit dans `packages/dispatcher/src/harnesses/pi/` (détails dans `docs/specs/harness-seam.md`).

Les skills proviennent de l'écosystème [ask-matt](https://github.com/mattpocock) de Matt Pocock, adaptés ici pour être **neutres tracker** (le claim, le push et l'ouverture de la PR restent à l'hôte — ADR 0001 —, l'agent commite sur la branche que l'hôte lui a donnée et rend seulement `{status, summary}`) et **invocables par le modèle** (drapeau `disable-model-invocation` retiré : dans la sandbox, c'est le prompt délégué qui ordonne l'invocation). Attribution : ce contenu est dérivé des skills ask-matt.

## Développement

Le dépôt est un workspace npm : le dispatcher (code, tests, prompts, skills et extensions) vit dans `packages/dispatcher/`, le contrat des dispatcher records (schémas zod, writer, reader) dans `packages/dispatcher-records/`, le dashboard (serveur Node sans framework, SPA React 19 + Tailwind v4 + shadcn/ui buildée par Vite) dans `packages/dashboard/`. Les commandes se lancent depuis la racine, où restent `.env` et `.env.pi` ; `npm test`, `npm run typecheck` et `npm run build` délèguent à chaque package.

```bash
npm test          # vitest
npm run typecheck
npm run build     # la SPA du dashboard, dans packages/dashboard/dist/
```

Les composants shadcn/ui s'ajoutent avec sa CLI, depuis le package : `cd packages/dashboard && npx shadcn add <composant>`.

## Limites connues

- **La matrice passerelle × harnais n'est couverte que par des tests unitaires.** Aucune combinaison n'a été vérifiée en run réel depuis l'introduction de `MODEL_GATEWAY` ; pour pi, le modèle est qualifié en `anthropic/<model>` ou `openrouter/<model>` d'après sa doc CLI.
- **Mode cloud non testé.** La passerelle LiteLLM interne n'est probablement pas joignable depuis E2B, le code du dépôt part chez un tiers, et la publication (push/PR) ne peut pas partir de l'hôte puisque le code vit dans la sandbox E2B : à réserver à des dépôts autorisés et en sandbox local. En cloud, seul `claude` est supporté (une carte `agent:cloud` d'une règle `pi` reste dans son état déclencheur, ignorée, sans être claimée).
- **Harnais `codex` (et autres) non câblés.** Les skills `SKILL.md` sont portables vers pi, mais codex exige un prompt dédié (ses skills sont invoqués par nom, pas en `/slash`) et une normalisation de front-matter : c'est une limitation documentée, pas une panne silencieuse.
- **Un seul dispatcher par board.** Deux instances sur le même tableau se disputeraient les cartes.
- **Identité unique.** Avec une clé Linear personnelle ou un token GitHub personnel, tout apparaît au nom de son propriétaire ; les commentaires sont préfixés par `[agent:<rôle>]` et l'assignee GitHub est le propriétaire du token.

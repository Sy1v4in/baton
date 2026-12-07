# kanban-agents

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
[GitHub] l'hôte pousse la branche et ouvre la PR (Part of #N)
   ▼
Le dispatcher commente la carte et la déplace
```

## Principes

- **Le kanban est interchangeable.** Le cœur ne connaît que l'interface `Board` (`src/board.ts`) : `states`, `listCards`, `moveCard`, `comment`. Linear est un adaptateur (`src/boards/linear.ts`), GitHub Projects v2 un autre (`src/boards/github.ts`) ; `src/boards/memory.ts` sert aux tests et d'amorce pour un kanban interne. `BOARD=linear|github` choisit l'adaptateur au démarrage.
- **Pull plutôt que push.** Le dispatcher lit l'état courant des cartes à chaque tick (level-triggered). Un redémarrage ou un poll manqué se rattrape au tick suivant, sans base de données ni URL publique. Un webhook pourra s'ajouter plus tard comme simple signal de réveil.
- **Les agents ne touchent pas au kanban.** Ils reçoivent le titre et la description de la carte et rendent un résultat structuré. Pas de token de kanban ni de token GitHub dans la sandbox : le push de la branche et l'ouverture de la PR sont faits par l'hôte (`src/publisher.ts`), après le rapport `done`.
- **Jamais de re-run automatique.** Une carte laissée dans un état claim sans agent vivant (redémarrage, échec de mise à jour) est commentée et déplacée en `Blocked` (stale claim). Le seul chemin de re-dispatch est volontaire : remettre la carte dans son état déclencheur.

## Cycle d'une carte (règle `builder` par défaut)

| État | Qui | Effet |
|---|---|---|
| `Ready` + label + non-propriété | humain | le dispatcher la passe en `In progress` et lance le builder |
| `In progress` | agent | sortir la carte de cet état annule l'agent |
| `In review` | dispatcher | l'agent a rendu `done` ; commentaire avec PR, branche, commits et résumé |
| `Blocked` | dispatcher | l'agent a rendu `blocked`, a planté, ou la publication a échoué ; commentaire avec la raison |

La condition « non-propriété » s'applique à GitHub : la carte n'a ni assignee ni valeur `Driver`. Les règles sont dans `src/config.ts` (noms d'états calibrés sur les options réelles du board) ; on peut les chaîner : le `success` d'une règle peut être le `trigger` d'une autre (builder, puis reviewer). `validateConfig` refuse au démarrage les configurations ambiguës ou qui boucleraient.

## Board GitHub (Projects v2)

- **Carte** = une issue du repo ; les draft items et les pull requests ne sont jamais dispatchés. L'état est la valeur du champ **Status** du projet — pas l'état open/closed de l'issue.
- **Noms d'états** : les options réelles du champ Status, casse sensible (`Backlog`, `Ready`, `In progress`, `In review`, `Blocked`, `Done`). `states()` les lit au démarrage et valide les règles.
- **Garde-fou** : label `ready-for-agent` (défaut GitHub) + carte en `Ready` sans assignee ni `Driver`.
- **Claim** : `In progress`, assignee = propriétaire du token, `Driver` = nom du modèle (champ texte du projet, nom configurable).
- **Succès** : l'hôte pousse `agent/<numéro>` vers `origin` et ouvre la PR (« Part of #N », jamais `Closes`) puis passe la carte en `In review`. Échec de publication : 3 tentatives avec backoff, puis `Blocked`.
- **Workflow par label** : une carte `spec` suit `/implement-spec` (spec découpée en tickets, implémentée sur une branche d'intégration, que l'agent rend pour publication), une carte `task` suit `/implement` — sélectionnés par `promptByLabel` dans la règle.
- **Un processus par repo** : pour un board possédé par un compte utilisateur, un **PAT classic** avec les scopes `project` (Projects v2 lecture/écriture) et `repo` (issues, pull requests, push) — les fine-grained PATs ne peuvent pas accéder aux projets user-owned (gap documenté GitHub) ; pour un board d'organisation, fine-grained avec *Projects* (read/write) + *Issues/Pull requests* (read/write).

## Lancer

```bash
npm install
cp .env.example .env   # BOARD, LINEAR_* ou GITHUB_*, REPO_PATH
npm start
```

`REPO_PATH` est un checkout local du dépôt dont les issues sont sur le board : chaque carte y reçoit son worktree et sa branche `agent/<clé-carte>`, dans `.sandcastle/`. Le label d'activation doit exister sur le board, sinon le dispatcher ne voit aucune carte — le comportement sûr. Pour un dépôt en bare repo + worktrees, ajoutez `.sandcastle/` à `.bare/info/exclude`.

## Skills des agents

Les skills montés dans la sandbox sont **vendus dans ce repo**, pas copiés depuis le poste : une copie canonique par skill sous `skills/pool/<name>/`, et un manifest par rôle d'agent (`skills/<role>.json`) qui liste exactement les skills que la sandbox expose. Le rôle `builder` est actif ; `griller` et `reviewer` sont prêts (manifests et pool) mais sans règle de dispatch encore.

Les skills proviennent de l'écosystème [ask-matt](https://github.com/mattpocock) de Matt Pocock, adaptés ici pour être **neutres tracker** (le claim, le push et l'ouverture de la PR restent à l'hôte — ADR 0001 —, l'agent rend la branche finale à publier) et **invocables par le modèle** (drapeau `disable-model-invocation` retiré : dans la sandbox, c'est le prompt délégué qui ordonne l'invocation). Attribution : ce contenu est dérivé des skills ask-matt.

## Développement

```bash
npm test         # vitest
npm run typecheck
```

## Limites connues

- **Authentification du modèle dans la sandbox : bloquant en local.** Seatbelt donne à l'agent un `HOME` privé. Le `apiKeyHelper` de Claude Code configuré sur le poste (script de jeton GCP IAP) y est introuvable, donc l'agent ne peut pas joindre la passerelle LiteLLM. Les options sont détaillées dans la discussion d'origine.
- **Mode cloud non testé.** La passerelle LiteLLM interne n'est probablement pas joignable depuis E2B, le code du dépôt part chez un tiers, et la publication (push/PR) ne peut pas partir de l'hôte puisque le code vit dans la sandbox E2B : à réserver à des dépôts autorisés et en sandbox local.
- **Un seul dispatcher par board.** Deux instances sur le même tableau se disputeraient les cartes.
- **Identité unique.** Avec une clé Linear personnelle ou un token GitHub personnel, tout apparaît au nom de son propriétaire ; les commentaires sont préfixés par `[agent:<rôle>]` et l'assignee GitHub est le propriétaire du token.

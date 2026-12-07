# kanban-agents

Un dispatcher qui lance des agents de code quand une carte de kanban change d'état. Les agents tournent dans une sandbox [Sandcastle](https://github.com/mattpocock/sandcastle) : Seatbelt sur le Mac, E2B dans le cloud.

```
Kanban (Linear aujourd'hui, n'importe lequel demain)
   │  lecture toutes les 30 s (pull)
   ▼
Dispatcher ── règles : état déclencheur → rôle d'agent
   │          concurrence, annulation si la carte bouge, re-mise en file après redémarrage
   ▼
Sandcastle run()  →  sandbox locale (Seatbelt) ou cloud (E2B, label `agent:cloud`)
   │  l'agent rend {status, summary} ; il n'a aucun accès au kanban
   ▼
Le dispatcher commente la carte et la déplace
```

## Principes

- **Le kanban est interchangeable.** Le cœur ne connaît que l'interface `Board` (`src/board.ts`) : `states`, `listCards`, `moveCard`, `comment`. Linear est un adaptateur (`src/boards/linear.ts`) ; `src/boards/memory.ts` sert aux tests et d'amorce pour un kanban interne.
- **Pull plutôt que push.** Le dispatcher lit l'état courant des cartes à chaque tick (level-triggered). Un redémarrage ou un poll manqué se rattrape au tick suivant, sans base de données ni URL publique. Un webhook pourra s'ajouter plus tard comme simple signal de réveil.
- **Les agents ne touchent pas au kanban.** Ils reçoivent le titre et la description de la carte et rendent un résultat structuré. Pas de token de kanban ni de token GitHub dans la sandbox.

## Cycle d'une carte (équipe MEN, règle par défaut)

| État | Qui | Effet |
|---|---|---|
| `Ready` + label `agent` | humain | le dispatcher la passe en `In Progress` et lance le builder |
| `In Progress` | agent | sortir la carte de cet état annule l'agent |
| `In Review` | dispatcher | l'agent a rendu `done` ; commentaire avec branche, commits et résumé |
| `Blocked` | dispatcher | l'agent a rendu `blocked` ou a planté ; commentaire avec la raison |

Les règles sont dans `src/config.ts`. On peut les chaîner : le `success` d'une règle peut être le `trigger` d'une autre (builder, puis reviewer). `validateConfig` refuse au démarrage les configurations ambiguës ou qui boucleraient.

## Lancer

```bash
npm install
cp .env.example .env   # LINEAR_API_KEY, REPO_PATH
npm start
```

Le label `agent` doit exister dans l'équipe Linear. Sinon le dispatcher ne voit aucune carte, ce qui est le comportement sûr.

Sandcastle crée `.sandcastle/` (worktrees et logs) dans `REPO_PATH`. Pour un dépôt en bare repo + worktrees, ajoutez `.sandcastle/` à `.bare/info/exclude`.

## Développement

```bash
npm test         # vitest
npm run typecheck
```

## Limites connues

- **Authentification du modèle dans la sandbox : bloquant en local.** Seatbelt donne à l'agent un `HOME` privé. Le `apiKeyHelper` de Claude Code configuré sur le poste (script de jeton GCP IAP) y est introuvable, donc l'agent ne peut pas joindre la passerelle LiteLLM. Les options sont détaillées dans la discussion d'origine.
- **Mode cloud non testé.** La passerelle LiteLLM interne n'est probablement pas joignable depuis E2B, et le code du dépôt part chez un tiers : à réserver à des dépôts autorisés.
- **Pas de push ni de PR.** Les commits restent sur la branche locale `agent/<clé-carte>`.
- **Un seul dispatcher à la fois.** Deux instances sur le même tableau se disputeraient les cartes.
- **Identité unique.** Avec une clé Linear personnelle, tout apparaît au nom de son propriétaire. Les commentaires sont préfixés par `[agent:<rôle>]`.

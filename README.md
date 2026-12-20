# tsuki-games

Module de jeux et d'animation de groupe pour **T-tsuki_BOT** (Baileys). Zéro dépendance, Node 18+.

## Contenu de la v1.0.0

- **Bataille royale « Devine le perso »** (`.br`) : 3 vies, 5 indices, points 5-4-3-2-1, cœur bonus tous les 5 points (max 5).
- **XP** : +0,5 par message utile, anti-spam, détection des messages sans sens, plafonds quotidiens, bonus du jour et série.
- **Rank** : niveaux (50 × N²), titres, `.rank`, `.top` (jour, semaine, mois, général).
- Stockage **Supabase** (ou mémoire si non configuré).

Pas encore faits : quiz (en attente de `quiz.json`), mot mélangé, chiffre mystère, calcul rapide, duel, tournoi, badges, saisons, annonces automatiques, activation par groupe.

## Commandes

| Commande | Effet |
|---|---|
| `.jeux` | aide |
| `.br` / `.br anime` / `.br death note` | ouvre une bataille royale (filtre par catégorie ou univers) |
| `.join` | s'inscrire |
| `.brstart` | démarrer sans attendre (hôte ou admin) |
| `.brstop` | annuler (hôte ou admin), aucun XP accordé |
| `.rank` | fiche d'un joueur (répondre à ou mentionner quelqu'un pour voir la sienne) |
| `.top` `[jour\|semaine\|mois]` | classement |

Pendant une partie, **tout message d'un joueur vivant de 50 caractères ou moins est une réponse**. Un message plus long n'est pas compté comme une tentative.

## Mise en route

1. **Supabase** : crée un projet *séparé* de l'app web, puis exécute `sql/schema.sql` dans l'éditeur SQL.
2. **Personnages** : `node scripts/merge-perso.js perso1.json perso2.json perso3.json perso4.json --out data/perso.json`
   Le script vérifie les 5 indices, rejette un indice qui contient le nom ou un alias, retire les doublons et les alias ambigus, puis affiche un rapport.
   Option `--upload` pour envoyer directement dans la table `personnages` (voir variables ci-dessous).
3. **Variables d'environnement** (dans le `.env` du bot, jamais dans le dépôt) :
   - `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` (clé *service role*, côté serveur uniquement)
   - `GAMES_REPO`, `GAMES_REF`, `GH_TOKEN` (voir `games-loader.mjs`)
4. **Dans le bot**, une fois par session créée :
   ```js
   import { loadGames } from './games-loader.mjs';
   const games = await loadGames();          // une seule fois au démarrage
   // …à la création de chaque socket Baileys :
   games.register(sock, { sessionId });      // sessionId = identifiant de la session (ex. le numéro)
   // …à l'arrêt du bot :
   await games.flush();
   ```

## Règles de fonctionnement à connaître

- **Un seul compte répond par groupe** : si plusieurs sessions du bot sont dans le même groupe, la première qui traite un message le réserve (libéré après 10 min sans activité).
- Les messages envoyés **depuis le compte jumelé lui-même** sont ignorés : le propriétaire du numéro ne peut pas jouer avec ce compte.
- L'XP est regroupé en mémoire et envoyé par lots toutes les 45 s. Le plafond quotidien des messages simples repart de zéro si le bot redémarre.
- Les personnages sont lus dans Supabase (table `personnages`), sinon dans `data/perso.json`, sinon dans `data/perso.exemple.json` (3 exemples).

## Tests

```
npm test
```

## À trancher

- Plafond quotidien d'XP de jeu : **300** pour l'instant (`gameDailyCap` dans `core/xp.js`).
- Les points de partie (5-4-3-2-1, qui donnent les cœurs) et l'XP (30/20/10 + 2 par bonne réponse + 3 de participation) sont deux notions distinctes.
- Série de jours : bonus = 2 XP × nombre de jours de série, plafonné à 20, à partir du 2ᵉ jour.

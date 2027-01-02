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
| `.xp` | état de l'XP dans ce groupe |
| `.xp on` / `.xp off` | activer ou désactiver l'XP (admins du groupe, ou propriétaire du numéro jumelé) |
| `.rank` | fiche d'un joueur (mentionner quelqu'un pour voir la sienne) |
| `.top` `[jour\|semaine\|mois]` | classement |

**L'XP est désactivé par défaut dans chaque groupe** : tant qu'un admin n'a pas tapé `.xp on`, rien n'est compté (ni messages, ni jeux, ni bonus), `.rank` et `.top` répondent que l'XP n'est pas activé. Les jeux restent jouables sans XP. Le réglage est enregistré dans Supabase (table `group_settings`) et survit aux redémarrages.

Pendant une partie, **tout message d'un joueur vivant de 50 caractères ou moins est une réponse**. Un message plus long n'est pas compté comme une tentative.

## Mise en route

1. **Supabase** : crée un projet *séparé* de l'app web, puis exécute `sql/schema.sql` dans l'éditeur SQL. Le fichier peut être relancé sans risque sur une base existante (il ajoute seulement ce qui manque, par exemple `group_settings`).
2. **Personnages** : `node scripts/merge-perso.js perso1.json perso2.json perso3.json perso4.json --out data/perso.json`
   Le script vérifie les 5 indices, rejette un indice qui contient le nom ou un alias, retire les doublons et les alias ambigus, puis affiche un rapport.
   Option `--upload` pour envoyer directement dans la table `personnages` (voir variables ci-dessous).
3. **Variables d'environnement** (dans le `.env` du bot, jamais dans le dépôt) :
   - `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` (clé *service role*, côté serveur uniquement)
   - `GAMES_REPO`, `GAMES_REF`, `GH_TOKEN` (voir `games-loader.mjs` ; `GH_TOKEN` est inutile si le dépôt est public)
   - `GAMES_TEST=1` (facultatif, pour tester seul) : parties à 1 joueur, 2 vies, inscriptions de 15 s. **À retirer en production** (minimum 3 joueurs et 3 vies).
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
- Depuis le **compte jumelé lui-même**, seules les commandes (messages qui commencent par `.`) sont prises en compte, avec les droits d'admin. Ses autres messages sont ignorés (sinon les réponses du bot seraient lues comme des réponses de joueur) : le propriétaire du numéro ne peut donc pas répondre aux manches avec ce compte.
- Au chargement, les personnages sont revalidés (5 indices, aucun nom dans un indice, alias descriptifs retirés s'ils sont dans un indice) : un indice qui donne la réponse ne peut pas arriver en jeu.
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

## Jeux rapides (v1.1.0)

| Commande | Jeu |
|---|---|
| `.melange [haiti] [nb]` | Mot mélangé (3 manches par défaut, tous les anagrammes valides acceptés) |
| `.chiffre` | Chiffre mystère 1–100 (🔼/🔽) |
| `.calcul [nb]` | Calcul rapide (difficulté croissante) |
| `.pendu [haiti]` | Pendu : lettre ou mot entier, 7 erreurs |
| `.quiz [catégorie] [nb]` | Quiz : QCM (A/B/C/D) ou réponse libre, lu dans `data/quiz.json` (sinon `quiz.exemple.json`) |
| `.stopjeu` | Arrête le jeu en cours (lanceur ou admin) |

Un seul jeu à la fois par groupe. Victoire = 10 XP, participation = 3 XP (si l'XP est activé avec `.xp on`).
Un message qui n'est pas une réponse reste un message normal (XP de message, anti-spam).
Mots : `data/mots.json` (`general`, `haiti`). Format du quiz : voir `core/quiz.js`.

## Annonces de niveau (v1.2.0)

Quand un joueur passe un niveau (XP activé), le bot l'annonce avec mention : `⬆️ @user passe au niveau 3`.
Si le niveau change de rang (Débutant → Joueur → Expert → Maître → Légende) : `🎉 @user passe au rang Joueur ! Tu quittes le rang Débutant`.
Les annonces sont groupées (2 s) pour ne pas noyer le groupe après une partie.

## Classements automatiques (v1.3.0)

Chaque soir à **19 h (heure d'Haïti)**, dans les groupes où l'XP est activé : classement du jour (top 5).
Le **dimanche** s'y ajoute le classement de la semaine, et le **dernier jour du mois** celui du mois (top 10).
Pas d'activité = pas de message. Un envoi raté est réessayé pendant 10 minutes. Si le bot est éteint de 19 h à 19 h 10, l'annonce du jour est sautée.

### Anti-doublon (v1.3.1)
Table `sent_log` : chaque message automatique (classement du soir, annonce de niveau) réserve une clé unique **avant** l'envoi (`digest:<jour>:<groupe>`, `level:<groupe>:<user>:<niveau>`). Redémarrage ou plusieurs instances : un seul envoi. Envoi raté : la clé est libérée et on réessaie.

## Quiz (v1.4.0)

`data/quiz.json` : 223 questions d'anime (Naruto en majorité, Death Note, L'Attaque des Titans, etc.), moitié QCM A/B/C/D, moitié réponse libre.
`.quiz naruto 10` · `.quiz death note` · `.quiz` (toutes catégories). Pour ajouter des questions :
`node scripts/merge-quiz.js quiz1.json quiz2.json --out data/quiz.json` (vérifie, retire les alias qui donnent la réponse, rejette les fuites).

## Bataille royale : toujours un gagnant (v1.5.0)

- **Manche sans réponse :** une manche que personne ne trouve ne fait perdre aucun cœur à ceux qui ont tenté.
- **Anti-passivité :** un joueur qui ne tente rien pendant 2 manches sans réponse est averti ; ensuite il perd 1 ❤️ à chaque manche sans réponse de sa part (éliminé à 0).
- **Personne ne joue :** après 3 manches sans aucune tentative, la partie s'arrête.
- **Classement final :** cœurs, puis points, puis bonnes réponses, puis nombre de tentatives. Égalité parfaite : tirage au sort annoncé dans le message final.
- **Pas d'XP en dormant :** un joueur qui n'a jamais tenté de réponse ne reçoit aucun XP, même s'il termine premier.

## Style et XP des messages (v1.6.0)

- `core/style.js` : fiche joueur (`.rank`) avec barre de progression, rang et prochain palier ; classements (`.top`, bilan de 19 h) avec médailles et barres ; annonces de niveau / de rang ; fins de partie encadrées.
- XP d'un message simple : **10 XP**, **sans plafond quotidien**, toujours 1 message payant par 30 s (et l'anti-spam). Réglable dans `core/xp.js` (`XP_CONFIG.message`, `messageDailyCap`).

## Réservé aux admins + créole interdit (v1.7.0)

- **Lancer un jeu** (`.br`, `.melange`, `.chiffre`, `.calcul`, `.pendu`, `.quiz`) : admins du groupe et propriétaire du bot seulement. Tout le monde peut s'inscrire (`.join`) et jouer.
- **`.interdit creole`** (admin) : active la règle dans le groupe ; **-100 XP** par message en créole (jamais sous 0), avertissement public (un par 20 s et par joueur). `.interdit creole off` ou `.autorise creole` pour la désactiver ; `.interdit` seul donne l'état.
- Détection : listes de mots créoles (`core/creole.js`), heuristique : un message très court ou un seul mot ambigu peut passer, un message français n'est pas touché. Colonne Supabase `group_settings.creole_ban` (dans `sql/schema.sql`).

## Fiche `.rank` en image (v1.8.0)

- `.rank` envoie une **image paysage (640×220, JPEG ≈ 13 Ko)** : photo de profil WhatsApp **en rond**, niveau, barre d'XP + pourcentage à côté de la photo, classement du groupe, nombre de messages restants pour le niveau suivant (≈ XP restante ÷ XP par message). **Légende = la mention** du joueur.
- Photo absente/privée → silhouette par défaut. Si `sharp` ou le rendu échoue → **repli automatique sur la fiche texte**.
- Le texte est dessiné en **chemins vectoriels** (`data/font.json`, sous-ensemble ASCII de DejaVu Sans Bold, licence libre) : aucune police n'est nécessaire sur le serveur. Les accents sont retirés dans l'image (MAITRE).
- `sharp` vient du bot (import dynamique) : le module reste sans dépendance. Rendu : `core/card.js`.

## Relais entre plusieurs bots (v1.8.1)

- Un seul bot gère un groupe : le **bot principal**, par défaut `50932596504` (variable `GAMES_PRIMARY` ou `ctx.primary` pour changer ; vide = désactivé).
- Tout autre bot **se tait** (pas d'XP, pas de commandes, pas de jeux, pas de classement de 19 h ni d'annonce de niveau) dans les groupes où le principal est membre ; dans les autres groupes il fonctionne normalement.
- L'XP est de toute façon partagé via Supabase : aucune perte, et plus de doublons. Présence du principal vérifiée via `groupMetadata` (cache 60 s) ; en cas d'erreur, le bot continue à servir.
- Limite : si le principal est dans le groupe mais **éteint**, le groupe reste muet. Les deux bots doivent charger le même module.

## Imposteur (v1.9.0)

Tous les joueurs reçoivent le même mot secret en privé, sauf l'imposteur, qui est seulement prévenu de son rôle.

| Commande | Effet |
|---|---|
| `.imposteur` `[haiti]` | ouvre une partie (admins et propriétaire du bot, comme les autres jeux) |
| `.join` | s'inscrire (3 à 12 joueurs) |
| `.start` | lancer (créateur ou admin) ; sinon départ automatique après 90 s |
| sondage automatique | voter (le premier choix compte ; `.vote n°` seulement si le sondage échoue) |
| `.indice texte` / `.devine mot` | variantes des messages libres (indispensables depuis le compte jumelé) |
| `.imposteur info` / `stop` / `classement` | état, arrêt (créateur ou admin), classement |

Déroulement : inscriptions → rôles en privé → indices tour par tour (60 s) → sondage de vote immédiat (120 s, on discute pendant le vote) → dernière chance.

- **Sondage :** envoyé à chaque vote ; s’il échoue, `.vote` reste disponible.
- **Mot secret dans un indice :** la partie s'arrête, l'imposteur gagne (peu importe qui l'a écrit).
- **Joueur muet :** aucun indice sur tous ses tours = exclu (ni vote ni XP). Si c'est l'imposteur, les joueurs gagnent ; s'il reste moins de 3 joueurs, la partie est annulée.
- **Indice déjà donné :** refusé, le joueur en donne un autre.
- **Tours d'indices :** 2 à 3 ou 4 joueurs, 1 à partir de 5.
- **Égalité :** un seul nouveau vote entre les ex æquo ; nouvelle égalité = victoire de l'imposteur. Aucun vote = victoire de l'imposteur.
- **Dernière chance :** l'imposteur démasqué a un essai pour deviner le mot et voler la victoire.
- **Message privé en échec** (erreur ou 20 s sans réponse) : partie annulée. Un envoi accepté ne garantit pas la réception.
- **XP** (si `.xp on`) : participation 3, joueur gagnant 20, imposteur gagnant 40, plafond quotidien de jeu habituel. Rien pour qui n'a ni parlé ni voté.
- **Classement** : 1 pt par victoire en joueur, 2 en imposteur, dans `player_xp` (période `imp:all`), seulement avec l'XP activé. Aucun changement de schéma.
- **Variables facultatives** : `IMPOSTEUR_CLUE_S`, `IMPOSTEUR_DISCUSSION_S`, `IMPOSTEUR_VOTE_S`, `IMPOSTEUR_GUESS_S` (5 à 600 s), `IMPOSTEUR_GUESS=off`.

## Mafia (v1.10.0)

| Commande | Effet |
|---|---|
| `.mafia` / `.mafia simple` | ouvre une partie complète (5 à 12 joueurs) ou simple, sans détective ni médecin (4 à 12) |
| `.join`, `.start` | s'inscrire, lancer (créateur ou admin) |
| `.mafia info` / `stop` / `classement` | état, arrêt (créateur ou admin), classement |

- **Rôles** (en privé) : 1 mafieux jusqu'à 6 joueurs, 2 de 7 à 9, 3 de 10 à 12 ; un détective et un médecin en version complète.
- **Nuit (60 s)** : chaque rôle secret répond en privé au sondage ou par un numéro. Premier choix définitif. Mafieux en désaccord : tirage au sort entre les cibles à égalité. Le médecin ne protège pas la même personne deux nuits de suite.
- **Jour (150 s)** : sondage immédiat dans le groupe, discussion pendant le vote. Égalité : personne n'est éliminé. `.vote n°` seulement si le sondage échoue.
- **Rôle révélé** à chaque élimination. Deux votes manqués de suite : exclu, sans XP.
- **Victoire** : citoyens quand il n'y a plus de mafieux ; Mafia quand elle est aussi nombreuse que les autres. Après 12 jours : match nul.
- **XP** : participation 3, citoyen gagnant 25, mafieux gagnant 35. Classement dans `player_xp` (période `maf:all`), sans changement de schéma.

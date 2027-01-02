// Jeu « Imposteur » : tous reçoivent le même mot secret en privé, sauf l'imposteur.
// États : WAITING → STARTING → CLUES → DISCUSSION → VOTING → (GUESSING) → ENDED
// Le mot secret ne doit apparaître ni dans les logs ni dans le groupe avant la fin.
import { norm } from '../core/text.js';
import { banner, LINE, MEDALS } from '../core/style.js';
import { decryptVote, optionHash } from '../core/poll.js';

export const IMP_DEFAULTS = {
  lobbyMs: 90_000,
  minPlayers: 3,
  maxPlayers: 12, // un sondage WhatsApp accepte 12 options au plus
  dmTimeoutMs: 20_000, // au-delà, le message privé est considéré comme échoué
  clueMs: 60_000, // temps de parole de chaque joueur
  clueRounds: null, // automatique : 2 tours à 3 ou 4 joueurs, 1 au-delà
  maxClueLen: 60,
  discussionMs: 0, // 0 : le sondage part dès le dernier indice (on discute pendant le vote)
  voteMs: 120_000,
  guessMs: 30_000,
  guess: true, // l'imposteur démasqué peut voler la victoire en devinant le mot
  xpWin: 20,
  xpImpostorWin: 40,
  xpParticipation: 3,
};

export const RANK_PERIOD = 'imp:all'; // période à part dans player_xp : aucun changement de schéma
const RANK_WIN = 1;
const RANK_IMPOSTOR_WIN = 2;

const tag = (jid) => `@${jid.split('@')[0].split(':')[0]}`;
const sec = (ms) => Math.round(ms / 1000);

/** Le texte contient-il le mot secret ? (casse, accents, pluriel et lettres espacées compris) */
export function containsWord(text, word) {
  const w = norm(word);
  const tokens = norm(text).split(' ');
  if (tokens.some((t) => t === w || t === `${w}s` || t === `${w}x`)) return true;
  // « m o n t a g n e » : on recolle les suites de lettres isolées.
  return tokens.map((t) => (t.length === 1 ? t : ' ')).join('').split(' ').includes(w);
}

/** Réglages facultatifs lus dans les variables d'environnement. */
export function impostorConfigFromEnv(env = process.env) {
  const cfg = {};
  const durations = { IMPOSTEUR_CLUE_S: 'clueMs', IMPOSTEUR_DISCUSSION_S: 'discussionMs', IMPOSTEUR_VOTE_S: 'voteMs', IMPOSTEUR_GUESS_S: 'guessMs' };
  for (const [name, key] of Object.entries(durations)) {
    const n = Number(env[name]);
    if (Number.isFinite(n) && n >= 5 && n <= 600) cfg[key] = n * 1000;
  }
  if (env.IMPOSTEUR_GUESS === 'off') cfg.guess = false;
  return cfg;
}

export class ImposteurGame {
  constructor({ groupId, send, sendPrivate, sendPoll, xp, store, words, label = '', cfg = {}, timers = globalThis, rand = Math.random, log = console, onEnd = () => {} }) {
    this.groupId = groupId;
    this._send = send;
    this._sendPrivate = sendPrivate;
    this._sendPoll = sendPoll;
    this.poll = null; // { id, secret, options: empreinte -> jid }
    this.round = 0; // numéro du vote en cours
    this.xp = xp;
    this.store = store;
    this.words = words;
    this.label = label;
    this.cfg = { ...IMP_DEFAULTS, ...cfg };
    this.timers = timers;
    this.rand = rand;
    this.log = log;
    this.onEnd = onEnd;
    this.consumesAll = false; // seuls les indices et la devinette sont consommés
    this.phase = 'WAITING';
    this.players = new Map(); // jid -> { jid, name, dm, active }
    this.order = [];
    this.host = null;
    this.word = null;
    this.impostor = null;
    this.timer = null;
    this.turn = -1;
    this.clues = []; // { jid, text }
    this.out = new Set(); // joueurs muets, exclus après les indices
    this.votes = new Map(); // votant -> cible
    this.candidates = [];
    this.revote = false;
  }

  // ───────────── Outils ─────────────
  send(text, mentions = []) {
    const fail = (e) => this.log.error?.('[imposteur] envoi au groupe échoué :', e?.message);
    try {
      const r = this._send(text, mentions);
      if (r?.catch) r.catch(fail);
    } catch (e) {
      fail(e);
    }
  }

  /** Une seule minuterie active : chaque nouvelle étape annule la précédente. */
  after(ms, fn) {
    this.clearTimer();
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      if (this.phase === 'ENDED') return;
      try {
        fn();
      } catch (e) {
        this.log.error?.('[imposteur] erreur de minuterie :', e?.message);
      }
    }, ms);
    this.timer?.unref?.();
  }

  clearTimer() {
    if (this.timer) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  end() {
    this.phase = 'ENDED';
    this.clearTimer();
    this.onEnd();
  }

  // ───────────── Inscriptions ─────────────
  open(jid, name, dm) {
    this.host = jid;
    this.addPlayer(jid, name, dm);
    this.send(
      `${banner('🕵️', 'IMPOSTEUR')}\n\n` +
        `Tout le monde reçoit le même mot secret en privé… sauf *un imposteur*.\n\n` +
        `✋ *.join* pour participer (${this.cfg.minPlayers} à ${this.cfg.maxPlayers} joueurs)\n` +
        `▶️ *.start* pour lancer (créateur ou admin)\n` +
        `ℹ️ *.imposteur info* · 🛑 *.imposteur stop*\n\n` +
        `Inscriptions : ${sec(this.cfg.lobbyMs)} s. Joueur inscrit : ${tag(jid)}`,
      [jid],
    );
    this.after(this.cfg.lobbyMs, () => {
      if (this.players.size >= this.cfg.minPlayers) return void this.start();
      this.send(`😕 Pas assez de joueurs (${this.players.size}/${this.cfg.minPlayers}). Partie annulée.`);
      this.end();
    });
  }

  addPlayer(jid, name, dm) {
    this.players.set(jid, { jid, name: name || null, dm: dm || jid, active: false });
  }

  join(jid, name, dm) {
    if (this.phase !== 'WAITING') {
      if (this.phase !== 'ENDED' && !this.players.has(jid)) this.send('⛔ La partie a déjà commencé : attends la prochaine.');
      return false;
    }
    if (this.players.has(jid)) {
      this.send(`${tag(jid)}, tu es déjà inscrit.`, [jid]);
      return false;
    }
    if (this.players.size >= this.cfg.maxPlayers) {
      this.send('🚫 La partie est complète.');
      return false;
    }
    this.addPlayer(jid, name, dm);
    this.send(`✅ ${tag(jid)} est inscrit (${this.players.size} joueur${this.players.size > 1 ? 's' : ''}).`, [jid]);
    return true;
  }

  // ───────────── Démarrage et rôles ─────────────
  async start() {
    if (this.phase !== 'WAITING') return false;
    if (this.players.size < this.cfg.minPlayers) {
      this.send(`😕 Il faut au moins ${this.cfg.minPlayers} joueurs (${this.players.size} inscrit${this.players.size > 1 ? 's' : ''}).`);
      return false;
    }
    this.phase = 'STARTING';
    this.clearTimer();
    this.order = [...this.players.keys()];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(this.rand() * (i + 1));
      [this.order[i], this.order[j]] = [this.order[j], this.order[i]];
    }
    this.impostor = this.order[Math.floor(this.rand() * this.order.length)];
    this.word = this.words[Math.floor(this.rand() * this.words.length)];
    this.send('🔀 Les joueurs sont mélangés. J’envoie les rôles *en privé*…');

    const failed = [];
    for (const jid of this.order) {
      const text =
        jid === this.impostor
          ? '🕵️ *Tu es l’IMPOSTEUR !*\nTu ne connais pas le mot secret. Écoute les indices et fais semblant de le connaître.'
          : `🔐 Mot secret : *${this.word}*\nDonne un indice sans dire le mot. Un imposteur se cache parmi vous.`;
      if (!(await this.deliver(this.players.get(jid).dm, text))) failed.push(jid);
      if (this.phase !== 'STARTING') return false; // arrêt pendant la distribution
    }

    if (failed.length) {
      this.send(
        `⚠️ Impossible d’envoyer le message privé à ${failed.map(tag).join(', ')}.\n` +
          `Partie annulée : les mots déjà reçus ne comptent plus. Écrivez d’abord un message privé au bot, puis relancez avec *.imposteur*.`,
        failed,
      );
      this.end();
      return false;
    }

    this.phase = 'CLUES';
    this.send(
      `📨 Rôles envoyés ! *${this.clueRounds} tour${this.clueRounds > 1 ? 's' : ''} d’indices*, un seul message par tour (${this.cfg.maxClueLen} caractères maximum).\n⚠️ Écrire le mot secret dans un indice = *victoire de l’imposteur*. Pas de copie d’un indice déjà donné. Aucun indice = exclu.\n` +
        `Ordre : ${this.order.map((j, i) => `${i + 1}. ${tag(j)}`).join(' · ')}`,
      this.order,
    );
    this.turn = -1;
    this.nextTurn();
    return true;
  }

  /** Envoi privé avec délai maximal. Le texte n'est jamais journalisé. */
  async deliver(dm, text) {
    let timer;
    try {
      await Promise.race([
        Promise.resolve(this._sendPrivate(dm, text)),
        new Promise((_, reject) => {
          timer = this.timers.setTimeout(() => reject(new Error('délai dépassé')), this.cfg.dmTimeoutMs);
          timer?.unref?.();
        }),
      ]);
      return true;
    } catch {
      this.log.warn?.('[imposteur] un message privé n’a pas pu être envoyé.');
      return false;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  // ───────────── Indices ─────────────
  get clueRounds() {
    return this.cfg.clueRounds ?? (this.order.length <= 4 ? 2 : 1);
  }

  current() {
    return this.phase === 'CLUES' ? this.order[this.turn % this.order.length] : null;
  }

  nextTurn() {
    this.turn++;
    if (this.turn >= this.order.length * this.clueRounds) return void this.discuss();
    const jid = this.current();
    this.send(`🎤 À toi, ${tag(jid)} ! Ton indice (${sec(this.cfg.clueMs)} s)`, [jid]);
    this.after(this.cfg.clueMs, () => {
      this.send(`⏰ ${tag(jid)} n’a pas donné d’indice.`, [jid]);
      this.nextTurn();
    });
  }

  clue(jid, text) {
    if (jid !== this.current()) return false;
    const t = String(text || '').trim();
    if (!t) return false;
    if (t.length > this.cfg.maxClueLen) {
      this.send(`✂️ ${tag(jid)}, indice trop long (${this.cfg.maxClueLen} caractères maximum).`, [jid]);
      return true;
    }
    // Le mot secret dans un indice termine la partie : l'imposteur gagne, quel que soit l'auteur.
    if (containsWord(t, this.word)) {
      this.players.get(jid).active = true;
      this.players.get(this.impostor).active = true; // il gagne même s'il n'a pas encore parlé
      void this.finish('impostor', `${tag(jid)} a écrit le mot secret dans son indice.`);
      return true;
    }
    const said = norm(t);
    if (said && this.clues.some((c) => norm(c.text) === said)) {
      this.send(`🔁 ${tag(jid)}, cet indice a déjà été donné. Trouve-en un autre.`, [jid]);
      return true;
    }
    this.players.get(jid).active = true;
    this.clues.push({ jid, text: t });
    this.nextTurn();
    return true;
  }

  /** Message de groupe sans préfixe : vrai s'il a été utilisé par le jeu. */
  onMessage(jid, text) {
    if (this.phase === 'CLUES') return this.clue(jid, text);
    if (this.phase === 'GUESSING') return this.guess(jid, text);
    return false;
  }

  // ───────────── Discussion et vote ─────────────
  recap() {
    // Une ligne par joueur, ses indices dans l'ordre des tours.
    return this.inGame()
      .map((j) => [j, this.clues.filter((c) => c.jid === j).map((c) => c.text)])
      .filter(([, list]) => list.length)
      .map(([j, list]) => `• ${tag(j)} : ${list.join(' → ')}`)
      .join('\n') || '_Aucun indice._';
  }

  /** Joueurs encore en jeu, dans l'ordre de parole. */
  inGame() {
    return this.order.filter((j) => !this.out.has(j));
  }

  /** Aucun indice sur tous ses tours = exclu. Faux si cela met fin à la partie. */
  excludeSilent() {
    const spoke = new Set(this.clues.map((c) => c.jid));
    const silent = this.order.filter((j) => !spoke.has(j));
    if (!silent.length) return true;
    const cancel = () => {
      this.end();
      this.send(`😶 Aucun indice de ${silent.map(tag).join(', ')} : il reste moins de ${this.cfg.minPlayers} joueurs. Partie annulée, aucun XP.`, silent);
    };
    if (!spoke.size) cancel();
    else if (silent.includes(this.impostor)) void this.finish('players', 'L’imposteur n’a donné aucun indice : il est exclu.');
    else if (this.order.length - silent.length < this.cfg.minPlayers) cancel();
    else {
      for (const j of silent) this.out.add(j);
      this.send(`🚷 Exclu${silent.length > 1 ? 's' : ''} pour silence : ${silent.map(tag).join(', ')}.`, silent);
      return true;
    }
    return false;
  }

  discuss() {
    this.clearTimer();
    if (!this.excludeSilent()) return;
    if (!this.cfg.discussionMs) {
      this.send(`🧠 *Réfléchissez bien !* Voici les indices précédents :\n\n${this.recap()}\n\nDiscutez, puis votez.`, this.inGame());
      return void this.openVote(this.inGame());
    }
    this.phase = 'DISCUSSION';
    this.send(`🧠 *Réfléchissez bien !* Voici les indices précédents (${sec(this.cfg.discussionMs)} s de discussion) :\n\n${this.recap()}\n\nQui est l’imposteur ?`, this.inGame());
    this.after(this.cfg.discussionMs, () => this.openVote(this.inGame()));
  }

  openVote(candidates) {
    this.phase = 'VOTING';
    this.candidates = [...candidates];
    this.votes = new Map();
    const list = this.candidates.map((j) => `${this.order.indexOf(j) + 1}. ${tag(j)}`).join('\n');
    this.send(
      `🗳️ *${this.revote ? 'NOUVEAU VOTE (égalité)' : 'VOTE'}* (${sec(this.cfg.voteMs)} s)\n${list}\n\nRépondez au sondage ci-dessous. *Le premier choix est définitif.*`,
      this.candidates,
    );
    this.publishPoll();
    this.after(this.cfg.voteMs, () => this.tally());
  }

  async publishPoll() {
    const round = ++this.round;
    this.poll = null;
    if (!this._sendPoll) return;
    const options = new Map();
    const values = this.candidates.map((jid) => {
      const n = this.order.indexOf(jid) + 1;
      const label = `${n}. ${this.players.get(jid).name?.slice(0, 40) || `Joueur ${n}`}`;
      options.set(optionHash(label), jid);
      return label;
    });
    try {
      const sent = await this._sendPoll('Qui est l’imposteur ?', values);
      const secret = sent?.message?.messageContextInfo?.messageSecret;
      if (!sent?.key?.id || !secret) throw new Error('clé du sondage absente');
      if (round === this.round && this.phase === 'VOTING') this.poll = { id: sent.key.id, secret, options };
    } catch (e) {
      this.log.warn?.('[imposteur] sondage indisponible :', e?.message);
      if (round === this.round && this.phase === 'VOTING') this.send('⚠️ Sondage indisponible : votez avec *.vote numéro*.');
    }
  }

  /** Vote reçu par le sondage. `ids` : toutes les formes (numéro, @lid) du créateur et du votant. */
  pollVote(voter, update, ids) {
    const poll = this.poll;
    if (this.phase !== 'VOTING' || !poll || !this.players.has(voter)) return false;
    if (update?.pollCreationMessageKey?.id !== poll.id) return false;
    const hashes = decryptVote({ vote: update.vote, secret: poll.secret, pollId: poll.id, ...ids });
    if (!hashes) {
      this.log.warn?.('[imposteur] vote de sondage illisible.');
      this.send(`⚠️ ${tag(voter)}, je n’arrive pas à lire ton vote : tape *.vote numéro*.`, [voter]);
      return false;
    }
    const target = poll.options.get(hashes[0]);
    if (!target || this.votes.get(voter) === target) return false; // vote retiré ou répété
    return this.vote(voter, target);
  }

  /** `target` : numéro affiché ou jid. */
  vote(voter, target) {
    if (this.phase !== 'VOTING' || !this.players.has(voter) || this.out.has(voter)) return false; // non-joueurs et exclus ignorés
    if (this.votes.has(voter)) {
      this.send(`${tag(voter)}, tu as déjà voté.`, [voter]);
      return false;
    }
    const t = String(target || '').trim();
    const jid = /^\d{1,2}$/.test(t) ? this.order[Number(t) - 1] : t;
    if (jid === voter) {
      this.send(`${tag(voter)}, tu ne peux pas voter pour toi-même.`, [voter]);
      return false;
    }
    if (!this.candidates.includes(jid)) {
      this.send(`${tag(voter)}, choix invalide : *.vote numéro* parmi la liste.`, [voter]);
      return false;
    }
    this.votes.set(voter, jid);
    this.players.get(voter).active = true;
    this.send(`🗳️ Vote de ${tag(voter)} enregistré (${this.votes.size}/${this.inGame().length}).`, [voter]);
    if (this.votes.size === this.inGame().length) this.tally();
    return true;
  }

  tally() {
    if (this.phase !== 'VOTING') return;
    this.clearTimer();
    const count = new Map();
    for (const t of this.votes.values()) count.set(t, (count.get(t) || 0) + 1);
    const max = Math.max(0, ...count.values());
    const top = [...count].filter(([, n]) => n === max).map(([j]) => j);
    if (!max) return void this.finish('impostor', 'Personne n’a voté.');
    if (top.length > 1) {
      if (this.revote) return void this.finish('impostor', 'Nouvelle égalité.');
      this.revote = true;
      this.send(`⚖️ Égalité entre ${top.map(tag).join(', ')} : on revote entre eux.\n\n🧠 *Réfléchissez bien !* Voici les indices précédents :\n${this.recap()}`, this.inGame());
      return void this.openVote(top);
    }
    if (top[0] !== this.impostor) return void this.finish('impostor', `${tag(top[0])} a été accusé à tort.`);
    if (!this.cfg.guess) return void this.finish('players', 'L’imposteur a été démasqué.');
    this.phase = 'GUESSING';
    this.send(
      `🎯 ${tag(this.impostor)} est démasqué ! Dernière chance : devine le mot secret (*un seul essai*, ${sec(this.cfg.guessMs)} s).`,
      [this.impostor],
    );
    this.after(this.cfg.guessMs, () => void this.finish('players', 'L’imposteur n’a pas répondu.'));
  }

  guess(jid, text) {
    if (this.phase !== 'GUESSING' || jid !== this.impostor) return false;
    const g = norm(text).replace(/^(le|la|les|l|un|une) /, '');
    if (!g) return false;
    this.players.get(jid).active = true;
    if (g === norm(this.word)) void this.finish('impostor', 'Démasqué, mais il a trouvé le mot !');
    else void this.finish('players', 'Mauvaise réponse de l’imposteur.');
    return true;
  }

  // ───────────── Fin ─────────────
  async finish(winner, reason) {
    if (this.phase === 'ENDED') return;
    const { impostor, word, order } = this;
    this.end();
    const winners = winner === 'impostor' ? [impostor] : order.filter((j) => j !== impostor);
    const withXp = this.xp.isEnabled(this.groupId);
    const gains = [];
    const rankRows = [];
    if (withXp) {
      for (const jid of order) {
        const p = this.players.get(jid);
        if (!p.active) continue; // aucun XP pour qui n'a ni parlé ni voté
        const won = winners.includes(jid);
        try {
          let n = this.xp.award(this.groupId, jid, this.cfg.xpParticipation);
          if (won) n += this.xp.award(this.groupId, jid, winner === 'impostor' ? this.cfg.xpImpostorWin : this.cfg.xpWin);
          n += (await this.xp.recordParticipation(this.groupId, jid, p.name, { won })).bonus;
          gains.push(`${tag(jid)} +${n} XP`);
        } catch (e) {
          this.log.error?.('[imposteur] enregistrement XP échoué :', e?.message);
        }
        if (won) rankRows.push({ group_id: this.groupId, user_id: jid, period: RANK_PERIOD, xp: winner === 'impostor' ? RANK_IMPOSTOR_WIN : RANK_WIN });
      }
      if (rankRows.length) {
        try {
          await this.store.addXp(rankRows);
        } catch (e) {
          this.log.error?.('[imposteur] classement non enregistré :', e?.message);
        }
      }
    }
    this.send(
      `${banner('🕵️', 'FIN DE LA PARTIE')}\n\n` +
        `${reason}\n` +
        `🎭 L’imposteur était ${tag(impostor)}\n` +
        `🔐 Le mot secret : *${word}*\n\n` +
        `🏆 ${winner === 'impostor' ? 'Victoire de l’imposteur !' : 'Victoire des joueurs !'}\n` +
        (withXp ? `${LINE}\n${gains.join('\n') || 'Aucun joueur actif.'}` : '\nℹ️ XP désactivé dans ce groupe (*.xp on*).'),
      order,
    );
  }

  /** Arrêt manuel (.imposteur stop ou .stopjeu). */
  stop() {
    if (this.phase === 'ENDED') return;
    this.end();
    this.send('🛑 Partie d’imposteur arrêtée. Aucun XP n’est accordé.');
  }

  info() {
    const names = { WAITING: 'inscriptions', STARTING: 'distribution des rôles', CLUES: 'indices', DISCUSSION: 'discussion', VOTING: 'vote', GUESSING: 'dernière chance', ENDED: 'terminée' };
    const list = this.order.length ? this.order : [...this.players.keys()];
    let extra = '';
    if (this.phase === 'CLUES') extra = `\n🎤 Tour de ${tag(this.current())}\n\n${this.recap()}`;
    else if (this.phase === 'VOTING') extra = `\n🗳️ ${this.votes.size}/${this.inGame().length} votes`;
    this.send(
      `🕵️ *IMPOSTEUR*${this.label ? ` · ${this.label}` : ''} — ${names[this.phase]}\n👥 ${list.map(tag).join(', ')}\n👑 Créateur : ${tag(this.host)}${extra}`,
      list,
    );
  }
}

export function formatImposteurRanking(rows) {
  const lines = rows.map((r, i) => `${MEDALS[i] || `*${i + 1}.*`} ${tag(r.user_id)} — *${r.xp}* pt${r.xp > 1 ? 's' : ''}`);
  return `${banner('🕵️', 'CLASSEMENT IMPOSTEUR')}\n\n${lines.join('\n')}\n\n_Victoire en joueur : ${RANK_WIN} pt · en imposteur : ${RANK_IMPOSTOR_WIN} pts_`;
}

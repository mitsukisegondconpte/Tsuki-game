// Jeu « Mafia » : rôles secrets, nuits (actions en privé) et jours (vote par sondage).
// États : WAITING → STARTING → NIGHT ⇄ VOTING → ENDED
// Aucun rôle d'un joueur vivant ne doit apparaître dans le groupe ni dans les logs.
import { banner, LINE, MEDALS } from '../core/style.js';
import { decryptVote, optionHash } from '../core/poll.js';

export const MAFIA_DEFAULTS = {
  lobbyMs: 120_000,
  minPlayers: 5, // version complète
  minPlayersSimple: 4,
  maxPlayers: 12, // un sondage WhatsApp accepte 12 options au plus
  dmTimeoutMs: 20_000,
  nightMs: 60_000,
  voteMs: 150_000, // discussion et vote en même temps
  maxIdle: 2, // votes manqués d'affilée avant exclusion
  maxDays: 12,
  xpWin: 25,
  xpMafiaWin: 35,
  xpParticipation: 3,
};

export const MAFIA_RANK_PERIOD = 'maf:all'; // période à part dans player_xp : aucun changement de schéma

const ROLES = {
  mafia: '🔪 Mafieux',
  detective: '🔎 Détective',
  doctor: '💉 Médecin',
  citizen: '👤 Citoyen',
};

const tag = (jid) => `@${jid.split('@')[0].split(':')[0]}`;
const sec = (ms) => Math.round(ms / 1000);
export const mafiaCount = (n) => (n >= 10 ? 3 : n >= 7 ? 2 : 1);

export class MafiaGame {
  constructor({ groupId, send, sendPrivate, sendPoll, xp, store, simple = false, cfg = {}, busy = () => false, timers = globalThis, rand = Math.random, log = console, onEnd = () => {} }) {
    this.groupId = groupId;
    this._send = send;
    this._sendPrivate = sendPrivate;
    this._sendPoll = sendPoll; // (destinataire, question, options)
    this.xp = xp;
    this.store = store;
    this.simple = simple;
    this.cfg = { ...MAFIA_DEFAULTS, ...cfg };
    this.busy = busy; // (jid) => déjà dans une autre partie de mafia ?
    this.timers = timers;
    this.rand = rand;
    this.log = log;
    this.onEnd = onEnd;
    this.consumesAll = false;
    this.phase = 'WAITING';
    this.players = new Map(); // jid -> joueur
    this.order = [];
    this.host = null;
    this.timer = null;
    this.day = 0;
    this.step = 0; // change à chaque nuit ou vote : écarte les envois tardifs
    this.pending = new Map(); // actions de la nuit
    this.votes = new Map();
    this.poll = null;
    this.lastProtected = null;
  }

  get minPlayers() {
    return this.simple ? this.cfg.minPlayersSimple : this.cfg.minPlayers;
  }

  // ───────────── Outils ─────────────
  send(text, mentions = []) {
    const fail = (e) => this.log.error?.('[mafia] envoi au groupe échoué :', e?.message);
    try {
      const r = this._send(text, mentions);
      if (r?.catch) r.catch(fail);
    } catch (e) {
      fail(e);
    }
  }

  after(ms, fn) {
    this.clearTimer();
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      if (this.phase === 'ENDED') return;
      try {
        fn();
      } catch (e) {
        this.log.error?.('[mafia] erreur de minuterie :', e?.message);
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
      this.log.warn?.('[mafia] un message privé n’a pas pu être envoyé.');
      return false;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  alive() {
    return this.order.filter((j) => this.players.get(j).alive);
  }

  number(jid) {
    return this.order.indexOf(jid) + 1;
  }

  label(jid) {
    return `${this.number(jid)}. ${this.players.get(jid).name?.slice(0, 40) || `Joueur ${this.number(jid)}`}`;
  }

  list(jids) {
    return jids.map((j) => `${this.number(j)}. ${tag(j)}`).join('\n');
  }

  /** Envoie un sondage et retourne de quoi le déchiffrer, ou null. */
  async makePoll(to, question, choices) {
    if (!this._sendPoll) return null;
    const options = new Map();
    const values = choices.map((j) => {
      const label = this.label(j);
      options.set(optionHash(label), j);
      return label;
    });
    try {
      const sent = await this._sendPoll(to, question, values);
      const secret = sent?.message?.messageContextInfo?.messageSecret;
      if (!sent?.key?.id || !secret) return null;
      return { id: sent.key.id, secret, options };
    } catch (e) {
      this.log.warn?.('[mafia] sondage indisponible :', e?.message);
      return null;
    }
  }

  // ───────────── Inscriptions ─────────────
  open(jid, name, dm) {
    this.host = jid;
    this.addPlayer(jid, name, dm);
    this.send(
      `${banner('🕵️', 'MAFIA')}\n\n` +
        `${this.simple ? 'Version simple : *Mafia* contre *Citoyens*.' : 'Rôles : *Mafia*, *Détective*, *Médecin* et *Citoyens*.'}\n\n` +
        `✋ *.join* pour participer (${this.minPlayers} à ${this.cfg.maxPlayers} joueurs)\n` +
        `▶️ *.start* pour lancer (créateur ou admin)\n` +
        `ℹ️ *.mafia info* · 🛑 *.mafia stop*\n\n` +
        `Inscriptions : ${sec(this.cfg.lobbyMs)} s. Joueur inscrit : ${tag(jid)}`,
      [jid],
    );
    this.after(this.cfg.lobbyMs, () => {
      if (this.players.size >= this.minPlayers) return void this.start();
      this.send(`😕 Pas assez de joueurs (${this.players.size}/${this.minPlayers}). Partie annulée.`);
      this.end();
    });
  }

  addPlayer(jid, name, dm) {
    this.players.set(jid, { jid, name: name || null, dm: dm || jid, role: 'citizen', alive: true, idle: 0, excluded: false });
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
    if (this.busy(jid)) {
      this.send(`${tag(jid)}, tu joues déjà une partie de Mafia dans un autre groupe.`, [jid]);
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

  // ───────────── Distribution des rôles ─────────────
  async start() {
    if (this.phase !== 'WAITING') return false;
    if (this.players.size < this.minPlayers) {
      this.send(`😕 Il faut au moins ${this.minPlayers} joueurs (${this.players.size} inscrit${this.players.size > 1 ? 's' : ''}).`);
      return false;
    }
    this.phase = 'STARTING';
    this.clearTimer();
    this.order = [...this.players.keys()];
    const shuffled = [...this.order];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(this.rand() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const roles = Array(mafiaCount(shuffled.length)).fill('mafia');
    if (!this.simple) roles.push('detective', 'doctor');
    shuffled.forEach((j, i) => (this.players.get(j).role = roles[i] || 'citizen'));
    this.send('🔀 J’envoie les rôles *en privé*…');

    const mafia = this.order.filter((j) => this.players.get(j).role === 'mafia');
    const failed = [];
    for (const jid of this.order) {
      const p = this.players.get(jid);
      let text = `Tu es : *${ROLES[p.role]}*\n`;
      if (p.role === 'mafia') {
        const mates = mafia.filter((j) => j !== jid);
        text += mates.length ? `Tes complices : ${mates.map((j) => this.label(j)).join(', ')}.` : 'Tu agis seul.';
        text += '\nChaque nuit, choisis une victime.';
      } else if (p.role === 'detective') text += 'Chaque nuit, vérifie si un joueur appartient à la Mafia.';
      else if (p.role === 'doctor') text += 'Chaque nuit, protège un joueur (pas le même deux nuits de suite).';
      else text += 'Trouve les mafieux et vote contre eux.';
      if (!(await this.deliver(p.dm, text))) failed.push(jid);
      if (this.phase !== 'STARTING') return false;
    }
    if (failed.length) {
      this.send(
        `⚠️ Impossible d’envoyer le message privé à ${failed.map(tag).join(', ')}.\n` +
          `Partie annulée. Écrivez d’abord un message privé au bot, puis relancez avec *.mafia*.`,
        failed,
      );
      this.end();
      return false;
    }
    this.send(
      `📨 Rôles envoyés ! ${mafia.length} mafieux se cache${mafia.length > 1 ? 'nt' : ''} parmi vous.\n\n${this.list(this.order)}\n\n` +
        `⚠️ Un joueur éliminé ne parle plus. Ne pas voter ${this.cfg.maxIdle} fois de suite = exclu.`,
      this.order,
    );
    this.night();
    return true;
  }

  // ───────────── Nuit ─────────────
  night() {
    this.day++;
    this.step++;
    if (this.day > this.cfg.maxDays) {
      this.end();
      return void this.send('⌛ La partie dure trop longtemps : match nul, aucun XP.');
    }
    this.phase = 'NIGHT';
    this.poll = null;
    this.pending = new Map();
    const alive = this.alive();
    for (const jid of alive) {
      const { role } = this.players.get(jid);
      let choices = null;
      if (role === 'mafia') choices = alive.filter((j) => this.players.get(j).role !== 'mafia');
      else if (role === 'detective') choices = alive.filter((j) => j !== jid);
      else if (role === 'doctor') choices = alive.filter((j) => j !== this.lastProtected);
      if (choices?.length) this.pending.set(jid, { role, choices, target: null, poll: null });
    }
    this.send(`🌙 *NUIT ${this.day}* — le village dort (${sec(this.cfg.nightMs)} s au maximum).\nLes rôles secrets : regardez vos messages privés.`);
    this.after(this.cfg.nightMs, () => this.resolveNight());
    for (const [jid, action] of this.pending) void this.promptNight(jid, action, this.step);
  }

  async promptNight(jid, action, step) {
    const dm = this.players.get(jid).dm;
    const question = { mafia: '🔪 Qui éliminer ?', detective: '🔎 Qui vérifier ?', doctor: '💉 Qui protéger ?' }[action.role];
    const lines = action.choices.map((j) => this.label(j)).join('\n');
    await this.deliver(dm, `${question}\n\n${lines}\n\nRéponds au sondage ou envoie juste le *numéro*.`);
    if (step !== this.step || this.phase !== 'NIGHT' || action.target) return;
    const poll = await this.makePoll(dm, question, action.choices);
    if (step === this.step) action.poll = poll;
  }

  /** Action de nuit ; le premier choix est définitif. */
  act(jid, target) {
    const action = this.phase === 'NIGHT' ? this.pending.get(jid) : null;
    if (!action || action.target || !action.choices.includes(target)) return false;
    action.target = target;
    const dm = this.players.get(jid).dm;
    if (action.role === 'detective') {
      const guilty = this.players.get(target).role === 'mafia';
      void this.deliver(dm, `🔎 ${this.label(target)} : ${guilty ? '*fait partie de la Mafia* 🔪' : '*n’est pas* de la Mafia ✅'}`);
    } else void this.deliver(dm, `✅ Choix enregistré : ${this.label(target)}`);
    if ([...this.pending.values()].every((a) => a.target)) this.resolveNight();
    return true;
  }

  /** Message privé d'un joueur : un simple numéro. */
  dmMessage(jid, text) {
    const t = String(text || '').trim();
    if (this.phase !== 'NIGHT' || !/^\d{1,2}$/.test(t)) return false;
    return this.act(jid, this.order[Number(t) - 1]);
  }

  /** Retrouve un joueur à partir des identifiants (numéro ou @lid) d'un message privé. */
  findPlayer(ids) {
    const key = (j) => String(j || '').replace(/:\d+@/, '@');
    const set = new Set(ids.filter(Boolean).map(key));
    return [...this.players.values()].find((p) => set.has(key(p.jid)) || set.has(key(p.dm)))?.jid || null;
  }

  resolveNight() {
    if (this.phase !== 'NIGHT') return;
    this.clearTimer();
    const actions = [...this.pending.values()];
    const count = new Map();
    for (const a of actions) if (a.role === 'mafia' && a.target) count.set(a.target, (count.get(a.target) || 0) + 1);
    const max = Math.max(0, ...count.values());
    const top = [...count].filter(([, n]) => n === max).map(([j]) => j);
    const victim = top.length ? top[Math.floor(this.rand() * top.length)] : null;
    const saved = actions.find((a) => a.role === 'doctor')?.target || null;
    this.lastProtected = saved;

    const dead = victim && victim !== saved ? victim : null;
    if (dead) this.players.get(dead).alive = false;
    this.send(
      dead
        ? `☀️ *JOUR ${this.day}*\n💀 ${tag(dead)} a été éliminé cette nuit. C’était : *${ROLES[this.players.get(dead).role]}*.`
        : `☀️ *JOUR ${this.day}*\n😮‍💨 Personne n’est mort cette nuit.`,
      dead ? [dead] : [],
    );
    if (!this.checkWin()) this.openVote();
  }

  // ───────────── Jour ─────────────
  openVote() {
    this.phase = 'VOTING';
    this.step++;
    this.votes = new Map();
    this.poll = null;
    const alive = this.alive();
    this.send(
      `🧠 *Réfléchissez bien !* Qui fait partie de la Mafia ?\n\n${this.list(alive)}\n\n` +
        `Discutez et répondez au sondage (${sec(this.cfg.voteMs)} s). *Le premier choix est définitif.*`,
      alive,
    );
    this.after(this.cfg.voteMs, () => this.tally());
    const step = this.step;
    void this.makePoll(this.groupId, 'Qui éliminer ?', alive).then((poll) => {
      if (step !== this.step || this.phase !== 'VOTING') return;
      this.poll = poll;
      if (!poll) this.send('⚠️ Sondage indisponible : votez avec *.vote numéro*.');
    });
  }

  vote(voter, target) {
    if (this.phase !== 'VOTING' || !this.players.get(voter)?.alive) return false; // morts et non-joueurs ignorés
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
    if (!this.players.get(jid)?.alive) {
      this.send(`${tag(voter)}, choix invalide.`, [voter]);
      return false;
    }
    this.votes.set(voter, jid);
    this.send(`🗳️ Vote de ${tag(voter)} enregistré (${this.votes.size}/${this.alive().length}).`, [voter]);
    if (this.votes.size === this.alive().length) this.tally();
    return true;
  }

  /** Vote reçu par un sondage (groupe le jour, privé la nuit). */
  pollVote(jid, update, ids) {
    const night = this.phase === 'NIGHT' ? this.pending.get(jid) : null;
    const poll = night ? night.poll : this.phase === 'VOTING' ? this.poll : null;
    if (!poll || !this.players.get(jid)?.alive || update?.pollCreationMessageKey?.id !== poll.id) return false;
    const hashes = decryptVote({ vote: update.vote, secret: poll.secret, pollId: poll.id, ...ids });
    if (!hashes) {
      this.log.warn?.('[mafia] vote de sondage illisible.');
      return false;
    }
    const target = poll.options.get(hashes[0]);
    if (!target) return false;
    if (night) return this.act(jid, target);
    return this.votes.get(jid) === target ? false : this.vote(jid, target);
  }

  tally() {
    if (this.phase !== 'VOTING') return;
    this.clearTimer();
    const alive = this.alive();
    const idlers = [];
    for (const j of alive) {
      const p = this.players.get(j);
      p.idle = this.votes.has(j) ? 0 : p.idle + 1;
      if (p.idle >= this.cfg.maxIdle) idlers.push(j);
    }
    if (idlers.length === alive.length) {
      this.end();
      return void this.send('😴 Personne ne joue : partie annulée, aucun XP.');
    }
    const count = new Map();
    for (const t of this.votes.values()) count.set(t, (count.get(t) || 0) + 1);
    const max = Math.max(0, ...count.values());
    const top = [...count].filter(([, n]) => n === max).map(([j]) => j);
    if (top.length === 1) {
      const p = this.players.get(top[0]);
      p.alive = false;
      this.send(`⚖️ Le village élimine ${tag(p.jid)}. C’était : *${ROLES[p.role]}*.`, [p.jid]);
    } else this.send(max ? '⚖️ Égalité : personne n’est éliminé.' : '⚖️ Aucun vote : personne n’est éliminé.');

    for (const j of idlers) {
      const p = this.players.get(j);
      p.excluded = true;
      if (!p.alive) continue;
      p.alive = false;
      this.send(`🚷 ${tag(j)} est exclu pour inactivité. C’était : *${ROLES[p.role]}*.`, [j]);
    }
    if (!this.checkWin()) this.night();
  }

  // ───────────── Fin ─────────────
  checkWin() {
    const alive = this.alive();
    const mafia = alive.filter((j) => this.players.get(j).role === 'mafia').length;
    if (!mafia) void this.finish('citizens');
    else if (mafia >= alive.length - mafia) void this.finish('mafia');
    else return false;
    return true;
  }

  async finish(winner) {
    if (this.phase === 'ENDED') return;
    this.end();
    const all = this.order.map((j) => this.players.get(j));
    const won = (p) => (p.role === 'mafia') === (winner === 'mafia');
    const withXp = this.xp.isEnabled(this.groupId);
    const gains = [];
    const rankRows = [];
    if (withXp) {
      for (const p of all) {
        if (p.excluded) continue;
        try {
          let n = this.xp.award(this.groupId, p.jid, this.cfg.xpParticipation);
          if (won(p)) n += this.xp.award(this.groupId, p.jid, winner === 'mafia' ? this.cfg.xpMafiaWin : this.cfg.xpWin);
          n += (await this.xp.recordParticipation(this.groupId, p.jid, p.name, { won: won(p) })).bonus;
          gains.push(`${tag(p.jid)} +${n} XP`);
        } catch (e) {
          this.log.error?.('[mafia] enregistrement XP échoué :', e?.message);
        }
        if (won(p)) rankRows.push({ group_id: this.groupId, user_id: p.jid, period: MAFIA_RANK_PERIOD, xp: winner === 'mafia' ? 2 : 1 });
      }
      if (rankRows.length) {
        try {
          await this.store.addXp(rankRows);
        } catch (e) {
          this.log.error?.('[mafia] classement non enregistré :', e?.message);
        }
      }
    }
    this.send(
      `${banner('🕵️', 'FIN DE LA PARTIE')}\n\n` +
        `🏆 *${winner === 'mafia' ? 'La Mafia prend le village !' : 'Les citoyens ont éliminé la Mafia !'}*\n\n` +
        `${all.map((p) => `${p.alive ? '🟢' : '💀'} ${tag(p.jid)} : ${ROLES[p.role]}`).join('\n')}\n` +
        (withXp ? `${LINE}\n${gains.join('\n')}` : '\nℹ️ XP désactivé dans ce groupe (*.xp on*).'),
      this.order,
    );
  }

  stop() {
    if (this.phase === 'ENDED') return;
    this.end();
    this.send('🛑 Partie de Mafia arrêtée. Aucun XP n’est accordé.');
  }

  info() {
    const names = { WAITING: 'inscriptions', STARTING: 'distribution des rôles', NIGHT: `nuit ${this.day}`, VOTING: `vote du jour ${this.day}`, ENDED: 'terminée' };
    const jids = this.order.length ? this.order : [...this.players.keys()];
    const list = jids.map((j) => `${this.players.get(j).alive ? '🟢' : '💀'} ${tag(j)}`).join('\n');
    this.send(`🕵️ *MAFIA* — ${names[this.phase]}\n${list}\n👑 Créateur : ${tag(this.host)}`, jids);
  }
}

export function formatMafiaRanking(rows) {
  const lines = rows.map((r, i) => `${MEDALS[i] || `*${i + 1}.*`} ${tag(r.user_id)} — *${r.xp}* pt${r.xp > 1 ? 's' : ''}`);
  return `${banner('🕵️', 'CLASSEMENT MAFIA')}\n\n${lines.join('\n')}\n\n_Victoire citoyenne : 1 pt · victoire de la Mafia : 2 pts_`;
}

// Bataille royale « Devine le perso ».
// Règle centrale : une fois la partie lancée, TOUT message d'un joueur vivant est une tentative de réponse.
import { judge } from '../core/text.js';
import { banner, LINE } from '../core/style.js';

export const BR_DEFAULTS = {
  lobbyMs: 75_000,
  startDelayMs: 6_000,
  minPlayers: 3,
  maxPlayers: 30,
  lives: 3,
  maxLives: 5,
  hintMs: 15_000,
  hintMsFinal: 10_000, // quand il ne reste que 2 joueurs
  betweenMs: 5_000,
  maxRounds: 15,
  attemptGapMs: 2_000, // anti-spam : une tentative toutes les 2 s par joueur
  maxAnswerLen: 50, // au-delà, le message n'est pas pris pour une réponse
  pointsPerHint: [5, 4, 3, 2, 1],
  heartEvery: 5, // un cœur bonus tous les 5 points de partie
  xpPlace: [30, 20, 10],
  xpCorrect: 2,
  xpParticipation: 3,
  idleWarnAfter: 2, // manches sans tentative (sans que personne ne trouve) avant l'avertissement ; ensuite -1 ❤️ par manche
  maxEmptyRounds: 3, // manches d'affilée sans aucune tentative de personne : la partie s'arrête
};

const tag = (jid) => `@${jid.split('@')[0].split(':')[0]}`;
const hearts = (n) => '❤️'.repeat(Math.max(0, n));
const MEDALS = ['🥇', '🥈', '🥉'];

function shuffle(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export class BattleRoyale {
  constructor({ groupId, send, xp, persos, label = '', cfg = {}, now = Date.now, timers = globalThis, rand = Math.random, log = console, onEnd = () => {} }) {
    this.groupId = groupId;
    this.consumesAll = true; // pendant la partie, tout message d'un joueur vivant est une tentative
    this._send = send;
    this.xp = xp;
    this.label = label;
    this.cfg = { ...BR_DEFAULTS, ...cfg };
    this.now = now;
    this.timers = timers;
    this.log = log;
    this.onEnd = onEnd;
    this.rand = rand;
    this.emptyRounds = 0;
    this.deck = shuffle([...persos], rand);
    this.maxRounds = Math.min(this.cfg.maxRounds, this.deck.length);
    this.phase = 'lobby'; // lobby | running | ended
    this.players = new Map();
    this.round = 0;
    this.outSeq = 0;
    this.current = null;
    this.timer = null;
    this.host = null;
  }

  send(text, jids = []) {
    try {
      const r = this._send(text, jids);
      if (r?.catch) r.catch((e) => this.log.error?.('[br] envoi échoué :', e?.message));
    } catch (e) {
      this.log.error?.('[br] envoi échoué :', e?.message);
    }
  }

  after(ms, fn) {
    if (this.timer) this.timers.clearTimeout(this.timer);
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      if (this.phase === 'ended') return;
      try {
        fn();
      } catch (e) {
        this.log.error?.('[br] erreur de minuterie :', e);
      }
    }, ms);
    this.timer?.unref?.();
  }

  alive() {
    return [...this.players.values()].filter((p) => !p.out);
  }

  /** Nombre de joueurs en vie à partir duquel la partie s'arrête (0 en partie solo de test). */
  get stopAt() {
    return this.players.size > 1 ? 1 : 0;
  }

  /** Vrai si ce message doit être traité comme une tentative de réponse. */
  handles(jid) {
    const p = this.players.get(jid);
    return this.phase === 'running' && !!p && !p.out;
  }

  // ───────────── Inscriptions ─────────────
  open(hostJid, hostName) {
    this.host = hostJid;
    this.addPlayer(hostJid, hostName);
    const c = this.cfg;
    this.send(
      `⚔️ *BATAILLE ROYALE — Devine le perso*${this.label ? ` · ${this.label}` : ''}\n\n` +
        `Tape *.join* pour participer (${Math.round(c.lobbyMs / 1000)} s, minimum ${c.minPlayers} joueurs).\n\n` +
        `❤️ Tout le monde démarre avec ${c.lives} cœurs.\n` +
        `💡 5 indices par personnage : plus tu trouves tôt, plus tu gagnes de points.\n` +
        `🎁 Tous les ${c.heartEvery} points = 1 cœur bonus (max ${c.maxLives}).\n\n` +
        `> ⚠️ *RÈGLE : une fois la partie lancée, TOUT message d'un joueur inscrit est une tentative de réponse. Mauvaise réponse = -1 ❤️.* (Les participants..!)Ne discutez pas dans le groupe pendant la partie !`,
      [hostJid],
    );
    this.after(c.lobbyMs, () => this.begin());
  }

  addPlayer(jid, name) {
    if (this.phase !== 'lobby' || this.players.has(jid)) return false;
    if (this.players.size >= this.cfg.maxPlayers) {
      this.send('🚫 La partie est complète.');
      return false;
    }
    this.players.set(jid, { jid, name: name || tag(jid), lives: this.cfg.lives, points: 0, heartsGranted: 0, correct: 0, attempts: 0, idle: 0, draw: this.rand(), out: false, outAt: 0, lastAttempt: 0 });
    return true;
  }

  join(jid, name) {
    if (this.phase !== 'lobby') return;
    if (this.addPlayer(jid, name)) this.send(`✅ ${tag(jid)} est inscrit (${this.players.size} joueur${this.players.size > 1 ? 's' : ''}).`, [jid]);
  }

  forceStart() {
    if (this.phase !== 'lobby') return false;
    this.begin();
    return true;
  }

  stop() {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    if (this.timer) this.timers.clearTimeout(this.timer);
    this.send('🛑 Partie annulée. Aucun XP n’est accordé.');
    this.onEnd();
  }

  // ───────────── Déroulement ─────────────
  begin() {
    if (this.phase !== 'lobby') return;
    if (this.players.size < this.cfg.minPlayers) {
      this.phase = 'ended';
      this.send(`😕 Pas assez de joueurs (${this.players.size}/${this.cfg.minPlayers}). Partie annulée.`);
      this.onEnd();
      return;
    }
    this.phase = 'running';
    const list = [...this.players.keys()];
    this.send(
      `🔥 *C'est parti !* ${list.length} joueurs, ${this.maxRounds} manches maximum.\n\n` +
        `⚠️ *Rappel : TOUT message d'un joueur est une réponse. Mauvaise réponse = -1 ❤️.*\n` +
        `Première manche dans ${Math.round(this.cfg.startDelayMs / 1000)} s…`,
      list,
    );
    this.after(this.cfg.startDelayMs, () => this.nextRound());
  }

  nextRound() {
    const alive = this.alive();
    if (alive.length <= this.stopAt || this.round >= this.maxRounds || !this.deck.length) return void this.finish();
    this.round++;
    const perso = this.deck.pop();
    this.current = { perso, hint: 0, tried: new Set() };
    const where = [perso.categorie, perso.univers].filter(Boolean).join(' · ');
    this.send(`🎯 *Manche ${this.round}/${this.maxRounds}* — ${alive.length} joueurs en vie${where ? `\n📂 ${where}` : ''}`);
    this.showHint();
  }

  showHint() {
    const c = this.current;
    if (!c) return;
    c.hint++;
    const total = c.perso.indices.length;
    const pts = this.cfg.pointsPerHint[Math.min(c.hint - 1, this.cfg.pointsPerHint.length - 1)];
    this.send(`💡 *Indice ${c.hint}/${total}* (vaut ${pts} pt${pts > 1 ? 's' : ''})\n${c.perso.indices[c.hint - 1]}`);
    const wait = this.alive().length <= 2 ? this.cfg.hintMsFinal : this.cfg.hintMs;
    this.after(wait, () => (c.hint < total ? this.showHint() : this.timeout()));
  }

  timeout() {
    const c = this.current;
    if (!c) return;
    this.current = null;
    this.emptyRounds = c.tried.size === 0 ? this.emptyRounds + 1 : 0;

    // Anti-passivité : celui qui ne tente rien alors que personne ne trouve finit par perdre des cœurs.
    const warned = [];
    const hit = [];
    const dead = [];
    let seq = null;
    for (const p of this.alive()) {
      if (c.tried.has(p.jid)) continue;
      p.idle++;
      if (p.idle > this.cfg.idleWarnAfter) {
        p.lives--;
        if (p.lives > 0) hit.push(p);
        else {
          seq ??= ++this.outSeq; // éliminés ensemble = même rang d'élimination
          p.out = true;
          p.outAt = seq;
          dead.push(p);
        }
      } else if (p.idle === this.cfg.idleWarnAfter) warned.push(p);
    }
    const penalty = hit.length + dead.length > 0;
    const lines = [`⏰ Personne n'a trouvé ! C'était *${c.perso.nom}*.${penalty ? '' : ' Aucun cœur perdu.'}`];
    if (warned.length) lines.push(`⚠️ ${warned.map((p) => tag(p.jid)).join(', ')} : ${this.cfg.idleWarnAfter} manches sans tentative. À la prochaine manche sans réponse de ta part : -1 ❤️. Tente ta chance !`);
    for (const p of hit) lines.push(`💤 ${tag(p.jid)} : inactif, -1 ❤️ (il te reste ${hearts(p.lives)})`);
    for (const p of dead) lines.push(`💀 ${tag(p.jid)} est *éliminé* pour inactivité !`);
    this.send(lines.join('\n'), [...warned, ...hit, ...dead].map((p) => p.jid));

    if (this.alive().length <= this.stopAt) return void this.after(2_000, () => void this.finish());
    if (this.emptyRounds >= this.cfg.maxEmptyRounds) {
      this.send(`😴 Personne ne joue depuis ${this.emptyRounds} manches : fin de la partie.`);
      return void this.after(2_000, () => void this.finish());
    }
    this.after(this.cfg.betweenMs, () => this.nextRound());
  }

  onMessage(jid, text) {
    if (!this.handles(jid) || !this.current) return;
    const p = this.players.get(jid);
    const t = String(text || '').trim();
    if (!t || t.length > this.cfg.maxAnswerLen) return;
    const ts = this.now();
    if (ts - p.lastAttempt < this.cfg.attemptGapMs) return;
    p.lastAttempt = ts;
    p.attempts++;
    p.idle = 0;
    this.current.tried.add(jid);

    const verdict = judge(t, this.current.perso);
    if (verdict === 'exact') return this.solve(p);
    if (verdict === 'close') return void this.send(`🤏 Presque, ${tag(jid)} ! Vérifie l'orthographe (aucun cœur perdu).`, [jid]);

    p.lives--;
    if (p.lives > 0) return void this.send(`❌ ${tag(jid)} : mauvaise réponse (-1 ❤️). Il te reste ${hearts(p.lives)}`, [jid]);

    p.out = true;
    p.outAt = ++this.outSeq;
    this.send(`💀 ${tag(jid)} est *éliminé* !`, [jid]);
    if (this.alive().length <= this.stopAt) {
      const c = this.current;
      this.current = null;
      this.send(`La réponse était *${c.perso.nom}*.`);
      this.after(2_000, () => void this.finish());
    }
  }

  solve(p) {
    const c = this.current;
    this.current = null;
    this.emptyRounds = 0;
    const pts = this.cfg.pointsPerHint[Math.min(c.hint - 1, this.cfg.pointsPerHint.length - 1)];
    p.points += pts;
    p.correct++;
    let extra = '';
    const earned = Math.floor(p.points / this.cfg.heartEvery) - p.heartsGranted;
    if (earned > 0) {
      p.heartsGranted += earned;
      const gain = Math.min(earned, this.cfg.maxLives - p.lives);
      if (gain > 0) {
        p.lives += gain;
        extra = `\n🎁 Cœur bonus ! ${hearts(p.lives)}`;
      }
    }
    this.send(`🎉 ${tag(p.jid)} a trouvé *${c.perso.nom}* à l'indice ${c.hint} : +${pts} pt${pts > 1 ? 's' : ''} (total ${p.points}).${extra}`, [p.jid]);
    this.after(this.cfg.betweenMs, () => this.nextRound());
  }

  // ───────────── Fin de partie ─────────────
  /** Critères de classement, dans l'ordre. Égalité sur tous = tirage au sort (p.draw, fixé à l'inscription). */
  key(p) {
    return [p.lives, p.points, p.correct, p.attempts];
  }

  ranking() {
    const cmp = (a, b) => {
      const ka = this.key(a);
      const kb = this.key(b);
      for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return kb[i] - ka[i];
      return b.draw - a.draw;
    };
    const alive = this.alive().sort(cmp);
    const out = [...this.players.values()].filter((p) => p.out).sort((a, b) => b.outAt - a.outAt || cmp({ ...a, lives: 0 }, { ...b, lives: 0 }));
    return [...alive, ...out];
  }

  async finish() {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    if (this.timer) this.timers.clearTimeout(this.timer);
    this.current = null;
    const rank = this.ranking();
    const withXp = this.xp.isEnabled(this.groupId);
    const lines = [];
    for (let i = 0; i < rank.length; i++) {
      const p = rank[i];
      let gained = 0;
      const active = p.attempts > 0; // aucun XP pour qui n'a jamais tenté une réponse (évite de gagner en dormant)
      if (withXp && active) {
        try {
          gained += this.xp.award(this.groupId, p.jid, this.cfg.xpPlace[i] || 0);
          gained += this.xp.award(this.groupId, p.jid, p.correct * this.cfg.xpCorrect);
          gained += this.xp.award(this.groupId, p.jid, this.cfg.xpParticipation);
          const r = await this.xp.recordParticipation(this.groupId, p.jid, p.name, { won: i === 0 && !p.out });
          gained += r.bonus;
        } catch (e) {
          this.log.error?.('[br] enregistrement XP échoué :', e?.message);
        }
      }
      if (i < 10) {
        const score = `${p.points} pt${p.points > 1 ? 's' : ''} · ${p.correct} bonne${p.correct > 1 ? 's' : ''} réponse${p.correct > 1 ? 's' : ''}${p.out ? ' · 💀' : ` · ${hearts(p.lives)}`}`;
        const xpTxt = withXp ? (active ? ` · *+${gained} XP*` : ' · inactif, pas d’XP') : '';
        lines.push(`${MEDALS[i] || `*${i + 1}.*`} ${tag(p.jid)}\n      ${score}${xpTxt}`);
      }
    }
    const top = rank[0];
    const second = rank[1];
    const tie = !!second && top.out === second.out && (top.out ? top.outAt === second.outAt : true) && this.key(top).every((v, i) => v === this.key(second)[i]);
    const aliveCount = this.alive().length;
    let headline;
    if (top.out) headline = `Plus personne en vie. Meilleur classement : ${tag(top.jid)}`;
    else if (aliveCount === 1) headline = `Bravo ${tag(top.jid)}, survivant de la partie !`;
    else headline = `Bravo ${tag(top.jid)}, vainqueur de la partie (${top.lives} ❤️, ${top.points} pt${top.points > 1 ? 's' : ''}) !`;
    if (tie) headline += '\n🎲 Égalité parfaite : le vainqueur a été tiré au sort.';
    const note = withXp ? '' : '\n\nℹ️ XP désactivé dans ce groupe : un admin peut l’activer avec *.xp on*.';
    this.send(`${banner('🏆', 'FIN DE LA BATAILLE ROYALE')}\n\n👑 ${headline}\n\n${LINE}\n${lines.join('\n')}\n${LINE}${note}`, rank.slice(0, 10).map((p) => p.jid));
    this.onEnd();
  }
}

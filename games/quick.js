// Jeux rapides : « le premier qui trouve gagne ». Un moteur commun (QuickGame) + un « kind » par jeu.
// Contrairement à la bataille royale, personne ne s'inscrit et un message qui n'est pas une réponse est simplement ignoré.
import { judge, norm } from '../core/text.js';
import { scramble } from '../core/words.js';
import { banner, LINE } from '../core/style.js';

export const QG_DEFAULTS = { betweenMs: 4_000, lastRoundMs: 1_500, attemptGapMs: 800, xpWin: 10, xpParticipation: 3 };

const tag = (jid) => `@${jid.split('@')[0].split(':')[0]}`;
const MEDALS = ['🥇', '🥈', '🥉'];
const pick = (arr, rand) => arr[Math.floor(rand() * arr.length)];

export class QuickGame {
  constructor({ groupId, send, xp, kind, rounds, label = '', starter, cfg = {}, now = Date.now, timers = globalThis, rand = Math.random, log = console, onEnd = () => {} }) {
    this.groupId = groupId;
    this._send = send;
    this.xp = xp;
    this.kind = kind;
    this.label = label;
    this.host = starter;
    this.cfg = { ...QG_DEFAULTS, ...cfg };
    this.now = now;
    this.timers = timers;
    this.rand = rand;
    this.log = log;
    this.onEnd = onEnd;
    this.rounds = Math.max(1, Math.min(rounds ?? kind.defaultRounds, kind.maxRounds));
    this.consumesAll = false; // les messages qui ne sont pas des réponses restent des messages normaux
    this.phase = 'lobby';
    this.round = 0;
    this.current = null;
    this.scores = new Map();
    this.participants = new Set();
    this.last = new Map();
    this.slots = {};
  }

  send(text, jids = []) {
    try {
      const r = this._send(text, jids);
      if (r?.catch) r.catch((e) => this.log.error?.('[quick] envoi échoué :', e?.message));
    } catch (e) {
      this.log.error?.('[quick] envoi échoué :', e?.message);
    }
  }

  after(slot, ms, fn) {
    if (this.slots[slot]) this.timers.clearTimeout(this.slots[slot]);
    const t = this.timers.setTimeout(() => {
      this.slots[slot] = null;
      if (this.phase === 'ended') return;
      try {
        fn();
      } catch (e) {
        this.log.error?.('[quick] erreur de minuterie :', e);
      }
    }, ms);
    t?.unref?.();
    this.slots[slot] = t;
  }

  clearTimers() {
    for (const t of Object.values(this.slots)) if (t) this.timers.clearTimeout(t);
    this.slots = {};
  }

  handles() {
    return this.phase === 'running' && !!this.current;
  }

  start() {
    this.phase = 'running';
    this.nextRound();
  }

  nextRound() {
    if (this.round >= this.rounds) return void this.finish();
    const cur = this.kind.round({ index: this.round + 1, rand: this.rand });
    if (!cur) return void this.finish(); // plus de questions disponibles
    this.round++;
    this.current = cur;
    this.send(`${this.rounds > 1 ? `🎯 *Manche ${this.round}/${this.rounds}*\n` : ''}${cur.prompt}`);
    if (cur.hint && cur.hintMs) {
      this.after('hint', cur.hintMs, () => {
        const h = this.current === cur ? cur.hint() : null;
        if (h) this.send(h);
      });
    }
    this.after('round', cur.ms, () => this.closeRound(`⏰ Temps écoulé ! ${cur.reveal()}`));
  }

  closeRound(text, mentions = []) {
    if (!this.current) return;
    this.current = null;
    this.clearTimers();
    this.send(text, mentions);
    this.after('next', this.round >= this.rounds ? this.cfg.lastRoundMs : this.cfg.betweenMs, () => this.nextRound());
  }

  /** Retourne vrai si le message était une réponse (il ne compte alors pas comme message simple). */
  onMessage(jid, text) {
    const cur = this.current;
    if (this.phase !== 'running' || !cur) return false;
    const t = String(text || '');
    if (!cur.looks(t)) return false;
    const ts = this.now();
    if (ts - (this.last.get(jid) || 0) < this.cfg.attemptGapMs) return true; // trop rapide : ignoré
    const r = cur.check(t, jid);
    if (r.reply) this.send(r.reply);
    if (!r.attempt && !r.win) return false;
    this.last.set(jid, ts);
    if (r.participates ?? true) this.participants.add(jid);
    if (r.bonusXp) this.xp.award(this.groupId, jid, r.bonusXp);
    if (r.win) this.win(jid, r, cur);
    else if (r.end) this.closeRound(r.end);
    return true;
  }

  win(jid, r, cur) {
    this.participants.add(jid);
    this.scores.set(jid, (this.scores.get(jid) || 0) + 1);
    const granted = this.xp.award(this.groupId, jid, this.cfg.xpWin);
    const extra = cur.after?.();
    this.closeRound(
      `🏆 ${tag(jid)} ${r.found || 'a trouvé !'}${this.xp.isEnabled(this.groupId) ? ` (+${granted} XP)` : ''}${extra ? `\n${extra}` : ''}`,
      [jid],
    );
  }

  async finish() {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    this.clearTimers();
    this.current = null;
    const withXp = this.xp.isEnabled(this.groupId);
    const ranking = [...this.scores].sort((a, b) => b[1] - a[1]);
    const best = ranking[0]?.[1] ?? 0;
    if (withXp) {
      for (const jid of this.participants) {
        try {
          this.xp.award(this.groupId, jid, this.cfg.xpParticipation);
          await this.xp.recordParticipation(this.groupId, jid, null, { won: best > 0 && (this.scores.get(jid) || 0) === best });
        } catch (e) {
          this.log.error?.('[quick] enregistrement XP échoué :', e?.message);
        }
      }
    }
    if (this.rounds > 1 && this.participants.size) {
      const lines = ranking.slice(0, 10).map(([jid, n], i) => `${MEDALS[i] || `*${i + 1}.*`} ${tag(jid)} — *${n}* victoire${n > 1 ? 's' : ''}`);
      this.send(
        `${banner('🏁', `FIN · ${this.kind.title.toUpperCase()}`)}\n\n${lines.length ? lines.join('\n') : 'Personne n’a marqué de point.'}\n${LINE}${withXp ? '' : '\nℹ️ XP désactivé dans ce groupe : un admin peut l’activer avec *.xp on*.'}`,
        ranking.slice(0, 10).map(([jid]) => jid),
      );
    }
    this.onEnd();
  }

  stop() {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    this.clearTimers();
    this.current = null;
    this.send('🛑 Jeu arrêté.');
    this.onEnd();
  }
}

// ───────────────────────────── Les jeux ─────────────────────────────

export function scrambleKind({ bank, category = 'general' }) {
  const pool = bank.lists[category] || [];
  const used = new Set();
  return {
    key: 'melange',
    title: 'Mot mélangé',
    defaultRounds: 3,
    maxRounds: 10,
    size: pool.length,
    round({ rand }) {
      const free = pool.filter((w) => !used.has(w));
      if (!free.length) return null;
      const word = pick(free, rand);
      used.add(word);
      const wn = norm(word);
      const valid = new Set(bank.anagrams.get(bank.sortLetters(word)) || [wn]);
      const letters = scramble(word, bank, rand);
      return {
        prompt: `🔤 *Mot mélangé*${category !== 'general' ? ` · ${category}` : ''}\nRemets les lettres dans l'ordre :\n\n*${[...letters].join(' ')}*\n(${wn.length} lettres)`,
        ms: 45_000,
        hintMs: 20_000,
        hint: () => `💡 Indice : ça commence par *${word[0].toUpperCase()}*`,
        looks: (t) => /^\S+$/.test(t.trim()) && /^[a-z]+$/.test(norm(t)) && norm(t).length === wn.length,
        check: (t) => (valid.has(norm(t)) ? { attempt: true, win: true, found: `a trouvé *${t.trim().toLowerCase()}* !` } : { attempt: true }),
        reveal: () => `C'était *${word}*.`,
      };
    },
  };
}

export function numberKind() {
  return {
    key: 'chiffre',
    title: 'Chiffre mystère',
    defaultRounds: 1,
    maxRounds: 1,
    size: 1,
    round({ rand }) {
      const secret = 1 + Math.floor(rand() * 100);
      let low = 1;
      let high = 100;
      let tries = 0;
      const guessed = new Set();
      return {
        prompt: "🔢 *Chiffre mystère*\nJ'ai choisi un nombre entre *1* et *100*. Écrivez vos propositions dans le groupe !",
        ms: 120_000,
        hintMs: 50_000,
        hint: () => `💡 Indice : le nombre est *${secret % 2 ? 'impair' : 'pair'}* (entre ${low} et ${high}).`,
        looks: (t) => /^\d{1,3}$/.test(t.trim()),
        check: (t) => {
          const n = Number(t.trim());
          if (n < 1 || n > 100) return { attempt: false };
          if (guessed.has(n)) return { attempt: true };
          guessed.add(n);
          tries++;
          if (n === secret) return { attempt: true, win: true, found: `a trouvé *${secret}* ! (${tries} proposition${tries > 1 ? 's' : ''} au total)` };
          if (n < secret) {
            low = Math.max(low, n + 1);
            return { attempt: true, reply: `🔼 *${n}* : plus grand (entre ${low} et ${high})` };
          }
          high = Math.min(high, n - 1);
          return { attempt: true, reply: `🔽 *${n}* : plus petit (entre ${low} et ${high})` };
        },
        reveal: () => `C'était *${secret}*.`,
      };
    },
  };
}

export function calcKind() {
  return {
    key: 'calcul',
    title: 'Calcul rapide',
    defaultRounds: 3,
    maxRounds: 10,
    size: 1,
    round({ rand, index }) {
      const r = (a, b) => a + Math.floor(rand() * (b - a + 1));
      const level = Math.min(index, 4);
      let expr;
      let ans;
      if (level === 1) {
        const a = r(3, 12);
        const b = r(3, 12);
        expr = `${a} × ${b}`;
        ans = a * b;
      } else if (level === 2) {
        const a = r(3, 12);
        const b = r(3, 12);
        const c = r(2, 30);
        expr = `${a} × ${b} + ${c}`;
        ans = a * b + c;
      } else if (level === 3) {
        const a = r(2, 15);
        const b = r(2, 15);
        const c = r(2, 9);
        expr = `(${a} + ${b}) × ${c}`;
        ans = (a + b) * c;
      } else {
        const a = r(6, 15);
        const b = r(6, 15);
        const c = r(1, a * b - 1);
        expr = `${a} × ${b} − ${c}`;
        ans = a * b - c;
      }
      return {
        prompt: `🧮 *Calcul rapide*\n\n*${expr}*\n\nLe premier qui donne le résultat gagne !`,
        ms: 25_000,
        looks: (t) => /^-?\d{1,7}$/.test(t.trim()),
        check: (t) => (Number(t.trim()) === ans ? { attempt: true, win: true, found: `a trouvé : ${expr} = *${ans}* !` } : { attempt: true }),
        reveal: () => `${expr} = *${ans}*`,
      };
    },
  };
}

export const HANGMAN_MAX_ERRORS = 7;

export function hangmanKind({ bank, category = 'general' }) {
  const pool = bank.lists[category] || [];
  const used = new Set();
  return {
    key: 'pendu',
    title: 'Pendu',
    defaultRounds: 1,
    maxRounds: 1,
    size: pool.length,
    round({ rand }) {
      const free = pool.filter((w) => !used.has(w));
      if (!free.length) return null;
      const word = pick(free, rand);
      used.add(word);
      const chars = [...word.toUpperCase()];
      const base = [...word].map((c) => norm(c)); // une lettre sans accent par caractère
      const wn = base.join('');
      const guessed = new Set();
      const wrong = [];
      let errors = 0;
      const board = () => chars.map((c, i) => (guessed.has(base[i]) ? c : '_')).join(' ');
      const status = () => `*${board()}*\nErreurs : ${errors}/${HANGMAN_MAX_ERRORS}${wrong.length ? ` · fausses : ${wrong.map((w) => w.toUpperCase()).join(', ')}` : ''}`;
      const lost = () => ({ attempt: true, end: `💀 Perdu ! Le mot était *${word}*.` });
      return {
        prompt: `🪢 *Pendu*${category !== 'general' ? ` · ${category}` : ''}\n\n*${board()}*\n(${wn.length} lettres)\n\nPropose une *lettre* ou le *mot entier* (un seul mot par message). ${HANGMAN_MAX_ERRORS} erreurs maximum.`,
        ms: 180_000,
        hintMs: 90_000,
        hint: () => {
          const left = [...new Set(base)].filter((c) => !guessed.has(c));
          if (left.length < 2) return null;
          const c = pick(left, rand);
          guessed.add(c);
          return `💡 Je vous offre une lettre : *${c.toUpperCase()}*\n${status()}`;
        },
        looks: (t) => {
          const s = t.trim();
          if (!s || /\s/.test(s)) return false;
          const n = norm(s);
          return (s.length === 1 && /^[a-z]$/.test(n)) || (/^[a-z]+$/.test(n) && n.length === wn.length);
        },
        check: (t) => {
          const n = norm(t.trim());
          if (n.length === 1 && wn.length !== 1) {
            if (guessed.has(n) || wrong.includes(n)) return { attempt: true };
            if (base.includes(n)) {
              guessed.add(n);
              if (base.every((b) => guessed.has(b))) return { attempt: true, win: true, bonusXp: 1, found: `a complété le mot *${word}* !` };
              return { attempt: true, bonusXp: 1, reply: `✅ *${n.toUpperCase()}* y est !\n${status()}` };
            }
            wrong.push(n);
            errors++;
            return errors >= HANGMAN_MAX_ERRORS ? lost() : { attempt: true, reply: `❌ Pas de *${n.toUpperCase()}*.\n${status()}` };
          }
          if (n === wn) return { attempt: true, win: true, found: `a trouvé le mot *${word}* !` };
          errors++;
          return errors >= HANGMAN_MAX_ERRORS ? lost() : { attempt: true, reply: `❌ Ce n'est pas *${n.toUpperCase()}*.\n${status()}` };
        },
        reveal: () => `Le mot était *${word}*.`,
      };
    },
  };
}

export function quizKind({ questions, category = '' }) {
  const f = norm(category);
  const pool = questions.filter((q) => !f || norm(`${q.categorie || ''} ${q.difficulte || ''}`).includes(f));
  const used = new Set();
  const LETTERS = 'ABCD';
  return {
    key: 'quiz',
    title: 'Quiz',
    defaultRounds: 5,
    maxRounds: 20,
    size: pool.length,
    round({ rand }) {
      const free = pool.filter((q) => !used.has(q));
      if (!free.length) return null;
      const q = pick(free, rand);
      used.add(q);
      const qcm = !!q.choix;
      const answers = [q.reponse, ...q.alias];
      const correct = qcm ? q.choix.findIndex((c) => answers.map(norm).includes(norm(c))) : -1;
      const target = { nom: q.reponse, alias: q.alias };
      const win = { attempt: true, win: true, found: `a trouvé : *${q.reponse}* !` };
      return {
        prompt: `❓ *Quiz*${q.categorie ? ` · ${q.categorie}` : ''}\n\n${q.question}${qcm ? `\n\n${q.choix.map((c, i) => `${LETTERS[i]}) ${c}`).join('\n')}` : ''}`,
        ms: qcm ? 20_000 : 30_000,
        hintMs: qcm ? undefined : 12_000,
        hint: qcm ? undefined : () => `💡 Ça commence par *${q.reponse[0].toUpperCase()}* (${q.reponse.replace(/\s/g, '').length} lettres)`,
        looks: (t) => {
          const s = t.trim();
          if (!s) return false;
          return qcm ? /^[a-d]$/i.test(s) || q.choix.some((c) => norm(c) === norm(s)) : s.length <= 60;
        },
        check: (t) => {
          const s = t.trim();
          if (qcm) {
            const idx = /^[a-d]$/i.test(s) ? LETTERS.indexOf(s.toUpperCase()) : q.choix.findIndex((c) => norm(c) === norm(s));
            if (idx < 0 || idx >= q.choix.length) return { attempt: false };
            return idx === correct ? win : { attempt: true };
          }
          const v = judge(s, target);
          if (v === 'exact') return win;
          if (v === 'close') return { attempt: true, participates: false, reply: '🤏 Presque !' };
          return { attempt: false }; // un message qui n'est pas la réponse reste un message normal
        },
        reveal: () => `La réponse était *${q.reponse}*.${q.explication ? `\nℹ️ ${q.explication}` : ''}`,
        after: () => (q.explication ? `ℹ️ ${q.explication}` : ''),
      };
    },
  };
}

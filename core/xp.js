// Moteur d'XP : compteurs en mémoire, envoyés à la base par lots (jamais une écriture par message).
import { dayKey, prevDayKey, periodKeys } from './time.js';
import { isNonsense } from './nonsense.js';
import { AntiSpam } from './antispam.js';
import { levelFromXp, titleFor } from './levels.js';

export const XP_CONFIG = {
  message: 1000, // XP par message simple valide
  messageIntervalMs: 30_000, // au plus un message payant toutes les 30 s
  messageDailyCap: Infinity, // aucun plafond quotidien sur les messages simples (mettre un nombre pour en remettre un)
  minChars: 3,
  nonsenseStrikeAfter: 3, // messages sans sens d'affilée avant un strike
  gameDailyCap: 300, // plafond quotidien d'XP de jeu (à ajuster)
  dailyBonus: 5, // première partie du jour
  streakPerDay: 2, // série : +2 XP par jour de série (dès 2 jours)
  streakCap: 20,
  flushMs: 45_000,
};

export class XpEngine {
  constructor({ store, cfg = {}, now = () => Date.now(), antispam = new AntiSpam(), log = console } = {}) {
    this.store = store;
    this.cfg = { ...XP_CONFIG, ...cfg };
    this.now = now;
    this.antispam = antispam;
    this.log = log;
    this.buffer = new Map(); // "group|user|period" -> xp
    this.msgState = new Map();
    this.gameState = new Map();
    this.enabled = new Set(); // groupes où l'XP est activé (désactivé par défaut)
    this.timer = null;
    this.totals = new Map(); // "group|user" -> { total, pending } : suit le niveau pour annoncer les passages d'étape
    this.onLevelUp = null; // ({ group, user, from, to, fromTitle, toTitle, titleChanged }) => void
  }

  isEnabled(group) {
    return this.enabled.has(group);
  }

  async load() {
    this.enabled = new Set(await this.store.getEnabledGroups());
  }

  /** Activation manuelle par groupe : la base est mise à jour d'abord, la mémoire ensuite. */
  async setEnabled(group, on) {
    await this.store.setGroupXp(group, on);
    if (on) this.enabled.add(group);
    else this.enabled.delete(group);
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.flush(), this.cfg.flushMs);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  add(group, user, amount, ts = this.now()) {
    if (!this.isEnabled(group)) return;
    for (const period of Object.values(periodKeys(ts))) {
      const k = `${group}|${user}|${period}`;
      this.buffer.set(k, (this.buffer.get(k) || 0) + amount);
    }
    if (amount > 0) this.track(group, user, amount, ts);
  }

  /**
   * Retire de l'XP (pénalité). Jamais en dessous de 0 sur chaque période : on ne retire que ce que le joueur a.
   * Retourne l'XP réellement retiré du total général.
   */
  penalize(group, user, amount, ts = this.now()) {
    // Une pénalité à la fois : deux messages rapides ne doivent pas retirer deux fois le même reste d'XP.
    const run = () => this._penalize(group, user, amount, ts);
    const p = (this.penalties = (this.penalties || Promise.resolve()).then(run, run));
    return p;
  }

  async _penalize(group, user, amount, ts) {
    if (!this.isEnabled(group) || !(amount > 0)) return 0;
    await this.flush(); // l'XP en attente compte
    const keys = periodKeys(ts);
    const cur = await this.store.getUserXp(group, user, Object.values(keys));
    const rows = [];
    let lost = 0;
    for (const k of Object.values(keys)) {
      const take = Math.min(amount, Math.max(0, cur[k] || 0));
      if (take <= 0) continue;
      rows.push({ group_id: group, user_id: user, period: k, xp: -take });
      if (k === keys.all) lost = take;
    }
    if (rows.length) await this.store.addXp(rows);
    const st = this.totals.get(`${group}|${user}`);
    if (st && st.total != null) st.total -= lost; // le suivi de niveau reste juste
    return lost;
  }

  /** Détecte un passage de niveau. Le total est chargé de la base une seule fois par joueur, puis suivi en mémoire. */
  track(group, user, amount, ts) {
    if (!this.onLevelUp) return;
    const key = `${group}|${user}`;
    const st = this.totals.get(key);
    if (st && st.total != null) {
      st.total += amount;
      return this.checkLevel(group, user, st.total - amount, st.total);
    }
    if (st) {
      st.pending += amount; // chargement déjà en cours
      return;
    }
    this.totals.set(key, { total: null, pending: amount });
    const allKey = periodKeys(ts).all;
    Promise.resolve(this.store.getUserXp(group, user, [allKey]))
      .then((xp) => {
        const cur = this.totals.get(key);
        const unflushed = this.buffer.get(`${group}|${user}|${allKey}`) || 0; // contient déjà les gains en attente
        cur.total = (xp[allKey] || 0) + unflushed;
        const pending = cur.pending;
        cur.pending = 0;
        this.checkLevel(group, user, cur.total - pending, cur.total);
      })
      .catch((e) => {
        this.totals.delete(key); // on réessaiera au prochain gain
        this.log.warn?.('[xp] suivi de niveau impossible :', e?.message);
      });
  }

  checkLevel(group, user, before, after) {
    const from = levelFromXp(before);
    const to = levelFromXp(after);
    if (to <= from) return;
    const fromTitle = titleFor(from);
    const toTitle = titleFor(to);
    try {
      this.onLevelUp?.({ group, user, from, to, fromTitle, toTitle, titleChanged: fromTitle !== toTitle });
    } catch (e) {
      this.log.error?.('[xp] annonce de niveau échouée :', e?.message);
    }
  }

  /** XP de jeu, soumis au plafond quotidien. Retourne l'XP réellement accordé. */
  award(group, user, amount) {
    if (!this.isEnabled(group)) return 0;
    const ts = this.now();
    const day = dayKey(ts);
    const key = `${group}|${user}`;
    let st = this.gameState.get(key);
    if (!st || st.day !== day) this.gameState.set(key, (st = { day, xp: 0 }));
    const granted = Math.max(0, Math.min(amount, this.cfg.gameDailyCap - st.xp));
    if (granted > 0) {
      st.xp += granted;
      this.add(group, user, granted, ts);
    }
    return granted;
  }

  /** Message simple (+0,5 XP) avec toutes les protections. */
  onMessage({ group, user, text, isCommand = false, hasLink = false, forwarded = false }) {
    const ts = this.now();
    const key = `${group}|${user}`;
    const out = { granted: 0, warn: null, muted: false };
    if (!this.isEnabled(group)) return out; // XP non activé dans ce groupe : rien n'est compté
    const spam = this.antispam.record(key, ts);
    if (spam.warn) out.warn = 'burst';
    if (spam.justMuted) out.muted = true;
    if (spam.burst || spam.muted) return out;
    if (isCommand || hasLink || forwarded) return out;

    const t = String(text || '').trim();
    if (t.length < this.cfg.minChars || !/\p{L}/u.test(t)) return out;

    let st = this.msgState.get(key);
    if (!st) this.msgState.set(key, (st = { lastAt: 0, day: '', xp: 0, lastText: '', nonsense: 0 }));

    if (isNonsense(t)) {
      st.nonsense++;
      if (st.nonsense >= this.cfg.nonsenseStrikeAfter) {
        st.nonsense = 0;
        const s = this.antispam.strike(key, ts);
        out.warn = 'nonsense';
        if (s.justMuted) out.muted = true;
      }
      return out;
    }
    st.nonsense = 0;

    const lower = t.toLowerCase();
    const same = lower === st.lastText;
    st.lastText = lower;
    if (same) return out;

    const day = dayKey(ts);
    if (st.day !== day) {
      st.day = day;
      st.xp = 0;
    }
    if (ts - st.lastAt < this.cfg.messageIntervalMs) return out;
    if (st.xp >= this.cfg.messageDailyCap) return out;

    const amount = Math.min(this.cfg.message, this.cfg.messageDailyCap - st.xp);
    st.lastAt = ts;
    st.xp += amount;
    this.add(group, user, amount, ts);
    out.granted = amount;
    return out;
  }

  /** Fin de partie : compteurs de parties/victoires, bonus du jour et série. */
  async recordParticipation(group, user, name, { won = false } = {}) {
    if (!this.isEnabled(group)) return { bonus: 0, streak: 0 };
    const ts = this.now();
    const today = dayKey(ts);
    const p = (await this.store.getPlayer(group, user)) || {
      group_id: group, user_id: user, name: null, wins: 0, games: 0, streak: 0, last_day: null, badges: [],
    };
    if (name) p.name = name;
    let bonus = 0;
    if (p.last_day !== today) {
      p.streak = p.last_day === prevDayKey(today) ? (p.streak || 0) + 1 : 1;
      p.last_day = today;
      bonus = this.cfg.dailyBonus;
      if (p.streak >= 2) bonus += Math.min(this.cfg.streakCap, this.cfg.streakPerDay * p.streak);
      this.add(group, user, bonus, ts);
    }
    p.games = (p.games || 0) + 1;
    if (won) p.wins = (p.wins || 0) + 1;
    await this.store.savePlayer(p);
    return { bonus, streak: p.streak };
  }

  async flush() {
    this.antispam.prune(this.now());
    if (!this.buffer.size) return;
    const snapshot = this.buffer;
    this.buffer = new Map();
    const rows = [...snapshot].map(([k, xp]) => {
      const [group_id, user_id, period] = k.split('|');
      return { group_id, user_id, period, xp };
    });
    try {
      await this.store.addXp(rows);
    } catch (e) {
      this.log.error?.('[games] flush XP échoué, nouvel essai au prochain cycle :', e.message);
      for (const [k, xp] of snapshot) this.buffer.set(k, (this.buffer.get(k) || 0) + xp);
    }
  }
}

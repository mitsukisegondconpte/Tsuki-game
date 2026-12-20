// Anti-spam : 5 messages en 10 s = avertissement ; 3 avertissements en 1 h = pas d'XP de message pendant 30 min.
// Seul l'XP des messages simples est coupé : aucune exclusion du groupe.

export class AntiSpam {
  constructor({ burstCount = 5, burstMs = 10_000, strikeWindowMs = 3_600_000, strikesMax = 3, muteMs = 1_800_000 } = {}) {
    Object.assign(this, { burstCount, burstMs, strikeWindowMs, strikesMax, muteMs });
    this.users = new Map();
  }

  _s(key) {
    let s = this.users.get(key);
    if (!s) this.users.set(key, (s = { times: [], strikes: [], lastWarn: -Infinity, mutedUntil: 0 }));
    return s;
  }

  _strike(s, ts) {
    s.strikes = s.strikes.filter((t) => ts - t < this.strikeWindowMs);
    s.strikes.push(ts);
    if (s.strikes.length >= this.strikesMax) {
      s.strikes = [];
      s.mutedUntil = ts + this.muteMs;
      return true;
    }
    return false;
  }

  /** À appeler pour chaque message. */
  record(key, ts = Date.now()) {
    const s = this._s(key);
    if (ts < s.mutedUntil) return { burst: false, muted: true, warn: false, justMuted: false };
    s.times.push(ts);
    while (s.times.length && ts - s.times[0] > this.burstMs) s.times.shift();
    const burst = s.times.length >= this.burstCount;
    let warn = false;
    let justMuted = false;
    if (burst && ts - s.lastWarn > this.burstMs) {
      s.lastWarn = ts;
      warn = true;
      justMuted = this._strike(s, ts);
    }
    return { burst, muted: ts < s.mutedUntil, warn, justMuted };
  }

  /** Strike manuel (messages sans sens répétés). */
  strike(key, ts = Date.now()) {
    const s = this._s(key);
    const justMuted = this._strike(s, ts);
    return { justMuted, muted: ts < s.mutedUntil };
  }

  isMuted(key, ts = Date.now()) {
    return ts < this._s(key).mutedUntil;
  }

  prune(ts = Date.now()) {
    for (const [k, s] of this.users) {
      const idle = !s.times.length || ts - s.times[s.times.length - 1] > 7_200_000;
      if (idle && ts >= s.mutedUntil && !s.strikes.length) this.users.delete(k);
    }
  }
}

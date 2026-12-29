// Stockage en mémoire : pour les tests ou si Supabase n'est pas configuré (scores perdus au redémarrage).
export class MemoryStore {
  constructor() {
    this.xp = new Map();
    this.players = new Map();
    this.persos = null;
    this.groups = new Set();
    this.creole = new Set();
    this.persistent = false;
  }

  async getEnabledGroups() {
    return [...this.groups];
  }

  async setGroupXp(group, on) {
    if (on) this.groups.add(group);
    else this.groups.delete(group);
  }

  async getCreoleGroups() {
    return [...this.creole];
  }

  async setGroupCreole(group, on) {
    if (on) this.creole.add(group);
    else this.creole.delete(group);
  }

  /** Réserve une clé d'envoi : true la première fois, false ensuite. */
  async claimSend(key) {
    this.sent ??= new Set();
    if (this.sent.has(key)) return false;
    this.sent.add(key);
    return true;
  }

  async releaseSend(key) {
    this.sent?.delete(key);
  }

  async addXp(rows) {
    for (const r of rows) {
      const k = `${r.group_id}|${r.user_id}|${r.period}`;
      this.xp.set(k, (this.xp.get(k) || 0) + r.xp);
    }
  }

  _rows(group, period) {
    const out = [];
    for (const [k, xp] of this.xp) {
      const [g, u, p] = k.split('|');
      if (g === group && p === period) out.push({ user_id: u, xp });
    }
    return out;
  }

  async top(group, period, limit = 10) {
    return this._rows(group, period).sort((a, b) => b.xp - a.xp).slice(0, limit);
  }

  async getUserXp(group, user, periods) {
    const out = {};
    for (const p of periods) out[p] = this.xp.get(`${group}|${user}|${p}`) || 0;
    return out;
  }

  async countAbove(group, period, xp) {
    return this._rows(group, period).filter((r) => r.xp > xp).length;
  }

  async getPlayer(group, user) {
    const p = this.players.get(`${group}|${user}`);
    return p ? { ...p, badges: [...(p.badges || [])] } : null;
  }

  async savePlayer(p) {
    this.players.set(`${p.group_id}|${p.user_id}`, { ...p });
  }

  async getPersonnages() {
    return this.persos;
  }
}

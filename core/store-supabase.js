// Stockage Supabase via l'API REST (aucune dépendance). La clé « service role » reste côté serveur (variables d'environnement).
const enc = encodeURIComponent;

export class SupabaseStore {
  constructor({ url, key, fetchFn = globalThis.fetch }) {
    if (!url || !key) throw new Error('SUPABASE_URL et SUPABASE_SERVICE_KEY sont requis');
    this.base = `${url.replace(/\/$/, '')}/rest/v1`;
    this.key = key;
    this.fetch = fetchFn;
    this.persistent = true;
  }

  async req(path, { method = 'GET', body, headers = {} } = {}) {
    const res = await this.fetch(this.base + path, {
      method,
      headers: { apikey: this.key, Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Supabase ${res.status} sur ${method} ${path.split('?')[0]} : ${(await res.text()).slice(0, 200)}`);
    return res;
  }

  /** Réserve une clé d'envoi (insertion atomique) : true la première fois, false si déjà réservée. */
  async claimSend(key) {
    const r = await this.req('/sent_log?on_conflict=key', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
      body: { key },
    });
    return (await r.json()).length > 0;
  }

  async releaseSend(key) {
    await this.req(`/sent_log?key=eq.${enc(key)}`, { method: 'DELETE' });
  }

  async addXp(rows) {
    await this.req('/rpc/add_xp', { method: 'POST', body: { rows } });
  }

  async top(group, period, limit = 10) {
    const r = await this.req(`/player_xp?group_id=eq.${enc(group)}&period=eq.${enc(period)}&select=user_id,xp&order=xp.desc&limit=${limit}`);
    return (await r.json()).map((x) => ({ user_id: x.user_id, xp: Number(x.xp) }));
  }

  async getUserXp(group, user, periods) {
    const list = periods.map((p) => `"${p}"`).join(',');
    const r = await this.req(`/player_xp?group_id=eq.${enc(group)}&user_id=eq.${enc(user)}&period=in.(${enc(list)})&select=period,xp`);
    const out = Object.fromEntries(periods.map((p) => [p, 0]));
    for (const x of await r.json()) out[x.period] = Number(x.xp);
    return out;
  }

  async countAbove(group, period, xp) {
    const r = await this.req(`/player_xp?group_id=eq.${enc(group)}&period=eq.${enc(period)}&xp=gt.${xp}&select=user_id`, {
      headers: { Prefer: 'count=exact', Range: '0-0' },
    });
    const m = /\/(\d+)$/.exec(r.headers.get('content-range') || '');
    return m ? Number(m[1]) : 0;
  }

  async getPlayer(group, user) {
    const r = await this.req(`/players?group_id=eq.${enc(group)}&user_id=eq.${enc(user)}&select=*&limit=1`);
    return (await r.json())[0] || null;
  }

  async savePlayer(p) {
    await this.req('/players?on_conflict=group_id,user_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: p,
    });
  }

  async getEnabledGroups() {
    const r = await this.req('/group_settings?xp_enabled=eq.true&select=group_id&limit=5000');
    return (await r.json()).map((x) => x.group_id);
  }

  async setGroupXp(group, on) {
    await this.req('/group_settings?on_conflict=group_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: { group_id: group, xp_enabled: !!on, updated_at: new Date().toISOString() },
    });
  }

  async getCreoleGroups() {
    const r = await this.req('/group_settings?creole_ban=eq.true&select=group_id&limit=5000');
    return (await r.json()).map((x) => x.group_id);
  }

  async setGroupCreole(group, on) {
    await this.req('/group_settings?on_conflict=group_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: { group_id: group, creole_ban: !!on, updated_at: new Date().toISOString() },
    });
  }

  async getPersonnages() {
    const r = await this.req('/personnages?select=id,nom,alias,categorie,univers,difficulte,indices&limit=5000');
    return r.json();
  }
}

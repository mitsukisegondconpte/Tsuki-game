// Relais entre plusieurs bots dans un même groupe : un seul bot (le « principal ») gère XP, commandes, jeux et classements ;
// les autres bots se taisent dans les groupes où le principal est présent, et reprennent la main dans les autres.
const digits = (s) => String(s || '').split('@')[0].split(':')[0].replace(/\D/g, '');

export const ownNumber = (sock) => digits(sock?.user?.id);

export class Relay {
  /** @param {{primary?:string, ttlMs?:number, now?:()=>number}} o */
  constructor({ primary = '', ttlMs = 60_000, now = () => Date.now() } = {}) {
    this.primary = digits(primary);
    this.ttlMs = ttlMs;
    this.now = now;
    this.cache = new Map(); // group -> { at, present }
  }

  /** Le principal est-il membre du groupe ? (mis en cache ; erreur → faux, donc ce bot continue à servir) */
  async primaryPresent(sock, group) {
    const c = this.cache.get(group);
    if (c && this.now() - c.at < this.ttlMs) return c.present;
    let present = false;
    try {
      const meta = await sock.groupMetadata(group);
      present = meta.participants.some((p) => [p.id, p.lid, p.phoneNumber].filter(Boolean).some((j) => digits(j) === this.primary));
      this.cache.set(group, { at: this.now(), present });
    } catch {
      return false;
    }
    return present;
  }

  /** Ce bot doit-il s'effacer dans ce groupe au profit du principal ? */
  async yields(sock, group) {
    if (!this.primary) return false;
    const me = ownNumber(sock);
    if (!me || me === this.primary) return false;
    return this.primaryPresent(sock, group);
  }
}

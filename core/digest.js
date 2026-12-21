// Classements automatiques : jour chaque soir à 19 h (heure d'Haïti), semaine le dimanche, mois le dernier jour du mois.
import { dayKey, periodKeys, hourMinute, isoWeekday, isLastDayOfMonth } from './time.js';

const MEDALS = ['🥇', '🥈', '🥉'];
const tag = (jid) => `@${jid.split('@')[0].split(':')[0]}`;
const fmtXp = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

function section(title, rows) {
  if (!rows.length) return null;
  return `${title}\n${rows.map((r, i) => `${MEDALS[i] || `${i + 1}.`} ${tag(r.user_id)} — ${fmtXp(r.xp)} XP`).join('\n')}`;
}

/** Construit le message du soir pour un groupe, ou null s'il n'y a rien à annoncer. */
export async function buildDigest(store, group, ts = Date.now()) {
  const keys = periodKeys(ts);
  const blocks = [];
  const mentions = new Set();
  const add = async (title, period, limit) => {
    const rows = await store.top(group, period, limit);
    const s = section(title, rows);
    if (s) {
      blocks.push(s);
      rows.forEach((r) => mentions.add(r.user_id));
    }
  };
  await add('🌙 *Classement du jour*', keys.day, 5);
  if (isoWeekday(ts) === 7) await add('📅 *Classement de la semaine*', keys.week, 10);
  if (isLastDayOfMonth(ts)) await add('🗓️ *Classement du mois*', keys.month, 10);
  if (!blocks.length) return null;
  return { text: `${blocks.join('\n\n')}\n\n💬 Tape *.rank* pour ta fiche ou *.top* pour le classement général.`, mentions: [...mentions] };
}

export class DigestScheduler {
  /** send(group, text, mentions) doit rejeter en cas d'échec : on réessaiera au passage suivant. */
  constructor({ engine, store, send, hour = 19, windowMin = 10, intervalMs = 60_000, now = () => Date.now(), log = console }) {
    Object.assign(this, { engine, store, send, hour, windowMin, intervalMs, now, log });
    this.done = new Set();
    this.timer = null;
    this.running = false;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch((e) => this.log.error?.('[digest]', e?.message)), this.intervalMs);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  async tick() {
    if (this.running) return;
    const ts = this.now();
    const { hour, minute } = hourMinute(ts);
    if (hour !== this.hour || minute >= this.windowMin) return;
    const day = dayKey(ts);
    for (const k of this.done) if (!k.startsWith(day)) this.done.delete(k);
    this.running = true;
    try {
      await this.engine.flush(); // inclut l'XP encore en mémoire
      for (const group of [...this.engine.enabled]) {
        const key = `${day}|${group}`;
        if (this.done.has(key)) continue;
        const logKey = `digest:${day}:${group}`;
        let claimed = false;
        try {
          const d = await buildDigest(this.store, group, ts);
          if (d) {
            // Réservation persistante avant l'envoi : aucun doublon, même après redémarrage ou avec plusieurs instances.
            claimed = await this.store.claimSend(logKey);
            if (claimed) await this.send(group, d.text, d.mentions);
          }
          this.done.add(key);
        } catch (e) {
          if (claimed) await Promise.resolve(this.store.releaseSend(logKey)).catch(() => {}); // envoi raté : on pourra réessayer
          this.log.warn?.(`[digest] ${group} : ${e?.message}`);
        }
      }
    } finally {
      this.running = false;
    }
  }
}

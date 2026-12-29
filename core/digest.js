// Classements automatiques : jour chaque soir à 19 h (heure d'Haïti), semaine le dimanche, mois le dernier jour du mois.
import { dayKey, periodKeys, hourMinute, isoWeekday, isLastDayOfMonth } from './time.js';

import { topBoard, LINE } from './style.js';

const tag = (jid) => `@${jid.split('@')[0].split(':')[0]}`;

/** Construit le message du soir pour un groupe, ou null s'il n'y a rien à annoncer. */
export async function buildDigest(store, group, ts = Date.now()) {
  const keys = periodKeys(ts);
  const blocks = [];
  const mentions = new Set();
  const add = async (title, period, limit) => {
    const rows = await store.top(group, period, limit);
    if (rows.length) {
      blocks.push(topBoard(title, rows, tag));
      rows.forEach((r) => mentions.add(r.user_id));
    }
  };
  await add('CLASSEMENT DU JOUR', keys.day, 5);
  if (isoWeekday(ts) === 7) await add('CLASSEMENT DE LA SEMAINE', keys.week, 10);
  if (isLastDayOfMonth(ts)) await add('CLASSEMENT DU MOIS', keys.month, 10);
  if (!blocks.length) return null;
  return { text: `🌙 *Bilan du soir*\n\n${blocks.join('\n\n')}\n\n${LINE}\n💬 *.rank* pour ta fiche · *.top* pour le général`, mentions: [...mentions] };
}

export class DigestScheduler {
  /** send(group, text, mentions) doit rejeter en cas d'échec : on réessaiera au passage suivant. */
  constructor({ engine, store, send, canSend = async () => true, hour = 19, windowMin = 10, intervalMs = 60_000, now = () => Date.now(), log = console }) {
    Object.assign(this, { engine, store, send, canSend, hour, windowMin, intervalMs, now, log });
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
        if (!(await this.canSend(group).catch(() => true))) continue; // un autre bot (principal) s'en charge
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

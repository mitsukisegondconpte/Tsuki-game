import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDigest, DigestScheduler } from '../core/digest.js';
import { XpEngine } from '../core/xp.js';
import { MemoryStore } from '../core/store-memory.js';
import { hourMinute, isoWeekday, isLastDayOfMonth, periodKeys } from '../core/time.js';
import { silent } from './helpers.js';

const G = 'g@g.us';
const A = '50911111111@s.whatsapp.net';
const B = '50922222222@s.whatsapp.net';
// Heure d'Haïti = UTC-5 en hiver : 19:00 locale = 00:00 UTC le lendemain.
const at = (y, mo, d, h, mi = 0) => Date.UTC(y, mo - 1, d, h + 5, mi);
const SUN = at(2026, 12, 20, 19); // dimanche 20 déc. 2026
const MON = at(2026, 12, 21, 19);
const LAST = at(2026, 12, 31, 19);

async function seed(store, ts, rows) {
  const k = periodKeys(ts);
  for (const [u, xp] of rows) await store.addXp([k.day, k.week, k.month, 'all'].map((period) => ({ group_id: G, user_id: u, period, xp })));
}

test('helpers de temps (heure d’Haïti)', () => {
  assert.deepEqual(hourMinute(SUN), { hour: 19, minute: 0 });
  assert.equal(isoWeekday(SUN), 7);
  assert.equal(isoWeekday(MON), 1);
  assert.equal(isLastDayOfMonth(LAST), true);
  assert.equal(isLastDayOfMonth(MON), false);
});

test('lundi : seulement le classement du jour', async () => {
  const store = new MemoryStore();
  await seed(store, MON, [[A, 40], [B, 10]]);
  const d = await buildDigest(store, G, MON);
  assert.match(d.text, /CLASSEMENT DU JOUR/);
  assert.doesNotMatch(d.text, /SEMAINE|DU MOIS/);
  assert.ok(d.text.indexOf('50911111111') < d.text.indexOf('50922222222'));
});

test('dimanche : jour + semaine ; dernier jour du mois : jour + mois', async () => {
  const store = new MemoryStore();
  await seed(store, SUN, [[A, 5]]);
  assert.match((await buildDigest(store, G, SUN)).text, /DE LA SEMAINE/);
  await seed(store, LAST, [[B, 5]]);
  assert.match((await buildDigest(store, G, LAST)).text, /DU MOIS/);
});

test('aucune activité : pas de message', async () => {
  assert.equal(await buildDigest(new MemoryStore(), G, MON), null);
});

function sched(startTs) {
  const store = new MemoryStore();
  const state = { ts: startTs };
  const engine = new XpEngine({ store, now: () => state.ts, log: silent });
  engine.enabled.add(G);
  const sent = [];
  let fail = false;
  const s = new DigestScheduler({ engine, store, now: () => state.ts, log: silent, send: async (g, t, m) => { if (fail) throw new Error('hors ligne'); sent.push({ g, t, m }); } });
  return { s, store, state, sent, setFail: (v) => (fail = v) };
}

test('envoi à 19 h, une seule fois par jour, pas hors horaire', async () => {
  const x = sched(at(2026, 12, 21, 18, 59));
  await seed(x.store, MON, [[A, 12]]);
  await x.s.tick();
  assert.equal(x.sent.length, 0); // 18:59
  x.state.ts = at(2026, 12, 21, 19, 1);
  await x.s.tick();
  await x.s.tick();
  assert.equal(x.sent.length, 1);
  x.state.ts = at(2026, 12, 21, 19, 30);
  await x.s.tick();
  assert.equal(x.sent.length, 1);
});

test('XP encore en mémoire inclus ; groupe sans XP ignoré ; échec réessayé', async () => {
  const x = sched(at(2026, 12, 21, 19, 0));
  x.s.engine.award(G, A, 10); // pas encore en base
  x.setFail(true);
  await x.s.tick();
  assert.equal(x.sent.length, 0);
  x.setFail(false);
  x.state.ts += 60_000;
  await x.s.tick();
  assert.equal(x.sent.length, 1);
  assert.match(x.sent[0].t, /\*10\* XP/);
  x.s.engine.enabled.clear();
  x.state.ts = at(2026, 12, 22, 19, 0);
  await x.s.tick();
  assert.equal(x.sent.length, 1);
});

test('doublon évité même après redémarrage (clé persistante partagée)', async () => {
  const store = new MemoryStore();
  await seed(store, MON, [[A, 12]]);
  const sent = [];
  const mk = () => {
    const engine = new XpEngine({ store, now: () => MON, log: silent });
    engine.enabled.add(G);
    return new DigestScheduler({ engine, store, now: () => MON, log: silent, send: async (g, t) => sent.push(t) });
  };
  await mk().tick();
  await mk().tick(); // « nouveau processus » : mémoire vide, même base
  assert.equal(sent.length, 1);
});

test('claimSend / releaseSend', async () => {
  const store = new MemoryStore();
  assert.equal(await store.claimSend('k'), true);
  assert.equal(await store.claimSend('k'), false);
  await store.releaseSend('k');
  assert.equal(await store.claimSend('k'), true);
});

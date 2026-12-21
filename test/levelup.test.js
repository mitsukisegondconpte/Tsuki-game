import test from 'node:test';
import assert from 'node:assert/strict';
import { XpEngine } from '../core/xp.js';
import { MemoryStore } from '../core/store-memory.js';
import { FakeClock, silent } from './helpers.js';

const G = 'g@g.us';
const U = '50911111111@s.whatsapp.net';
const tick = () => new Promise((r) => setImmediate(r));

function setup(startXp = 0) {
  const clock = new FakeClock();
  const store = new MemoryStore();
  const xp = new XpEngine({ store, now: clock.now, log: silent });
  xp.enabled.add(G);
  const events = [];
  xp.onLevelUp = (e) => events.push(e);
  return { xp, store, events, clock };
}

test('niveau 1 → 2 à 200 XP : annonce sans changement de rang', async () => {
  const s = setup();
  s.xp.award(G, U, 150);
  await tick();
  assert.equal(s.events.length, 0);
  s.xp.award(G, U, 60);
  assert.equal(s.events.length, 1);
  assert.equal(s.events[0].to, 2);
  assert.equal(s.events[0].titleChanged, false);
});

test('niveau 4 → 5 : changement de rang Débutant → Joueur', async () => {
  const s = setup();
  s.xp.award(G, U, 300);
  s.xp.add(G, U, 800 - 300); // total 800 = niveau 4
  await tick();
  s.events.length = 0;
  s.xp.add(G, U, 450); // 1250 = niveau 5
  assert.equal(s.events.length, 1);
  assert.deepEqual([s.events[0].fromTitle, s.events[0].toTitle, s.events[0].titleChanged], ['Débutant', 'Joueur', true]);
});

test('le total existant en base est pris en compte (pas de fausse annonce au redémarrage)', async () => {
  const s = setup();
  await s.store.addXp([{ group_id: G, user_id: U, period: 'all', xp: 1000 }]); // niveau 4
  s.xp.add(G, U, 5);
  await tick();
  assert.equal(s.events.length, 0); // 1005 : toujours niveau 4
  s.xp.add(G, U, 250); // 1255 → niveau 5
  assert.equal(s.events.length, 1);
  assert.equal(s.events[0].to, 5);
});

test('gains pendant le chargement : un seul passage détecté', async () => {
  const s = setup();
  await s.store.addXp([{ group_id: G, user_id: U, period: 'all', xp: 190 }]);
  s.xp.add(G, U, 5);
  s.xp.add(G, U, 10); // 205 → niveau 2, avant la fin du chargement
  await tick();
  await tick();
  assert.equal(s.events.length, 1);
  assert.equal(s.events[0].from, 1);
  assert.equal(s.events[0].to, 2);
});

test('XP désactivé : aucune annonce', async () => {
  const s = setup();
  s.xp.enabled.clear();
  s.xp.award(G, U, 500);
  await tick();
  assert.equal(s.events.length, 0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { detectCreole } from '../core/creole.js';
import { XpEngine } from '../core/xp.js';
import { MemoryStore } from '../core/store-memory.js';
import { FakeClock, silent } from './helpers.js';

test('créole détecté', () => {
  for (const t of ['mwen pa konnen kisa w ap di', 'Sak pase zanmi', 'nou prale kay li demen', 'mezanmi sa fè mal anpil', 'bonjou tout moun', 'kijan ou ye', 'm ap manje', 'pa gen pwoblèm', 'mèsi anpil', 'Ou konnen ki kote li ye ?', 'li pa vle vini'])
    assert.equal(detectCreole(t), true, t);
});

test('français, anglais et messages courts non détectés', () => {
  for (const t of ['je ne sais pas ce que tu dis', 'ou est la maison ?', 'ça va ?', 'salut tout le monde', 'il est très tard', 'pas de souci', 'merci beaucoup', 'ok', 'bonjour à tous', 'who is the best', 'Naruto', 'lol', 'on joue ce soir ?', 'tu viens ou pas', 'sa maison est grande', 'pa', 'ki', '😂😂', '12345'])
    assert.equal(detectCreole(t), false, t);
});

function setup() {
  const clock = new FakeClock();
  const store = new MemoryStore();
  const engine = new XpEngine({ store, now: clock.now, log: silent });
  engine.enabled.add('g');
  return { engine, store };
}
const top = async (store, user) => (await store.top('g', 'all', 10)).find((r) => r.user_id === user)?.xp ?? 0;

test('pénalité : retire 100 XP, jamais sous 0, y compris l’XP en attente', async () => {
  const { engine, store } = setup();
  engine.add('g', 'u', 150); // en mémoire, pas encore flush
  assert.equal(await engine.penalize('g', 'u', 100), 100);
  assert.equal(await top(store, 'u'), 50);
  assert.equal(await engine.penalize('g', 'u', 100), 50); // il ne restait que 50
  assert.equal(await top(store, 'u'), 0);
  assert.equal(await engine.penalize('g', 'u', 100), 0);
  assert.equal(await engine.penalize('g', 'inconnu', 100), 0);
});

test('pénalité : sans effet si l’XP est désactivé', async () => {
  const { engine, store } = setup();
  engine.add('g', 'u', 80);
  engine.enabled.clear();
  assert.equal(await engine.penalize('g', 'u', 100), 0);
  await engine.flush();
  assert.equal(await top(store, 'u'), 80);
});

test('pénalité : le suivi de niveau est corrigé (pas de fausse annonce ensuite)', async () => {
  const { engine } = setup();
  const events = [];
  engine.onLevelUp = (e) => events.push(e);
  engine.add('g', 'u', 190);
  await new Promise((r) => setImmediate(r));
  await engine.penalize('g', 'u', 100); // total 90
  engine.add('g', 'u', 50); // 140 : toujours niveau 1
  assert.equal(events.length, 0);
});

test('pénalités simultanées : jamais sous 0 (traitées une par une)', async () => {
  const { engine, store } = setup();
  engine.add('g', 'u', 150);
  const r = await Promise.all([engine.penalize('g', 'u', 100), engine.penalize('g', 'u', 100), engine.penalize('g', 'u', 100)]);
  assert.deepEqual(r, [100, 50, 0]);
  assert.equal(await top(store, 'u'), 0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { BattleRoyale } from '../games/br.js';
import { XpEngine } from '../core/xp.js';
import { MemoryStore } from '../core/store-memory.js';
import { FakeClock, silent } from './helpers.js';
import fs from 'node:fs';

const persos = JSON.parse(fs.readFileSync(new URL('../data/perso.exemple.json', import.meta.url)));
const A = '50911111111@s.whatsapp.net';
const B = '50922222222@s.whatsapp.net';
const C = '50933333333@s.whatsapp.net';

function setup(cfg = {}) {
  const clock = new FakeClock();
  const store = new MemoryStore();
  const xp = new XpEngine({ store, now: clock.now, log: silent });
  if (!cfg.__xpOff) xp.enabled.add('g@g.us');
  delete cfg.__xpOff;
  const sent = [];
  let ended = false;
  const game = new BattleRoyale({
    groupId: 'g@g.us',
    xp,
    persos,
    cfg,
    now: clock.now,
    timers: clock,
    rand: () => 0,
    log: silent,
    send: (text) => sent.push(text),
    onEnd: () => (ended = true),
  });
  return { clock, store, xp, game, sent, isEnded: () => ended };
}

const wrongFor = (g) => (g.current.perso.nom === 'Goku' ? 'Naruto' : 'Goku');
const lobby = async (s) => {
  s.game.open(A, 'A');
  s.game.join(B, 'B');
  s.game.join(C, 'C');
  await s.clock.advance(75_000);
  await s.clock.advance(6_000);
};

test('le lancement avertit explicitement que tout message est une tentative', async () => {
  const s = setup();
  s.game.open(A, 'A');
  assert.match(s.sent[0], /TOUT message/);
  s.game.join(B, 'B');
  s.game.join(C, 'C');
  await s.clock.advance(75_000);
  assert.ok(s.sent.some((m) => /Rappel : TOUT message/.test(m)));
});

test('moins de 3 joueurs : partie annulée', async () => {
  const s = setup();
  s.game.open(A, 'A');
  s.game.join(B, 'B');
  await s.clock.advance(75_000);
  assert.equal(s.game.phase, 'ended');
  assert.equal(s.isEnded(), true);
});

test('bonne réponse à l’indice 1 : 5 points et cœur bonus', async () => {
  const s = setup();
  await lobby(s);
  assert.equal(s.game.round, 1);
  const nom = s.game.current.perso.nom;
  s.game.onMessage(A, nom);
  const a = s.game.players.get(A);
  assert.equal(a.points, 5);
  assert.equal(a.lives, 4); // 3 + 1 cœur bonus
  assert.equal(s.game.current, null);
  await s.clock.advance(5_000);
  assert.equal(s.game.round, 2);
});

test('mauvaise réponse : -1 vie ; « presque » : aucune pénalité ; non-joueur ignoré', async () => {
  const s = setup();
  await lobby(s);
  s.game.onMessage(B, wrongFor(s.game));
  assert.equal(s.game.players.get(B).lives, 2);
  s.clock.t += 2_100;
  const alias = s.game.current.perso.alias.find((a) => a.length >= 5);
  s.game.onMessage(B, `${alias}x`); // une lettre en trop : « presque »
  assert.equal(s.game.players.get(B).lives, 2); // aucune vie perdue
  assert.ok(s.sent.at(-1).includes('Presque'));
  assert.equal(s.game.handles('50999999999@s.whatsapp.net'), false);
});

test('anti-spam : une tentative toutes les 2 s, message trop long ignoré', async () => {
  const s = setup();
  await lobby(s);
  const w = wrongFor(s.game);
  s.game.onMessage(B, w);
  s.game.onMessage(B, w); // < 2 s : ignoré
  assert.equal(s.game.players.get(B).lives, 2);
  s.clock.t += 2_100;
  s.game.onMessage(B, 'x'.repeat(80));
  assert.equal(s.game.players.get(B).lives, 2);
});

test('les indices arrivent toutes les 15 s puis la réponse est révélée sans perte de cœur', async () => {
  const s = setup();
  await lobby(s);
  const nom = s.game.current.perso.nom;
  await s.clock.advance(15_000 * 5);
  assert.equal(s.sent.filter((m) => m.startsWith('💡')).length, 5);
  assert.ok(s.sent.some((m) => m.includes('Personne n\'a trouvé') && m.includes(nom)));
  assert.ok([...s.game.players.values()].every((p) => p.lives === 3));
});

test('partie complète : élimination, podium et XP (30/20/10 + 2 par bonne réponse + 3 de participation)', async () => {
  const s = setup();
  await lobby(s);
  // B et C se trompent 3 fois chacun ; A reste en vie.
  for (let i = 0; i < 3; i++) {
    s.game.onMessage(B, wrongFor(s.game));
    s.clock.t += 2_100;
  }
  assert.equal(s.game.players.get(B).out, true);
  for (let i = 0; i < 3; i++) {
    s.game.onMessage(C, wrongFor(s.game));
    s.clock.t += 2_100;
  }
  assert.equal(s.game.players.get(C).out, true);
  await s.clock.advance(2_000); // finish()
  await s.clock.advance(100);
  assert.equal(s.game.phase, 'ended');
  assert.equal(s.isEnded(), true);
  assert.match(s.sent.at(-1), /FIN DE LA BATAILLE ROYALE/);

  await s.xp.flush();
  const top = await s.store.top('g@g.us', 'all');
  const byUser = Object.fromEntries(top.map((r) => [r.user_id, r.xp]));
  // A : 30 (1er) + 3 (participation) + 5 (bonus du jour) ; C éliminé en dernier : 20 + 3 + 5 ; B : 10 + 3 + 5
  assert.equal(byUser[A], 38);
  assert.equal(byUser[C], 28);
  assert.equal(byUser[B], 18);
  assert.equal((await s.store.getPlayer('g@g.us', A)).wins, 1);
});

test('groupe sans XP : la partie se joue mais aucun XP n’est accordé, avec un message clair', async () => {
  const s = setup({ __xpOff: true });
  await lobby(s);
  for (let i = 0; i < 3; i++) {
    s.game.onMessage(B, wrongFor(s.game));
    s.clock.t += 2_100;
  }
  for (let i = 0; i < 3; i++) {
    s.game.onMessage(C, wrongFor(s.game));
    s.clock.t += 2_100;
  }
  await s.clock.advance(2_100);
  assert.equal(s.game.phase, 'ended');
  assert.match(s.sent.at(-1), /XP désactivé dans ce groupe/);
  assert.doesNotMatch(s.sent.at(-1), /\+\d+ XP/);
  await s.xp.flush();
  assert.equal((await s.store.top('g@g.us', 'all')).length, 0);
});

test('partie solo (mode test) : ne se termine pas avant la première manche, finit à la mort du joueur', async () => {
  const s = setup({ minPlayers: 1, lives: 1 });
  s.game.open(A, 'A');
  await s.clock.advance(75_000);
  await s.clock.advance(6_000);
  assert.equal(s.game.phase, 'running');
  assert.equal(s.game.round, 1);
  s.game.onMessage(A, wrongFor(s.game));
  assert.equal(s.game.players.get(A).out, true);
  await s.clock.advance(2_100);
  assert.equal(s.game.phase, 'ended');
  assert.match(s.sent.at(-1), /Plus personne en vie/);
  assert.doesNotMatch(s.sent.at(-1), /survivant/);
});

test('partie solo : une bonne réponse enchaîne sur la manche suivante', async () => {
  const s = setup({ minPlayers: 1, lives: 1 });
  s.game.open(A, 'A');
  await s.clock.advance(81_000);
  s.game.onMessage(A, s.game.current.perso.nom);
  await s.clock.advance(5_000);
  assert.equal(s.game.round, 2);
  assert.equal(s.game.phase, 'running');
});

test('.brstop : aucun XP, partie nettoyée', async () => {
  const s = setup();
  await lobby(s);
  s.game.stop();
  assert.equal(s.isEnded(), true);
  await s.xp.flush();
  assert.equal((await s.store.top('g@g.us', 'all')).length, 0);
});

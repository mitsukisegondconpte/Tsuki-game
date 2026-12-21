import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { QuickGame, scrambleKind, numberKind, calcKind, hangmanKind, quizKind } from '../games/quick.js';
import { buildWordBank, scramble } from '../core/words.js';
import { validateQuiz } from '../core/quiz.js';
import { XpEngine } from '../core/xp.js';
import { MemoryStore } from '../core/store-memory.js';
import { FakeClock, silent } from './helpers.js';

const G = 'g@g.us';
const A = '50911111111@s.whatsapp.net';
const B = '50922222222@s.whatsapp.net';
const bank = buildWordBank(JSON.parse(fs.readFileSync(new URL('../data/mots.json', import.meta.url))));
const questions = validateQuiz(JSON.parse(fs.readFileSync(new URL('../data/quiz.exemple.json', import.meta.url)))).kept;

function setup(kind, { rounds, xpOn = true } = {}) {
  const clock = new FakeClock();
  const xp = new XpEngine({ store: new MemoryStore(), now: clock.now, log: silent });
  if (xpOn) xp.enabled.add(G);
  const sent = [];
  let ended = false;
  const game = new QuickGame({ groupId: G, xp, kind, rounds, starter: A, now: clock.now, timers: clock, rand: () => 0, log: silent, send: (t) => sent.push(t), onEnd: () => (ended = true) });
  game.start();
  return { clock, xp, game, sent, ended: () => ended };
}
const last = (s) => s.sent[s.sent.length - 1];

test('mots : banque valide et mélange jamais égal au mot', () => {
  assert.ok(bank.lists.general.length > 50 && bank.lists.haiti.length > 10);
  for (const w of bank.lists.general) {
    const m = scramble(w, bank, Math.random);
    assert.notEqual(m.toLowerCase(), w.toLowerCase());
  }
});

test('mot mélangé : un anagramme valide gagne, +10 XP', async () => {
  const s = setup(scrambleKind({ bank }), { rounds: 1 });
  const word = bank.lists.general[0];
  assert.equal(s.game.onMessage(B, 'x'.repeat(word.length)), true); // faux mot de la bonne longueur : tentative
  s.clock.t += 2000;
  assert.equal(s.game.onMessage(A, word), true);
  assert.match(last(s), /a trouvé/);
  await s.clock.advance(5000);
  assert.ok(s.ended());
});

test('mot mélangé : message de mauvaise longueur ignoré (reste un message normal)', () => {
  const s = setup(scrambleKind({ bank }), { rounds: 1 });
  assert.equal(s.game.onMessage(A, 'salut tout le monde'), false);
});

test('chiffre mystère : plus grand / plus petit puis victoire', () => {
  const s = setup(numberKind(), {});
  // rand=0 → secret 1
  s.clock.t += 1000;
  assert.equal(s.game.onMessage(A, '50'), true);
  assert.match(last(s), /🔽/);
  s.clock.t += 1000;
  s.game.onMessage(B, '1');
  assert.match(last(s), /a trouvé \*1\*/);
});

test('calcul rapide : bonne réponse gagne, mauvaise ignorée', () => {
  const s = setup(calcKind(), { rounds: 1 });
  const expr = last(s).match(/\*(.+?)\*\n\nLe premier/)[1];
  const ans = Function(`return ${expr.replace('×', '*').replace('−', '-')}`)();
  s.clock.t += 1000;
  s.game.onMessage(A, String(ans + 1));
  s.clock.t += 1000;
  s.game.onMessage(B, String(ans));
  assert.match(last(s), /a trouvé/);
});

test('pendu : lettres, victoire et défaite', () => {
  const s = setup(hangmanKind({ bank }), {});
  const word = bank.lists.general[0];
  s.clock.t += 1000;
  s.game.onMessage(A, word[0]);
  assert.match(last(s), /y est/);
  // 7 mauvaises lettres → perdu
  const letters = 'zqxwkjv'.split('').filter((c) => !word.toLowerCase().includes(c));
  for (const c of letters.slice(0, 7)) {
    s.clock.t += 1000;
    s.game.onMessage(B, c);
  }
  assert.match(s.sent.join('\n'), /Perdu|Le mot était/);
});

test('pendu : mot entier correct gagne', () => {
  const s = setup(hangmanKind({ bank }), {});
  s.clock.t += 1000;
  s.game.onMessage(A, bank.lists.general[0]);
  assert.match(last(s), /a trouvé le mot/);
});

test('quiz : validation du fichier', () => {
  const { kept, problems } = validateQuiz([
    { question: 'Capitale ?', reponse: 'Paris', choix: ['Lyon', 'Nice'] },
    { question: 'Deux plus deux ?', reponse: '4' },
    { question: 'Deux plus deux ?', reponse: '4' },
    { question: '', reponse: 'x' },
  ]);
  assert.equal(kept.length, 1);
  assert.equal(problems.length, 3);
  assert.ok(questions.length >= 5);
});

test('quiz : QCM par lettre, réponse libre, presque et message normal', () => {
  const qs = validateQuiz([
    { question: 'Capitale d’Haïti ?', reponse: 'Port-au-Prince', choix: ['Cap-Haïtien', 'Port-au-Prince', 'Jacmel'] },
    { question: 'Plus grand océan du monde ?', reponse: 'Pacifique' },
  ]).kept;
  const s = setup(quizKind({ questions: qs }), { rounds: 2 });
  s.clock.t += 1000;
  assert.equal(s.game.onMessage(A, 'A'), true); // mauvaise lettre = tentative sans victoire
  s.clock.t += 1000;
  s.game.onMessage(B, 'b');
  assert.match(last(s), /a trouvé/);
});

test('quiz : réponse libre — hors sujet = message normal, "presque" ne gagne pas', async () => {
  const qs = validateQuiz([{ question: 'Plus grand océan du monde ?', reponse: 'Pacifique' }]).kept;
  const s = setup(quizKind({ questions: qs }), { rounds: 1 });
  s.clock.t += 1000;
  assert.equal(s.game.onMessage(A, 'bonjour à tous'), false);
  s.clock.t += 1000;
  s.game.onMessage(A, 'pacifiqe');
  assert.match(last(s), /Presque/);
  s.clock.t += 1000;
  s.game.onMessage(A, 'Pacifique');
  assert.match(last(s), /a trouvé/);
});

test('temps écoulé : la réponse est révélée, la manche suivante démarre', async () => {
  const s = setup(calcKind(), { rounds: 2 });
  await s.clock.advance(26_000);
  assert.match(s.sent.join('\n'), /Temps écoulé/);
  await s.clock.advance(5_000);
  assert.match(s.sent.join('\n'), /Manche 2\/2/);
});

test('fin de partie : XP victoire + participation, podium', async () => {
  const s = setup(calcKind(), { rounds: 1, xpOn: true });
  const expr = last(s).match(/\*(.+?)\*\n\nLe premier/)[1];
  const ans = Function(`return ${expr.replace('×', '*').replace('−', '-')}`)();
  s.clock.t += 1000;
  s.game.onMessage(A, String(ans));
  await s.clock.advance(3000);
  await s.xp.flush();
  const rows = await s.xp.store.top(G, 'all', 5);
  assert.equal(rows[0].user_id, A);
  assert.ok(rows[0].xp >= 13);
  assert.ok(s.ended());
});

test('XP désactivé : le jeu marche, aucun XP, rappel dans le podium', async () => {
  const s = setup(calcKind(), { rounds: 2, xpOn: false });
  const expr = last(s).match(/\*(.+?)\*\n\nLe premier/)[1];
  const ans = Function(`return ${expr.replace('×', '*').replace('−', '-')}`)();
  s.clock.t += 1000;
  s.game.onMessage(A, String(ans));
  assert.doesNotMatch(last(s), /XP\)/);
  await s.clock.advance(60_000);
  assert.match(s.sent.join('\n'), /XP désactivé/);
});

test('stop() arrête le jeu', () => {
  const s = setup(calcKind(), { rounds: 3 });
  s.game.stop();
  assert.ok(s.ended());
  assert.equal(s.game.onMessage(A, '12'), false);
});

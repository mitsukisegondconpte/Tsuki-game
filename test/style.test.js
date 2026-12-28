import test from 'node:test';
import assert from 'node:assert/strict';
import { bar, rankCard, topBoard, levelUpText, levelProgress, nextTitle, fmtXp } from '../core/style.js';

const tag = (j) => `@${j.split('@')[0]}`;

test('barre de progression : bornes et arrondi', () => {
  assert.equal(bar(0), '▱▱▱▱▱▱▱▱▱▱');
  assert.equal(bar(1), '▰▰▰▰▰▰▰▰▰▰');
  assert.equal(bar(0.5), '▰▰▰▰▰▱▱▱▱▱');
  assert.equal(bar(-3), '▱▱▱▱▱▱▱▱▱▱');
  assert.equal(bar(NaN, 4), '▱▱▱▱');
  assert.equal(bar(7, 4), '▰▰▰▰');
});

test('avancement de niveau et prochain rang', () => {
  const p = levelProgress(500); // niveau 3 : 450 → 800
  assert.equal(p.level, 3);
  assert.equal(p.left, 300);
  assert.ok(Math.abs(p.fraction - 50 / 350) < 1e-9);
  assert.deepEqual(nextTitle(3), [5, 'Joueur']);
  assert.equal(nextTitle(30), null);
  assert.equal(fmtXp(12345), '12 345');
  assert.equal(fmtXp(2.5), '2.5');
});

test('fiche joueur : niveau, barre, classement et stats', () => {
  const t = rankCard({ tag: '@a', xp: 500, day: 12, week: 85, month: 240, position: 1, wins: 4, games: 12, streak: 3 });
  assert.match(t, /FICHE JOUEUR/);
  assert.match(t, /Débutant\* · Niveau \*3\*/);
  assert.match(t, /▰+▱+ 14 %/);
  assert.match(t, /encore \*300\* pour le niveau 4/);
  assert.match(t, /Prochain rang : 🎮 Joueur \(niveau 5\)/);
  assert.match(t, /🥇 \*#1\*/);
  assert.match(t, /Victoires \*4\*/);
  assert.match(rankCard({ tag: '@a', xp: 60000, day: 0, week: 0, month: 0, position: 12 }), /Rang maximum/);
});

test('classement : médailles, barres relatives au premier', () => {
  const t = topBoard('CLASSEMENT DU JOUR', [{ user_id: 'a@x', xp: 100 }, { user_id: 'b@x', xp: 50 }, { user_id: 'c@x', xp: 10 }, { user_id: 'd@x', xp: 1 }], tag);
  assert.match(t, /🥇 @a/);
  assert.match(t, /🥉 @c/);
  assert.match(t, /\*4\.\* @d/);
  assert.match(t, /▰{8} \*100\* XP/);
  assert.match(t, /▰{4}▱{4} \*50\* XP/);
});

test('annonces : niveau simple et changement de rang', () => {
  const up = levelUpText({ user: 'a@x', from: 2, to: 3, fromTitle: 'Débutant', toTitle: 'Débutant', titleChanged: false }, tag);
  assert.match(up, /NIVEAU 3/);
  const rank = levelUpText({ user: 'a@x', from: 4, to: 5, fromTitle: 'Débutant', toTitle: 'Joueur', titleChanged: true }, tag);
  assert.match(rank, /NOUVEAU RANG/);
  assert.match(rank, /quitte 🌱 Débutant et devient 🎮 \*Joueur\*/);
  assert.match(rank, /prochain rang : 💎 Expert \(niveau 10\)/);
});

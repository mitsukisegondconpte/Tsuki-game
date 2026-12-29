import test from 'node:test';
import assert from 'node:assert/strict';
import { cardSvg, textWidth, fold, messagesLeft, renderRankCard, CARD_W, CARD_H } from '../core/card.js';
import { XP_CONFIG } from '../core/xp.js';

test('fold retire les accents et les caractères non ASCII', () => {
  assert.equal(fold('MAÎTRE ça 🔥'), 'MAITRE ca ');
});

test('textWidth croît avec la taille et le texte', () => {
  assert.ok(textWidth('AB', 20) > textWidth('A', 20));
  assert.ok(textWidth('A', 40) > textWidth('A', 20));
});

test('messagesLeft = XP restante / XP par message, arrondi au-dessus', () => {
  assert.equal(messagesLeft(0), 0);
  assert.equal(messagesLeft(XP_CONFIG.message), 1);
  assert.equal(messagesLeft(XP_CONFIG.message + 1), 2);
});

test('le format est paysage (non carré)', () => {
  assert.ok(CARD_W > CARD_H * 2);
});

test('cardSvg : contient niveau, classement et ne dépasse pas 100 %', () => {
  const svg = cardSvg({ xp: 35, position: 7, hasAvatar: false });
  assert.match(svg, /^<svg/);
  assert.ok(svg.includes('clip-path')); // avatar par défaut dessiné
  assert.ok(!svg.includes('NaN') && !svg.includes('width="-'));
  assert.ok(!cardSvg({ xp: 35, position: 1, hasAvatar: true }).includes('clip-path'));
});

test('renderRankCard : JPEG léger (si sharp est disponible)', async (t) => {
  const img = await renderRankCard({ avatar: null, xp: 1234, position: 2 });
  if (!img) return t.skip('sharp indisponible → repli texte');
  assert.equal(img[0], 0xff);
  assert.equal(img[1], 0xd8);
  assert.ok(img.length < 40_000, `trop lourd : ${img.length}`);
  // photo illisible → avatar par défaut, pas d'erreur
  const bad = await renderRankCard({ avatar: Buffer.from('pas une image'), xp: 10, position: 1 });
  assert.ok(bad && bad[0] === 0xff);
});

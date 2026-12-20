import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { validatePersos } from '../core/persos.js';

const ind = (...c) => (c.length === 5 ? c : [...c, ...Array(5 - c.length).fill('un indice quelconque')]);

test('alias descriptif présent dans un indice : alias retiré, personnage gardé', () => {
  const { kept, problems } = validatePersos([
    { nom: 'Power', alias: ['power', 'démon du sang'], indices: ind('a', 'b', 'c', 'd', 'Démon du sang, coéquipière de Denji.') },
    { nom: 'Migi', alias: ['migi', 'main droite'], indices: ind('a', 'b', 'c', 'Il occupe la main droite d’un lycéen.', 'e') },
  ]);
  assert.equal(kept.length, 2);
  assert.deepEqual(kept[0].alias, ['power']);
  assert.deepEqual(kept[1].alias, ['migi']);
  assert.equal(problems.length, 2);
});

test('indice qui contient le nom, un mot du nom ou un alias-nom : rejeté', () => {
  const { kept } = validatePersos([
    { nom: 'Light Yagami', alias: ['light', 'yagami'], indices: ind('a', 'b', 'c', 'd', 'Je suis Light, le héros') },
    { nom: 'Naruto Uzumaki', alias: [], indices: ind('a', 'b', 'c', 'd', 'Un Uzumaki de Konoha') },
    { nom: 'Goku', alias: [], indices: ind('a', 'b', 'c', 'd', 'Dans Dragon Ball, je suis Goku.') },
  ]);
  assert.equal(kept.length, 0);
});

test('5 indices exacts, doublons, alias partagé entre deux personnages', () => {
  const { kept, problems } = validatePersos([
    { nom: 'Aaa', alias: ['zed'], indices: ind('1', '2', '3', '4', '5') },
    { nom: 'aaa', alias: [], indices: ind('1', '2', '3', '4', '5') },
    { nom: 'Bbb', alias: ['zed'], indices: ind('1', '2', '3', '4', '5') },
    { nom: 'Ccc', alias: [], indices: ['1', '2', '3'] },
    { alias: [], indices: ind('1', '2', '3', '4', '5') },
  ]);
  assert.deepEqual(kept.map((p) => p.nom), ['Aaa', 'Bbb']);
  assert.deepEqual(kept.map((p) => p.alias), [[], []]);
  assert.ok(problems.some((p) => p.includes('doublon')));
  assert.ok(problems.some((p) => p.includes('plusieurs personnages')));
});

test('le fichier d’exemple livré est valide', () => {
  const raw = JSON.parse(fs.readFileSync(new URL('../data/perso.exemple.json', import.meta.url)));
  const { kept, problems } = validatePersos(raw);
  assert.equal(kept.length, raw.length);
  assert.deepEqual(problems, []);
});

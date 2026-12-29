import test from 'node:test';
import assert from 'node:assert/strict';
import { Relay } from '../core/relay.js';

const sock = (num, parts, fail = false) => ({
  user: { id: `${num}:7@s.whatsapp.net` },
  groupMetadata: async () => {
    if (fail) throw new Error('x');
    return { participants: parts.map((id) => (id.includes('@lid') ? { id, phoneNumber: undefined } : { id })) };
  },
});
const P = '50932596504';

test('le bot secondaire s’efface si le principal est dans le groupe', async () => {
  const r = new Relay({ primary: P });
  assert.equal(await r.yields(sock('5091111', [`${P}@s.whatsapp.net`, 'a@s.whatsapp.net']), 'g'), true);
});

test('le principal ne s’efface jamais', async () => {
  const r = new Relay({ primary: P });
  assert.equal(await r.yields(sock(P, [`${P}@s.whatsapp.net`]), 'g'), false);
});

test('principal absent du groupe ou erreur → le bot sert le groupe', async () => {
  const r = new Relay({ primary: P });
  assert.equal(await r.yields(sock('5091111', ['a@s.whatsapp.net']), 'g'), false);
  assert.equal(await new Relay({ primary: P }).yields(sock('5091111', [], true), 'g2'), false);
});

test('sans principal configuré, personne ne s’efface ; cache de 60 s', async () => {
  assert.equal(await new Relay({ primary: '' }).yields(sock('5091111', [`${P}@s.whatsapp.net`]), 'g'), false);
  let t = 0, calls = 0;
  const s = sock('5091111', [`${P}@s.whatsapp.net`]);
  const gm = s.groupMetadata;
  s.groupMetadata = async (...a) => (calls++, gm(...a));
  const r = new Relay({ primary: P, now: () => t });
  await r.yields(s, 'g'); await r.yields(s, 'g');
  assert.equal(calls, 1);
  t = 61_000; await r.yields(s, 'g');
  assert.equal(calls, 2);
});

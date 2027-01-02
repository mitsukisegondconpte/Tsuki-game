import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { MafiaGame, mafiaCount, MAFIA_RANK_PERIOD } from '../games/mafia.js';
import { register, _runtime } from '../index.js';
import { optionHash } from '../core/poll.js';
import { XpEngine } from '../core/xp.js';
import { MemoryStore } from '../core/store-memory.js';
import { FakeClock, silent } from './helpers.js';

const G = '120363000000000099@g.us';
const P = Array.from({ length: 12 }, (_, i) => `509500000${String(i).padStart(2, '0')}@s.whatsapp.net`);
const tick = () => new Promise((r) => setImmediate(r));
const wait = async () => {
  for (let i = 0; i < 20; i++) await tick();
};

function encryptVote(secret, pollId, creator, voter, option) {
  const iv = randomBytes(12);
  const key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(32), Buffer.from(`${pollId}${creator}${voter}Poll Vote`), 32));
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(`${pollId}\u0000${voter}`));
  const plain = Buffer.concat([Buffer.from([0x0a, 32]), Buffer.from(optionHash(option), 'hex')]);
  return { pollCreationMessageKey: { id: pollId }, vote: { encIv: iv, encPayload: Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]) } };
}

async function setup({ n = 5, simple = false, dmFail = [], start = true } = {}) {
  const clock = new FakeClock();
  const store = new MemoryStore();
  const xp = new XpEngine({ store, now: clock.now, log: silent });
  await xp.setEnabled(G, true);
  const out = [];
  const dms = [];
  const polls = [];
  const secret = randomBytes(32);
  let ended = 0;
  const game = new MafiaGame({
    groupId: G,
    xp,
    store,
    simple,
    timers: clock,
    rand: () => 0.4,
    log: silent,
    send: (t) => out.push(t),
    sendPrivate: async (jid, text) => {
      if (dmFail.includes(jid)) throw new Error('échec');
      dms.push({ jid, text });
    },
    sendPoll: async (to, name, values) => {
      polls.push({ to, values, id: `P${polls.length}` });
      return { key: { id: polls.at(-1).id }, message: { messageContextInfo: { messageSecret: secret } } };
    },
    onEnd: () => ended++,
  });
  game.open(P[0], 'Hôte');
  for (const p of P.slice(1, n)) game.join(p, 'J');
  if (start) {
    await game.start();
    await wait();
  }
  const by = (role) => game.order.filter((j) => game.players.get(j).role === role);
  return { game, clock, store, xp, out, dms, polls, secret, by, ended: () => ended, text: () => out.join('\n') };
}

const voteAll = (g, target) => {
  for (const v of g.alive()) if (g.phase === 'VOTING') g.vote(v, v === target ? g.alive().find((j) => j !== target) : target);
};

test('minimum de joueurs : 5 en complet, 4 en simple', async () => {
  const a = await setup({ n: 4, start: false });
  assert.equal(await a.game.start(), false);
  const b = await setup({ n: 4, simple: true });
  assert.equal(b.game.phase, 'NIGHT');
  assert.equal(b.by('detective').length + b.by('doctor').length, 0);
  assert.deepEqual([5, 7, 10, 12].map(mafiaCount), [1, 2, 3, 3]);
});

test('rôles distribués en privé, rien de secret dans le groupe', async () => {
  const s = await setup({ n: 7 });
  assert.equal(s.by('mafia').length, 2);
  assert.equal(s.by('detective').length, 1);
  assert.equal(s.by('doctor').length, 1);
  assert.equal(s.dms.filter((d) => d.text.startsWith('Tu es')).length, 7);
  assert.ok(!s.text().includes('Tes complices'));
  assert.equal(s.polls.length, 4); // 2 mafieux, détective, médecin
  assert.ok(s.polls.every((p) => !p.to.endsWith('@g.us')));
});

test('message privé en échec : partie annulée', async () => {
  const s = await setup({ dmFail: [P[2]] });
  assert.equal(s.game.phase, 'ENDED');
  assert.match(s.out.at(-1), /annulée/);
  assert.equal(s.clock.jobs.length, 0);
});

test('nuit : médecin qui sauve, détective informé, médecin pas deux fois la même cible', async () => {
  const s = await setup();
  const g = s.game;
  const [m] = s.by('mafia');
  const [det] = s.by('detective');
  const [doc] = s.by('doctor');
  const [c] = s.by('citizen');
  assert.equal(g.dmMessage(c, '1'), false); // un citoyen n'agit pas
  assert.equal(g.dmMessage(m, 'salut'), false);
  assert.equal(g.act(m, m), false);
  g.dmMessage(det, String(g.number(m)));
  assert.match(s.dms.at(-1).text, /fait partie de la Mafia/);
  g.act(doc, c);
  g.act(m, c);
  await wait();
  assert.equal(g.phase, 'VOTING');
  assert.match(s.text(), /Personne n’est mort/);
  voteAll(g, 'aucun'); // choix invalide : personne ne vote
  await s.clock.advance(g.cfg.voteMs);
  await wait();
  assert.equal(g.phase, 'NIGHT');
  assert.equal(g.act(doc, c), false);
});

test('les citoyens gagnent : XP et classement', async () => {
  const s = await setup();
  const g = s.game;
  const [m] = s.by('mafia');
  await s.clock.advance(g.cfg.nightMs);
  voteAll(g, m);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(g.phase, 'ENDED');
  assert.match(s.out.at(-1), /citoyens ont éliminé/);
  assert.equal(s.ended(), 1);
  assert.equal(s.clock.jobs.length, 0);
  await s.xp.flush();
  const bonus = s.xp.cfg.dailyBonus;
  assert.equal((await s.store.getUserXp(G, m, ['all'])).all, 3 + bonus);
  for (const j of g.order.filter((x) => x !== m)) assert.equal((await s.store.getUserXp(G, j, ['all'])).all, 28 + bonus);
  assert.equal((await s.store.top(G, MAFIA_RANK_PERIOD)).length, 4);
});

test('la Mafia gagne quand elle atteint la parité', async () => {
  const s = await setup({ n: 4, simple: true });
  const g = s.game;
  const [m] = s.by('mafia');
  g.act(m, s.by('citizen')[0]);
  await wait();
  voteAll(g, s.by('citizen')[1]);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(g.phase, 'ENDED');
  assert.match(s.out.at(-1), /La Mafia prend le village/);
});

test('sondages : action de nuit en privé puis vote de groupe', async () => {
  const s = await setup();
  const g = s.game;
  const [m] = s.by('mafia');
  const dmPoll = s.polls.find((p) => p.to === m);
  const ids = (voter) => ({ creators: ['999@lid'], voters: [voter] });
  assert.equal(g.pollVote(m, encryptVote(s.secret, dmPoll.id, '999@lid', m, dmPoll.values[0]), ids(m)), true);
  assert.ok(g.pending.get(m).target);
  await s.clock.advance(g.cfg.nightMs);
  await wait();
  const group = s.polls.findLast((p) => p.to === G);
  const [a, b] = g.alive();
  const i = group.values.findIndex((v) => v.startsWith(`${g.number(b)}.`));
  assert.equal(g.pollVote(a, encryptVote(s.secret, group.id, '999@lid', a, group.values[i]), ids(a)), true);
  assert.equal(g.votes.get(a), b);
});

test('inactivité : tout le monde muet = annulation sans XP ; arrêt manuel', async () => {
  const s = await setup();
  for (let i = 0; i < 2; i++) {
    await s.clock.advance(s.game.cfg.nightMs);
    await wait();
    await s.clock.advance(s.game.cfg.voteMs);
    await wait();
  }
  assert.equal(s.game.phase, 'ENDED');
  assert.match(s.out.at(-1), /Personne ne joue/);
  assert.equal(s.clock.jobs.length, 0);
  await s.xp.flush();
  assert.equal(s.store.xp.size, 0);

  const t = await setup();
  t.game.stop();
  assert.equal(t.ended(), 1);
  assert.equal(t.clock.jobs.length, 0);
});

test('intégration : commandes, numéro en privé, message vers un autre contact ignoré', async () => {
  const H = '120363000000000098@g.us';
  const OWN = '50955555555@s.whatsapp.net';
  const sock = { ev: new EventEmitter(), sent: [], user: { id: '50955555555:1@s.whatsapp.net' } };
  sock.sendMessage = async (jid, content) => sock.sent.push({ jid, ...content });
  sock.groupMetadata = async () => ({ participants: [{ id: P[0], admin: 'admin' }] });
  register(sock, { log: silent, primary: '', sessionId: 'maf' });
  const emit = async (key, text) => {
    sock.ev.emit('messages.upsert', { type: 'notify', messages: [{ key, message: { conversation: text } }] });
    await wait();
  };
  const cmd = (from, text) => emit({ remoteJid: H, participant: from, fromMe: false }, text);

  await cmd(P[0], '.mafia');
  const g = _runtime.games.get(H);
  for (const p of P.slice(1, 5)) await cmd(p, '.join');
  await cmd(P[0], '.start');
  assert.equal(g.phase, 'NIGHT');
  const m = g.order.find((j) => g.players.get(j).role === 'mafia');
  const victim = g.order.find((j) => j !== m);
  const n = String(g.number(victim));
  // Le numéro jumelé écrit à un joueur : ne doit pas compter comme l'action de ce joueur.
  await emit({ remoteJid: m, fromMe: true }, n);
  assert.equal(g.pending.get(m).target, null);
  await emit({ remoteJid: '7777@lid', remoteJidAlt: m, fromMe: false }, n);
  assert.equal(g.pending.get(m).target, victim);
  assert.ok(m !== OWN);

  await cmd(P[0], '.mafia info');
  assert.match(sock.sent.at(-1).text, /MAFIA/);
  await cmd(P[0], '.mafia stop');
  assert.equal(_runtime.games.has(H), false);
  await cmd(P[1], '.mafia classement');
  assert.match(sock.sent.at(-1).text, /pas activé/);
});

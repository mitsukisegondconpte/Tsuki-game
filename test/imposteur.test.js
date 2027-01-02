import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ImposteurGame, impostorConfigFromEnv, containsWord, RANK_PERIOD } from '../games/imposteur.js';
import { register, _runtime } from '../index.js';
import { XpEngine } from '../core/xp.js';
import { MemoryStore } from '../core/store-memory.js';
import { optionHash } from '../core/poll.js';
import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { FakeClock, silent } from './helpers.js';

const G = '120363000000000077@g.us';
const P = [1, 2, 3, 4].map((i) => `5094000000${i}@s.whatsapp.net`);
const OUT = '50949999999@s.whatsapp.net';
const WORD = 'montagne';
const tick = () => new Promise((r) => setImmediate(r));

async function setup({ n = 3, cfg = {}, dmFail = [], dmHang = false, xpOn = true, group = G, logs = [] } = {}) {
  const clock = new FakeClock();
  const store = new MemoryStore();
  const xp = new XpEngine({ store, now: clock.now, log: silent });
  if (xpOn) await xp.setEnabled(group, true);
  const out = [];
  const dms = [];
  let ended = 0;
  const log = { error: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), log: (...a) => logs.push(a.join(' ')) };
  const game = new ImposteurGame({
    groupId: group,
    xp,
    store,
    words: [WORD],
    cfg,
    timers: clock,
    rand: () => 0.3,
    log,
    send: (text) => out.push(text),
    sendPrivate: async (jid, text) => {
      if (dmHang) return new Promise(() => {});
      if (dmFail.includes(jid)) throw new Error('échec');
      dms.push({ jid, text });
    },
    onEnd: () => ended++,
  });
  game.open(P[0], 'Hôte');
  for (const p of P.slice(1, n)) game.join(p, 'J');
  return { game, clock, store, xp, out, dms, logs, ended: () => ended, last: () => out.at(-1) };
}

async function toVote(s) {
  await s.game.start();
  for (let i = 0; s.game.phase === 'CLUES'; i++) s.game.onMessage(s.game.current(), `indice ${i}`);
  await s.clock.advance(s.game.cfg.discussionMs);
  assert.equal(s.game.phase, 'VOTING');
}

const others = (g) => g.order.filter((j) => j !== g.impostor);
const voteOut = (g, target) => {
  for (const v of [...g.order]) g.vote(v, v === target ? g.order.find((j) => j !== target) : target);
};

test('création, inscriptions, doublons, inscription tardive, minimum de joueurs', async () => {
  const s = await setup({ n: 1 });
  assert.equal(s.game.phase, 'WAITING');
  assert.match(s.out[0], /IMPOSTEUR/);
  assert.equal(s.game.join(P[0]), false);
  assert.match(s.last(), /déjà inscrit/);
  assert.equal(await s.game.start(), false);
  assert.equal(s.game.phase, 'WAITING');
  assert.equal(s.game.join(P[1]), true);
  assert.equal(s.game.join(P[2]), true);
  assert.equal(s.game.players.size, 3);
  await s.game.start();
  assert.equal(s.game.join(P[3]), false);
  assert.equal(s.game.players.size, 3);
});

test('lobby expiré : annulation sous le minimum, départ automatique sinon', async () => {
  const a = await setup({ n: 2 });
  await a.clock.advance(a.game.cfg.lobbyMs);
  assert.equal(a.game.phase, 'ENDED');
  assert.equal(a.ended(), 1);
  const b = await setup({ n: 3 });
  await b.clock.advance(b.game.cfg.lobbyMs);
  assert.equal(b.game.phase, 'CLUES');
});

test('rôles et messages privés : un seul imposteur, mot jamais envoyé à lui ni au groupe', async () => {
  const s = await setup({ n: 4 });
  await s.game.start();
  assert.equal(s.dms.length, 4);
  assert.equal(new Set(s.dms.map((d) => d.jid)).size, 4);
  const imp = s.dms.filter((d) => d.text.includes('IMPOSTEUR'));
  assert.equal(imp.length, 1);
  assert.equal(imp[0].jid, s.game.impostor);
  assert.ok(!imp[0].text.includes(WORD));
  assert.equal(s.dms.filter((d) => d.text.includes(WORD)).length, 3);
  assert.ok(!s.out.join('\n').includes(WORD));
  assert.ok(!s.logs.join('\n').includes(WORD));
});

test('message privé en échec ou bloqué : joueur cité, partie annulée, mot non exposé', async () => {
  const s = await setup({ dmFail: [P[1]] });
  await s.game.start();
  assert.equal(s.game.phase, 'ENDED');
  assert.equal(s.ended(), 1);
  assert.match(s.last(), /@50940000002/);
  assert.match(s.last(), /annulée/);
  assert.ok(!s.out.join('\n').includes(WORD) && !s.logs.join('\n').includes(WORD));
  assert.equal(s.clock.jobs.length, 0);

  const h = await setup({ dmHang: true });
  const p = h.game.start();
  for (let i = 0; i < 3; i++) {
    await tick();
    await h.clock.advance(h.game.cfg.dmTimeoutMs);
  }
  await p;
  assert.equal(h.game.phase, 'ENDED');
  assert.equal(h.clock.jobs.length, 0);
});

test('arrêt pendant la distribution : la partie ne repart pas', async () => {
  const s = await setup();
  const p = s.game.start();
  s.game.stop();
  await p;
  assert.equal(s.game.phase, 'ENDED');
  assert.ok(s.dms.length <= 1);
});

test('indices : ordre imposé, passage automatique, longueur, délai dépassé', async () => {
  const s = await setup();
  await s.game.start();
  const [a, b, c] = s.game.order;
  assert.equal(s.game.current(), a);
  assert.equal(s.game.onMessage(b, 'pas mon tour'), false);
  assert.equal(s.game.onMessage(OUT, 'spectateur'), false);
  assert.equal(s.game.onMessage(a, 'x'.repeat(61)), true);
  assert.equal(s.game.current(), a);
  assert.equal(s.game.onMessage(a, 'haute'), true);
  assert.equal(s.game.current(), b);
  await s.clock.advance(s.game.cfg.clueMs);
  assert.equal(s.game.current(), c);
  s.game.onMessage(c, 'Haute !'); // copie : refusée, le tour ne change pas
  assert.equal(s.game.current(), c);
  assert.match(s.last(), /déjà été donné/);
  s.game.onMessage(c, 'neige');
  assert.equal(s.game.phase, 'CLUES'); // 3 joueurs : second tour
  for (const t of ['froid', 'sommet', 'ski']) s.game.onMessage(s.game.current(), t);
  assert.equal(s.game.phase, 'VOTING');
  assert.equal(s.game.clues.length, 5);
});

test('votes : non-joueur ignoré, auto-vote et doublon refusés, numéro accepté', async () => {
  const s = await setup({ n: 4 });
  await toVote(s);
  const [a, b] = s.game.order;
  const before = s.out.length;
  assert.equal(s.game.vote(OUT, '1'), false);
  assert.equal(s.out.length, before);
  assert.equal(s.game.vote(a, '1'), false);
  assert.match(s.last(), /toi-même/);
  assert.equal(s.game.vote(a, '9'), false);
  assert.equal(s.game.vote(a, '2'), true);
  assert.equal(s.game.votes.get(a), b);
  assert.equal(s.game.vote(a, '3'), false);
  assert.match(s.last(), /déjà voté/);
  assert.equal(s.game.votes.size, 1);
});

test('égalité : un nouveau vote, puis victoire de l’imposteur', async () => {
  const s = await setup({ n: 4 });
  await toVote(s);
  const [a, b, c, d] = s.game.order;
  s.game.vote(a, b);
  s.game.vote(b, a);
  s.game.vote(c, a);
  s.game.vote(d, b);
  assert.equal(s.game.phase, 'VOTING');
  assert.deepEqual([...s.game.candidates].sort(), [a, b].sort());
  assert.equal(s.game.vote(c, d), false); // hors des ex æquo
  s.game.vote(a, b);
  s.game.vote(b, a);
  s.game.vote(c, a);
  s.game.vote(d, b);
  await tick();
  assert.equal(s.game.phase, 'ENDED');
  assert.match(s.last(), /Victoire de l’imposteur/);
});

test('victoire des joueurs (mauvaise devinette) et XP exacts', async () => {
  const s = await setup();
  await toVote(s);
  const g = s.game;
  voteOut(g, g.impostor);
  assert.equal(g.phase, 'GUESSING');
  assert.equal(g.onMessage(others(g)[0], WORD), false);
  assert.equal(g.onMessage(g.impostor, 'bateau'), true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(g.phase, 'ENDED');
  assert.match(s.last(), /Victoire des joueurs/);
  assert.match(s.last(), /montagne/);
  await s.xp.flush();
  const bonus = s.xp.cfg.dailyBonus;
  for (const j of others(g)) assert.equal((await s.store.getUserXp(G, j, ['all'])).all, 23 + bonus);
  assert.equal((await s.store.getUserXp(G, g.impostor, ['all'])).all, 3 + bonus);
  assert.equal((await s.store.top(G, RANK_PERIOD)).length, 2);
  assert.equal((await s.store.getPlayer(G, others(g)[0])).wins, 1);
  assert.equal(s.clock.jobs.length, 0);
});

test('victoire de l’imposteur : mot deviné, ou innocent accusé', async () => {
  const s = await setup();
  await toVote(s);
  voteOut(s.game, s.game.impostor);
  s.game.onMessage(s.game.impostor, 'la Montagne');
  await new Promise((r) => setTimeout(r, 20));
  assert.match(s.last(), /Victoire de l’imposteur/);
  await s.xp.flush();
  assert.equal((await s.store.getUserXp(G, s.game.impostor, ['all'])).all, 43 + s.xp.cfg.dailyBonus);
  assert.equal((await s.store.top(G, RANK_PERIOD))[0].xp, 2);

  const w = await setup();
  await toVote(w);
  voteOut(w.game, others(w.game)[0]);
  await tick();
  assert.match(w.last(), /accusé à tort/);
});

test('devinette désactivée, sans réponse, aucun vote, XP désactivé', async () => {
  const a = await setup({ cfg: { guess: false } });
  await toVote(a);
  voteOut(a.game, a.game.impostor);
  await tick();
  assert.match(a.last(), /Victoire des joueurs/);

  const b = await setup({ xpOn: false });
  await toVote(b);
  voteOut(b.game, b.game.impostor);
  await b.clock.advance(b.game.cfg.guessMs);
  await tick();
  assert.match(b.last(), /Victoire des joueurs/);
  assert.equal((await b.store.top(G, RANK_PERIOD)).length, 0);

  const c = await setup();
  await toVote(c);
  await c.clock.advance(c.game.cfg.voteMs);
  await tick();
  assert.match(c.last(), /Personne n’a voté/);
});

test('arrêt manuel : minuteries nettoyées, plus rien ensuite, aucun XP', async () => {
  const s = await setup();
  await s.game.start();
  assert.ok(s.clock.jobs.length > 0);
  s.game.stop();
  s.game.stop();
  assert.equal(s.ended(), 1);
  assert.equal(s.clock.jobs.length, 0);
  const n = s.out.length;
  await s.clock.advance(1_000_000);
  assert.equal(s.game.onMessage(s.game.order[0], 'trop tard'), false);
  assert.equal(s.out.length, n);
  await s.xp.flush();
  assert.equal(s.store.xp.size, 0);
});

test('variables d’environnement', () => {
  assert.deepEqual(impostorConfigFromEnv({ IMPOSTEUR_VOTE_S: '30', IMPOSTEUR_CLUE_S: 'abc', IMPOSTEUR_GUESS: 'off' }), { voteMs: 30_000, guess: false });
});

test('intégration : commandes, droits, numéro @lid, isolation entre groupes', async () => {
  const H1 = '120363000000000081@g.us';
  const H2 = '120363000000000082@g.us';
  const LID = '111222333@lid';
  const sock = { ev: new EventEmitter(), sent: [], user: { id: '50955555555:1@s.whatsapp.net' } };
  const secret = randomBytes(32);
  sock.sendMessage = async (jid, content) => {
    sock.sent.push({ jid, ...content });
    if (content.poll) return { key: { id: 'PI' }, message: { messageContextInfo: { messageSecret: secret } } };
  };
  sock.groupMetadata = async () => ({ participants: [{ id: P[0], admin: 'admin' }] });
  register(sock, { log: silent, primary: '', sessionId: 'imp' });
  const say = async (group, from, message, key = {}) => {
    sock.ev.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: group, participant: from, fromMe: false, ...key }, message }] });
    for (let i = 0; i < 20; i++) await tick();
  };
  const cmd = (group, from, text, key) => say(group, from, { conversation: text }, key);
  const last = () => sock.sent.at(-1).text;

  await cmd(H1, P[1], '.imposteur');
  assert.match(last(), /admins/);
  await cmd(H1, P[0], '.imposteur');
  await cmd(H2, P[0], '.imposteur haiti');
  const g1 = _runtime.games.get(H1);
  const g2 = _runtime.games.get(H2);
  assert.ok(g1 && g2 && g1 !== g2);

  await cmd(H1, P[0], '.br');
  assert.match(last(), /déjà en cours/);
  await cmd(H1, P[1], '.join');
  await cmd(H1, LID, '.join', { participantAlt: P[2] });
  assert.equal(g1.players.size, 3);
  assert.equal(g2.players.size, 1);
  assert.equal(g1.players.get(LID).dm, P[2]);
  await cmd(H1, P[0], '.brstart'); // ne concerne pas l'imposteur
  assert.equal(g1.phase, 'WAITING');
  await cmd(H1, P[1], '.start'); // ni créateur ni admin
  assert.equal(g1.phase, 'WAITING');
  await cmd(H1, P[0], '.start');
  assert.equal(g1.phase, 'CLUES');
  assert.deepEqual(sock.sent.filter((m) => !m.jid.endsWith('@g.us')).map((m) => m.jid).sort(), [P[0], P[1], P[2]].sort());

  await cmd(H1, g1.current(), 'un indice');
  await cmd(H1, g1.current(), '.indice deux');
  for (const t of ['trois', 'quatre', 'cinq', 'six']) await cmd(H1, g1.current(), t);
  assert.equal(g1.phase, 'VOTING'); // sans commande : le sondage part seul
  const [a, b, c] = g1.order;
  const poll = sock.sent.findLast((m) => m.poll).poll;
  assert.equal(poll.selectableCount, 1);
  const ballot = encryptVote(secret, 'PI', '50955555555@s.whatsapp.net', c, poll.values[0]);
  await say(H1, c, { pollUpdateMessage: ballot });
  assert.equal(g1.votes.get(c), a);
  await say(H1, a, { extendedTextMessage: { text: '.vote @x', contextInfo: { mentionedJid: [b] } } });
  assert.equal(g1.votes.get(a), b);

  await cmd(H1, P[1], '.imposteur info');
  assert.match(last(), /2\/3 votes/);
  await cmd(H1, P[1], '.imposteur stop');
  assert.ok(_runtime.games.has(H1));
  await cmd(H1, P[0], '.imposteur stop');
  assert.equal(_runtime.games.has(H1), false);
  assert.ok(_runtime.games.has(H2));
  await cmd(H2, P[0], '.stopjeu');
  assert.equal(_runtime.games.has(H2), false);

  await cmd(H1, P[1], '.imposteur classement');
  assert.match(last(), /pas activé/);
  await _runtime.engine.setEnabled(H1, true);
  await _runtime.store.addXp([{ group_id: H1, user_id: P[1], period: RANK_PERIOD, xp: 3 }]);
  await cmd(H1, P[1], '.imposteur classement');
  assert.match(last(), /CLASSEMENT IMPOSTEUR[\s\S]*3\* pts/);
});

// Chiffre un vote comme le fait un téléphone.
function encryptVote(secret, pollId, creator, voter, option) {
  const iv = randomBytes(12);
  const key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(32), Buffer.from(`${pollId}${creator}${voter}Poll Vote`), 32));
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(`${pollId}\u0000${voter}`));
  const plain = Buffer.concat([Buffer.from([0x0a, 32]), Buffer.from(optionHash(option), 'hex')]);
  return { pollCreationMessageKey: { id: pollId }, vote: { encIv: iv, encPayload: Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]) } };
}

test('mot secret dans un indice : détection', () => {
  for (const t of ['Montagne', 'des montagnes !', 'm o n t a g n e', 'la MONTAGNE.']) assert.ok(containsWord(t, WORD), t);
  for (const t of ['mont', 'montagnard', 'haute']) assert.ok(!containsWord(t, WORD), t);
});

test('sondage : publié au vote, déchiffré, premier choix définitif', async () => {
  const s = await setup();
  const secret = randomBytes(32);
  const polls = [];
  s.game._sendPoll = async (name, values) => {
    polls.push({ name, values });
    return { key: { id: `POLL${polls.length}` }, message: { messageContextInfo: { messageSecret: secret } } };
  };
  await toVote(s);
  await tick();
  assert.equal(polls[0].values.length, 3);
  const g = s.game;
  const [a, b, c] = g.order;
  const BOT = '999@lid';
  const ids = (voter) => ({ creators: ['50955555555@s.whatsapp.net', BOT], voters: [voter] });
  const ballot = (voter, i) => encryptVote(secret, 'POLL1', BOT, voter, polls[0].values[i]);

  assert.equal(g.pollVote(OUT, ballot(OUT, 0), ids(OUT)), false); // non-joueur
  assert.equal(g.pollVote(a, ballot(a, 0), ids(a)), false); // soi-même
  assert.equal(g.pollVote(a, ballot(a, 1), ids(a)), true);
  assert.equal(g.pollVote(a, ballot(a, 2), ids(a)), false); // changement refusé
  assert.equal(g.votes.get(a), b);
  assert.equal(g.pollVote(b, ballot(b, 0), ids(b)), true);
  assert.equal(g.pollVote(c, ballot(c, 0), ids(c)), true);
  await tick();
  assert.notEqual(g.phase, 'VOTING');
});

test('sondage en échec : repli sur .vote', async () => {
  const s = await setup();
  s.game._sendPoll = async () => {
    throw new Error('refusé');
  };
  await toVote(s);
  await tick();
  assert.match(s.last(), /Sondage indisponible/);
  assert.equal(s.game.vote(s.game.order[0], '2'), true);
});

test('mot secret dans un indice : l’imposteur gagne aussitôt, qui que soit l’auteur', async () => {
  for (const who of [0, 1]) {
    const s = await setup();
    await s.game.start();
    if (who) s.game.onMessage(s.game.current(), 'haute');
    const author = s.game.current();
    assert.equal(s.game.onMessage(author, `les ${WORD}s`), true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(s.game.phase, 'ENDED');
    assert.match(s.last(), /Victoire de l’imposteur/);
    assert.equal(s.clock.jobs.length, 0);
    await s.xp.flush();
    assert.equal((await s.store.getUserXp(G, s.game.impostor, ['all'])).all, 43 + s.xp.cfg.dailyBonus);
  }
});

// Fait parler tout le monde sauf `mute`, jusqu'à la fin des indices.
async function playClues(s, mute) {
  for (let i = 0; s.game.phase === 'CLUES'; i++) {
    const j = s.game.current();
    if (mute.includes(j)) await s.clock.advance(s.game.cfg.clueMs);
    else s.game.onMessage(j, `indice ${i}`);
  }
}

test('joueur muet : exclu du vote, qui se termine sans lui', async () => {
  const s = await setup({ n: 4 });
  await s.game.start();
  const mute = others(s.game)[0];
  await playClues(s, [mute]);
  assert.equal(s.game.phase, 'VOTING');
  assert.ok(s.out.some((t) => t.includes('Exclu pour silence')));
  await s.clock.advance(s.game.cfg.discussionMs);
  assert.ok(!s.game.candidates.includes(mute));
  assert.equal(s.game.vote(mute, s.game.impostor), false);
  const voters = s.game.inGame();
  for (const v of voters) s.game.vote(v, v === s.game.impostor ? voters.find((j) => j !== v) : s.game.impostor);
  assert.equal(s.game.phase, 'GUESSING');
});

test('muet : imposteur = victoire des joueurs ; moins de 3 restants = annulation', async () => {
  const a = await setup();
  await a.game.start();
  await playClues(a, [a.game.impostor]);
  await tick();
  assert.equal(a.game.phase, 'ENDED');
  assert.match(a.last(), /Victoire des joueurs/);

  for (const muteAll of [false, true]) {
    const b = await setup();
    await b.game.start();
    await playClues(b, muteAll ? b.game.order : [others(b.game)[0]]);
    assert.equal(b.game.phase, 'ENDED');
    assert.match(b.last(), /annulée/);
    assert.equal(b.ended(), 1);
    assert.equal(b.clock.jobs.length, 0);
    await b.xp.flush();
    assert.equal(b.store.xp.size, 0);
  }
});

test('sondage envoyé dès le dernier indice ; discussion possible si configurée', async () => {
  for (const discussionMs of [0, 30_000]) {
    const s = await setup({ cfg: discussionMs ? { discussionMs } : {} });
    let polls = 0;
    s.game._sendPoll = async () => ({ key: { id: `P${++polls}` }, message: { messageContextInfo: { messageSecret: randomBytes(32) } } });
    await s.game.start();
    for (let i = 0; s.game.phase === 'CLUES'; i++) s.game.onMessage(s.game.current(), `indice ${i}`);
    await tick();
    assert.equal(polls, discussionMs ? 0 : 1);
    await s.clock.advance(discussionMs);
    await tick();
    assert.equal(polls, 1);
    assert.equal(s.game.phase, 'VOTING');
    s.game.stop();
  }
});

test('récapitulatif des indices avant le sondage et avant un second vote', async () => {
  const s = await setup({ n: 4 });
  await toVote(s);
  const recap = s.out.find((t) => t.includes('Réfléchissez bien'));
  assert.ok(s.out.indexOf(recap) < s.out.findIndex((t) => t.includes('*VOTE*')));
  assert.match(recap, /@\d+ : indice 0 → indice 4/);
  const [a, b, c, d] = s.game.order;
  s.game.vote(a, b);
  s.game.vote(b, a);
  s.game.vote(c, a);
  s.game.vote(d, b);
  assert.equal(s.out.filter((t) => t.includes('Réfléchissez bien')).length, 2);
});

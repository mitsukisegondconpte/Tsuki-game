import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { register, _runtime } from '../index.js';
import { SupabaseStore } from '../core/store-supabase.js';
import { silent } from './helpers.js';

const G = '120363000000000001@g.us';
const U1 = '50911111111@s.whatsapp.net';
const U2 = '50922222222@s.whatsapp.net';
const U3 = '50933333333@s.whatsapp.net';

function fakeSock(id) {
  const sock = { ev: new EventEmitter(), sent: [], user: { id: `${id}:1@s.whatsapp.net` } };
  sock.sendMessage = async (jid, content) => sock.sent.push({ jid, ...content });
  sock.groupMetadata = async () => ({ participants: [{ id: U1, admin: 'admin' }, { id: U2 }] });
  sock.say = async (from, text, extra = {}) => {
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{ key: { remoteJid: G, participant: from, fromMe: false }, pushName: 'T', message: { conversation: text, ...extra } }],
    });
    await new Promise((r) => setImmediate(r));
  };
  // Message envoyé depuis le numéro jumelé lui-même (le propriétaire du bot).
  sock.sayAsOwner = async (text) => {
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{ key: { remoteJid: G, fromMe: true }, message: { conversation: text } }],
    });
    await new Promise((r) => setImmediate(r));
  };
  return sock;
}

test('commandes : .jeux, .br + .join, partie déjà en cours, .brstop (admin seulement)', async () => {
  const sock = fakeSock('A');
  register(sock, { log: silent });
  register(sock, { log: silent }); // un second appel ne doit pas dupliquer l'écoute
  assert.equal(sock.ev.listenerCount('messages.upsert'), 1);

  await sock.say(U1, '.jeux');
  assert.match(sock.sent.at(-1).text, /BATAILLE ROYALE/);

  await sock.say(U1, '.br');
  assert.match(sock.sent.at(-1).text, /BATAILLE ROYALE/);
  assert.match(sock.sent.at(-1).text, /TOUT message/);
  await sock.say(U2, '.join');
  assert.match(sock.sent.at(-1).text, /est inscrit \(2 joueurs\)/);
  await sock.say(U3, '.br'); // simple membre : refusé
  assert.match(sock.sent.at(-1).text, /Seuls les \*admins\*/);
  await sock.say(U1, '.br'); // admin : mais une partie est déjà en cours
  assert.match(sock.sent.at(-1).text, /déjà en cours/);

  const before = sock.sent.length;
  await sock.say(U3, '.brstop'); // ni hôte ni admin
  assert.equal(sock.sent.length, before);
  assert.ok(_runtime.games.has(G));

  await sock.say(U2, '.brstop'); // U2 n'est pas admin non plus
  assert.ok(_runtime.games.has(G));
  await sock.say(U1, '.brstop'); // hôte + admin
  assert.match(sock.sent.at(-1).text, /Partie annulée/);
  assert.equal(_runtime.games.has(G), false);
});

test('.xp : désactivé par défaut, activation réservée aux admins, propriétaire du bot autorisé', async () => {
  const sock = fakeSock('A');
  register(sock, { log: silent });
  assert.equal(_runtime.engine.isEnabled(G), false);

  await sock.say(U2, '.xp');
  assert.match(sock.sent.at(-1).text, /pas activé/);
  await sock.say(U2, '.rank');
  assert.match(sock.sent.at(-1).text, /pas activé/);
  await sock.say(U2, '.top');
  assert.match(sock.sent.at(-1).text, /pas activé/);

  await sock.say(U2, '.xp on'); // U2 n'est pas admin
  assert.match(sock.sent.at(-1).text, /Seuls les admins/);
  assert.equal(_runtime.engine.isEnabled(G), false);
  await sock.say(U3, '.xp on'); // U3 non plus
  assert.equal(_runtime.engine.isEnabled(G), false);

  await sock.say(U1, '.xp on'); // U1 est admin
  assert.match(sock.sent.at(-1).text, /XP activé/);
  assert.equal(_runtime.engine.isEnabled(G), true);
  assert.deepEqual(await _runtime.store.getEnabledGroups(), [G]); // enregistré dans le stockage
  await sock.say(U1, '.xp on');
  assert.match(sock.sent.at(-1).text, /déjà activé/);
  await sock.say(U2, '.xp');
  assert.match(sock.sent.at(-1).text, /activé/);

  const n = sock.sent.length;
  await sock.sayAsOwner('bonjour tout le monde'); // message libre du propriétaire : ignoré
  assert.equal(sock.sent.length, n);
  await sock.sayAsOwner('.xp off'); // commande du propriétaire : acceptée sans être admin du groupe
  assert.match(sock.sent.at(-1).text, /XP désactivé/);
  assert.equal(_runtime.engine.isEnabled(G), false);
  await sock.sayAsOwner('.xp on');
  assert.equal(_runtime.engine.isEnabled(G), true);
  await sock.say(U2, '.xp truc');
  assert.match(sock.sent.at(-1).text, /Utilise/);
});

test('.rank et .top lisent l’XP accumulé', async () => {
  const sock = fakeSock('A');
  register(sock, { log: silent });
  assert.equal(_runtime.engine.isEnabled(G), true); // activé par le test précédent
  _runtime.engine.award(G, U2, 40);
  await _runtime.engine.flush();
  const n0 = sock.sent.length;
  await sock.say(U2, '.rank');
  for (let i = 0; i < 100 && sock.sent.length === n0; i++) await new Promise((r) => setTimeout(r, 20)); // rendu image asynchrone
  const last = sock.sent.at(-1);
  if (last.image) {
    // fiche image : JPEG, légende = mention seule
    assert.equal(last.mimetype, 'image/jpeg');
    assert.equal(last.image[0], 0xff);
    assert.match(last.caption, /^@\d+$/);
    assert.deepEqual(last.mentions, [U2]);
  } else {
    assert.match(last.text, /Niveau \*1\*/);
    assert.match(last.text, /\*40\* XP/);
    assert.match(last.text, /#1/);
  }
  await sock.say(U2, '.top semaine');
  assert.match(sock.sent.at(-1).text, /CLASSEMENT DE LA SEMAINE/);
  await sock.say(U2, '.top blabla');
  assert.match(sock.sent.at(-1).text, /Utilise/);
});

test('verrou par groupe : une seule session répond', async () => {
  const s1 = fakeSock('111');
  const s2 = fakeSock('222');
  // (le groupe G est déjà réservé par la session « A » ci-dessus ; on teste un autre groupe)
  const H = '120363000000000002@g.us';
  register(s1, { log: silent, sessionId: 's1' });
  register(s2, { log: silent, sessionId: 's2' });
  const msg = { type: 'notify', messages: [{ key: { remoteJid: H, participant: U1, fromMe: false }, message: { conversation: '.jeux' } }] };
  s1.ev.emit('messages.upsert', msg);
  s2.ev.emit('messages.upsert', msg);
  await new Promise((r) => setImmediate(r));
  assert.equal(s1.sent.length + s2.sent.length, 1);
});

test('SupabaseStore : URL, en-têtes et lecture du compteur', async () => {
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, opts });
    let body = url.includes('count') || opts.headers.Prefer === 'count=exact' ? [] : [{ user_id: 'x@s.whatsapp.net', xp: '12.5' }];
    if (url.includes('/group_settings')) body = [{ group_id: 'a@g.us' }, { group_id: 'b@g.us' }];
    return { ok: true, status: 200, headers: { get: () => '0-0/7' }, json: async () => body, text: async () => '' };
  };
  const st = new SupabaseStore({ url: 'https://abc.supabase.co/', key: 'K', fetchFn: fakeFetch });

  await st.addXp([{ group_id: 'g', user_id: 'u', period: 'all', xp: 1 }]);
  assert.equal(calls[0].url, 'https://abc.supabase.co/rest/v1/rpc/add_xp');
  assert.equal(calls[0].opts.headers.apikey, 'K');

  const top = await st.top('1@g.us', 'd:2026-12-20', 5);
  assert.match(calls[1].url, /group_id=eq\.1%40g\.us&period=eq\.d%3A2026-12-20/);
  assert.deepEqual(top, [{ user_id: 'x@s.whatsapp.net', xp: 12.5 }]);

  assert.equal(await st.countAbove('g', 'all', 10), 7);

  await st.getUserXp('g', 'u', ['all', 'd:2026-12-20']);
  assert.match(calls.at(-1).url, /period=in\.\(%22all%22%2C%22d%3A2026-12-20%22\)/);

  assert.deepEqual(await st.getEnabledGroups(), ['a@g.us', 'b@g.us']);
  assert.match(calls.at(-1).url, /group_settings\?xp_enabled=eq\.true/);
  await st.setGroupXp('a@g.us', true);
  const last = calls.at(-1);
  assert.match(last.url, /group_settings\?on_conflict=group_id/);
  assert.equal(last.opts.method, 'POST');
  assert.equal(JSON.parse(last.opts.body).xp_enabled, true);
  assert.equal(JSON.parse(last.opts.body).group_id, 'a@g.us');

  assert.throws(() => new SupabaseStore({ url: '', key: '' }), /requis/);

  const failing = new SupabaseStore({ url: 'https://a.co', key: 'K', fetchFn: async () => ({ ok: false, status: 401, text: async () => 'nope' }) });
  await assert.rejects(() => failing.top('g', 'all'), /Supabase 401/);
});

test('jeux rapides : .chiffre, message normal ignoré, .join sans effet, .stopjeu', async () => {
  const sock = fakeSock('Q');
  register(sock, { log: silent });
  _runtime.games.delete(G);
  _runtime.owners.clear();
  await sock.say(U1, '.chiffre');
  assert.match(sock.sent.at(-1).text, /Chiffre mystère/);
  const n = sock.sent.length;
  await sock.say(U2, 'salut tout le monde');
  assert.equal(sock.sent.length, n); // message normal : pas de réponse du bot
  await sock.say(U2, '.join'); // pas de crash
  await sock.say(U3, '.quiz'); // simple membre : refusé
  assert.match(sock.sent.at(-1).text, /Seuls les \*admins\*/);
  await sock.say(U1, '.quiz');
  assert.match(sock.sent.at(-1).text, /déjà en cours/);
  await sock.say(U3, '.stopjeu'); // ni hôte ni admin
  assert.ok(_runtime.games.has(G));
  await sock.say(U1, '.stopjeu');
  assert.match(sock.sent.at(-1).text, /Jeu arrêté/);
  assert.ok(!_runtime.games.has(G));
});

test('jeux rapides : .quiz, .melange haiti et catégorie inconnue', async () => {
  const sock = fakeSock('R');
  register(sock, { log: silent });
  _runtime.games.delete(G);
  _runtime.owners.clear();
  await sock.say(U1, '.quiz 2');
  assert.match(sock.sent.at(-1).text, /Manche 1\/2/);
  await sock.say(U1, '.stopjeu');
  await sock.say(U1, '.melange zzz');
  assert.match(sock.sent.at(-1).text, /Catégorie inconnue/);
  await sock.say(U1, '.melange haiti');
  assert.match(sock.sent.at(-1).text, /Mot mélangé/);
  await sock.say(U1, '.stopjeu');
});

test('passage de niveau annoncé dans le groupe avec mention', async () => {
  const sock = fakeSock('L');
  register(sock, { log: silent });
  _runtime.owners.clear();
  _runtime.games.delete(G);
  _runtime.engine.enabled.add(G);
  await sock.say(U1, '.jeux'); // enregistre la session du groupe
  const before = sock.sent.length;
  _runtime.engine.award(G, U3, 250); // niveau 2
  await new Promise((r) => setTimeout(r, 2300));
  const msg = sock.sent.slice(before).find((m) => /NIVEAU 2/.test(m.text || ''));
  assert.ok(msg, 'annonce attendue');
  assert.deepEqual(msg.mentions, [U3]);
});

test('SupabaseStore.claimSend : insertion ignorée si la clé existe', async () => {
  const calls = [];
  const answers = [[{ key: 'k' }], []];
  const store = new SupabaseStore({
    url: 'https://x.supabase.co',
    key: 'k',
    fetchFn: async (url, opt) => (calls.push({ url, opt }), { ok: true, json: async () => answers.shift() }),
  });
  assert.equal(await store.claimSend('k'), true);
  assert.equal(await store.claimSend('k'), false);
  assert.match(calls[0].opt.headers.Prefer, /ignore-duplicates/);
});

test('lancer un jeu : réservé aux admins et au propriétaire du bot (tous les jeux)', async () => {
  const sock = fakeSock('K');
  register(sock, { log: silent });
  _runtime.games.delete(G);
  _runtime.owners.clear();
  for (const c of ['.br', '.melange', '.chiffre', '.calcul', '.pendu', '.quiz']) {
    await sock.say(U2, c); // U2 : simple membre
    assert.match(sock.sent.at(-1).text, /Seuls les \*admins\*/, c);
    assert.ok(!_runtime.games.has(G), c);
  }
  await sock.sayAsOwner('.chiffre'); // propriétaire du bot, sans être admin du groupe
  assert.ok(_runtime.games.has(G));
  await sock.say(U2, 'répondre 50'); // tout le monde peut jouer
  await sock.sayAsOwner('.stopjeu');
  assert.ok(!_runtime.games.has(G));
});

test('.interdit creole : admins seulement, pénalité -100 XP, message d’avertissement unique', async () => {
  const sock = fakeSock('C');
  register(sock, { log: silent });
  _runtime.games.delete(G);
  _runtime.owners.clear();
  _runtime.creole.clear();
  _runtime.creoleWarn.clear();
  _runtime.engine.enabled.add(G);
  await sock.say(U2, '.interdit creole'); // simple membre
  assert.match(sock.sent.at(-1).text, /Seuls les admins/);
  assert.ok(!_runtime.creole.has(G));
  const n = sock.sent.length;
  await sock.say(U2, 'mwen pa konnen kisa w ap di'); // règle inactive : rien ne se passe
  assert.equal(sock.sent.length, n);
  await sock.say(U1, '.interdit creole'); // admin
  assert.match(sock.sent.at(-1).text, /CRÉOLE STRICTEMENT INTERDIT/);
  assert.ok(_runtime.creole.has(G));
  _runtime.engine.add(G, U2, 250);
  await _runtime.engine.flush();
  const base = (await _runtime.store.getUserXp(G, U2, ['all'])).all; // XP déjà gagné par U2 dans les tests précédents
  await sock.say(U2, 'bonjou tout moun, sak pase');
  const warn = sock.sent.at(-1);
  assert.match(warn.text, /-100 XP/);
  assert.deepEqual(warn.mentions, [U2]);
  const after = sock.sent.length;
  await sock.say(U2, 'mwen pa vle jwe jodi a'); // dans les 20 s : pénalisé sans nouveau message
  assert.equal(sock.sent.length, after);
  await _runtime.engine.penalize(G, 'attente', 1); // attend la fin des pénalités en cours
  const xp = await _runtime.store.getUserXp(G, U2, ['all']);
  assert.equal(xp.all, base - 200); // 2 messages en créole = 2 × -100
  await sock.say(U2, 'salut tout le monde, on joue ?'); // français : pas de sanction
  assert.equal((await _runtime.store.getUserXp(G, U2, ['all'])).all, base - 200);
  await sock.say(U1, '.autorise creole');
  assert.match(sock.sent.at(-1).text, /désactivée/);
  assert.ok(!_runtime.creole.has(G));
});

test('relais : un bot secondaire reste muet quand le bot principal est dans le groupe', async () => {
  const sock = fakeSock('5091111');
  sock.groupMetadata = async () => ({ participants: [{ id: U1, admin: 'admin' }, { id: '50932596504@s.whatsapp.net' }] });
  const R = '120363000000000077@g.us';
  register(sock, { log: silent });
  sock.ev.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: R, participant: U1, fromMe: false }, pushName: 'T', message: { conversation: '.jeux' } }] });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(sock.sent.length, 0);
});

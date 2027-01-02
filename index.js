// Point d'entrée : register(sock, ctx) branche les jeux sur une session Baileys sans toucher au gestionnaire du bot.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { BattleRoyale } from './games/br.js';
import { QuickGame, scrambleKind, numberKind, calcKind, hangmanKind, quizKind } from './games/quick.js';
import { ImposteurGame, impostorConfigFromEnv, formatImposteurRanking, RANK_PERIOD } from './games/imposteur.js';
import { MafiaGame, formatMafiaRanking, MAFIA_RANK_PERIOD } from './games/mafia.js';
import { buildWordBank } from './core/words.js';
import { validateQuiz } from './core/quiz.js';
import { XpEngine } from './core/xp.js';
import { MemoryStore } from './core/store-memory.js';
import { SupabaseStore } from './core/store-supabase.js';
import { validatePersos } from './core/persos.js';
import { periodKeys } from './core/time.js';
import { progress } from './core/levels.js';
import { norm } from './core/text.js';
import { DigestScheduler } from './core/digest.js';
import { detectCreole } from './core/creole.js';
import { Relay } from './core/relay.js';
import { renderRankCard, fetchAvatar } from './core/card.js';
import { rankCard, topBoard, levelUpText, banner, LINE } from './core/style.js';

const PREFIX = '.';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OWNER_TTL_MS = 10 * 60_000;
const PERSO_TTL_MS = 30 * 60_000;

const rt = { relay: null, creole: new Set(), creoleWarn: new Map(), allSocks: new Set(), digest: null, socks: new Map(), levelQueue: new Map(), bank: null, quiz: null, engine: null, store: null, ready: null, games: new Map(), owners: new Map(), persos: null, persosAt: 0, log: console };

const levelMsg = (e) => levelUpText(e, tag);

async function canSendHere(g) {
  for (const s of rt.allSocks) if (!(await rt.relay.yields(s, g))) return true;
  return false;
}

// Annonces groupées : on attend 2 s pour passer après le résultat d'une partie et éviter une rafale de messages.
function announceLevel(e) {
  const q = rt.levelQueue.get(e.group) || { items: [], timer: null };
  q.items.push(e);
  rt.levelQueue.set(e.group, q);
  if (q.timer) return;
  q.timer = setTimeout(async () => {
    rt.levelQueue.delete(e.group);
    // Une annonce de niveau n'est faite qu'une fois par joueur et par niveau, même après un redémarrage.
    const items = [];
    if (!(await canSendHere(e.group))) return; // le bot principal annonce
    for (const i of q.items) {
      try {
        if (await rt.store.claimSend(`level:${i.group}:${i.user}:${i.to}`)) items.push(i);
      } catch {
        items.push(i); // base injoignable : mieux vaut annoncer que se taire
      }
    }
    if (!items.length) return;
    try {
      await sendToGroup(e.group, items.map(levelMsg).join('\n\n'), [...new Set(items.map((i) => i.user))]);
    } catch (err) {
      rt.log.error?.('[games] annonce de niveau échouée :', err?.message);
      for (const i of items) await Promise.resolve(rt.store.releaseSend(`level:${i.group}:${i.user}:${i.to}`)).catch(() => {});
    }
  }, 2000);
  q.timer.unref?.();
}

// Envoie par la session qui connaît le groupe, sinon essaie les autres sessions (une session hors du groupe échoue).
async function sendToGroup(group, text, mentions = []) {
  const first = rt.socks.get(group);
  const order = [first, ...[...rt.allSocks].filter((s) => s !== first)].filter(Boolean);
  const mine = [];
  for (const s of order) if (!(await rt.relay?.yields(s, group))) mine.push(s);
  if (!mine.length) throw new Error('relais : le bot principal gère ce groupe');
  let lastErr = new Error('aucune session connectée');
  for (const s of mine) {
    try {
      await s.sendMessage(group, { text, mentions });
      rt.socks.set(group, s);
      return;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

function ensureRuntime(ctx) {
  if (rt.engine) return;
  rt.log = ctx.log || console;
  // Bot principal (relais) : GAMES_PRIMARY, ex. 50932596504. Les autres bots se taisent dans les groupes où il est présent.
  rt.relay = new Relay({ primary: ctx.primary ?? process.env.GAMES_PRIMARY ?? '50932596504' });
  const url = ctx.supabase?.url || process.env.SUPABASE_URL;
  const key = ctx.supabase?.key || process.env.SUPABASE_SERVICE_KEY;
  if (url && key) rt.store = new SupabaseStore({ url, key });
  else {
    rt.store = new MemoryStore();
    rt.log.warn?.('[games] Supabase non configuré : les scores et l’activation de l’XP seront perdus au redémarrage.');
  }
  rt.engine = new XpEngine({ store: rt.store, log: rt.log });
  rt.engine.start();
  rt.engine.onLevelUp = announceLevel;

  rt.ready = Promise.all([
    rt.engine.load().catch((e) => rt.log.error?.('[games] lecture des groupes XP impossible :', e.message)),
    Promise.resolve(rt.store.getCreoleGroups())
      .then((l) => (rt.creole = new Set(l)))
      .catch((e) => rt.log.warn?.('[games] règle créole non chargée (colonne creole_ban absente ? relance sql/schema.sql) :', e.message)),
  ]);
  rt.digest = new DigestScheduler({ canSend: canSendHere, engine: rt.engine, store: rt.store, log: rt.log, send: sendToGroup });
  rt.ready.then(() => rt.digest.start());
}

async function loadPersos() {
  if (rt.persos && Date.now() - rt.persosAt < PERSO_TTL_MS) return rt.persos;
  let list = null;
  try {
    list = await rt.store.getPersonnages();
  } catch (e) {
    rt.log.warn?.('[games] lecture des personnages en base impossible :', e.message);
  }
  if (!list?.length) {
    for (const f of ['perso.json', 'perso.exemple.json']) {
      const p = path.join(HERE, 'data', f);
      if (fs.existsSync(p)) {
        list = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (f !== 'perso.json') rt.log.warn?.('[games] perso.json absent : personnages d’exemple utilisés.');
        break;
      }
    }
  }
  const { kept, problems } = validatePersos(list || []);
  if (problems.length && !rt.persos) rt.log.warn?.(`[games] personnages à vérifier :\n${problems.join('\n')}`);
  rt.persos = kept;
  rt.persosAt = Date.now();
  return rt.persos;
}

function readJson(...names) {
  for (const f of names) {
    const p = path.join(HERE, 'data', f);
    if (fs.existsSync(p)) return { file: f, data: JSON.parse(fs.readFileSync(p, 'utf8')) };
  }
  return null;
}

function loadBank() {
  if (!rt.bank) rt.bank = buildWordBank(readJson('mots.json')?.data || {});
  return rt.bank;
}

function loadQuiz() {
  if (rt.quiz) return rt.quiz;
  const src = readJson('quiz.json', 'quiz.exemple.json');
  if (src?.file !== 'quiz.json') rt.log.warn?.('[games] quiz.json absent : questions d’exemple utilisées.');
  const { kept, problems } = validateQuiz(src?.data || []);
  if (problems.length) rt.log.warn?.(`[games] questions de quiz à vérifier :\n${problems.join('\n')}`);
  rt.quiz = kept;
  return kept;
}

// Un seul compte jumelé gère un groupe à la fois (évite les réponses en double entre sessions).
function claim(group, id) {
  const now = Date.now();
  const o = rt.owners.get(group);
  if (!o || o.id === id || now - o.ts > OWNER_TTL_MS) {
    rt.owners.set(group, { id, ts: now });
    return true;
  }
  return false;
}

function unwrap(m) {
  const x = m.message || {};
  return x.ephemeralMessage?.message || x.viewOnceMessage?.message || x.documentWithCaptionMessage?.message || x;
}

function textOf(x) {
  return x.conversation || x.extendedTextMessage?.text || x.imageMessage?.caption || x.videoMessage?.caption || '';
}

async function isGroupAdmin(sock, group, jid) {
  try {
    const meta = await sock.groupMetadata(group);
    return meta.participants.some((p) => p.admin && [p.id, p.lid, p.phoneNumber].filter(Boolean).includes(jid));
  } catch {
    return false;
  }
}

const tag = (jid) => `@${jid.split('@')[0].split(':')[0]}`;
const ownJid = (sock) => (sock.user?.id || '').replace(/:\d+@/, '@');
const PERIODS = { jour: 'day', semaine: 'week', mois: 'month', general: 'all', général: 'all', '': 'all' };
const GAME_LOCK = '🔒 Seuls les *admins* du groupe et le *propriétaire du bot* peuvent lancer un jeu. Tout le monde peut y jouer !';
const CREOLE_PENALTY = 100;
const XP_OFF = '📴 L’XP n’est pas activé dans ce groupe. Un admin peut l’activer avec *.xp on*.';

const HELP = [
  banner('🎮', 'JEUX DU GROUPE'),
  '',
  '⚔️ *BATAILLE ROYALE*',
  '   *.br* · *.br anime* · *.br death note*',
  '   *.join* s\'inscrire · *.brstart* lancer · *.brstop* annuler',
  '',
  '⚡ *JEUX RAPIDES* — le premier qui trouve gagne',
  '   🔤 *.melange* [haiti] [nb] · mot mélangé',
  '   🔢 *.chiffre* · devine de 1 à 100',
  '   🧮 *.calcul* [nb] · calcul rapide',
  '   🪢 *.pendu* [haiti] · le pendu',
  '   ❓ *.quiz* [catégorie] [nb] · A/B/C/D ou réponse libre',
  '   🛑 *.stopjeu* · arrêter (admin / lanceur)',
  '',
  '🕵️ *IMPOSTEUR*',
  '   *.imposteur* [haiti] · *.join* · *.start*',
  '   🗳️ vote par sondage · *.imposteur info* / *stop* / *classement*',
  '',
  '🔪 *MAFIA*',
  '   *.mafia* [simple] · *.join* · *.start*',
  '   *.mafia info* / *stop* / *classement*',
  '',
  LINE,
  '🏅 *.rank* · ta fiche (niveau, XP, classement)',
  '🏆 *.top* · *.top jour* · *.top semaine* · *.top mois*',
  '📊 *.xp* · état de l\'XP · *.xp on* / *.xp off* (admins)',
  '🚫 *.interdit creole* · créole interdit, -100 XP par message (admins)',
  LINE,
  '💬 XP activé : chaque message utile rapporte de l\'XP, les jeux encore plus !',
].join('\n');

export function register(sock, ctx = {}) {
  if (sock.__tsukiGames) return;
  sock.__tsukiGames = true;
  ensureRuntime(ctx);
  rt.allSocks.add(sock);
  const sessionId = ctx.sessionId || sock.user?.id?.split(':')[0] || 'default';
  // GAMES_TEST=1 : parties à 1 joueur possibles, lobby court, 2 vies (pour tester seul).
  const testMode = ctx.testMode ?? process.env.GAMES_TEST === '1';
  const brCfg = testMode ? { minPlayers: 1, lives: 2, lobbyMs: 15_000 } : {};

  const say = (group, text, mentions = []) => sock.sendMessage(group, { text, mentions });

  const cleanJid = (j) => String(j || '').replace(/:\d+@/, '@');
  const ownIds = () => [...new Set([sock.user?.id, sock.user?.lid, sock.user?.phoneNumber].filter(Boolean).map(cleanJid))];

  // Messages privés : seulement les actions de nuit d'une partie de Mafia gérée par cette session.
  function handlePrivate(m) {
    const chat = m.key?.remoteJid;
    if (!/@(s\.whatsapp\.net|lid)$/.test(chat || '')) return;
    const chatIds = [chat, m.key.remoteJidAlt, m.key.senderPn].filter(Boolean).map(cleanJid);
    const me = ownIds();
    // Message du numéro jumelé : accepté seulement dans sa propre discussion, jamais dans celle d'un autre.
    if (m.key.fromMe && !chatIds.some((j) => me.includes(j))) return;
    const ids = m.key.fromMe ? me : chatIds;
    const x = unwrap(m);
    for (const game of rt.games.values()) {
      if (!(game instanceof MafiaGame) || game.sessionId !== sessionId) continue;
      const player = game.findPlayer(ids);
      if (!player) continue;
      if (x.pollUpdateMessage) game.pollVote(player, x.pollUpdateMessage, { creators: me, voters: ids });
      else game.dmMessage(player, textOf(x));
      return;
    }
  }

  async function handle(m) {
    const group = m.key?.remoteJid;
    if (!group?.endsWith('@g.us')) return handlePrivate(m);
    const fromMe = !!m.key.fromMe;
    const x = unwrap(m);
    const text = textOf(x).trim();
    // Un vote de sondage n'a pas de texte : il n'est traité que pendant une partie d'imposteur.
    const current = rt.games.get(group);
    const pollVote = current instanceof ImposteurGame || current instanceof MafiaGame ? x.pollUpdateMessage : null;
    if (!text && !pollVote) return;
    // Le propriétaire du numéro jumelé peut utiliser les commandes ; ses autres messages (et les réponses du bot) sont ignorés.
    if (fromMe && !pollVote && !text.startsWith(PREFIX)) return;
    const sender = fromMe ? ownJid(sock) : m.key.participant || m.participant;
    if (!sender) return;
    if (await rt.relay.yields(sock, group)) return; // le bot principal gère ce groupe
    if (!claim(group, sessionId)) return;
    rt.socks.set(group, sock);
    await rt.ready;

    const name = m.pushName || '';
    const isCommand = text.startsWith(PREFIX);
    const game = rt.games.get(group);
    if (pollVote) {
      if (game instanceof ImposteurGame || game instanceof MafiaGame) {
        const ids = (list) => [...new Set(list.filter(Boolean).map((j) => j.replace(/:\d+@/, '@')))];
        const me = [sock.user?.id, sock.user?.lid, sock.user?.phoneNumber];
        game.pollVote(sender, pollVote, {
          creators: ids(me),
          voters: ids(fromMe ? me : [sender, m.key.participantAlt, m.key.participantPn]),
        });
      }
      return;
    }
    const admin = async () => fromMe || (await isGroupAdmin(sock, group, sender));
    // Adresse des messages privés : le numéro si WhatsApp ne donne qu'un identifiant @lid dans le groupe.
    const dm = fromMe ? sender : [m.key.participantAlt, m.key.participantPn].find((j) => j?.endsWith('@s.whatsapp.net')) || sender;

    // Règle « créole interdit » (activée par un admin avec .interdit creole) : -100 XP, quel que soit le jeu en cours.
    if (!isCommand && !fromMe && rt.creole.has(group) && detectCreole(text)) {
      let lost = 0;
      try {
        lost = await rt.engine.penalize(group, sender, CREOLE_PENALTY);
      } catch (e) {
        rt.log.error?.('[games] pénalité créole échouée :', e?.message);
      }
      const k = `${group}|${sender}`;
      if (Date.now() - (rt.creoleWarn.get(k) || 0) > 20_000) {
        rt.creoleWarn.set(k, Date.now());
        const sanction = !rt.engine.isEnabled(group) ? '' : lost > 0 ? `\n💸 *-${lost} XP* pour ${tag(sender)}` : `\n💸 ${tag(sender)} n'a plus d'XP à perdre… mais la règle reste la règle !`;
        await say(group, `🚫 *CRÉOLE STRICTEMENT INTERDIT !* 🚫\n${tag(sender)}, ici on parle une autre langue. Chaque message en créole = -${CREOLE_PENALTY} XP.${sanction}`, [sender]);
      }
      return;
    }

    // Pendant une bataille royale, un message d'un joueur vivant est une tentative, pas un message simple.
    if (game?.consumesAll && game.handles(sender) && !isCommand) return game.onMessage(sender, text);
    // Jeu rapide : une réponse est consommée ; tout autre message reste un message normal.
    if (game && !game.consumesAll && !isCommand && game.onMessage(sender, text)) return;

    if (!isCommand) {
      const r = rt.engine.onMessage({
        group,
        user: sender,
        text,
        hasLink: /https?:\/\/|www\./i.test(text),
        forwarded: !!x.extendedTextMessage?.contextInfo?.isForwarded,
      });
      if (r.warn === 'burst') await say(group, `⚠️ Doucement ${tag(sender)}, trop de messages d'un coup : pas d'XP pour les messages rapides.${r.muted ? ' XP des messages coupé 30 min.' : ''}`, [sender]);
      else if (r.warn === 'nonsense') await say(group, `⚠️ ${tag(sender)}, les messages sans sens ne rapportent pas d'XP.${r.muted ? ' XP des messages coupé 30 min.' : ''}`, [sender]);
      return;
    }

    const [rawCmd, ...args] = text.slice(PREFIX.length).split(/\s+/);
    const cmd = rawCmd.toLowerCase();
    const arg = args.join(' ').trim();

    switch (cmd) {
      case 'jeux':
      case 'games':
        return void (await say(group, HELP));

      case 'interdit':
      case 'autorise': {
        const rule = norm(args[0] || '');
        const off = cmd === 'autorise' || norm(args[1] || '') === 'off';
        if (!rule) {
          return void (await say(group, `🚫 Règle *créole* : ${rt.creole.has(group) ? '*activée* (-' + CREOLE_PENALTY + ' XP par message)' : 'désactivée'}.\nAdmins : *.interdit creole* pour activer · *.interdit creole off* ou *.autorise creole* pour désactiver.`));
        }
        if (rule !== 'creole') return void (await say(group, 'Règle inconnue. Disponible : *.interdit creole*'));
        if (!(await admin())) return void (await say(group, '🔒 Seuls les admins du groupe peuvent activer cette règle.'));
        const on = !off;
        if (on === rt.creole.has(group)) return void (await say(group, `La règle créole est déjà ${on ? 'activée' : 'désactivée'} dans ce groupe.`));
        try {
          await rt.store.setGroupCreole(group, on);
        } catch (e) {
          rt.log.error?.('[games] .interdit :', e.message);
          return void (await say(group, '⚠️ Impossible d’enregistrer cette règle pour le moment (base de données).'));
        }
        if (on) rt.creole.add(group);
        else rt.creole.delete(group);
        return void (await say(
          group,
          on
            ? `🚫 *CRÉOLE STRICTEMENT INTERDIT* dans ce groupe !\nChaque message en créole = *-${CREOLE_PENALTY} XP*.${rt.engine.isEnabled(group) ? '' : '\n⚠️ L’XP n’est pas activé : active-le avec *.xp on* pour que la sanction s’applique.'}`
            : '✅ Règle créole *désactivée* : on peut de nouveau parler créole.',
        ));
      }

      case 'xp': {
        const sub = norm(arg);
        if (!sub) {
          return void (await say(
            group,
            rt.engine.isEnabled(group)
              ? '📊 XP *activé* dans ce groupe : les messages utiles et les jeux rapportent de l’XP. (Admins : *.xp off* pour désactiver)'
              : XP_OFF,
          ));
        }
        if (sub !== 'on' && sub !== 'off') return void (await say(group, 'Utilise : *.xp*, *.xp on* ou *.xp off*'));
        if (!(await admin())) return void (await say(group, '🔒 Seuls les admins du groupe peuvent activer ou désactiver l’XP.'));
        const on = sub === 'on';
        if (on === rt.engine.isEnabled(group)) return void (await say(group, `L’XP est déjà ${on ? 'activé' : 'désactivé'} dans ce groupe.`));
        try {
          await rt.engine.setEnabled(group, on);
        } catch (e) {
          rt.log.error?.('[games] .xp :', e.message);
          return void (await say(group, '⚠️ Impossible d’enregistrer ce réglage pour le moment, réessaie dans un instant.'));
        }
        return void (await say(
          group,
          on
            ? '✅ *XP activé* dans ce groupe : chaque message utile rapporte de l’XP et les jeux comptent pour le classement. Tape *.jeux* pour voir les commandes.'
            : '⏸️ *XP désactivé* dans ce groupe. Les scores déjà gagnés sont conservés.',
        ));
      }

      case 'br': {
        if (!(await admin())) return void (await say(group, GAME_LOCK));
        if (game) return void (await say(group, '⚔️ Une partie est déjà en cours dans ce groupe.'));
        const all = await loadPersos();
        const f = norm(arg);
        const pool = f ? all.filter((p) => norm(`${p.categorie || ''} ${p.univers || ''}`).includes(f)) : all;
        if (pool.length < 3) {
          return void (await say(group, f ? `😕 Pas assez de personnages pour « ${arg} » (${pool.length}).` : '😕 Aucun personnage chargé pour le moment.'));
        }
        const g = new BattleRoyale({
          groupId: group,
          xp: rt.engine,
          persos: pool,
          label: arg,
          cfg: brCfg,
          log: rt.log,
          send: (t, mentions) => say(group, t, mentions),
          onEnd: () => rt.games.delete(group),
        });
        rt.games.set(group, g);
        g.open(sender, name);
        return;
      }

      case 'melange':
      case 'chiffre':
      case 'calcul':
      case 'pendu':
      case 'quiz': {
        if (!(await admin())) return void (await say(group, GAME_LOCK));
        if (game) return void (await say(group, '🎮 Un jeu est déjà en cours dans ce groupe. (*.stopjeu* pour l’arrêter)'));
        const words = arg.split(/\s+/).filter(Boolean);
        const numArg = words.find((w) => /^\d{1,2}$/.test(w));
        const rest = words.filter((w) => w !== numArg).join(' ');
        let kind;
        if (cmd === 'melange' || cmd === 'pendu') {
          const bank = loadBank();
          const cat = norm(rest) || 'general';
          if (!bank.lists[cat]?.length) return void (await say(group, `😕 Catégorie inconnue. Disponibles : ${Object.keys(bank.lists).join(', ')}`));
          kind = (cmd === 'melange' ? scrambleKind : hangmanKind)({ bank, category: cat });
        } else if (cmd === 'chiffre') kind = numberKind();
        else if (cmd === 'calcul') kind = calcKind();
        else {
          kind = quizKind({ questions: loadQuiz(), category: rest });
          if (kind.size < 1) return void (await say(group, rest ? `😕 Aucune question pour « ${rest} ».` : '😕 Aucune question disponible pour le moment.'));
        }
        const g = new QuickGame({
          groupId: group,
          xp: rt.engine,
          kind,
          rounds: numArg ? Number(numArg) : undefined,
          label: arg,
          starter: sender,
          log: rt.log,
          send: (t, mentions) => say(group, t, mentions),
          onEnd: () => rt.games.delete(group),
        });
        rt.games.set(group, g);
        g.start();
        return;
      }

      case 'imposteur': {
        const action = norm(arg);
        const current = game instanceof ImposteurGame ? game : null;
        if (action === 'info') {
          if (current) current.info();
          else await say(group, 'Aucune partie d’imposteur en cours. Lance-la avec *.imposteur*.');
          return;
        }
        if (action === 'stop') {
          if (current && (sender === current.host || (await admin()))) current.stop();
          return;
        }
        if (action === 'classement') {
          if (!rt.engine.isEnabled(group)) return void (await say(group, XP_OFF));
          const rows = await rt.store.top(group, RANK_PERIOD, 10);
          if (!rows.length) return void (await say(group, 'Aucun classement imposteur pour le moment.'));
          return void (await say(group, formatImposteurRanking(rows), rows.map((r) => r.user_id)));
        }
        if (!(await admin())) return void (await say(group, GAME_LOCK));
        if (rt.games.has(group)) return void (await say(group, '🎮 Un jeu est déjà en cours dans ce groupe.'));
        const bank = loadBank();
        const category = action || 'general';
        if (!Object.hasOwn(bank.lists, category) || !bank.lists[category].length) {
          return void (await say(group, `😕 Catégorie inconnue. Disponibles : ${Object.keys(bank.lists).join(', ')}`));
        }
        // La session la plus récente du groupe : la partie survit à une reconnexion.
        const live = () => rt.socks.get(group) || sock;
        const g = new ImposteurGame({
          groupId: group,
          xp: rt.engine,
          store: rt.store,
          words: bank.lists[category],
          label: arg,
          cfg: { ...impostorConfigFromEnv(), ...ctx.imposteur },
          log: rt.log,
          send: (t, mentions) => live().sendMessage(group, { text: t, mentions }),
          sendPrivate: (jid, t) => live().sendMessage(jid, { text: t }),
          sendPoll: (pollName, values) => live().sendMessage(group, { poll: { name: pollName, values, selectableCount: 1 } }),
          onEnd: () => {
            if (rt.games.get(group) === g) rt.games.delete(group);
          },
        });
        rt.games.set(group, g);
        g.open(sender, name, dm);
        return;
      }

      case 'mafia': {
        const action = norm(arg);
        const current = game instanceof MafiaGame ? game : null;
        if (action === 'info') {
          if (current) current.info();
          else await say(group, 'Aucune partie de Mafia en cours. Lance-la avec *.mafia*.');
          return;
        }
        if (action === 'stop') {
          if (current && (sender === current.host || (await admin()))) current.stop();
          return;
        }
        if (action === 'classement') {
          if (!rt.engine.isEnabled(group)) return void (await say(group, XP_OFF));
          const rows = await rt.store.top(group, MAFIA_RANK_PERIOD, 10);
          if (!rows.length) return void (await say(group, 'Aucun classement Mafia pour le moment.'));
          return void (await say(group, formatMafiaRanking(rows), rows.map((r) => r.user_id)));
        }
        if (action && action !== 'simple') return void (await say(group, 'Utilise : *.mafia* ou *.mafia simple*'));
        if (!(await admin())) return void (await say(group, GAME_LOCK));
        if (rt.games.has(group)) return void (await say(group, '🎮 Un jeu est déjà en cours dans ce groupe.'));
        const busy = (jid) => [...rt.games.values()].some((o) => o !== g && o instanceof MafiaGame && o.players.has(jid));
        const live = () => rt.socks.get(group) || sock;
        const g = new MafiaGame({
          groupId: group,
          xp: rt.engine,
          store: rt.store,
          simple: action === 'simple',
          cfg: ctx.mafia,
          busy,
          log: rt.log,
          send: (t, mentions) => live().sendMessage(group, { text: t, mentions }),
          sendPrivate: (jid, t) => live().sendMessage(jid, { text: t }),
          sendPoll: (to, pollName, values) => live().sendMessage(to, { poll: { name: pollName, values, selectableCount: 1 } }),
          onEnd: () => {
            if (rt.games.get(group) === g) rt.games.delete(group);
          },
        });
        if (busy(sender)) return void (await say(group, '🎮 Tu joues déjà une partie de Mafia dans un autre groupe.'));
        g.sessionId = sessionId;
        rt.games.set(group, g);
        g.open(sender, name, dm);
        return;
      }

      case 'start':
        if ((game instanceof ImposteurGame || game instanceof MafiaGame) && (sender === game.host || (await admin()))) {
          // Sans attendre : la distribution privée ne doit pas bloquer le traitement des messages suivants.
          game.start().catch((e) => rt.log.error?.('[games] démarrage échoué :', e?.message));
        }
        return;

      case 'vote': {
        if (!(game instanceof ImposteurGame || game instanceof MafiaGame)) return;
        const ci = x.extendedTextMessage?.contextInfo;
        game.vote(sender, ci?.mentionedJid?.[0] || arg);
        return;
      }

      // Alternatives aux messages libres (nécessaires au propriétaire du numéro jumelé).
      case 'indice':
        if (game instanceof ImposteurGame) game.clue(sender, arg);
        return;

      case 'devine':
        if (game instanceof ImposteurGame) game.guess(sender, arg);
        return;

      case 'stopjeu':
        if (game && (sender === game.host || (await admin()))) game.stop();
        return;

      case 'join':
      case 'rejoindre':
        if (game?.join) game.join(sender, name, dm);
        return;

      case 'brstart':
        if (game?.forceStart && (sender === game.host || (await admin()))) {
          if (!game.forceStart()) await say(group, 'La partie a déjà commencé.');
        }
        return;

      case 'brstop':
        if (game instanceof BattleRoyale && (sender === game.host || (await admin()))) game.stop();
        return;

      case 'rank': {
        if (!rt.engine.isEnabled(group)) return void (await say(group, XP_OFF));
        const target = x.extendedTextMessage?.contextInfo?.mentionedJid?.[0] || sender;
        const keys = periodKeys();
        const xp = await rt.store.getUserXp(group, target, Object.values(keys));
        const total = xp[keys.all] || 0;
        const pr = progress(total);
        const pos = (await rt.store.countAbove(group, keys.all, total)) + 1;
        // Fiche en image (photo ronde, légende = mention) ; repli sur la fiche texte si le rendu échoue.
        const img = await renderRankCard({ avatar: await fetchAvatar(sock, target), xp: total, position: pos });
        if (img) {
          return void (await sock.sendMessage(group, { image: img, mimetype: 'image/jpeg', caption: tag(target), mentions: [target] }));
        }
        const pl = await rt.store.getPlayer(group, target);
        return void (await say(
          group,
          rankCard({
            tag: tag(target),
            xp: total,
            day: xp[keys.day] || 0,
            week: xp[keys.week] || 0,
            month: xp[keys.month] || 0,
            position: pos,
            wins: pl?.wins || 0,
            games: pl?.games || 0,
            streak: pl?.streak || 0,
          }),
          [target],
        ));
      }

      case 'top': {
        if (!rt.engine.isEnabled(group)) return void (await say(group, XP_OFF));
        const label = norm(arg);
        if (!(label in PERIODS)) return void (await say(group, 'Utilise : *.top*, *.top jour*, *.top semaine* ou *.top mois*'));
        const period = periodKeys()[PERIODS[label]];
        const rows = await rt.store.top(group, period, 10);
        if (!rows.length) return void (await say(group, 'Aucun classement pour le moment : lance une partie avec *.br* !'));
        const title = { day: 'CLASSEMENT DU JOUR', week: 'CLASSEMENT DE LA SEMAINE', month: 'CLASSEMENT DU MOIS', all: 'CLASSEMENT GÉNÉRAL' }[PERIODS[label]];
        return void (await say(group, `${topBoard(title, rows, tag)}\n\n${LINE}\n💬 *.rank* pour ta fiche · *.jeux* pour jouer`, rows.map((r) => r.user_id)));
      }

      default:
        return;
    }
  }

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      try {
        await handle(m);
      } catch (e) {
        rt.log.error?.('[games] erreur :', e?.message || e);
      }
    }
  });
}

/** À appeler à l'arrêt du bot pour ne pas perdre l'XP en attente. */
export async function flush() {
  await rt.engine?.flush();
}

export const _runtime = rt; // pour les tests

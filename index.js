// Point d'entrée : register(sock, ctx) branche les jeux sur une session Baileys sans toucher au gestionnaire du bot.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { BattleRoyale } from './games/br.js';
import { XpEngine } from './core/xp.js';
import { MemoryStore } from './core/store-memory.js';
import { SupabaseStore } from './core/store-supabase.js';
import { validatePersos } from './core/persos.js';
import { periodKeys } from './core/time.js';
import { progress } from './core/levels.js';
import { norm } from './core/text.js';

const PREFIX = '.';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OWNER_TTL_MS = 10 * 60_000;
const PERSO_TTL_MS = 30 * 60_000;

const rt = { engine: null, store: null, ready: null, games: new Map(), owners: new Map(), persos: null, persosAt: 0, log: console };

function ensureRuntime(ctx) {
  if (rt.engine) return;
  rt.log = ctx.log || console;
  const url = ctx.supabase?.url || process.env.SUPABASE_URL;
  const key = ctx.supabase?.key || process.env.SUPABASE_SERVICE_KEY;
  if (url && key) rt.store = new SupabaseStore({ url, key });
  else {
    rt.store = new MemoryStore();
    rt.log.warn?.('[games] Supabase non configuré : les scores et l’activation de l’XP seront perdus au redémarrage.');
  }
  rt.engine = new XpEngine({ store: rt.store, log: rt.log });
  rt.engine.start();
  rt.ready = rt.engine.load().catch((e) => rt.log.error?.('[games] lecture des groupes XP impossible :', e.message));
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

const fmtXp = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const tag = (jid) => `@${jid.split('@')[0].split(':')[0]}`;
const ownJid = (sock) => (sock.user?.id || '').replace(/:\d+@/, '@');
const PERIODS = { jour: 'day', semaine: 'week', mois: 'month', general: 'all', général: 'all', '': 'all' };
const XP_OFF = '📴 L’XP n’est pas activé dans ce groupe. Un admin peut l’activer avec *.xp on*.';

const HELP =
  `🎮 *Jeux du groupe*\n\n` +
  `⚔️ *.br* — Bataille royale « Devine le perso »\n` +
  `   ↳ *.br anime* ou *.br death note* pour choisir un univers\n` +
  `   ↳ *.join* pour s'inscrire · *.brstart* démarrer · *.brstop* annuler\n\n` +
  `🏅 *.rank* — ta fiche (niveau, XP, classement)\n` +
  `🏆 *.top* · *.top jour* · *.top semaine* · *.top mois*\n` +
  `📊 *.xp* — état de l'XP · *.xp on* / *.xp off* (admins)\n\n` +
  `💬 Quand l'XP est activé, chaque message utile rapporte un peu d'XP.`;

export function register(sock, ctx = {}) {
  if (sock.__tsukiGames) return;
  sock.__tsukiGames = true;
  ensureRuntime(ctx);
  const sessionId = ctx.sessionId || sock.user?.id?.split(':')[0] || 'default';
  // GAMES_TEST=1 : parties à 1 joueur possibles, lobby court, 2 vies (pour tester seul).
  const testMode = ctx.testMode ?? process.env.GAMES_TEST === '1';
  const brCfg = testMode ? { minPlayers: 1, lives: 2, lobbyMs: 15_000 } : {};

  const say = (group, text, mentions = []) => sock.sendMessage(group, { text, mentions });

  async function handle(m) {
    const group = m.key?.remoteJid;
    if (!group?.endsWith('@g.us')) return;
    const fromMe = !!m.key.fromMe;
    const x = unwrap(m);
    const text = textOf(x).trim();
    if (!text) return;
    // Le propriétaire du numéro jumelé peut utiliser les commandes ; ses autres messages (et les réponses du bot) sont ignorés.
    if (fromMe && !text.startsWith(PREFIX)) return;
    const sender = fromMe ? ownJid(sock) : m.key.participant || m.participant;
    if (!sender) return;
    if (!claim(group, sessionId)) return;
    await rt.ready;

    const name = m.pushName || '';
    const isCommand = text.startsWith(PREFIX);
    const game = rt.games.get(group);
    const admin = async () => fromMe || (await isGroupAdmin(sock, group, sender));

    // Pendant une bataille royale, un message d'un joueur vivant est une tentative, pas un message simple.
    if (game?.handles(sender) && !isCommand) return game.onMessage(sender, text);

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

      case 'join':
      case 'rejoindre':
        if (game) game.join(sender, name);
        return;

      case 'brstart':
        if (game && (sender === game.host || (await admin()))) {
          if (!game.forceStart()) await say(group, 'La partie a déjà commencé.');
        }
        return;

      case 'brstop':
        if (game && (sender === game.host || (await admin()))) game.stop();
        return;

      case 'rank': {
        if (!rt.engine.isEnabled(group)) return void (await say(group, XP_OFF));
        const target = x.extendedTextMessage?.contextInfo?.mentionedJid?.[0] || sender;
        const keys = periodKeys();
        const xp = await rt.store.getUserXp(group, target, Object.values(keys));
        const total = xp[keys.all] || 0;
        const pr = progress(total);
        const pos = (await rt.store.countAbove(group, keys.all, total)) + 1;
        const pl = await rt.store.getPlayer(group, target);
        return void (await say(
          group,
          `🏅 *Fiche de ${tag(target)}*\n\n` +
            `Niveau *${pr.level}* — ${pr.title}\n` +
            `XP total : *${fmtXp(total)}* (prochain niveau : ${pr.next})\n` +
            `Aujourd'hui ${fmtXp(xp[keys.day] || 0)} · Semaine ${fmtXp(xp[keys.week] || 0)} · Mois ${fmtXp(xp[keys.month] || 0)}\n` +
            `Classement du groupe : *#${pos}*\n` +
            `Victoires : ${pl?.wins || 0} · Parties : ${pl?.games || 0} · Série : ${pl?.streak || 0} j`,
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
        const medals = ['🥇', '🥈', '🥉'];
        const title = { day: 'du jour', week: 'de la semaine', month: 'du mois', all: 'général' }[PERIODS[label]];
        const lines = rows.map((r, i) => `${medals[i] || `${i + 1}.`} ${tag(r.user_id)} — ${fmtXp(r.xp)} XP`);
        return void (await say(group, `🏆 *Classement ${title}*\n\n${lines.join('\n')}`, rows.map((r) => r.user_id)));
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

// Mise en forme des messages WhatsApp : cadres, barres de progression, badges de rang.
import { levelFromXp, titleFor, xpForLevel } from './levels.js';

export const LINE = '━━━━━━━━━━━━━━━━━━';
export const MEDALS = ['🥇', '🥈', '🥉'];

export const BADGES = { Débutant: '🌱', Joueur: '🎮', Expert: '💎', Maître: '👑', Légende: '🔥' };
export const badge = (title) => BADGES[title] || '⭐';

// Prochain palier de rang : niveau requis.
const TITLE_STEPS = [
  [5, 'Joueur'],
  [10, 'Expert'],
  [20, 'Maître'],
  [30, 'Légende'],
];
export const nextTitle = (level) => TITLE_STEPS.find(([lv]) => level < lv) || null;

export const fmtXp = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

/** Barre de progression : ▰▰▰▱▱ (len cases). */
export function bar(fraction, len = 10) {
  const f = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  const full = Math.round(f * len);
  return '▰'.repeat(full) + '▱'.repeat(len - full);
}

/** En-tête encadré. */
export const banner = (emoji, title) => `╭${LINE}╮\n   ${emoji} *${title}* ${emoji}\n╰${LINE}╯`;

/** Avancement dans le niveau courant. */
export function levelProgress(xp) {
  const level = levelFromXp(xp);
  const from = level === 1 ? 0 : xpForLevel(level);
  const to = xpForLevel(level + 1);
  const title = titleFor(level);
  return { level, title, from, to, fraction: (xp - from) / (to - from), left: Math.max(0, Math.ceil(to - xp)) };
}

/** Fiche joueur. */
export function rankCard({ tag, xp, day, week, month, position, wins = 0, games = 0, streak = 0 }) {
  const lp = levelProgress(xp);
  const nt = nextTitle(lp.level);
  const pos = position <= 3 ? `${MEDALS[position - 1]} *#${position}*` : `*#${position}*`;
  return [
    banner('🏅', 'FICHE JOUEUR'),
    '',
    `👤 ${tag}`,
    `${badge(lp.title)} *${lp.title}* · Niveau *${lp.level}*`,
    '',
    `⚡ *XP* ${bar(lp.fraction)} ${Math.round(lp.fraction * 100)} %`,
    `   *${fmtXp(xp)}* XP · encore *${fmtXp(lp.left)}* pour le niveau ${lp.level + 1}`,
    nt ? `   🎯 Prochain rang : ${badge(nt[1])} ${nt[1]} (niveau ${nt[0]})` : `   👑 Rang maximum atteint !`,
    '',
    LINE,
    `📍 Classement du groupe : ${pos}`,
    LINE,
    `☀️ Aujourd'hui  *${fmtXp(day)}* XP`,
    `📅 Semaine  *${fmtXp(week)}* XP`,
    `🗓️ Mois  *${fmtXp(month)}* XP`,
    LINE,
    `🎮 Parties *${games}*  ·  🏆 Victoires *${wins}*  ·  🔥 Série *${streak}* j`,
  ].join('\n');
}

/** Classement : lignes { user_id, xp }. */
export function topBoard(title, rows, tagOf) {
  const best = rows[0]?.xp || 1;
  const lines = rows.map((r, i) => {
    const place = MEDALS[i] || `*${i + 1}.*`;
    return `${place} ${tagOf(r.user_id)}\n      ${bar(r.xp / best, 8)} *${fmtXp(r.xp)}* XP`;
  });
  return `${banner('🏆', title)}\n\n${lines.join('\n')}`;
}

/** Annonce de niveau / de rang. */
export function levelUpText(e, tagOf) {
  const who = tagOf(e.user);
  if (e.titleChanged) {
    const nt = nextTitle(e.to);
    return [
      `👑 *NOUVEAU RANG !* 👑`,
      `${who} quitte ${badge(e.fromTitle)} ${e.fromTitle} et devient ${badge(e.toTitle)} *${e.toTitle}* !`,
      `⭐ Niveau *${e.to}*${nt ? ` · prochain rang : ${badge(nt[1])} ${nt[1]} (niveau ${nt[0]})` : ' · rang maximum 🔥'}`,
    ].join('\n');
  }
  return `⬆️ *NIVEAU ${e.to} !* ${who} monte d'un cran ${badge(e.toTitle)} _${e.toTitle}_ 🎉`;
}

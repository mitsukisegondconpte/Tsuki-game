// Fiche joueur en IMAGE : photo de profil ronde + niveau, barre d'XP, classement, messages restants.
// Rendu via `sharp` (fourni par le bot, import dynamique → le module reste sans dépendance).
// Le texte est dessiné en chemins vectoriels (data/font.json, DejaVu Sans Bold) : aucune police système requise.
import { readFileSync } from 'node:fs';
import { levelProgress, fmtXp } from './style.js';
import { XP_CONFIG } from './xp.js';

export const CARD_W = 640; // format paysage (non carré)
export const CARD_H = 220;
const AV = 160; // diamètre de la photo
const AV_X = 30;
const AV_Y = (CARD_H - AV) / 2;

const FONT = JSON.parse(readFileSync(new URL('../data/font.json', import.meta.url), 'utf8'));

const THEMES = {
  Débutant: ['#2ecc71', '#0f3d2a'],
  Joueur: ['#3498db', '#10294a'],
  Expert: ['#9b59b6', '#2e1747'],
  Maître: ['#f1c40f', '#4a3a08'],
  Légende: ['#ff6b35', '#4a1a0c'],
};

/** Retire les accents (le sous-ensemble de police est ASCII). */
export const fold = (s) =>
  String(s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '');

export function textWidth(str, size) {
  let w = 0;
  for (const ch of fold(str)) w += (FONT.glyphs[ch] || FONT.glyphs['?']).w;
  return (w * size) / FONT.upm;
}

/** Texte → <path> SVG. anchor : 'start' | 'middle' | 'end'. */
export function textPath(str, x, y, size, fill, anchor = 'start') {
  const s = size / FONT.upm;
  const total = textWidth(str, size);
  let cx = anchor === 'middle' ? x - total / 2 : anchor === 'end' ? x - total : x;
  let d = '';
  for (const ch of fold(str)) {
    const g = FONT.glyphs[ch] || FONT.glyphs['?'];
    if (g.d) d += `<path transform="translate(${cx.toFixed(1)} ${y}) scale(${s.toFixed(5)} ${-s.toFixed(5)})" d="${g.d}"/>`;
    cx += g.w * s;
  }
  return `<g fill="${fill}">${d}</g>`;
}

/** Texte réduit si besoin pour tenir dans maxW. */
export function fitText(str, x, y, size, maxW, fill) {
  const w = textWidth(str, size);
  return textPath(str, x, y, w > maxW ? Math.floor((size * maxW) / w) : size, fill);
}

/** Messages restants (estimation basée sur l'XP d'un message simple). */
export const messagesLeft = (xpLeft) => Math.max(0, Math.ceil(xpLeft / XP_CONFIG.message));

/** SVG de la carte (fond, anneau, textes, barre). Pure : testable sans sharp. */
export function cardSvg({ xp, position, hasAvatar }) {
  const lp = levelProgress(xp);
  const [accent, dark] = THEMES[lp.title] || THEMES.Joueur;
  const pct = Math.round(lp.fraction * 100);
  const left = messagesLeft(lp.left);
  const tx = AV_X + AV + 34; // début de la zone de texte
  const bw = CARD_W - tx - 90; // largeur de la barre
  const by = 112;
  const fill = Math.max(0, Math.min(1, lp.fraction)) * bw;
  const cx = AV_X + AV / 2;
  const cy = CARD_H / 2;
  const medal = position === 1 ? '#f1c40f' : position === 2 ? '#d0d6dc' : position === 3 ? '#cd7f32' : '#ffffff';
  const silhouette = hasAvatar
    ? ''
    : `<clipPath id="c"><circle cx="${cx}" cy="${cy}" r="${AV / 2 - 3}"/></clipPath>
       <g clip-path="url(#c)"><rect x="${AV_X}" y="${AV_Y}" width="${AV}" height="${AV}" fill="#33415c"/>
       <circle cx="${cx}" cy="${cy - 14}" r="28" fill="#8fa0c0"/><ellipse cx="${cx}" cy="${cy + 62}" rx="52" ry="42" fill="#8fa0c0"/></g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_W}" height="${CARD_H}" viewBox="0 0 ${CARD_W} ${CARD_H}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#101626"/><stop offset="1" stop-color="${dark}"/></linearGradient></defs>
<rect width="${CARD_W}" height="${CARD_H}" fill="url(#g)"/>
<rect x="0" y="0" width="6" height="${CARD_H}" fill="${accent}"/>
<circle cx="${cx}" cy="${cy}" r="${AV / 2 + 5}" fill="none" stroke="${accent}" stroke-width="5"/>
${silhouette}
${textPath('NIVEAU ' + lp.level, tx, 66, 40, '#ffffff')}
${textPath('CLASSEMENT', CARD_W - 24, 34, 14, '#b8c1d9', 'end')}
${textPath('#' + position, CARD_W - 24, 72, 40, medal, 'end')}
<rect x="${tx}" y="${by}" width="${bw}" height="22" rx="11" fill="#ffffff" fill-opacity="0.16"/>
${fill > 0 ? `<rect x="${tx}" y="${by}" width="${Math.max(22, fill).toFixed(1)}" height="22" rx="11" fill="${accent}"/>` : ''}
${textPath(pct + '%', tx + bw + 14, by + 19, 22, '#ffffff')}
${textPath(`${fmtXp(Math.round(xp))} / ${fmtXp(lp.to)} XP`, tx, by + 46, 17, '#b8c1d9')}
${textPath(lp.title.toUpperCase(), tx + bw, by + 46, 17, accent, 'end')}
${fitText(`Encore ${fmtXp(left)} message${left > 1 ? 's' : ''} pour le niveau ${lp.level + 1}`, tx, 192, 21, CARD_W - 24 - tx, '#ffffff')}
</svg>`;
}

let sharpMod;
async function loadSharp() {
  if (sharpMod === undefined) {
    try {
      sharpMod = (await import('sharp')).default;
    } catch {
      sharpMod = null;
    }
  }
  return sharpMod;
}

/**
 * Rend la fiche en JPEG léger (~20 Ko). Retourne null si sharp est indisponible ou échoue
 * (l'appelant retombe alors sur la fiche texte).
 * @param {{avatar?:Buffer|null, xp:number, position:number}} p
 */
export async function renderRankCard({ avatar = null, xp, position }) {
  const sharp = await loadSharp();
  if (!sharp) return null;
  try {
    let circle = null;
    if (avatar) {
      try {
        const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${AV}" height="${AV}"><circle cx="${AV / 2}" cy="${AV / 2}" r="${AV / 2 - 3}" fill="#fff"/></svg>`);
        circle = await sharp(avatar)
          .resize(AV, AV, { fit: 'cover' })
          .composite([{ input: mask, blend: 'dest-in' }])
          .png()
          .toBuffer();
      } catch {
        circle = null; // photo illisible → avatar par défaut
      }
    }
    const base = sharp(Buffer.from(cardSvg({ xp, position, hasAvatar: !!circle })));
    const img = circle ? base.composite([{ input: circle, left: AV_X, top: AV_Y }]) : base;
    return await img.flatten({ background: '#101626' }).jpeg({ quality: 72, mozjpeg: true, chromaSubsampling: '4:2:0' }).toBuffer();
  } catch {
    return null;
  }
}

/** Télécharge la photo de profil WhatsApp (null si absente/privée/erreur). */
export async function fetchAvatar(sock, jid, timeoutMs = 6000) {
  try {
    const url = await sock.profilePictureUrl(jid, 'image');
    if (!url) return null;
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

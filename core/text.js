// Normalisation et jugement des réponses.

export function norm(s = '') {
  return String(s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Distance d'édition avec inversion de deux lettres adjacentes comptée pour 1 (« lihgt » → « light »).
export function lev(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const PREFIXES = /^(je pense que |je crois que |je dis |reponse |c est |cest |ce serait |ca doit etre )+/;
const ARTICLES = /^(le |la |les |l |un |une )/;

function variants(guess) {
  const g = norm(guess);
  const a = g.replace(PREFIXES, '').trim();
  const b = a.replace(ARTICLES, '').trim();
  return [...new Set([g, a, b].filter(Boolean))];
}

/** 'exact' | 'close' | 'no' — les accents, la casse et les articles sont ignorés. */
export function judge(guess, perso) {
  const vs = variants(guess);
  if (!vs.length) return 'no';
  const cands = [perso.nom, ...(perso.alias || [])].map(norm).filter(Boolean);
  if (vs.some((v) => cands.includes(v))) return 'exact';
  for (const v of vs) {
    for (const c of cands) {
      if (c.length < 5) continue; // trop court : pas de tolérance
      const max = c.length <= 8 ? 1 : 2;
      if (lev(v, c) <= max) return 'close';
    }
  }
  return 'no';
}

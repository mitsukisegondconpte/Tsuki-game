// Détection de messages « sans sens » : 5 consonnes d'affilée ou 4 lettres identiques.
// Le « y » compte comme voyelle ; l'argot courant est autorisé même étiré (mdrrrr).

const collapse = (w) => w.replace(/(.)\1+/g, '$1');
const SLANG = new Set(['mdr', 'ptdr', 'lol', 'wsh', 'pff', 'pfff', 'hmm', 'hm', 'xd', 'mdrr', 'ahah', 'haha', 'hihi', 'hehe'].map(collapse));

export function isNonsense(text = '') {
  const t = String(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[^a-z\s]/g, ' ');
  return t
    .split(/\s+/)
    .filter(Boolean)
    .some((w) => {
      if (SLANG.has(collapse(w))) return false;
      return /[^aeiouy\s]{5,}/.test(w) || /(.)\1{3,}/.test(w);
    });
}

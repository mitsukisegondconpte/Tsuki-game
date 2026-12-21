// Liste de mots pour « mot mélangé » et « pendu », avec index d'anagrammes (« chien » = « niche »).
import { norm } from './text.js';

const sortLetters = (w) => norm(w).replace(/ /g, '').split('').sort().join('');

export function buildWordBank(raw = {}, { min = 5, max = 12 } = {}) {
  const lists = {};
  const anagrams = new Map();
  for (const [cat, words] of Object.entries(raw)) {
    const seen = new Set();
    lists[cat] = [];
    for (const w of Array.isArray(words) ? words : []) {
      const word = String(w).trim();
      const n = norm(word);
      if (!/^[a-z]+$/.test(n) || n.length < min || n.length > max || seen.has(n)) continue; // un seul mot, lettres seulement
      seen.add(n);
      lists[cat].push(word);
      const key = sortLetters(word);
      anagrams.set(key, [...new Set([...(anagrams.get(key) || []), n])]);
    }
  }
  return { lists, anagrams, sortLetters };
}

/** Mélange les lettres : le résultat n'est ni le mot, ni un autre mot valide de la liste. */
export function scramble(word, bank, rand = Math.random) {
  const letters = [...word.toUpperCase()];
  const valid = new Set(bank.anagrams.get(bank.sortLetters(word)) || [norm(word)]);
  for (let tries = 0; tries < 50; tries++) {
    const a = [...letters];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    if (!valid.has(norm(a.join('')))) return a.join('');
  }
  return letters.reverse().join('');
}

// Validation des personnages : utilisée par le script de fusion ET au chargement dans le bot.
import { norm } from './text.js';

const hasPhrase = (clue, phrase) => ` ${norm(clue)} `.includes(` ${phrase} `);

/**
 * @returns {{kept: object[], problems: string[]}}
 * - rejeté : nom absent, pas exactement 5 indices, doublon, ou indice qui contient le nom (ou un mot du nom, ou un alias qui en est un morceau)
 * - alias retiré : alias descriptif (ex. « démon du sang ») qui apparaît dans un indice, sinon la réponse serait donnée
 * - alias retiré aussi s'il désigne deux personnages différents
 */
export function validatePersos(raw, tagOf = () => '') {
  const problems = [];
  const seen = new Map();
  const kept = [];

  for (const p of raw) {
    const lb = `${p?.nom ?? '(sans nom)'}${tagOf(p)}`;
    if (!p || typeof p.nom !== 'string' || !p.nom.trim()) {
      problems.push(`❌ ${lb} : nom manquant`);
      continue;
    }
    if (!Array.isArray(p.indices) || p.indices.length !== 5 || p.indices.some((i) => typeof i !== 'string' || !i.trim())) {
      problems.push(`❌ ${lb} : il faut exactement 5 indices non vides`);
      continue;
    }
    const key = norm(p.nom);
    if (seen.has(key)) {
      problems.push(`⚠️ ${lb} : doublon de « ${seen.get(key)} », ignoré`);
      continue;
    }

    let alias = [...new Set((Array.isArray(p.alias) ? p.alias : []).map((a) => String(a).trim()).filter(Boolean))];
    const nomWords = new Set(key.split(' ').filter((w) => w.length >= 3));
    const isNameAlias = (a) => {
      const ws = norm(a).split(' ').filter(Boolean);
      return ws.length > 0 && ws.every((w) => nomWords.has(w));
    };
    const strict = [key, ...[...nomWords].filter((w) => w.length >= 4), ...alias.filter(isNameAlias).map(norm)].filter((n) => n.length >= 3);
    const leak = p.indices.findIndex((c) => strict.some((n) => hasPhrase(c, n)));
    if (leak >= 0) {
      problems.push(`❌ ${lb} : l'indice ${leak + 1} contient le nom → personnage rejeté`);
      continue;
    }

    const dropped = alias.filter((a) => !isNameAlias(a) && norm(a).length >= 3 && p.indices.some((c) => hasPhrase(c, norm(a))));
    if (dropped.length) {
      alias = alias.filter((a) => !dropped.includes(a));
      problems.push(`⚠️ ${lb} : alias retiré (présent dans un indice) : ${dropped.join(', ')}`);
    }

    seen.set(key, p.nom);
    kept.push({
      ...(p.id != null ? { id: p.id } : {}),
      nom: p.nom.trim(),
      alias,
      categorie: p.categorie || null,
      univers: p.univers || null,
      difficulte: p.difficulte || 'moyen',
      indices: p.indices.map((i) => i.trim()),
    });
  }

  const owners = new Map();
  for (const p of kept) for (const n of [p.nom, ...p.alias].map(norm)) owners.set(n, [...(owners.get(n) || []), p]);
  for (const [n, list] of owners) {
    const distinct = [...new Set(list)];
    if (distinct.length < 2) continue;
    problems.push(`⚠️ « ${n} » désigne plusieurs personnages (${distinct.map((p) => p.nom).join(', ')}) : retiré des alias`);
    for (const p of distinct) p.alias = p.alias.filter((a) => norm(a) !== n);
  }

  return { kept, problems };
}

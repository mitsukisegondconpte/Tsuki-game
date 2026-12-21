// Validation de data/quiz.json.
//
// Format d'une question :
//   {
//     "question": "Quelle est la capitale d'Haïti ?",
//     "reponse": "Port-au-Prince",
//     "alias": ["pap"],                                   (facultatif : autres réponses acceptées)
//     "choix": ["Cap-Haïtien", "Port-au-Prince", "Jacmel", "Les Cayes"],   (facultatif : 2 à 4 choix = question à choix A/B/C/D)
//     "categorie": "haiti",
//     "difficulte": "facile",
//     "explication": "…"                                  (facultatif, affichée après la réponse)
//   }
import { norm } from './text.js';

export function validateQuiz(raw, tagOf = () => '') {
  const problems = [];
  const kept = [];
  const seen = new Set();
  for (const q of Array.isArray(raw) ? raw : []) {
    const lb = `${String(q?.question ?? '(sans question)').slice(0, 40)}${tagOf(q)}`;
    if (!q || typeof q.question !== 'string' || q.question.trim().length < 5) {
      problems.push(`❌ ${lb} : question manquante`);
      continue;
    }
    if (typeof q.reponse !== 'string' || !norm(q.reponse)) {
      problems.push(`❌ ${lb} : réponse manquante`);
      continue;
    }
    const key = norm(q.question);
    if (seen.has(key)) {
      problems.push(`⚠️ ${lb} : doublon, ignoré`);
      continue;
    }
    let choix = null;
    if (q.choix != null) {
      const list = Array.isArray(q.choix) ? q.choix.map((c) => String(c).trim()).filter(Boolean) : [];
      const distinct = new Set(list.map(norm));
      if (list.length < 2 || list.length > 4 || distinct.size !== list.length) {
        problems.push(`❌ ${lb} : « choix » doit contenir 2 à 4 propositions différentes`);
        continue;
      }
      const answers = [q.reponse, ...(q.alias || [])].map(norm);
      if (!list.some((c) => answers.includes(norm(c)))) {
        problems.push(`❌ ${lb} : la bonne réponse n'est pas dans les choix`);
        continue;
      }
      choix = list;
    }
    seen.add(key);
    kept.push({
      question: q.question.trim(),
      reponse: q.reponse.trim(),
      alias: [...new Set((Array.isArray(q.alias) ? q.alias : []).map((a) => String(a).trim()).filter(Boolean))],
      choix,
      categorie: q.categorie || null,
      difficulte: q.difficulte || 'moyen',
      explication: q.explication ? String(q.explication).trim() : null,
    });
  }
  return { kept, problems };
}

#!/usr/bin/env node
// Fusionne et vérifie tes fichiers quiz*.json.
//   node scripts/merge-quiz.js quiz1.json quiz2.json ... [--out data/quiz.json]
import fs from 'node:fs';
import path from 'node:path';
import { validateQuiz } from '../core/quiz.js';
import { norm } from '../core/text.js';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const out = outIdx >= 0 ? args[outIdx + 1] : 'data/quiz.json';
const files = args.filter((a, i) => !a.startsWith('--') && i !== outIdx + 1);
if (!files.length) {
  console.error('Usage : node scripts/merge-quiz.js fichier1.json [fichier2.json ...] [--out data/quiz.json]');
  process.exit(1);
}

const raw = [];
const problems = [];
for (const f of files) {
  try {
    const txt = fs.readFileSync(f, 'utf8').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
    const data = JSON.parse(txt);
    if (!Array.isArray(data)) throw new Error('le fichier doit contenir un tableau JSON');
    raw.push(...data.map((q) => (q && typeof q === 'object' ? { ...q, _src: path.basename(f) } : q)));
  } catch (e) {
    problems.push(`❌ ${f} : ${e.message}`);
  }
}

const v = validateQuiz(raw, (q) => (q?._src ? ` [${q._src}]` : ''));
problems.push(...v.problems);
const kept = [];
const answers = new Map();
for (const q of v.kept) {
  const lb = q.question.slice(0, 50);
  const qn = ` ${norm(q.question).replace(/[^a-z0-9]+/g, ' ')} `;
  const inQuestion = (a) => a.length >= 3 && qn.includes(` ${norm(a).replace(/[^a-z0-9]+/g, ' ')} `); // mot entier
  if (inQuestion(q.reponse)) {
    problems.push(`❌ ${lb} : la réponse apparaît dans la question → rejetée`);
    continue;
  }
  const leaking = q.alias.filter(inQuestion);
  if (leaking.length) {
    q.alias = q.alias.filter((a) => !leaking.includes(a)); // un alias présent dans la question donnerait la réponse
    problems.push(`⚠️ ${lb} : alias retiré (présent dans la question) : ${leaking.join(', ')}`);
  }
  const k = norm(q.reponse);
  if (answers.has(k)) problems.push(`⚠️ ${lb} : même réponse que « ${answers.get(k)} » (gardée, à vérifier)`);
  else answers.set(k, lb);
  kept.push(q);
}

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(kept, null, 2) + '\n');
const count = (k) =>
  Object.entries(kept.reduce((a, q) => ((a[q[k] || '—'] = (a[q[k] || '—'] || 0) + 1), a), {}))
    .map(([n, c]) => `${n}: ${c}`)
    .join(' · ');
console.log(`✅ ${kept.length} questions sur ${raw.length} lues → ${out}`);
console.log(`Catégories : ${count('categorie')}`);
console.log(`Difficultés : ${count('difficulte')}`);
console.log(`QCM : ${kept.filter((q) => q.choix).length} · réponse libre : ${kept.filter((q) => !q.choix).length}`);
if (problems.length) console.log(`\nÀ vérifier (${problems.length}) :\n${problems.join('\n')}`);

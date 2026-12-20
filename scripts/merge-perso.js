#!/usr/bin/env node
// Fusionne et vérifie tes fichiers perso*.json.
//   node scripts/merge-perso.js perso1.json perso2.json perso3.json perso4.json [--out data/perso.json] [--upload]
// --upload envoie le résultat dans la table « personnages » (SUPABASE_URL + SUPABASE_SERVICE_KEY dans l'environnement).
import fs from 'node:fs';
import path from 'node:path';
import { norm } from '../core/text.js';

const args = process.argv.slice(2);
const upload = args.includes('--upload');
const outIdx = args.indexOf('--out');
const out = outIdx >= 0 ? args[outIdx + 1] : 'data/perso.json';
const files = args.filter((a, i) => !a.startsWith('--') && i !== outIdx + 1);
if (!files.length) {
  console.error('Usage : node scripts/merge-perso.js fichier1.json [fichier2.json ...] [--out data/perso.json] [--upload]');
  process.exit(1);
}

const problems = [];
const warn = (msg) => problems.push(msg);
const words = (s) => ` ${norm(s)} `;

// 1) Lecture
let raw = [];
for (const f of files) {
  try {
    let txt = fs.readFileSync(f, 'utf8').trim();
    txt = txt.replace(/^```(?:json)?\s*/i, '').replace(/```$/, ''); // au cas où le JSON a été copié avec ses ```
    const data = JSON.parse(txt);
    if (!Array.isArray(data)) throw new Error('le fichier doit contenir un tableau JSON');
    raw.push(...data.map((p) => ({ ...p, _src: path.basename(f) })));
  } catch (e) {
    warn(`❌ ${f} : ${e.message}`);
  }
}

// 2) Validation
const seen = new Map();
const kept = [];
for (const p of raw) {
  const label = `${p?.nom ?? '(sans nom)'} [${p._src}]`;
  if (!p || typeof p.nom !== 'string' || !p.nom.trim()) { warn(`❌ ${label} : nom manquant`); continue; }
  if (!Array.isArray(p.indices) || p.indices.length !== 5 || p.indices.some((i) => typeof i !== 'string' || !i.trim())) {
    warn(`❌ ${label} : il faut exactement 5 indices non vides`); continue;
  }
  const key = norm(p.nom);
  if (seen.has(key)) { warn(`⚠️ ${label} : doublon de « ${seen.get(key)} », ignoré`); continue; }
  const alias = [...new Set((Array.isArray(p.alias) ? p.alias : []).map((a) => String(a).trim()).filter(Boolean))];
  const names = [p.nom, ...alias].map(norm).filter((n) => n.length >= 3);
  const leak = p.indices.findIndex((c) => names.some((n) => words(c).includes(` ${n} `)));
  if (leak >= 0) { warn(`❌ ${label} : l'indice ${leak + 1} contient le nom ou un alias → personnage rejeté`); continue; }
  seen.set(key, p.nom);
  kept.push({ nom: p.nom.trim(), alias, categorie: p.categorie || null, univers: p.univers || null, difficulte: p.difficulte || 'moyen', indices: p.indices.map((i) => i.trim()) });
}

// 3) Alias ambigus : un alias qui désigne deux personnages est retiré des deux.
const owners = new Map();
for (const p of kept) for (const n of [p.nom, ...p.alias].map(norm)) owners.set(n, [...(owners.get(n) || []), p]);
for (const [n, list] of owners) {
  const distinct = [...new Set(list)];
  if (distinct.length < 2) continue;
  warn(`⚠️ « ${n} » désigne plusieurs personnages (${distinct.map((p) => p.nom).join(', ')}) : retiré des alias`);
  for (const p of distinct) p.alias = p.alias.filter((a) => norm(a) !== n);
}

kept.forEach((p, i) => (p.id = i + 1));

// 4) Sortie
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(kept, null, 2) + '\n');
const count = (k) => Object.entries(kept.reduce((a, p) => ((a[p[k] || '—'] = (a[p[k] || '—'] || 0) + 1), a), {})).map(([n, c]) => `${n}: ${c}`).join(' · ');
console.log(`\n✅ ${kept.length} personnages sur ${raw.length} lus → ${out}`);
console.log(`Catégories : ${count('categorie')}\nUnivers : ${count('univers')}`);
if (problems.length) console.log(`\nÀ vérifier (${problems.length}) :\n${problems.join('\n')}`);

if (upload) {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) { console.error('\n❌ SUPABASE_URL et SUPABASE_SERVICE_KEY manquent dans l’environnement.'); process.exit(1); }
  for (let i = 0; i < kept.length; i += 200) {
    const chunk = kept.slice(i, i + 200).map(({ id, ...rest }) => rest);
    const res = await fetch(`${url.replace(/\/$/, '')}/rest/v1/personnages?on_conflict=nom`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(chunk),
    });
    if (!res.ok) { console.error(`❌ Envoi échoué (${res.status}) : ${(await res.text()).slice(0, 200)}`); process.exit(1); }
  }
  console.log(`☁️  ${kept.length} personnages envoyés à Supabase.`);
}

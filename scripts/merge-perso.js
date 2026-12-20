#!/usr/bin/env node
// Fusionne et vérifie tes fichiers perso*.json.
//   node scripts/merge-perso.js perso1.json perso2.json ... [--out data/perso.json] [--upload]
// --upload envoie le résultat dans la table « personnages » (SUPABASE_URL + SUPABASE_SERVICE_KEY dans l'environnement).
import fs from 'node:fs';
import path from 'node:path';
import { validatePersos } from '../core/persos.js';

const args = process.argv.slice(2);
const upload = args.includes('--upload');
const outIdx = args.indexOf('--out');
const out = outIdx >= 0 ? args[outIdx + 1] : 'data/perso.json';
const files = args.filter((a, i) => !a.startsWith('--') && i !== outIdx + 1);
if (!files.length) {
  console.error('Usage : node scripts/merge-perso.js fichier1.json [fichier2.json ...] [--out data/perso.json] [--upload]');
  process.exit(1);
}

const readProblems = [];
const raw = [];
for (const f of files) {
  try {
    let txt = fs.readFileSync(f, 'utf8').trim();
    txt = txt.replace(/^```(?:json)?\s*/i, '').replace(/```$/, ''); // JSON copié avec ses ```
    const data = JSON.parse(txt);
    if (!Array.isArray(data)) throw new Error('le fichier doit contenir un tableau JSON');
    raw.push(...data.map((p) => (p && typeof p === 'object' ? { ...p, _src: path.basename(f) } : p)));
  } catch (e) {
    readProblems.push(`❌ ${f} : ${e.message}`);
  }
}

const { kept, problems } = validatePersos(raw, (p) => (p?._src ? ` [${p._src}]` : ''));
kept.forEach((p, i) => (p.id = i + 1));

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(kept, null, 2) + '\n');
const count = (k) =>
  Object.entries(kept.reduce((a, p) => ((a[p[k] || '—'] = (a[p[k] || '—'] || 0) + 1), a), {}))
    .map(([n, c]) => `${n}: ${c}`)
    .join(' · ');
console.log(`\n✅ ${kept.length} personnages sur ${raw.length} lus → ${out}`);
console.log(`Catégories : ${count('categorie')}\nUnivers : ${count('univers')}`);
const all = [...readProblems, ...problems];
if (all.length) console.log(`\nÀ vérifier (${all.length}) :\n${all.join('\n')}`);

if (upload) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error('\n❌ SUPABASE_URL et SUPABASE_SERVICE_KEY manquent dans l’environnement.');
    process.exit(1);
  }
  for (let i = 0; i < kept.length; i += 200) {
    const chunk = kept.slice(i, i + 200).map(({ id, ...rest }) => rest);
    const res = await fetch(`${url.replace(/\/$/, '')}/rest/v1/personnages?on_conflict=nom`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(chunk),
    });
    if (!res.ok) {
      console.error(`❌ Envoi échoué (${res.status}) : ${(await res.text()).slice(0, 200)}`);
      process.exit(1);
    }
  }
  console.log(`☁️  ${kept.length} personnages envoyés à Supabase.`);
}

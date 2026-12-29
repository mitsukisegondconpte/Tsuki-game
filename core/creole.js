// Détection du créole haïtien dans un message (heuristique à listes de mots, sans dépendance).
// Un mot « fort » n'existe pas en français courant ; un mot « d'appui » peut exister en français/anglais
// et ne compte qu'accompagné d'un mot fort. Limite connue : un message très court ou un mot isolé peut passer.
import { norm } from './text.js';

const STRONG = new Set(
  `mwen nou pa ki gen pou epi kote kijan poukisa pouki kisa konbyen byen map nap pap mpa pral prale pwal konn konnen vle bezwen
   jodi jodia kounye kounya lakay kay kapab jwenn rele tankou paske zanmi bondye timoun gason fanmi manman lajan travay gwo yon youn
   anpil anko bonjou bonswa mesi mezanmi mesyedam pwoblem ap ale vini pale manje mande tande sipli koman kouman sak nanpwen
   ayiti ayisyen kreyol demen yè yeun toujou tout moun pa fe fè genyen gentan wap kap kapap ta pat pap`.split(/\s+/).filter(Boolean).map(norm),
);
// Ambigus ou courants ailleurs : « tout » et « fè/fe » retirés des mots forts ci-dessous.
for (const w of ['tout', 'fe', 'ayiti', 'toujou', 'moun', 'ta', 'ale', 'ayisyen']) STRONG.delete(norm(w));

const SUPPORT = new Set(
  `sa se ou li yo te nan ak ale la a di bay pran rete pase tet fe men ti pi wi nou ankò toujou tout moun kay si lè le mwen mw`.split(/\s+/).filter(Boolean).map(norm),
);

export function detectCreole(text) {
  const words = norm(text)
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (words.length === 0) return false;
  let strong = 0;
  let support = 0;
  for (const w of words) {
    if (STRONG.has(w)) strong++;
    else if (SUPPORT.has(w)) support++;
  }
  if (strong >= 2) return true;
  if (strong === 1 && support >= 1) return true;
  return strong === 1 && words.length <= 3 && words.some((w) => w.length >= 3 && STRONG.has(w) && w !== 'pa' && w !== 'ki' && w !== 'pou');
}

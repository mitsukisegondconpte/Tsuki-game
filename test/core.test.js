import test from 'node:test';
import assert from 'node:assert/strict';
import { judge, norm } from '../core/text.js';
import { isNonsense } from '../core/nonsense.js';
import { AntiSpam } from '../core/antispam.js';
import { levelFromXp, titleFor, xpForLevel } from '../core/levels.js';
import { isoWeekKey, dayKey, prevDayKey, periodKeys } from '../core/time.js';
import { XpEngine, XP_CONFIG } from '../core/xp.js';
import { MemoryStore } from '../core/store-memory.js';
import { FakeClock, silent } from './helpers.js';

const goku = { nom: 'Goku', alias: ['son goku', 'kakarot'] };
const light = { nom: 'Light Yagami', alias: ['light', 'yagami', 'kira'] };

test('judge : accents, casse, articles et préfixes ignorés', () => {
  assert.equal(judge('GOKU', goku), 'exact');
  assert.equal(judge("c'est Goku", goku), 'exact');
  assert.equal(judge('Son Goku !!', goku), 'exact');
  assert.equal(judge('Kakarot', goku), 'exact');
  assert.equal(judge('Yagami', light), 'exact');
});

test('judge : faute légère = close, nom très différent = no, mot court sans tolérance', () => {
  assert.equal(judge('Gokou', goku), 'no'); // « goku » (4 lettres) : pas de tolérance
  assert.equal(judge('Kakarott', goku), 'close');
  assert.equal(judge('Lihgt', light), 'close');
  assert.equal(judge('Naruto', goku), 'no');
  assert.equal(judge('', goku), 'no');
});

test('norm', () => {
  assert.equal(norm('  Éléphant  d’Œuvre! '), 'elephant d oeuvre');
});

test('nonsense : 5 consonnes, lettres répétées, y voyelle, argot autorisé', () => {
  assert.equal(isNonsense('qsdfghjk'), true);
  assert.equal(isNonsense('aaaaa'), true);
  assert.equal(isNonsense('bonjour tout le monde'), false);
  assert.equal(isNonsense('rythme'), false); // y = voyelle
  assert.equal(isNonsense('mdrrrrr'), false);
  assert.equal(isNonsense('ptdr'), false);
  assert.equal(isNonsense('pfffff'), false);
  assert.equal(isNonsense('mwen renmen kreyòl'), false);
  // Limite connue : un mot rare à 5 consonnes d'affilée est bloqué à tort (le seul effet : l’XP d’un message perdue).
  assert.equal(isNonsense('schtroumpf'), true);
});

test('antispam : 5 messages en 30 s = avertissement ; 3 avertissements = coupure 30 min', () => {
  const a = new AntiSpam();
  let t = 0;
  const burst = () => {
    let last;
    for (let i = 0; i < 5; i++) last = a.record('u', (t += 500));
    return last;
  };
  assert.equal(burst().warn, true);
  t += 31_000; // la fenêtre de rafale est de 30 s
  assert.equal(burst().warn, true);
  t += 31_000;
  const third = burst();
  assert.equal(third.warn, true);
  assert.equal(third.justMuted, true);
  assert.equal(a.isMuted('u', t + 1000), true);
  assert.equal(a.isMuted('u', t + 31 * 60_000), false);
});

test('niveaux et titres', () => {
  assert.equal(levelFromXp(0), 1);
  assert.equal(levelFromXp(199), 1);
  assert.equal(levelFromXp(200), 2);
  assert.equal(levelFromXp(1250), 5);
  assert.equal(levelFromXp(5000), 10);
  assert.equal(xpForLevel(10), 5000);
  assert.deepEqual([1, 5, 10, 20, 30].map(titleFor), ['Débutant', 'Joueur', 'Expert', 'Maître', 'Légende']);
});

test('périodes : semaine ISO et fuseau Haïti', () => {
  assert.equal(isoWeekKey(Date.UTC(2026, 11, 20, 15)), '2026-W51'); // dimanche 20 déc. 2026
  assert.equal(isoWeekKey(Date.UTC(2026, 11, 21, 15)), '2026-W52');
  assert.equal(isoWeekKey(Date.UTC(2027, 0, 1, 15)), '2026-W53');
  assert.equal(dayKey(Date.UTC(2026, 11, 21, 3, 0)), '2026-12-20'); // 03:00 UTC = 22:00 la veille à Port-au-Prince
  assert.equal(prevDayKey('2027-01-01'), '2026-12-31');
  assert.equal(periodKeys(Date.UTC(2026, 11, 20, 15)).month, 'm:2026-12');
});

function setup(cfg = {}) {
  const clock = new FakeClock();
  const store = new MemoryStore();
  const engine = new XpEngine({ store, cfg, now: clock.now, log: silent });
  engine.enabled.add('g'); // l'XP est désactivé par défaut : on l'active pour ce groupe de test
  const msg = (text, extra = {}) => engine.onMessage({ group: 'g', user: 'u', text, ...extra });
  return { clock, store, engine, msg };
}

test('XP message : XP_CONFIG.message, intervalle 30 s, pas de doublon', async () => {
  const { clock, store, engine, msg } = setup();
  assert.equal(msg('salut tout le monde').granted, XP_CONFIG.message);
  clock.t += 10_000;
  assert.equal(msg('encore un message').granted, 0); // < 30 s
  clock.t += 31_000;
  assert.equal(msg('encore un message').granted, 0); // identique au précédent
  clock.t += 31_000;
  assert.equal(msg('un autre message').granted, XP_CONFIG.message);
  await engine.flush();
  assert.equal((await store.top('g', 'all'))[0].xp, XP_CONFIG.message * 2);
});

test('XP message : commandes, liens, transferts, trop courts et sans sens ne rapportent rien', () => {
  const { clock, engine, msg } = setup();
  const step = () => (clock.t += 31_000);
  assert.equal(msg('.rank', { isCommand: true }).granted, 0); step();
  assert.equal(msg('regarde https://exemple.com', { hasLink: true }).granted, 0); step();
  assert.equal(msg('message transféré', { forwarded: true }).granted, 0); step();
  assert.equal(msg('ok').granted, 0); step();
  assert.equal(msg('12345').granted, 0); step();
  assert.equal(msg('qsdfghjk').granted, 0); step();
  assert.equal(msg('un vrai message').granted, XP_CONFIG.message);
  assert.ok(engine);
});

test('XP message : pas de plafond par défaut, mais un plafond configuré est respecté', () => {
  const run = (cfg) => {
    const { clock, msg } = setup(cfg);
    let total = 0;
    for (let i = 0; i < 80; i++) {
      clock.t += 31_000;
      total += msg(`message numéro ${'abcdefghij'[i % 10]}${i} salut`).granted;
    }
    return total;
  };
  assert.equal(XP_CONFIG.messageDailyCap, Infinity);
  assert.equal(run(), 80 * XP_CONFIG.message);
  assert.equal(run({ messageDailyCap: 30 }), 30);
});

test('XP message : 3 messages sans sens d’affilée = avertissement', () => {
  const { clock, msg } = setup();
  let r;
  for (let i = 0; i < 3; i++) {
    clock.t += 31_000;
    r = msg(`qsdfghjk${i}`.replace(/\d/g, ''));
  }
  assert.equal(r.warn, 'nonsense');
});

test('XP jeu : plafond quotidien et bonus du jour / série', async () => {
  const { clock, store, engine } = setup();
  assert.equal(engine.award('g', 'u', 250), 250);
  assert.equal(engine.award('g', 'u', 100), 50); // plafond 300
  assert.equal(engine.award('g', 'u', 10), 0);

  const r1 = await engine.recordParticipation('g', 'u', 'Tsuki', { won: true });
  assert.equal(r1.bonus, 5);
  const r1b = await engine.recordParticipation('g', 'u', 'Tsuki');
  assert.equal(r1b.bonus, 0); // une seule fois par jour
  clock.t += 24 * 3600_000;
  const r2 = await engine.recordParticipation('g', 'u', 'Tsuki');
  assert.equal(r2.streak, 2);
  assert.equal(r2.bonus, 5 + 4);
  clock.t += 3 * 24 * 3600_000;
  assert.equal((await engine.recordParticipation('g', 'u', 'Tsuki')).streak, 1); // série cassée
  const p = await store.getPlayer('g', 'u');
  assert.equal(p.wins, 1);
  assert.equal(p.games, 4);
});

test('XP désactivé par défaut : aucun message, jeu ni bonus n’est compté', async () => {
  const clock = new FakeClock();
  const store = new MemoryStore();
  const engine = new XpEngine({ store, now: clock.now, log: silent });
  const r = engine.onMessage({ group: 'off', user: 'u', text: 'un message tout à fait normal' });
  assert.equal(r.granted, 0);
  assert.equal(engine.award('off', 'u', 50), 0);
  assert.deepEqual(await engine.recordParticipation('off', 'u', 'T', { won: true }), { bonus: 0, streak: 0 });
  await engine.flush();
  assert.equal((await store.top('off', 'all')).length, 0);
  assert.equal(await store.getPlayer('off', 'u'), null);
});

test('activation par groupe : persistée en base, rechargée au démarrage, indépendante entre groupes', async () => {
  const clock = new FakeClock();
  const store = new MemoryStore();
  const e1 = new XpEngine({ store, now: clock.now, log: silent });
  await e1.setEnabled('g1', true);
  await e1.setEnabled('g2', true);
  await e1.setEnabled('g2', false);
  assert.equal(e1.award('g1', 'u', 10), 10);
  assert.equal(e1.award('g2', 'u', 10), 0);

  const e2 = new XpEngine({ store, now: clock.now, log: silent }); // « redémarrage »
  await e2.load();
  assert.equal(e2.isEnabled('g1'), true);
  assert.equal(e2.isEnabled('g2'), false);
});

test('activation : si la base échoue, le groupe n’est pas activé en mémoire', async () => {
  const store = new MemoryStore();
  store.setGroupXp = async () => {
    throw new Error('réseau');
  };
  const engine = new XpEngine({ store, log: silent });
  await assert.rejects(() => engine.setEnabled('g', true), /réseau/);
  assert.equal(engine.isEnabled('g'), false);
});

test('flush : en cas d’échec, rien n’est perdu', async () => {
  const { store, engine } = setup();
  engine.add('g', 'u', 2);
  const real = store.addXp.bind(store);
  store.addXp = async () => {
    throw new Error('réseau');
  };
  await engine.flush();
  store.addXp = real;
  await engine.flush();
  assert.equal((await store.top('g', 'all'))[0].xp, 2);
});

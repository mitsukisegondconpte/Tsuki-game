// Clés de période (jour, semaine ISO, mois) calculées à l'heure d'Haïti.
const TZ = 'America/Port-au-Prince';
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

export function dayKey(ts = Date.now()) {
  return fmt.format(new Date(ts)); // YYYY-MM-DD
}

export function prevDayKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

export function isoWeekKey(ts = Date.now()) {
  const [y, m, d] = dayKey(ts).split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1, d));
  target.setUTCDate(target.getUTCDate() - ((target.getUTCDay() + 6) % 7) + 3); // jeudi de la semaine
  const jan4 = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((target - jan4) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function monthKey(ts = Date.now()) {
  return dayKey(ts).slice(0, 7);
}

export function periodKeys(ts = Date.now()) {
  return { all: 'all', day: `d:${dayKey(ts)}`, week: `w:${isoWeekKey(ts)}`, month: `m:${monthKey(ts)}` };
}

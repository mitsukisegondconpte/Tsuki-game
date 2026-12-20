// Niveau N demandé à partir de 50 × N² XP au total (N2 = 200, N5 = 1250, N10 = 5000).

export const xpForLevel = (n) => 50 * n * n;

export function levelFromXp(xp) {
  return Math.max(1, Math.floor(Math.sqrt(Math.max(0, xp) / 50)));
}

export function titleFor(level) {
  if (level >= 30) return 'Légende';
  if (level >= 20) return 'Maître';
  if (level >= 10) return 'Expert';
  if (level >= 5) return 'Joueur';
  return 'Débutant';
}

export function progress(xp) {
  const level = levelFromXp(xp);
  return { level, title: titleFor(level), xp, next: xpForLevel(level + 1) };
}

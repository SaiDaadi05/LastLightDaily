/** Player shares replace solution-based ones once this many players have solved a sky. */
export const MIN_PLAYERS = 5;

export type StarKind = 'brightest' | 'bright' | 'rare' | 'lonely';

/** How rare a last star is, from its share (0–100) and rank among the sky's possible last stars. */
export function starKind(share: number, rank: number, count: number): StarKind {
  if (rank === 0 && count > 1) return 'brightest';
  if (share <= 10 || rank === count - 1) return 'lonely';
  if (share <= 25) return 'rare';
  return 'bright';
}

/** Rarer is higher. */
export const STAR_RANK: Record<StarKind, number> = { brightest: 0, bright: 1, rare: 2, lonely: 3 };

/*
 * Streak and star flair: a short line next to each player's username in the
 * subreddit, like "🔥 4-night streak · ✦ 2 lonely stars". Updated after each
 * solve, only when it changes, and never for players who turned it off.
 *
 * Keys:
 *   starOf:<board>   hash  <userId> -> rarest StarKind they kept on that sky
 *   badges:<userId>  hash  lonely, rare -> count of skies
 *   flair:<userId>   hash  text -> last flair set, off -> '1' when turned off
 */
import { redis } from '@devvit/web/server';
import type { CommunityStats } from '../../shared/api';
import { analyzeBoard } from '../../shared/game/analysis';
import { finalDot } from '../../shared/game/geometry';
import { MIN_PLAYERS, STAR_RANK, starKind, type StarKind } from '../../shared/game/stars';
import { pointsFor } from './community';

const solutionFinals = new Map<string, Map<number, number>>();

/** How many solutions end on each possible last star. */
function finalsBySolutions(board: string): Map<number, number> {
  let m = solutionFinals.get(board);
  if (!m) {
    m = new Map();
    const pts = pointsFor(board);
    if (pts) for (const s of analyzeBoard(pts).solutions) {
      const d = finalDot(pts.length, s);
      m.set(d, (m.get(d) ?? 0) + 1);
    }
    solutionFinals.set(board, m);
  }
  return m;
}

/** The kind of star `dot` is on this sky right now: by players once there are enough, by solutions before that. */
export function kindOf(board: string, dot: number, stats: CommunityStats): StarKind {
  const possible = finalsBySolutions(board);
  const byPlayers = stats.total >= MIN_PLAYERS;
  const total = byPlayers ? stats.total : [...possible.values()].reduce((a, b) => a + b, 0);
  const shares = [...possible.keys()]
    .map((d) => ({ d, share: total ? Math.round((100 * (byPlayers ? (stats.finals[d] ?? 0) : (possible.get(d) ?? 0))) / total) : 0 }))
    .sort((a, b) => b.share - a.share || a.d - b.d);
  const rank = shares.findIndex((s) => s.d === dot);
  return starKind(shares[rank]?.share ?? 0, Math.max(0, rank), shares.length);
}

/** Remember the rarest star this player has kept on this sky, and keep their lonely/rare tally in step. */
export async function recordStar(board: string, userId: string, kind: StarKind): Promise<void> {
  const before = await redis.hGet(`starOf:${board}`, userId);
  const prev = before === 'lonely' || before === 'rare' || before === 'bright' || before === 'brightest' ? before : null;
  if (prev && STAR_RANK[prev] >= STAR_RANK[kind]) return;
  await redis.hSet(`starOf:${board}`, { [userId]: kind });
  if (prev === 'lonely' || prev === 'rare') await redis.hIncrBy(`badges:${userId}`, prev, -1);
  if (kind === 'lonely' || kind === 'rare') await redis.hIncrBy(`badges:${userId}`, kind, 1);
}

export type Badges = { lonely: number; rare: number };

export async function badgesOf(userId: string): Promise<Badges> {
  const b = await redis.hGetAll(`badges:${userId}`);
  return { lonely: Math.max(0, Number(b.lonely ?? 0)), rare: Math.max(0, Number(b.rare ?? 0)) };
}

/** "🔥 4-night streak · ✦ 2 lonely stars" (Reddit allows up to 64 characters). */
export function flairText(streak: number, badges: Badges): string {
  const parts: string[] = [];
  if (streak >= 2) parts.push(`🔥 ${streak}-night streak`);
  if (badges.lonely > 0) parts.push(`✦ ${badges.lonely} lonely ${badges.lonely === 1 ? 'star' : 'stars'}`);
  else if (badges.rare > 0) parts.push(`✦ ${badges.rare} rare ${badges.rare === 1 ? 'star' : 'stars'}`);
  if (parts.length === 0) parts.push('✦ Stargazer');
  return parts.join(' · ').slice(0, 64);
}

export async function flairOff(userId: string): Promise<boolean> {
  return (await redis.hGet(`flair:${userId}`, 'off')) === '1';
}

export async function lastFlair(userId: string): Promise<string | null> {
  return (await redis.hGet(`flair:${userId}`, 'text')) ?? null;
}

/** The player's flair now, and whether it differs from the last one set on Reddit. */
export async function nextFlair(userId: string, streak: number): Promise<{ text: string; changed: boolean; off: boolean }> {
  const [badges, off, last] = await Promise.all([badgesOf(userId), flairOff(userId), lastFlair(userId)]);
  const text = flairText(streak, badges);
  return { text, changed: text !== last, off };
}

/** Call after Reddit accepted the flair, so a failed update is retried next time. */
export async function rememberFlair(userId: string, text: string | null): Promise<void> {
  if (text === null) await redis.hDel(`flair:${userId}`, ['text']);
  else await redis.hSet(`flair:${userId}`, { text });
}

export async function setFlairOff(userId: string, off: boolean): Promise<void> {
  if (off) await redis.hSet(`flair:${userId}`, { off: '1' });
  else await redis.hDel(`flair:${userId}`, ['off']);
}

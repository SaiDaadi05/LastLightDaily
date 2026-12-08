/*
 * Live 1v1 duels: two players get the same brand-new sky; the first to keep
 * one star shining wins. The server owns the clock (start time and finish
 * times), checks every move with the game's rules, and pushes a realtime
 * "something changed" message so both screens update straight away.
 *
 * Keys:
 *   duelq                 hash  slot -> waiting ticket JSON (public matchmaking)
 *   duelclaim             hash  <ticket> -> claimer userId (one claim per ticket)
 *   duelOf:<ticket>       string <duelId> once matched (expires)
 *   room:<code>           string <ticket> for a friend challenge (expires)
 *   duel:<id>             string DuelDoc JSON (expires)
 *   duelp:<id>            hash  p:<uid> moves made, f:<uid> finish ms, left:<uid>, winner, reason
 *   duelRecord:<uid>      hash  wins, losses
 */
import { realtime, redis } from '@devvit/web/server';
import type { DuelState, DuelTicket } from '../../shared/api';
import { buildBoard } from '../../shared/game/builder';
import { customPuzzle } from '../../shared/game/customBoard';
import { judge, type Point } from '../../shared/game/geometry';
import { HttpError } from './community';

const COUNTDOWN_MS = 4000;
const MAX_DUEL_MS = 5 * 60_000;
const WAIT_FRESH_MS = 12_000; // a waiting ticket whose owner stopped polling for this long is stale
const TTL = () => new Date(Date.now() + 24 * 3600_000);

type Waiting = { ticket: string; userId: string; name: string; at: number };
type Player = { id: string; name: string };
type DuelDoc = { id: string; points: Point[]; players: [Player, Player]; startAt: number; createdAt: number };

const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function parse<T>(json: string | null | undefined, check: (v: Record<string, unknown>) => T | null): T | null {
  if (!json) return null;
  try {
    const v: unknown = JSON.parse(json);
    return v && typeof v === 'object' ? check({ ...v }) : null;
  } catch {
    return null;
  }
}

const parseWaiting = (json: string | null | undefined) =>
  parse<Waiting>(json, (o) =>
    typeof o.ticket === 'string' && typeof o.userId === 'string' && typeof o.name === 'string' && typeof o.at === 'number'
      ? { ticket: o.ticket, userId: o.userId, name: o.name, at: o.at }
      : null
  );

function isPoint(p: unknown): p is Point {
  return Array.isArray(p) && p.length === 2 && typeof p[0] === 'number' && typeof p[1] === 'number';
}
function isPlayer(p: unknown): p is Player {
  if (!p || typeof p !== 'object') return false;
  const o: Record<string, unknown> = { ...p };
  return typeof o.id === 'string' && typeof o.name === 'string';
}

const parseDuel = (json: string | null | undefined) =>
  parse<DuelDoc>(json, (o) => {
    const pts = Array.isArray(o.points) ? o.points.filter(isPoint) : [];
    const pl = Array.isArray(o.players) ? o.players.filter(isPlayer) : [];
    const [a, b] = pl;
    if (typeof o.id !== 'string' || pts.length !== 13 || !a || !b || typeof o.startAt !== 'number') return null;
    return { id: o.id, points: pts, players: [a, b], startAt: o.startAt, createdAt: typeof o.createdAt === 'number' ? o.createdAt : 0 };
  });

/** A fresh, verified sky that's quick to race on (easy or medium). */
export function duelBoard(seed: number = Math.floor(Math.random() * 2 ** 31)): Point[] {
  let fallback: Point[] | null = null;
  for (let k = 0; k < 60; k++) {
    const pts = buildBoard(seed + k * 7919);
    if (!pts) continue;
    const p = customPuzzle(pts);
    if (!p) continue;
    if (p.difficulty !== 'hard') return pts;
    fallback ??= pts;
  }
  if (fallback) return fallback;
  throw new HttpError(400, 'could not make a sky, try again');
}

/** The whole route so far must be legal, step by step. Returns how many triangles it has. */
export function checkPrefix(points: readonly Point[], route: unknown): number {
  if (!Array.isArray(route) || route.length > 4) throw new HttpError(400, 'bad route');
  const alive = points.map(() => true);
  for (const t of route) {
    if (!Array.isArray(t) || t.length !== 3) throw new HttpError(400, 'bad triangle');
    const [a, b, c] = t;
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < points.length;
    if (!ok(a) || !ok(b) || !ok(c)) throw new HttpError(400, 'bad triangle');
    const corners = new Set([a, b, c]);
    if (corners.size !== 3 || !alive[a] || !alive[b] || !alive[c] || !judge(points, [a, b, c], alive).ok)
      throw new HttpError(400, 'move breaks the rules');
    alive[a] = alive[b] = alive[c] = false;
  }
  return route.length;
}

async function notify(duelId: string): Promise<void> {
  try {
    await realtime.send(`duel_${duelId}`, { type: 'update', at: Date.now() });
  } catch (e) {
    console.error('realtime send failed', e);
  }
}

async function createDuel(a: Player, b: Player): Promise<string> {
  const id = newId();
  const doc: DuelDoc = { id, points: duelBoard(), players: [a, b], startAt: Date.now() + COUNTDOWN_MS, createdAt: Date.now() };
  await redis.set(`duel:${id}`, JSON.stringify(doc), { expiration: TTL() });
  return id;
}

/** Try to take someone's waiting ticket; only one claimer can win it. */
async function claim(w: Waiting, me: Player): Promise<string | null> {
  if (w.userId === me.id) return null;
  if ((await redis.hSetNX('duelclaim', w.ticket, me.id)) !== 1) return null;
  const id = await createDuel({ id: w.userId, name: w.name }, me);
  await redis.set(`duelOf:${w.ticket}`, id, { expiration: TTL() });
  return id;
}

/**
 * Public matchmaking. Call with no ticket to join, then keep calling with your
 * ticket (about once a second) until it says matched. Each call also keeps
 * your place in the queue fresh.
 */
export async function matchmake(me: Player, ticket: string | null): Promise<DuelTicket> {
  if (ticket) {
    const matched = await redis.get(`duelOf:${ticket}`);
    if (matched) return { status: 'matched', ticket, duelId: matched };
  }
  const now = Date.now();
  const waiting = parseWaiting(await redis.hGet('duelq', 'slot'));
  if (waiting && waiting.ticket !== ticket && waiting.userId !== me.id && now - waiting.at < WAIT_FRESH_MS) {
    const id = await claim(waiting, me);
    if (id) {
      await redis.hDel('duelq', ['slot']);
      return { status: 'matched', ticket: ticket ?? newId(), duelId: id };
    }
  }
  const mine = ticket ?? newId();
  if (!waiting || waiting.ticket === mine || waiting.userId === me.id || now - waiting.at >= WAIT_FRESH_MS) {
    const w: Waiting = { ticket: mine, userId: me.id, name: me.name, at: now };
    await redis.hSet('duelq', { slot: JSON.stringify(w) });
  }
  return { status: 'waiting', ticket: mine };
}

export async function leaveQueue(me: Player, ticket: string): Promise<void> {
  const waiting = parseWaiting(await redis.hGet('duelq', 'slot'));
  if (waiting && (waiting.ticket === ticket || waiting.userId === me.id)) await redis.hDel('duelq', ['slot']);
  // If someone grabs it at the same moment, the ticket is claimed and they get a forfeit win.
  await redis.hSetNX('duelclaim', ticket, 'cancelled');
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** A friend challenge: a 4-letter code someone else can enter. */
export async function createRoom(me: Player): Promise<DuelTicket> {
  const ticket = newId();
  for (let k = 0; k < 10; k++) {
    const code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
    const room: Waiting = { ticket, userId: me.id, name: me.name, at: Date.now() };
    if ((await redis.get(`room:${code}`)) === undefined) {
      await redis.set(`room:${code}`, JSON.stringify(room), { expiration: new Date(Date.now() + 15 * 60_000) });
      return { status: 'waiting', ticket, code };
    }
  }
  throw new HttpError(400, 'could not make a code, try again');
}

export async function joinRoom(me: Player, codeIn: unknown): Promise<DuelTicket> {
  const code = String(codeIn ?? '').trim().toUpperCase();
  const room = parseWaiting(await redis.get(`room:${code}`));
  if (!room) throw new HttpError(404, 'no challenge with that code');
  if (room.userId === me.id) throw new HttpError(400, 'that is your own code');
  const id = await claim(room, me);
  if (!id) throw new HttpError(400, 'someone already took that challenge');
  await redis.del(`room:${code}`);
  return { status: 'matched', ticket: room.ticket, duelId: id };
}

/** Polling a friend challenge you created. */
export async function roomStatus(ticket: string): Promise<DuelTicket> {
  const matched = await redis.get(`duelOf:${ticket}`);
  return matched ? { status: 'matched', ticket, duelId: matched } : { status: 'waiting', ticket };
}

async function getDuel(id: string): Promise<DuelDoc> {
  const doc = parseDuel(await redis.get(`duel:${id}`));
  if (!doc) throw new HttpError(404, 'duel not found');
  return doc;
}

const record = async (uid: string) => {
  const r = await redis.hGetAll(`duelRecord:${uid}`);
  return { wins: Number(r.wins ?? 0), losses: Number(r.losses ?? 0) };
};

/** Settle the duel once: the winner gets a win, the other a loss. */
async function settle(doc: DuelDoc, winner: string, reason: 'finished' | 'forfeit'): Promise<void> {
  if ((await redis.hSetNX(`duelp:${doc.id}`, 'winner', winner)) !== 1) return;
  await redis.hSet(`duelp:${doc.id}`, { reason });
  await redis.expire(`duelp:${doc.id}`, 24 * 3600);
  const loser = doc.players.find((p) => p.id !== winner);
  await redis.hIncrBy(`duelRecord:${winner}`, 'wins', 1);
  if (loser) await redis.hIncrBy(`duelRecord:${loser.id}`, 'losses', 1);
}

/** The duel as one player sees it. */
export async function duelState(id: string, me: string): Promise<DuelState> {
  const doc = await getDuel(id);
  const you = doc.players.find((p) => p.id === me);
  const them = doc.players.find((p) => p.id !== me);
  if (!you || !them) throw new HttpError(404, 'this duel is between two other players');
  const p = await redis.hGetAll(`duelp:${id}`);
  const now = Date.now();
  let winner = p.winner ?? null;
  let reason = p.reason ?? null;
  // Nobody finished in time: a draw.
  if (!winner && now > doc.startAt + MAX_DUEL_MS) {
    winner = 'draw';
    reason = 'timeout';
  }
  const side = (pl: Player) => ({
    name: pl.name,
    moves: Number(p[`p:${pl.id}`] ?? 0),
    finishMs: p[`f:${pl.id}`] !== undefined ? Number(p[`f:${pl.id}`]) : null,
    left: p[`left:${pl.id}`] !== undefined,
  });
  return {
    id,
    points: doc.points,
    startAt: doc.startAt,
    now,
    status: winner ? 'done' : now < doc.startAt ? 'countdown' : 'live',
    you: side(you),
    them: side(them),
    result: winner === null ? null : winner === 'draw' ? 'draw' : winner === me ? 'win' : 'loss',
    reason: reason === 'finished' || reason === 'forfeit' || reason === 'timeout' ? reason : null,
    record: await record(me),
  };
}

/** A player's route so far (sent after every triangle and every undo). */
export async function duelMove(id: string, me: string, route: unknown): Promise<DuelState> {
  const doc = await getDuel(id);
  if (!doc.players.some((p) => p.id === me)) throw new HttpError(404, 'not your duel');
  const now = Date.now();
  if (now < doc.startAt) throw new HttpError(400, 'wait for the countdown');
  const key = `duelp:${id}`;
  if ((await redis.hGet(key, 'winner')) === undefined && now <= doc.startAt + MAX_DUEL_MS) {
    const moves = checkPrefix(doc.points, route);
    await redis.hSet(key, { [`p:${me}`]: String(moves) });
    if (moves === 4) {
      await redis.hSetNX(key, `f:${me}`, String(now - doc.startAt));
      await settle(doc, me, 'finished');
    }
    await notify(id);
  }
  return duelState(id, me);
}

/** Leaving before it's over hands the win to the other player. */
export async function duelLeave(id: string, me: string): Promise<DuelState> {
  const doc = await getDuel(id);
  const them = doc.players.find((p) => p.id !== me);
  if (!them || !doc.players.some((p) => p.id === me)) throw new HttpError(404, 'not your duel');
  await redis.hSet(`duelp:${id}`, { [`left:${me}`]: '1' });
  await settle(doc, them.id, 'forfeit');
  await notify(id);
  return duelState(id, me);
}

export const duelRecord = record;

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { analyzeBoard } from '../../shared/game/analysis';
import { FakeRedis } from './fakeRedis';

const fake = { redis: new FakeRedis(), sent: [] as string[] };
vi.mock('@devvit/web/server', () => ({
  get redis() {
    return fake.redis;
  },
  realtime: { send: async (channel: string) => void fake.sent.push(channel) },
}));

const d = await import('./duel');
const alice = { id: 't2_alice', name: 'alice' };
const bob = { id: 't2_bob', name: 'bob' };

async function startDuel() {
  const w = await d.matchmake(alice, null);
  expect(w.status).toBe('waiting');
  const m = await d.matchmake(bob, null);
  expect(m.status).toBe('matched');
  const a = await d.matchmake(alice, w.ticket);
  expect(a).toMatchObject({ status: 'matched' });
  if (m.status !== 'matched' || a.status !== 'matched') throw new Error('no match');
  expect(a.duelId).toBe(m.duelId);
  return m.duelId;
}

describe('duels', () => {
  beforeEach(() => {
    fake.redis = new FakeRedis();
    fake.sent = [];
    vi.useRealTimers();
  });

  it('makes fresh, solvable, not-hard skies', () => {
    const pts = d.duelBoard(42);
    expect(pts).toHaveLength(13);
    expect(analyzeBoard(pts).solutions.length).toBeGreaterThan(0);
  });

  it('matches two players, never a player with themselves', async () => {
    const w = await d.matchmake(alice, null);
    expect((await d.matchmake(alice, w.ticket)).status).toBe('waiting');
    await startDuel();
  });

  it('the first to finish wins; moves are checked; records update once', async () => {
    const id = await startDuel();
    const st = await d.duelState(id, alice.id);
    expect(st.status).toBe('countdown');
    await expect(d.duelMove(id, alice.id, [])).rejects.toThrow('countdown');

    vi.useFakeTimers();
    vi.setSystemTime(st.startAt + 30_000);
    const route = analyzeBoard(st.points).solutions[0]!;
    await expect(d.duelMove(id, bob.id, [route[0], route[0]])).rejects.toThrow('rules');
    let s = await d.duelMove(id, bob.id, route.slice(0, 2));
    expect(s.you.moves).toBe(2);
    expect((await d.duelState(id, alice.id)).them.moves).toBe(2);
    s = await d.duelMove(id, alice.id, route);
    expect(s).toMatchObject({ status: 'done', result: 'win', reason: 'finished' });
    expect(s.you.finishMs).toBe(30_000);
    // Bob finishing later doesn't change anything.
    vi.setSystemTime(st.startAt + 40_000);
    const b = await d.duelMove(id, bob.id, route);
    expect(b).toMatchObject({ result: 'loss', record: { wins: 0, losses: 1 } });
    expect((await d.duelState(id, alice.id)).record).toEqual({ wins: 1, losses: 0 });
    expect(fake.sent.every((c) => c === `duel_${id}`)).toBe(true);
  });

  it('leaving hands the win to the other player', async () => {
    const id = await startDuel();
    const s = await d.duelLeave(id, bob.id);
    expect(s).toMatchObject({ result: 'loss', reason: 'forfeit' });
    expect((await d.duelState(id, alice.id)).result).toBe('win');
  });

  it('friend codes: join once, not your own', async () => {
    const r = await d.createRoom(alice);
    if (r.status !== 'waiting' || !r.code) throw new Error('no code');
    await expect(d.joinRoom(alice, r.code)).rejects.toThrow('own code');
    const j = await d.joinRoom(bob, r.code.toLowerCase());
    expect(j.status).toBe('matched');
    expect((await d.roomStatus(r.ticket)).status).toBe('matched');
    await expect(d.joinRoom({ id: 't2_carol', name: 'carol' }, r.code)).rejects.toThrow();
    await expect(d.duelState(j.status === 'matched' ? j.duelId : '', 't2_carol')).rejects.toThrow();
  });
});

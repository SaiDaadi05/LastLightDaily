import { Hono, type Context as HonoContext } from 'hono';
import { context, reddit } from '@devvit/web/server';
import type { DuelState, DuelTicket, ErrorResponse } from '../../shared/api';
import { HttpError } from '../core/community';
import { createRoom, duelLeave, duelMove, duelRecord, duelState, joinRoom, leaveQueue, matchmake, roomStatus } from '../core/duel';

/** Live 1v1 duels, mounted at /api/duel. */
export const duel = new Hono();

async function me(): Promise<{ id: string; name: string }> {
  if (!context.userId) throw new HttpError(401, 'log in to duel', true);
  return { id: context.userId, name: (await reddit.getCurrentUsername()) ?? 'someone' };
}

async function body(c: HonoContext): Promise<Record<string, unknown>> {
  try {
    const v: unknown = await c.req.json();
    if (v && typeof v === 'object' && !Array.isArray(v)) return { ...v };
  } catch {
    // fall through
  }
  return {};
}

function handle<T>(fn: (c: HonoContext) => Promise<T>) {
  return async (c: HonoContext) => {
    try {
      return c.json(await fn(c));
    } catch (e) {
      if (e instanceof HttpError) {
        const err: ErrorResponse = e.login ? { error: e.message, login: true } : { error: e.message };
        return c.json(err, e.status);
      }
      console.error(e);
      const err: ErrorResponse = { error: 'server error' };
      return c.json(err, 500);
    }
  };
}

const str = (v: unknown) => (typeof v === 'string' ? v : null);

duel.get(
  '/record',
  handle(async () => duelRecord((await me()).id))
);
duel.post(
  '/queue',
  handle(async (c): Promise<DuelTicket> => matchmake(await me(), str((await body(c)).ticket)))
);
duel.post(
  '/queue/leave',
  handle(async (c): Promise<{ ok: true }> => {
    await leaveQueue(await me(), str((await body(c)).ticket) ?? '');
    return { ok: true };
  })
);
duel.post(
  '/room',
  handle(async (): Promise<DuelTicket> => createRoom(await me()))
);
duel.post(
  '/room/join',
  handle(async (c): Promise<DuelTicket> => joinRoom(await me(), (await body(c)).code))
);
duel.post(
  '/room/status',
  handle(async (c): Promise<DuelTicket> => {
    await me();
    return roomStatus(str((await body(c)).ticket) ?? '');
  })
);
duel.get(
  '/:id',
  handle(async (c): Promise<DuelState> => duelState(c.req.param('id') ?? '', (await me()).id))
);
duel.post(
  '/:id/move',
  handle(async (c): Promise<DuelState> => duelMove(c.req.param('id') ?? '', (await me()).id, (await body(c)).route))
);
duel.post(
  '/:id/leave',
  handle(async (c): Promise<DuelState> => duelLeave(c.req.param('id') ?? '', (await me()).id))
);

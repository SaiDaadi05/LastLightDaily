import { connectRealtime } from '@devvit/web/client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DuelSide, DuelState, DuelTicket } from '../../shared/api';
import { customPuzzle } from '../../shared/game/customBoard';
import { addPuzzle } from '../../shared/game/puzzles';
import {
  createDuelRoom,
  duelMove,
  fetchDuel,
  fetchDuelRecord,
  joinDuelRoom,
  leaveDuel,
  leaveDuelQueue,
  pollDuelRoom,
  queueDuel,
} from '../community/api';
import { useGame } from '../game/useGame';
import { Board } from './Board';
import { RestartIcon, UndoIcon } from './Icons';

type Phase =
  | { kind: 'lobby'; note?: string }
  | { kind: 'queue'; ticket: string | null }
  | { kind: 'room'; ticket: string; code: string }
  | { kind: 'duel'; id: string };

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Live 1v1: same fresh sky for both players, first to keep one star shining wins. */
export function Duel({ night, onExit }: { night: boolean; onExit: () => void }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'lobby' });
  const [record, setRecord] = useState<{ wins: number; losses: number } | null>(null);
  const [code, setCode] = useState('');

  useEffect(() => {
    if (phase.kind === 'lobby') void fetchDuelRecord().then((r) => r && setRecord(r));
  }, [phase.kind]);

  // Public queue: poll once a second; each poll also keeps our place fresh.
  const ticketRef = useRef<string | null>(null);
  useEffect(() => {
    if (phase.kind !== 'queue') return;
    let live = true;
    const tick = async () => {
      const r: DuelTicket | null = await queueDuel(ticketRef.current);
      if (!live) return;
      if (!r) return setPhase({ kind: 'lobby', note: 'Could not reach the server. Try again.' });
      ticketRef.current = r.ticket;
      if (r.status === 'matched') setPhase({ kind: 'duel', id: r.duelId });
    };
    void tick();
    const t = window.setInterval(() => void tick(), 1000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [phase.kind]);

  // Friend challenge: wait for someone to enter the code.
  useEffect(() => {
    if (phase.kind !== 'room') return;
    let live = true;
    const t = window.setInterval(() => {
      void pollDuelRoom(phase.ticket).then((r) => live && r?.status === 'matched' && setPhase({ kind: 'duel', id: r.duelId }));
    }, 1200);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [phase]);

  const findOpponent = () => {
    ticketRef.current = null;
    setPhase({ kind: 'queue', ticket: null });
  };
  const cancelQueue = () => {
    if (ticketRef.current) void leaveDuelQueue(ticketRef.current);
    ticketRef.current = null;
    setPhase({ kind: 'lobby' });
  };
  const makeRoom = async () => {
    const r = await createDuelRoom();
    if (r?.status === 'waiting' && r.code) setPhase({ kind: 'room', ticket: r.ticket, code: r.code });
    else setPhase({ kind: 'lobby', note: 'Could not make a code right now.' });
  };
  const joinRoom = async () => {
    const r = await joinDuelRoom(code);
    if (r?.status === 'matched') setPhase({ kind: 'duel', id: r.duelId });
    else setPhase({ kind: 'lobby', note: 'No open challenge with that code.' });
  };

  if (phase.kind === 'duel')
    return <DuelMatch key={phase.id} id={phase.id} night={night} onAgain={findOpponent} onExit={onExit} />;

  return (
    <section className="duel-lobby fade-in" aria-label="1v1 duel">
      <h2 className="display duel-title">1v1 Duel</h2>
      <p className="duel-lead">
        You and one other player get the same brand-new sky. The first to keep one star shining wins. Live, head to head.
      </p>
      {record && (record.wins > 0 || record.losses > 0) && (
        <p className="duel-record">
          Your duels: <b>{record.wins}</b> {record.wins === 1 ? 'win' : 'wins'} · <b>{record.losses}</b>{' '}
          {record.losses === 1 ? 'loss' : 'losses'}
        </p>
      )}

      {phase.kind === 'lobby' && (
        <>
          <button className="btn btn-primary duel-big" onClick={findOpponent}>
            Find an opponent
          </button>
          <div className="duel-or">or play a friend</div>
          <button className="btn btn-secondary" onClick={() => void makeRoom()}>
            Get a challenge code
          </button>
          <div className="duel-join">
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))}
              placeholder="CODE"
              aria-label="Challenge code"
              inputMode="text"
              autoCapitalize="characters"
            />
            <button className="btn btn-secondary" disabled={code.length !== 4} onClick={() => void joinRoom()}>
              Join
            </button>
          </div>
          {phase.note && <p className="message">{phase.note}</p>}
          <button className="text-btn" onClick={onExit}>
            Back to tonight’s sky
          </button>
        </>
      )}

      {phase.kind === 'queue' && (
        <div className="duel-wait">
          <span className="duel-spinner" aria-hidden />
          <p>Looking for an opponent…</p>
          <p className="muted small">Anyone who taps “Find an opponent” now will be matched with you.</p>
          <button className="btn btn-secondary" onClick={cancelQueue}>
            Cancel
          </button>
        </div>
      )}

      {phase.kind === 'room' && (
        <div className="duel-wait">
          <p className="muted small">Your challenge code</p>
          <p className="duel-code">{phase.code}</p>
          <p className="muted small">Send it to a friend. When they enter it under 1v1 Duel, the race starts.</p>
          <span className="duel-spinner" aria-hidden />
          <button className="btn btn-secondary" onClick={() => setPhase({ kind: 'lobby' })}>
            Cancel
          </button>
        </div>
      )}
    </section>
  );
}

function Pips({ side, label }: { side: DuelSide; label: string }) {
  return (
    <div className={`duel-player${side.finishMs !== null ? ' is-done' : ''}${side.left ? ' is-left' : ''}`}>
      <span className="duel-name">{label}</span>
      <span className="duel-pips" aria-label={`${side.moves} of 4 triangles`}>
        {[0, 1, 2, 3].map((k) => (
          <span key={k} className={k < side.moves ? `is-on c${k}` : ''} />
        ))}
      </span>
      <span className="duel-time">{side.left ? 'left' : side.finishMs !== null ? clock(side.finishMs) : ''}</span>
    </div>
  );
}

function DuelMatch({ id, night, onAgain, onExit }: { id: string; night: boolean; onAgain: () => void; onExit: () => void }) {
  const [duel, setDuel] = useState<DuelState | null>(null);
  const [offset, setOffset] = useState(0); // server clock minus ours
  const [now, setNow] = useState(() => Date.now());
  const game = useGame(0);
  const { goTo } = game;

  const apply = useCallback((s: DuelState | null) => {
    if (!s) return;
    setOffset(s.now - Date.now());
    setDuel(s);
  }, []);
  const refresh = useCallback(() => void fetchDuel(id).then(apply), [id, apply]);

  // Live updates: a realtime ping whenever either player moves, plus a slow poll in case a ping is missed.
  useEffect(() => {
    refresh();
    let conn: { disconnect: () => Promise<void> } | null = null;
    try {
      conn = connectRealtime({ channel: `duel_${id}`, onMessage: () => refresh() });
    } catch {
      conn = null;
    }
    const poll = window.setInterval(refresh, 2500);
    const tick = window.setInterval(() => setNow(Date.now()), 200);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
      void conn?.disconnect();
    };
  }, [id, refresh]);

  // Load this duel's sky into the game once.
  const puzzle = useMemo(() => (duel ? customPuzzle(duel.points, 'Duel') : null), [duel?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const loaded = useRef(false);
  useEffect(() => {
    if (puzzle && !loaded.current) {
      loaded.current = true;
      goTo(addPuzzle(puzzle));
    }
  }, [puzzle, goTo]);

  // Send our route after every triangle and every undo.
  const { state } = game;
  const route = state.history.map((h) => h.tri);
  const routeKey = route.map((t) => t.join('.')).join('|');
  const sent = useRef('');
  useEffect(() => {
    if (!duel || duel.status === 'done' || !puzzle || game.puzzle.number !== puzzle.number) return;
    if (routeKey === sent.current) return;
    sent.current = routeKey;
    void duelMove(id, route).then(apply);
  }, [routeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!duel || !puzzle || game.puzzle.number !== puzzle.number)
    return (
      <section className="duel-wait fade-in">
        <span className="duel-spinner" aria-hidden />
        <p>Opponent found. Building your sky…</p>
      </section>
    );

  const serverNow = now + offset;
  const countdown = Math.ceil((duel.startAt - serverNow) / 1000);
  const playing = duel.status !== 'done' && countdown <= 0;
  const elapsed = serverNow - duel.startAt;
  const result = duel.result;

  return (
    <section className="duel-match fade-in" aria-label="Live duel">
      <div className="duel-bar">
        <Pips side={duel.you} label="You" />
        <span className="duel-clock">{playing ? clock(elapsed) : duel.status === 'done' ? '' : 'Get ready'}</span>
        <Pips side={duel.them} label={`u/${duel.them.name}`} />
      </div>

      <div className="duel-board">
        <Board
          points={puzzle.points}
          state={state}
          boardId={puzzle.number}
          night={night}
          onTap={(i) => playing && game.tapDot(i)}
        />
        {countdown > 0 && duel.status !== 'done' && (
          <div className="duel-countdown" aria-live="assertive">
            <span key={countdown}>{countdown}</span>
          </div>
        )}
      </div>

      {state.message && playing && <p className="message fade-in">{state.message}</p>}
      {game.deadEnd && playing && <p className="message fade-in">Dead end: undo your last triangle.</p>}

      {duel.status !== 'done' ? (
        <div className="controls">
          <div className="segmented">
            <button onClick={game.undo} disabled={!playing || state.history.length === 0}>
              <UndoIcon />
              Undo
            </button>
            <span className="divider" aria-hidden />
            <button onClick={game.restart} disabled={!playing}>
              <RestartIcon />
              Restart
            </button>
          </div>
          <button className="text-btn" onClick={() => void leaveDuel(id).then(onExit)}>
            Give up
          </button>
        </div>
      ) : (
        <div className={`card duel-result is-${result ?? 'draw'}`}>
          <p className="eyebrow">
            {duel.reason === 'forfeit' ? 'Forfeit' : duel.reason === 'timeout' ? 'Time’s up' : 'Final'}
          </p>
          <h2 className="display">
            {result === 'win' ? 'You win!' : result === 'loss' ? `u/${duel.them.name} wins` : 'A draw'}
          </h2>
          <p className="duel-result-line">
            {duel.reason === 'forfeit'
              ? result === 'win'
                ? `u/${duel.them.name} left the duel.`
                : 'You left the duel.'
              : duel.reason === 'timeout'
                ? 'Nobody kept one star shining within 5 minutes.'
                : `You ${duel.you.finishMs !== null ? clock(duel.you.finishMs) : `${duel.you.moves}/4`} · u/${duel.them.name} ${
                    duel.them.finishMs !== null ? clock(duel.them.finishMs) : `${duel.them.moves}/4`
                  }`}
          </p>
          <p className="muted small">
            Your duels: {duel.record.wins} {duel.record.wins === 1 ? 'win' : 'wins'} · {duel.record.losses}{' '}
            {duel.record.losses === 1 ? 'loss' : 'losses'}
          </p>
          <div className="actions">
            <button className="btn btn-primary" onClick={onAgain}>
              Find another opponent
            </button>
            <button className="btn btn-secondary" onClick={onExit}>
              Tonight’s sky
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

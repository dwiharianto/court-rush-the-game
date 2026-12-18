// Tennis rules: court tests and scoring. Pure logic, no rendering.
// Sides: 0 is the near player (+z half), 1 is the far player (-z half).
import { BALL, COURT, STAMINA } from './config.js';

// How tired a player is: 0 above STAMINA.tiredFrom, rising to 1 when spent.
export function tiredness(p) {
  const s = p.stamina ?? 1;
  return Math.max(0, Math.min(1, (STAMINA.tiredFrom - s) / STAMINA.tiredFrom));
}

const sideSign = (side) => (side === 0 ? 1 : -1);

// Is a bounce at (x, z) inside the singles court of `side`? Lines count as in.
// half: the court's half-width (the doubles alleys count after the serve in doubles)
export function inSingles(x, z, side, half = COURT.singlesHalf) {
  const m = BALL.radius;
  const d = z * sideSign(side);
  return Math.abs(x) <= half + m && d >= 0 && d <= COURT.halfLength + m;
}

// Is a serve bounce inside the correct service box? The server stands on the
// right of the centre mark when fromRight is true, and serves diagonally.
export function inServiceBox(x, z, server, fromRight) {
  const m = BALL.radius;
  const receiver = 1 - server;
  const d = z * sideSign(receiver);
  if (d < 0 || d > COURT.serviceLine + m) return false;
  // server's right is +x for side 0 and -x for side 1; the target box is diagonal
  const serverX = sideSign(server) * (fromRight ? 1 : -1);
  const bx = -x * serverX; // positive when on the diagonal side
  return bx >= -m && bx <= COURT.singlesHalf + m;
}

// How far a bounce is inside (positive) or outside (negative) the nearest line that
// decides it, in metres, and which line. Touching the line is in, as above.
export function lineMargin(x, z, side, half = COURT.singlesHalf) {
  const m = BALL.radius;
  const d = z * sideSign(side);
  const sideM = half + m - Math.abs(x), baseM = COURT.halfLength + m - d;
  return sideM < baseM ? { margin: sideM, line: 'side' } : { margin: baseM, line: 'base' };
}
export function serviceMargin(x, z, server, fromRight) {
  const m = BALL.radius;
  const d = z * sideSign(1 - server);
  const serverX = sideSign(server) * (fromRight ? 1 : -1);
  const bx = -x * serverX;
  const opts = [
    { margin: COURT.serviceLine + m - d, line: 'service' },
    { margin: bx + m, line: 'centre' },
    { margin: COURT.singlesHalf + m - bx, line: 'side' },
  ];
  return opts.reduce((a, b) => (b.margin < a.margin ? b : a));
}

// A match: sets of games, best of (2 * setsToWin - 1) sets. A set is won with
// gamesToWin games and a two-game lead; at gamesToWin all it goes to a tiebreak.
// The tiebreak is first to 7 points (5 in a short set), win by 2: the player due
// to serve serves the first point, then the serve changes after every two points;
// the other player serves first in the next set.
export function createMatch({ gamesToWin = 6, setsToWin = 1, firstServer = 0 } = {}) {
  return {
    gamesToWin,
    setsToWin,
    points: [0, 0], // in a tiebreak, tiebreak points
    games: [0, 0], // in the set being played
    sets: [0, 0], // sets won
    setScores: [], // finished sets: [games 0, games 1, tiebreak loser's points or null]
    tiebreak: false,
    tbFirst: -1, // who served the tiebreak's first point
    server: firstServer,
    serveNumber: 1, // 1 or 2
    ends: 0, // 1 while the players are at the other ends from where they started
    over: false,
    winner: -1,
  };
}

// points to win a tiebreak in this match
export const tiebreakTo = (m) => (m.gamesToWin <= 4 ? 5 : 7);

// The server stands right of the centre mark on even points (in a tiebreak too:
// the first point from the right, then each server's two from the left, then right).
export function serveFromRight(m) {
  return (m.points[0] + m.points[1]) % 2 === 0;
}

// Record a fault. Returns true on a double fault (the caller then awards the point).
export function fault(m) {
  if (m.serveNumber === 1) { m.serveNumber = 2; return false; }
  return true;
}

function winSet(m, side, result, tbLoser = null) {
  m.setScores.push([m.games[0], m.games[1], tbLoser]);
  m.sets[side]++;
  result.set = true;
  m.games = [0, 0];
  m.points = [0, 0];
  if (m.tiebreak) m.server = 1 - m.tbFirst; // the tiebreak's receiver serves the new set
  m.tiebreak = false;
  m.tbFirst = -1;
  if (m.sets[side] >= m.setsToWin) {
    m.over = true;
    m.winner = side;
    result.match = true;
  }
}

// Players change ends after the first game of a set and every two games after it (the
// odd games), after a set whose games add up to an odd number (a tiebreak set does),
// and in a tiebreak after every six points.
function changeEnds(m, result) {
  result.ends = true;
  m.ends = 1 - m.ends;
}

// Award a point. Returns { game, set, match, tiebreak, ends, gameWinner } flags for what
// it completed, whether a tiebreak has just begun and whether the players change ends.
export function awardPoint(m, side) {
  const result = { game: false, set: false, match: false, tiebreak: false, ends: false, gameWinner: -1 };
  if (m.over) return result;
  m.serveNumber = 1;
  m.points[side]++;
  const a = m.points[side], b = m.points[1 - side];
  if (m.tiebreak) {
    if (a >= tiebreakTo(m) && a - b >= 2) {
      result.game = true;
      result.gameWinner = side;
      m.games[side]++;
      winSet(m, side, result, b);
      if (!m.over) changeEnds(m, result);
    } else {
      if ((a + b) % 2 === 1) m.server = 1 - m.server; // after the first point, then every two
      if ((a + b) % 6 === 0) changeEnds(m, result);
    }
    return result;
  }
  if (a >= 4 && a - b >= 2) {
    result.game = true;
    result.gameWinner = side;
    m.games[side]++;
    m.points[0] = m.points[1] = 0;
    m.server = 1 - m.server;
    const g = m.games[side], o = m.games[1 - side];
    if (g >= m.gamesToWin && g - o >= 2) {
      winSet(m, side, result);
      if (!m.over && (g + o) % 2 === 1) changeEnds(m, result);
    } else {
      if ((g + o) % 2 === 1) changeEnds(m, result);
      if (g === m.gamesToWin && o === m.gamesToWin) {
        m.tiebreak = true;
        m.tbFirst = m.server;
        result.tiebreak = true;
      }
    }
  }
  return result;
}

// What the next point is for, if `side` wins it: 'match', 'set', 'game' or null.
export function stakes(m, side) {
  const c = JSON.parse(JSON.stringify(m));
  const r = awardPoint(c, side);
  return r.match ? 'match' : r.set ? 'set' : r.game ? 'game' : null;
}

// The score in sets from one side's view, e.g. '6-4 3-6 7-6(5)'; the set in play
// is added while the match is still going.
export function scoreText(m, side = 0) {
  const parts = m.setScores.map(([a, b, tb]) => {
    const mine = side === 0 ? a : b, theirs = side === 0 ? b : a;
    return `${mine}-${theirs}${tb !== null && tb !== undefined ? `(${tb})` : ''}`;
  });
  if (!m.over && (m.games[0] || m.games[1] || !parts.length)) parts.push(side === 0 ? `${m.games[0]}-${m.games[1]}` : `${m.games[1]}-${m.games[0]}`);
  return parts.join(' ');
}

// A plausible final score for a simulated match, from the winner's view.
export function simulatedScore(rng, gamesToWin = 6, setsToWin = 1) {
  const set = (win) => {
    const r = rng();
    let w, l, tb = null;
    if (r < 0.15) { w = gamesToWin + 1; l = gamesToWin; tb = Math.floor(rng() * (tiebreakTo({ gamesToWin }) - 1)); }
    else if (r < 0.3) { w = gamesToWin + 1; l = gamesToWin - 1; }
    else { w = gamesToWin; l = Math.floor(rng() * (gamesToWin - 1)); }
    return win ? `${w}-${l}${tb !== null ? `(${tb})` : ''}` : `${l}-${w}${tb !== null ? `(${tb})` : ''}`;
  };
  const out = [];
  let won = 0, lost = 0;
  while (won < setsToWin) {
    const win = lost >= setsToWin - 1 || rng() < 0.72; // the winner drops a set now and then
    if (win) won++; else lost++;
    out.push(set(win));
  }
  return out.join(' ');
}

const LABELS = ['0', '15', '30', '40'];

// Scoreboard labels for the current game, e.g. ['30', '40'] or ['AD', '40'].
export function pointLabels(m) {
  const [a, b] = m.points;
  if (m.tiebreak) return [String(a), String(b)];
  if (a >= 3 && b >= 3) {
    if (a === b) return ['40', '40'];
    return a > b ? ['AD', '40'] : ['40', 'AD'];
  }
  return [LABELS[a], LABELS[b]];
}

// 'deuce' | 'advantage' | null, with the side holding advantage.
export function gameCall(m) {
  const [a, b] = m.points;
  if (m.tiebreak) return { call: null, side: -1 };
  if (a >= 3 && b >= 3) {
    if (a === b) return { call: 'deuce', side: -1 };
    return { call: 'advantage', side: a > b ? 0 : 1 };
  }
  return { call: null, side: -1 };
}

// Doubles: the CPU brains for three players (your partner and both opponents) and the
// team play around them.
//
// The singles brain (ai.js) is written for one player on the far half (z < 0) facing a
// single opponent. Each doubles player gets its own copy, shown the court from its side:
// for a player on the near half everything is turned half a circle (x and z negated),
// which keeps forehands on the right. Its answers are turned back.
//
// Team play on top: for each ball coming over, the partner who can reach it first takes
// it (the receiver always takes the serve); the other holds a doubles position, one up
// and one back, each covering a half of the court and leaning toward the ball.
import { BALL, COURT, DOUBLES } from './config.js';
import { createAI } from './ai.js';
import { createBall, copyBall, stepBall } from './ball.js';

export const TEAMS = [[0, 2], [1, 3]]; // player indexes by side: you and your partner; the opponents

export function createDoublesBrains(level, rng, players) {
  const brains = {};
  for (const p of players) if (p.idx !== 0) brains[p.idx] = { ai: createAI(level, rng), p, view: makeView() };
  const takers = [null, null]; // per side: { hitId, idx }
  const sim = createBall(), simEvents = [];

  function makeView() {
    return {
      g: { state: 'menu', time: 0, rallyHits: 0, match: null, ball: createBall(), players: [{}, {}] },
      match: { points: [0, 0], server: 0 },
    };
  }

  // the game as this player sees it: itself as players[1] on the far half, the opponent
  // that matters (the one further back) as players[0], its own side as side 1
  function viewFor(b, g) {
    const p = b.p, flip = p.side === 0, v = b.view.g;
    v.state = g.state; v.time = g.time; v.rallyHits = g.rallyHits;
    const m = g.match;
    if (m) {
      b.view.match.points[0] = flip ? m.points[1] : m.points[0];
      b.view.match.points[1] = flip ? m.points[0] : m.points[1];
      b.view.match.server = flip ? 1 - m.server : m.server;
      v.match = b.view.match;
    }
    const bv = copyBall(v.ball, g.ball);
    bv.isServe = g.ball.isServe;
    if (flip) {
      bv.x = -bv.x; bv.z = -bv.z; bv.vx = -bv.vx; bv.vz = -bv.vz;
      bv.windX = -bv.windX; bv.windZ = -bv.windZ;
      bv.lastHitter = bv.lastHitter < 0 ? bv.lastHitter : 1 - bv.lastHitter;
    }
    const opp = TEAMS[1 - p.side].map((i) => g.players[i]);
    const o = Math.abs(opp[0].z) >= Math.abs(opp[1].z) ? opp[0] : opp[1];
    turn(v.players[0], o, flip);
    turn(v.players[1], p, flip);
    return v;
  }
  function turn(out, p, flip) {
    out.x = flip ? -p.x : p.x; out.z = flip ? -p.z : p.z;
    out.vx = flip ? -p.vx : p.vx; out.vz = flip ? -p.vz : p.vz;
    out.action = p.action; out.swing = p.swing; out.speed = p.speed; out.stamina = p.stamina; out.fitness = p.fitness;
    out.side = flip ? 1 - p.side : p.side;
  }

  // Which of a side's two players gets to the incoming ball first: follow its flight over
  // the net and find, for each, the first moment it is within reach in time.
  function pickTaker(g, side, receiverIdx) {
    const b = g.ball;
    const t0 = takers[side];
    if (t0 && t0.hitId === b.hitId) return t0.idx;
    let idx;
    if (b.isServe) idx = receiverIdx;
    else {
      const team = TEAMS[side].map((i) => g.players[i]);
      const best = [Infinity, Infinity];
      copyBall(sim, b);
      sim.isServe = false;
      let bounces = b.bounces;
      const sign = team[0].sign;
      for (let t = 0, n = 0; t < 3 && bounces < 2; t += BALL.fixedDt, n++) {
        simEvents.length = 0;
        stepBall(sim, BALL.fixedDt, simEvents);
        for (const e of simEvents) if (e.type === 'bounce') bounces++;
        if (n % 3 || sim.z * sign <= 0.5 || sim.y > DOUBLES.reachHigh || sim.y < DOUBLES.reachLow) continue;
        team.forEach((p, k) => {
          if (best[k] < Infinity) return;
          const d = Math.max(0, Math.hypot(sim.x - p.x, sim.z - p.z) - DOUBLES.reach);
          if (d <= p.speed * Math.max(0, t - DOUBLES.react)) best[k] = t;
        });
        if (best[0] < Infinity && best[1] < Infinity) break;
      }
      // nobody gets there in time: the nearer one tries
      if (best[0] === Infinity && best[1] === Infinity) {
        const d = team.map((p) => Math.hypot(sim.x - p.x, sim.z - p.z));
        idx = TEAMS[side][d[0] <= d[1] ? 0 : 1];
      } else if (side === 0) idx = best[1] < best[0] - DOUBLES.yieldTime ? 2 : 0; // your partner leaves you any ball you can get to
      else idx = TEAMS[side][best[0] <= best[1] ? 0 : 1];
    }
    takers[side] = { hitId: b.hitId, idx };
    return idx;
  }

  // The doubles position for a player not on the ball: up at the net if the partner is
  // back, back if the partner is up; on its own half, leaning toward the ball.
  function position(g, p, mate, out) {
    const b = g.ball;
    const up = Math.abs(mate.z) > DOUBLES.deepFrom || (Math.abs(p.z) < DOUBLES.deepFrom && Math.abs(mate.z) >= Math.abs(p.z));
    const lane = p.x === mate.x ? (p.idx < mate.idx ? -1 : 1) : p.x < mate.x ? -1 : 1;
    out.x = Math.max(-DOUBLES.maxX, Math.min(DOUBLES.maxX, lane * DOUBLES.laneX + DOUBLES.lean * (b.visible ? b.x : 0)));
    out.z = p.sign * (up ? DOUBLES.netZ : DOUBLES.backZ);
    out.speed = DOUBLES.moveSpeed;
    out.swing = null;
    return out;
  }

  const result = { x: 0, z: 0, speed: 1, swing: null };
  // one CPU player's step: where to go, how fast, and any swing (plan in world terms)
  function think(g, idx, bounceGood, receiverIdx) {
    const b = brains[idx], p = b.p, flip = p.side === 0;
    const mate = g.players[TEAMS[p.side][TEAMS[p.side][0] === idx ? 1 : 0]];
    const good = flip ? (x, z, m) => bounceGood(-x, -z, m, p.side) : (x, z, m) => bounceGood(x, z, m, p.side);
    const d = b.ai.think(viewFor(b, g), good);
    result.speed = d.speed;
    result.x = flip ? -d.x : d.x;
    result.z = flip ? -d.z : d.z;
    result.swing = d.swing ? { ...d.swing, tx: flip ? -d.swing.tx : d.swing.tx, tz: flip ? -d.swing.tz : d.swing.tz } : null;
    if (g.state !== 'rally' || !g.ball.inPlay) {
      // between points everyone stays put (the next point's spots come from the game)
      result.x = p.x; result.z = p.z; result.speed = 0.5; result.swing = null;
      return result;
    }
    const incoming = g.ball.lastHitter !== p.side;
    const mine = incoming && pickTaker(g, p.side, receiverIdx) === idx;
    if (!mine) {
      // off the ball: hold the doubles position, but still play a ball that comes right at it
      const swing = incoming ? result.swing : null;
      position(g, p, mate, result);
      result.swing = swing;
    }
    return result;
  }

  return {
    think,
    taker: (g, side, receiverIdx) => pickTaker(g, side, receiverIdx),
    // serving: the aim and the serve type, from this player's side
    serveAim(idx, second, boxX, receiverX) {
      const flip = brains[idx].p.side === 0;
      const a = brains[idx].ai.serveAim(second, flip ? -boxX : boxX, flip ? -receiverX : receiverX);
      return flip ? -a : a;
    },
    serveType(idx, second) { return brains[idx].ai.serveType(second); },
    reset() { takers[0] = takers[1] = null; },
  };
}

// Where the four stand for a serve. The server and receiver as in singles (a little wider);
// the server's partner at the net and the receiver's partner on the service line, each on
// the other half.
export function doublesServeSpots(serverP, receiverP, players, sx, S) {
  const spots = [];
  const mateOf = (p) => players[TEAMS[p.side][TEAMS[p.side][0] === p.idx ? 1 : 0]];
  spots[serverP.idx] = { x: sx * DOUBLES.serveX, z: serverP.sign * (COURT.halfLength + S.standBehind) };
  spots[receiverP.idx] = { x: -sx * DOUBLES.receiveX, z: receiverP.sign * (COURT.halfLength + S.receiverBehind) };
  const sm = mateOf(serverP), rm = mateOf(receiverP);
  spots[sm.idx] = { x: -sx * DOUBLES.laneX, z: sm.sign * DOUBLES.netZ };
  spots[rm.idx] = { x: sx * DOUBLES.laneX, z: rm.sign * COURT.serviceLine };
  return spots;
}

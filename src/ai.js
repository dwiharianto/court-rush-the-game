// CPU opponent (side 1, far half). It predicts the incoming ball by simulating
// the real ball physics, runs to the interception point, leaves balls that are
// going out, and picks a target mostly away from the player with some error.
// Its weaknesses are all difficulty settings: reaction time, movement and
// recovery speed, reach, and errors that grow when it is stretched.
import { AI, BALL, CONTACT, COURT, DIVE, FLAT, SMASH, STAMINA, SWING, VOLLEY } from './config.js';
import { tiredness } from './rules.js';
import { createBall, copyBall, stepBall, predictAtPlane } from './ball.js';

const sim = createBall();
const simEvents = [];
const plane = {};
let lastBounceZ = 0;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function createAI(level, rng = Math.random) {
  let seenHit = -1;
  let reactAt = 0;
  let plan = null; // { leave, smash, volley, approach, x, y, z, standX, standZ, run, pace }
  let atNet = false; // followed an attacking shot in; recovers to the net, volleys
  const out = { x: 0, z: -AI.recoverZ, speed: 1, swing: null };
  const gauss = () => (rng() + rng() + rng() - 1.5) * 2; // roughly unit variance

  // Simulate the ball forward to find where the CPU should meet it.
  function predict(ball, validBounce, cpu) {
    copyBall(sim, ball);
    sim.isServe = ball.isServe;
    const dt = BALL.fixedDt;
    let bounced = ball.bounces > 0;
    let found = null;
    let apex = sim.y;
    let overhead = null; // a lob the CPU can take out of the air
    let bounceZ = -COURT.halfLength;
    lastBounceZ = bounceZ;
    let volley = null; // at the net: a ball it can take out of the air at hitting height
    const canVolley = atNet && !ball.isServe;
    for (let t = 0; t < 6; t += dt) {
      const prevVy = sim.vy, prevY = sim.y;
      simEvents.length = 0;
      stepBall(sim, dt, simEvents);
      apex = Math.max(apex, sim.y);
      if (!bounced && !overhead && !ball.isServe && apex >= SMASH.cpuLobApex && sim.vy < 0 && prevY > SMASH.cpuHeight
        && sim.y <= SMASH.cpuHeight && sim.z < -AI.minZ && sim.z > -AI.maxZ) {
        const run = Math.hypot(sim.x + AI.sideOffset - cpu.x, sim.z - CONTACT.front - cpu.z);
        if (run / level.speed + SMASH.cpuTimeMargin + level.reaction <= t) {
          overhead = { leave: false, smash: true, x: sim.x, y: sim.y, z: sim.z };
        }
      }
      // at the net: the first point of the flight it can reach in time, at volley height
      if (canVolley && !bounced && !volley && !overhead && sim.z < -AI.volleyNetGap && sim.z > -VOLLEY.zoneZ
        && sim.y >= AI.volleyMinY && sim.y <= AI.volleyMaxY) {
        const reach = Math.max(0, Math.abs(sim.x - cpu.x) - AI.sideOffset);
        const run = Math.hypot(reach, sim.z - CONTACT.front - cpu.z);
        if (run / level.speed + AI.volleyTimeMargin <= t) volley = { leave: false, volley: true, x: sim.x, y: sim.y, z: sim.z };
      }
      for (const e of simEvents) {
        if (e.type === 'net') return { leave: true };
        if (e.type === 'bounce') {
          if (!bounced) {
            bounced = true;
            if (!validBounce(e.x, e.z, AI.leaveMargin)) return { leave: true };
            bounceZ = e.z;
            lastBounceZ = bounceZ;
            if (overhead) return overhead;
            if (volley) return volley;
          } else {
            return found || { leave: false, x: sim.x, y: 0.4, z: Math.max(sim.z, -AI.maxZ) };
          }
        }
      }
      if (!bounced) continue;
      if (sim.z < -AI.maxZ + CONTACT.front) return { leave: false, x: sim.x, y: sim.y, z: sim.z };
      // the apex after the bounce is the fallback; prefer the descent to hitting height
      if (prevVy > 0 && sim.vy <= 0) {
        found = { leave: false, x: sim.x, y: sim.y, z: sim.z };
        if (sim.y <= AI.hitHeight) return found;
      }
      if (sim.vy < 0 && sim.y <= AI.hitHeight) return { leave: false, x: sim.x, y: sim.y, z: sim.z };
    }
    return found || volley || { leave: true };
  }

  // 0 when the CPU is set and comfortable, 1 when fully stretched: it ran far,
  // is still moving at contact, or the incoming ball is fast.
  function stretchNow(cpu) {
    const moving = Math.hypot(cpu.vx, cpu.vz) / level.speed;
    const ran = Math.min(1, plan.run / AI.stretchRun);
    return clamp(0.25 * moving + 0.4 * ran + 0.5 * plan.pace, 0, 1); // momentum means it is often still moving: that alone counts less
  }

  // How well the player has been hitting off each wing this match (1 clean, lower when
  // jammed, stretched, rushed): the CPU works out the weaker side and goes after it.
  // Most players start a little shakier on the backhand.
  const wing = { 1: 1, '-1': 1 - AI.tactics.backhandPrior };
  function noteHumanShot(human) {
    const s = human.swing;
    if (!s || s.dive || s.quality === undefined) return;
    const k = s.hand > 0 ? 1 : -1;
    wing[k] += (s.quality - wing[k]) * AI.tactics.learnRate;
  }
  // world x direction of the player's weaker wing (the player's forehand is +x), or 0
  function weakSide() {
    const d = wing[1] - wing[-1];
    return Math.abs(d) < AI.tactics.weakGap ? 0 : d > 0 ? -1 : 1;
  }
  // a point that could end a game: the CPU tightens up or plays it safe, by level
  function bigPoint(m) {
    if (!m) return false;
    const [a, b] = m.points;
    return (a >= 3 || b >= 3) && a !== b;
  }

  // Shot choice, like a player reading the rally: defend high and deep through the middle
  // when stretched, attack a short ball into the corner, hit into the open court when the
  // player is pulled wide, now and then behind a player sprinting across, drop-shot a
  // player camped far back, and otherwise work the weaker wing with deep crosscourt balls.
  // How often it plays the smart option instead of a random one is the level's `tactics`.
  function chooseShot(g, stretch) {
    const T = AI.tactics;
    const human = g.players[0], cpu = g.players[1];
    const smart = rng() < level.tactics;
    const away = human.x > 0 ? -1 : 1; // the far side from the player
    let kind = 'drive', speed = level.shotSpeed, risk = 1;
    let tz = AI.depthMin + rng() * (AI.depthMax - AI.depthMin);
    let tx = (rng() < level.awayChance ? away : rng() * 2 - 1) * AI.aimX;
    let intent = 'neutral';
    const weak = weakSide();
    const runningAcross = Math.abs(human.vx) > T.wrongFootSpeed;
    if (human.z < AI.lobNetZ && rng() < AI.lobChance) { kind = 'lob'; intent = 'lob'; }
    else if (!smart) { /* a plain rally ball */ }
    else if (stretch > T.defendFrom) {
      intent = 'defend';
      tx = gauss() * T.defendSpread;
      tz = AI.depthMax - T.defendInside;
      speed *= T.defendSpeed;
      risk = T.defendRisk;
      if (rng() < T.defendSlice) kind = 'slice';
    } else if (plan && plan.short) {
      intent = 'attack';
      tx = away * AI.aimX;
      speed *= T.attackSpeed;
      risk = T.attackRisk;
    } else if (human.z > T.dropFromZ && rng() < level.dropChance) {
      intent = 'drop';
      kind = 'slice';
      tx = away * T.dropX;
      tz = T.dropDepth;
      speed = T.dropSpeed;
      risk = T.dropRisk;
    } else if (Math.abs(human.x) > T.wideX) {
      intent = 'openCourt';
      tx = -Math.sign(human.x) * AI.aimX;
      risk = T.attackRisk;
    } else if (runningAcross && rng() < T.wrongFoot) {
      intent = 'wrongFoot'; // back where the player is running from
      tx = -Math.sign(human.vx) * AI.aimX * 0.85;
      risk = T.attackRisk;
    } else if (g.rallyHits === 2 && g.match && g.match.server === 1) {
      intent = 'servePlusOne'; // first ball after its own serve: into the open court, with pace
      tx = away * AI.aimX;
      speed *= T.plusOneSpeed;
    } else if (weak && rng() < T.weakChance) {
      intent = 'weakSide';
      tx = weak * AI.aimX * (0.65 + 0.35 * rng());
    } else {
      // deep crosscourt: over the low middle of the net, the longest and safest line
      intent = 'crosscourt';
      const cross = cpu.x > 0.4 ? -1 : cpu.x < -0.4 ? 1 : away;
      tx = cross * AI.aimX * (0.55 + 0.45 * rng());
      risk = T.crossRisk;
    }
    // big points: a better player stays calm and builds in margin; a weaker one tightens up
    const big = bigPoint(g.match);
    let errorRate = level.errorRate;
    if (big) {
      errorRate *= level.nerves;
      if (smart && kind === 'drive') { tx *= T.bigPointMargin; tz -= T.bigPointInside; }
    }
    const spread = level.errorSize * (1 + level.pressure * stretch) * risk;
    tx += gauss() * spread;
    tz += gauss() * spread * 0.9;
    const fatigue = STAMINA.cpuError * tiredness(cpu); // a tired CPU misses more
    if (rng() < (errorRate + level.pressureMiss * stretch + fatigue) * risk) {
      // a clear miss: long, or wide past a sideline
      if (rng() < 0.5) tz = COURT.halfLength + AI.longMiss * (0.5 + rng());
      else tx = (tx >= 0 ? 1 : -1) * (COURT.singlesHalf + AI.wideMiss * (0.5 + rng()));
    }
    if (kind === 'drive' && rng() < AI.sliceChance * (smart ? 0.5 : 1)) kind = 'slice';
    // an attacking ball, now and then hit flat through the court
    if (kind === 'drive' && (intent === 'attack' || intent === 'openCourt') && rng() < FLAT.cpuChance) { kind = 'flat'; speed *= FLAT.speed; }
    return { kind, tx, tz, speed, stretch, intent };
  }

  // Where the CPU serves (aim -1..1 across the box, + is world +x). First serves go for
  // the lines, wide or down the T, sometimes into the body; second serves are kicked
  // safely in towards the weaker wing. `boxX` is the box's side, `receiverX` where the player stands.
  function serveAim(second, boxX, receiverX) {
    const T = AI.tactics;
    if (rng() >= level.tactics) return (rng() * 2 - 1) * 0.8;
    const out = Math.sign(boxX); // towards the sideline
    if (second) {
      const weak = weakSide() || -1; // unknown: the backhand
      return weak * T.secondAim;
    }
    const r = rng();
    if (r < T.serveWide) return out * T.firstAim;
    if (r < T.serveWide + T.serveT) return -out * T.firstAim;
    const center = boxX * COURT.singlesHalf / 2;
    return clamp((receiverX - center) / 1.35, -0.5, 0.5); // the body
  }

  // Which serve (SERVE_TYPES): a mix of big flat serves, slices out wide and the
  // all-round serve; second serves mostly kick. A cannier CPU mixes them more.
  function serveType(second) {
    const S = AI.serveTypes;
    const r = rng();
    if (second) return r < S.secondKick * (0.5 + level.tactics) ? 'kick' : 'drive';
    if (r < S.flat) return 'flat';
    if (r < S.flat + S.slice * (0.5 + level.tactics)) return 'slice';
    return 'drive';
  }

  // Called every game step. Returns where to run, how fast (fraction of top
  // speed), and whether to start a swing.
  // validBounce(x, z, margin) says whether the ball's first bounce would be good.
  function think(g, validBounce) {
    const cpu = g.players[1], ball = g.ball;
    out.swing = null;
    out.x = 0;
    out.z = -AI.recoverZ;
    out.speed = level.recover;
    if (g.state !== 'rally' || !ball.inPlay) { atNet = false; plan = null; return out; }
    if (atNet) { out.z = -AI.netZ; out.x = clamp(ball.x * 0.35, -2, 2); }
    if (ball.lastHitter !== 0) {
      // the CPU just hit: follow an approach shot in to the net
      if (plan && plan.approach) { atNet = true; plan.approach = false; out.z = -AI.netZ; out.speed = 1; }
      return out;
    }

    if (ball.hitId !== seenHit) {
      seenHit = ball.hitId;
      noteHumanShot(g.players[0]);
      reactAt = g.time + level.reaction;
      plan = null;
    }
    if (g.time < reactAt) return out; // has not read the shot yet, keeps recovering
    if (!plan) {
      plan = predict(ball, validBounce, cpu);
      plan.bounceZ = lastBounceZ;
      if (!plan.leave) {
        // set up beside the ball: forehand is on the CPU's -x side
        const fx = plan.x + AI.sideOffset, bx = plan.x - AI.sideOffset;
        plan.standX = plan.smash || Math.abs(fx - cpu.x) - AI.forehandBias <= Math.abs(bx - cpu.x) ? fx : bx;
        plan.standZ = plan.z - CONTACT.front;
        plan.run = Math.hypot(plan.standX - cpu.x, plan.standZ - cpu.z);
        const pace = Math.hypot(ball.vx, ball.vz);
        plan.pace = clamp((pace - AI.stretchPaceMin) / (AI.stretchPaceMax - AI.stretchPaceMin), 0, 1);
        // a short ball it can attack: sometimes it follows the shot to the net
        // a short ball invites an approach; it sometimes comes in behind a deep one too
        const short = -plan.bounceZ <= AI.approachZ;
        plan.short = short;
        plan.approach = !atNet && !plan.smash && rng() < level.netRush * (short ? 1 : AI.deepRushFactor);
      }
    }
    if (plan.leave) { out.x = cpu.x; out.z = cpu.z; return out; }
    out.speed = 1;
    out.x = clamp(plan.standX, -AI.maxX, AI.maxX);
    out.z = clamp(plan.standZ, -AI.maxZ, -AI.minZ);

    if (cpu.action === 'ready') {
      const pr = predictAtPlane(ball, cpu.z + CONTACT.front, -1, SWING.ideal + 0.02, plane);
      const high = pr && pr.y >= SMASH.minHeight;
      const away = pr ? Math.abs(pr.x - cpu.x) : 0;
      if (pr && pr.t <= SWING.ideal && away <= level.reach && pr.y <= (high ? SMASH.reachY : CONTACT.reachY)) {
        out.swing = chooseShot(g, stretchNow(cpu));
        if (high) out.swing.kind = 'smash';
      } else if (pr && pr.t <= SWING.ideal && !high && away <= DIVE.maxStart && pr.y <= DIVE.maxHeight) {
        // just out of reach: dive for it, as often as this level dares (decided once per ball)
        if (plan.dive === undefined) plan.dive = rng() < level.diveChance;
        if (plan.dive) { out.swing = chooseShot(g, 1); out.swing.dive = true; out.swing.kind = 'drive'; }
      }
    }
    return out;
  }

  return { think, serveAim, serveType, level, get weakSide() { return weakSide(); } };
}

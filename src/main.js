// Game core (state machine and fixed-step update) plus the browser boot.
// createGame() has no rendering or DOM in it, so tests can run it headless.
import { ANGLE_VOLLEY, APPROACH, CHANGEOVER, DOUBLES, MOMENTUM, NEW_BALLS, TOWEL, WALLS, AI, AUDIO, BALL, CALLS, CONTACT, COURT, DEFAULT_SURFACE, DIVE, FLAT, FOOTWORK, POWER, WIND, STAMINA, NAMES, SPIN, SURFACES, PLAYER, RALLY, SERVE, SERVE_ANIM, SERVE_TYPES, SHOT, SMASH, SWING, VOLLEY } from './config.js';
import { createBall, stepBall, planShot, predictAtPlane, lowerOverNet, copyBall } from './ball.js';
import { createMatch, awardPoint, fault, scoreText, serveFromRight, inSingles, inServiceBox, lineMargin, serviceMargin, tiredness } from './rules.js';
import { createAI } from './ai.js';
import { createDoublesBrains, doublesServeSpots, TEAMS } from './doubles.js';
import { createStats, resetStats, loadStats, statRows } from './stats.js';
import { createTournament, nextOpponent, recordResult, levelFor, roundName, bracket, EVENTS } from './tournament.js';
import { createCareerUI } from './careerui.js';
import { createCutscenes } from './cutscene.js';
import { themeForEvent, DEFAULT_THEME } from './themes.js';
import { Vector3 } from 'three';

const NO_INPUT = { x: 0, y: 0, drive: false, flat: false, slice: false, lob: false, challenge: false, sprint: false };
const TOSS_VY = Math.sqrt(2 * BALL.gravity * (SERVE.tossApex - SERVE.tossY0));
const TOSS_APEX_T = TOSS_VY / BALL.gravity; // ideal moment for the second press

function makePlayer(side, speed, fitness = 1, idx = side) {
  const sign = side === 0 ? 1 : -1; // which half of the court (+z or -z)
  return {
    side, sign, speed, idx, // side: the team (0 near, 1 far); idx: place in game.players
    right: sign, // world x direction of the player's right hand
    x: 0, z: sign * PLAYER.startZ, vx: 0, vz: 0,
    facing: side === 0 ? Math.PI : 0,
    action: 'ready', actionT: 0,
    swing: null, // { kind, hand, plan, done }
    slide: false, slideT: 0, slideX: 0, slideZ: 0, // a slide in progress and where it started
    chaseT: 0, // seconds spent running near top speed
    sweat: 0, // 0 dry shirt .. soaked, for the view
    stamina: 1, fitness, // stamina 1 fresh to 0 spent; fitness scales how fast it is used
    resting: false, // between points (for the animation)
    mood: 0, // momentum: -1 a bad run .. 1 on a roll
    approachT: 0, // seconds of quicker running in behind an approach shot
    towel: null, // a walk to the back corner for the towel, between points
  };
}

export function createGame(options = {}) {
  const rng = options.rng || Math.random;
  // a named level, or (in a career) settings worked out from the opponent's rating
  const levelName = options.level ? 'custom' : options.difficulty || AI.defaultLevel;
  const level = { ...(options.level || AI.levels[levelName]) };
  const ai = createAI(level, rng);
  const stats = createStats();
  const players = [makePlayer(0, PLAYER.speed), makePlayer(1, level.speed, level.fitness ?? 1)];
  // doubles: your CPU partner (2) and the far player's partner (3), at the same level as the opponents
  const doubles = !!options.doubles;
  if (doubles) players.push(makePlayer(0, level.speed, level.fitness ?? 1, 2), makePlayer(1, level.speed, level.fitness ?? 1, 3));
  const brains = doubles ? createDoublesBrains(level, rng, players) : null;
  const courtHalf = doubles ? COURT.doublesHalf : COURT.singlesHalf;
  // who serves for each side this turn (doubles: partners take turns), and who receives
  const serveTurn = [-1, -1];
  let lastServeSide = -1;
  const serverP = () => (doubles ? players[TEAMS[match.server][Math.max(0, serveTurn[match.server])]] : players[match.server]);
  const receiverP = () => (doubles ? players[TEAMS[1 - match.server][serveFromRight(match) ? 0 : 1]] : players[1 - match.server]);
  const mateOf = (p) => (doubles ? players[TEAMS[p.side][TEAMS[p.side][0] === p.idx ? 1 : 0]] : null);
  let lastHitIdx = -1; // the player who struck the ball last (ball.lastHitter is the side)
  const surfaceName = SURFACES[options.surface] ? options.surface : DEFAULT_SURFACE;
  const court = SURFACES[surfaceName];
  const ball = createBall();
  ball.court = court;
  ball.walls = WALLS[options.venue] || WALLS.stadium;
  // wind: outdoor venues only; one direction for the match, the strength drifting point to point
  const windSet = WIND[options.venue];
  const windBase = windSet ? windSet.min + rng() * (windSet.max - windSet.min) : 0;
  const windDir = rng() * Math.PI * 2;
  const wind = { x: 0, z: 0, speed: 0 };
  let endsNow = 0; // the match's ends (rules.js), for the wind
  function setWind() {
    if (!windSet) return;
    const sp = windBase * (1 + WIND.drift * (rng() * 2 - 1));
    // after a change of ends the same wind blows the other way relative to the players
    const flip = endsNow ? -1 : 1;
    wind.speed = sp; wind.x = flip * Math.sin(windDir) * sp; wind.z = flip * Math.cos(windDir) * sp;
    ball.windX = wind.x; ball.windZ = wind.z;
  }
  setWind();
  const events = []; // drained by the view or the test
  const ballEvents = [];
  const plane = {};
  const gauss = () => (rng() + rng() + rng() - 1.5) * 2;
  let input = NO_INPUT;
  let match = createMatch({ gamesToWin: options.gamesToWin ?? NAMES.gamesToWin, setsToWin: options.setsToWin ?? 1, firstServer: options.firstServer ?? 0 });
  let serveError = 0; // timing error of the serve in progress
  let cpuServeError = 0;
  let tossVy = TOSS_VY, tossOff = 0; // this toss: launch speed, and how far it strayed from the ideal spot
  let afterPause = 'serve'; // what follows the pointOver pause
  let huddle = null; // doubles: partners meeting between points
  let sitDue = null; // after the pause: 'changeover' or 'set' (to the benches), or null
  let brk = null; // the changeover in progress: { kind, phase: 'out' | 'sit' | 'back', t, sit }
  let ballGames = 0; // games played with the balls in play (new balls: NEW_BALLS)
  let gamesPlayed = 0;

  const g = {
    state: 'menu', // menu | serveReady | toss | rally | pointOver | matchOver
    timer: 0,
    time: 0,
    players, ball, events,
    get match() { return match; },
    rallyHits: 0,
    wind,
    difficulty: levelName,
    level,
    tossApexTime: TOSS_APEX_T,
    stats,
    get breakInfo() { return brk; },
    doubles,
    get server() { return serverP(); },
    get receiver() { return receiverP(); },
    get ballAge() { return ballGames; },
    start, step, skipBreak,
    _startBreak: (k) => startBreak(k), // for checks
  };

  // ------------------------------------------------------------ movement
  function drive(p, wx, wz, top, dt) {
    const speed = Math.hypot(p.vx, p.vz);
    p.quickT = Math.max(0, (p.quickT || 0) - dt);
    p.approachT = Math.max(0, p.approachT - dt);
    const quick = p.quickT > 0 ? FOOTWORK.quickBoost : 1; // set as the opponent swung: a sharp first step
    p.chaseT = speed >= p.speed * PLAYER.chaseSpeed ? p.chaseT + dt : 0;
    if (!p.slide && p.chaseT >= court.slideSprint) {
      // braking hard out of a long sprint slides; a hard reversal plants and pushes off instead
      const along = (wx * top * p.vx + wz * top * p.vz) / speed;
      if (along < speed * PLAYER.slideTrigger && along > -speed * PLAYER.slideReverseLimit) startSlide(p);
    }
    if (p.slide) {
      p.slideT += dt;
      // pushing back the other way digs in harder than just braking
      const reverse = wx * p.vx + wz * p.vz < 0;
      const ns = Math.max(0, speed - (reverse ? PLAYER.slideDecelReverse : court.slideDecel) * dt);
      const f = speed > 0 ? ns / speed : 0;
      p.vx *= f; p.vz *= f;
      if (ns <= PLAYER.slideEndSpeed) endSlide(p);
    } else {
      // Momentum: speeding up is limited (and gets harder near top speed), braking is
      // quicker, and turning at speed takes grip, so changes of direction carry over.
      let dx = wx * top - p.vx, dz = wz * top - p.vz;
      if (speed > 0.3) {
        const ux = p.vx / speed, uz = p.vz / speed;
        let along = dx * ux + dz * uz;
        let ax = dx - along * ux, az = dz - along * uz;
        const push = quick * PLAYER.accelRun * (1 - PLAYER.accelFade * Math.min(1, speed / p.speed)) * (1 - STAMINA.accelLoss * tiredness(p));
        along = Math.max(-PLAYER.brake * dt, Math.min(push * dt, along));
        const across = Math.hypot(ax, az), turnMax = PLAYER.turnGrip * dt;
        if (across > turnMax) { ax *= turnMax / across; az *= turnMax / across; }
        dx = along * ux + ax; dz = along * uz + az;
      } else {
        const d = Math.hypot(dx, dz), max = quick * PLAYER.accelStart * dt;
        if (d > max) { dx *= max / d; dz *= max / d; }
      }
      p.vx += dx;
      p.vz += dz;
      // planting to push off back the other way at speed: the shoe grips (and squeaks, on a hard court)
      p.plantCool = Math.max(0, (p.plantCool || 0) - dt);
      const reversing = wx * p.vx + wz * p.vz < -0.5 * speed * Math.hypot(wx, wz);
      if (speed > PLAYER.plantSpeed && reversing && p.plantCool === 0) {
        p.plantCool = PLAYER.plantGap;
        events.push({ type: 'plant', side: p.side, x: p.x, z: p.z, speed });
      }
    }
    moveWithin(p, dt);
  }

  function moveWithin(p, dt) {
    p.x += p.vx * dt;
    p.z += p.vz * dt;
    const d = p.z * p.sign;
    if (Math.abs(p.x) > PLAYER.maxX) { p.x = Math.sign(p.x) * PLAYER.maxX; p.vx = 0; }
    if (d < PLAYER.minZ) { p.z = p.sign * PLAYER.minZ; p.vz = 0; }
    if (d > PLAYER.maxZ) { p.z = p.sign * PLAYER.maxZ; p.vz = 0; }
  }

  // A dive carries the player sideways through the air, then slides them along the
  // ground to a stop; there is no steering until they are back on their feet.
  const diving = (p) => !!(p.swing && p.swing.dive);
  function diveMove(p, dt) {
    const air = p.actionT < DIVE.flight;
    const sp = Math.hypot(p.vx, p.vz);
    if (!air && !p.swing.landed) {
      p.swing.landed = true;
      p.swing.x0 = p.x; p.swing.z0 = p.z;
      events.push({ type: 'diveLand', side: p.side, x: p.x, z: p.z, speed: sp });
    }
    const ns = Math.max(0, sp - (air ? DIVE.airDrag : DIVE.slideDecel[surfaceName] ?? 8) * dt);
    const f = sp > 0 ? ns / sp : 0;
    p.vx *= f; p.vz *= f;
    if (p.swing.landed && ns === 0 && !p.swing.stopped) {
      p.swing.stopped = true;
      events.push({ type: 'slideEnd', side: p.side, x0: p.swing.x0, z0: p.swing.z0, x1: p.x, z1: p.z });
    }
    moveWithin(p, dt);
    p.chaseT = 0;
  }

  // ------------------------------------------------------------ stamina
  function tire(p, amount) { p.stamina = Math.max(0, p.stamina - amount * p.fitness); }
  function rest(p, amount) { p.stamina = Math.min(1, p.stamina + amount); }
  function updateStamina(p, dt) {
    if (g.state === 'changeover') {
      p.resting = p.action === 'sit';
      if (p.resting) rest(p, CHANGEOVER.rest * dt);
      return;
    }
    const pause = g.state === 'pointOver' || g.state === 'serveReady' || g.state === 'toss' || g.state === 'review';
    p.resting = g.state === 'pointOver' && p.action === 'ready';
    if (pause) { rest(p, STAMINA.restPause * dt); return; }
    if (g.state !== 'rally') return;
    const v = Math.hypot(p.vx, p.vz) / p.speed;
    // sweat soaks into the shirt through the match (cosmetic: it never affects play)
    p.sweat = Math.min(STAMINA.sweatMax, p.sweat + (STAMINA.sweatBase + STAMINA.sweatRun * v * v) * p.fitness * dt);
    if (v < 0.2) rest(p, STAMINA.restRally * dt);
    else tire(p, STAMINA.run * v * v * (p.sprinting ? 1 + STAMINA.sprint : 1) * dt);
  }

  function startSlide(p) {
    tire(p, STAMINA.slide);
    p.slide = true;
    p.slideT = 0;
    p.slideX = p.x; p.slideZ = p.z;
    events.push({ type: 'slide', side: p.side, x: p.x, z: p.z, speed: Math.hypot(p.vx, p.vz) });
  }

  function endSlide(p, silent = false) {
    if (!p.slide) return;
    p.slide = false;
    if (!silent) events.push({ type: 'slideEnd', side: p.side, x0: p.slideX, z0: p.slideZ, x1: p.x, z1: p.z });
  }

  function topSpeed(p) {
    return p.speed * (p.action === 'ready' ? (p.charge ? POWER.chargeMove : 1) : PLAYER.swingMoveFactor) * (1 - STAMINA.speedLoss * tiredness(p))
      * (p.approachT > 0 ? APPROACH.boost : 1);
  }

  function setAction(p, action) {
    p.action = action;
    p.actionT = 0;
    p.swing = null;
  }

  // ------------------------------------------------------------ serve
  // World x sign of the side the server stands on.
  function serverSideX() {
    const p = players[match.server];
    return p.right * (serveFromRight(match) ? 1 : -1); // partners share a side, so the same for either
  }

  function holdBall(p) {
    ball.x = p.x + p.right * SERVE.handSide;
    ball.y = SERVE.handY;
    ball.z = p.z - p.sign * SERVE.handFront;
    ball.vx = ball.vy = ball.vz = 0;
  }

  function setupServe() {
    if (match.serveNumber === 1) setWind();
    // doubles: a side's partners serve in turn, each time that side's serve comes round
    if (match.server !== lastServeSide) {
      const t = match.server;
      serveTurn[t] = serveTurn[t] < 0 ? 0 : 1 - serveTurn[t];
      lastServeSide = t;
    }
    const server = serverP(), receiver = receiverP();
    const spots = serveSpots();
    for (const p of players) {
      p.x = spots[p.idx].x; p.z = spots[p.idx].z;
      p.vx = p.vz = 0; p.chaseT = 0; p.towel = null; p.approachT = 0; endSlide(p, true);
      setAction(p, p === server ? 'serveReady' : 'ready');
    }
    if (brains) brains.reset();
    huddle = null;
    ball.visible = true;
    ball.inPlay = false;
    ball.isServe = false;
    ball.bounces = 0;
    ball.lastHitter = -1;
    ball.letPending = false;
    holdBall(server);
    call = null;
    g.rallyHits = 0;
    g.state = 'serveReady';
    g.timer = 0;
    events.push({ type: 'serveReady', server: match.server, serveNumber: match.serveNumber });
  }

  function startToss() {
    const p = serverP();
    setAction(p, 'toss');
    // no two tosses alike: a little higher or lower, further in front or to the side;
    // now and then one goes astray (best let it drop and toss again)
    const bad = rng() < SERVE.badToss;
    const offSide = bad ? (rng() < 0.5 ? -1 : 1) * SERVE.badTossOff : gauss() * SERVE.tossDrift;
    const offFront = gauss() * SERVE.tossDrift;
    tossOff = Math.hypot(offSide, offFront);
    const apex = SERVE.tossApex + gauss() * SERVE.tossVary;
    tossVy = Math.sqrt(2 * BALL.gravity * (apex - SERVE.tossY0));
    g.tossApexTime = tossVy / BALL.gravity;
    ball.x = p.x + p.right * (SERVE.tossSide + offSide);
    ball.y = SERVE.tossY0;
    ball.z = p.z - p.sign * (SERVE.tossFront + offFront);
    ball.vx = ball.vz = 0;
    ball.vy = tossVy;
    g.state = 'toss';
    g.timer = 0;
    cpuServeError = gauss() * level.serveError;
    events.push({ type: 'toss', server: match.server });
  }

  // After contact the server lands on the front foot inside the court and carries on a step.
  function serveFollow(p, dt) {
    p.vx = 0;
    p.vz = 0;
    if (!p.swing || !p.swing.done) return;
    const u = (p.actionT - SERVE_ANIM.contact) / SERVE_ANIM.landTime;
    if (u >= 1) return;
    p.vz = -p.sign * SERVE_ANIM.landSpeed * (1 - u);
    p.z += p.vz * dt;
  }

  function startServeSwing(kind, power = null) {
    const p = serverP();
    serveError = g.timer - g.tossApexTime; // negative: early, positive: late (against this toss's top)
    setAction(p, 'serve');
    p.swing = { kind, hand: 1, plan: null, done: false, power };
    splitOthers(p);
  }

  // Split step: as the opponent starts a swing, a player who is set (in the ready
  // stance, not mid-stroke, sliding or still sprinting into position) hops so they
  // land as the ball is struck, ready to push off either way. Now and then they skip it.
  let looks = (options.seed ?? 77) >>> 0 || 77; // its own random stream: cosmetic, keeps play unchanged
  const lookRng = () => { looks = (Math.imul(looks, 1664525) + 1013904223) >>> 0; return looks / 4294967296; };
  function splitOthers(hitter) { for (const p of players) if (p.side !== hitter.side) considerSplit(p); }
  function considerSplit(p) {
    if (p.action !== 'ready' || p.slide) return;
    if (Math.hypot(p.vx, p.vz) > PLAYER.splitMaxSpeed) return;
    p.quickT = FOOTWORK.quickWindow; // set and ready: the next push-off is quicker
    if (lookRng() < PLAYER.splitSkip) return;
    events.push({ type: 'split', side: p.side, idx: p.idx });
  }

  function launchServe(p) {
    const s = p.swing;
    s.done = true;
    const human = p.idx === 0;
    const second = match.serveNumber === 2;
    const e = serveError;
    const perfect = Math.abs(e) <= SERVE.perfect;
    const over = Math.max(0, Math.abs(e) - SERVE.perfect) * (second ? SERVE.secondForgive : 1);
    const boxX = -serverSideX(); // the diagonal box
    const aim = human ? input.x : doubles ? brains.serveAim(p.idx, second, boxX, receiverP().x) : ai.serveAim(second, boxX, players[0].x);
    // a toss off its spot is hit off balance: wider, and a touch slower
    const offToss = Math.max(0, tossOff - SERVE.tossDrift);
    const tx = boxX * COURT.singlesHalf / 2 + aim * SERVE.aimX + gauss() * (SERVE.scatter * over + SERVE.tossScatter * offToss);
    // too early sends it long, too late drags it down into the net
    const depth = (second ? SERVE.secondDepth : SERVE.depth) + (e < 0 ? over * SERVE.longRate : -over * SERVE.shortRate);
    let speed = human ? (perfect ? SERVE.perfectSpeed : SERVE.speed) : level.serveSpeed * (perfect ? 1.12 : 1);
    if (second) speed *= SERVE.secondFactor;
    speed *= 1 - SERVE.tossSlow * offToss;
    // the serve type (SERVE_TYPES): the HIT key plays the all-round serve
    const type = s.kind === 'flat' ? 'flat' : s.kind === 'slice' ? 'slice' : s.kind === 'lob' || s.kind === 'kick' ? 'kick' : null;
    const ST = type ? SERVE_TYPES[type] : null;
    if (ST) speed *= ST.speed;
    speed *= 1 - STAMINA.shotLoss * tiredness(p);
    tire(p, STAMINA.serve);
    const pw = s.power;
    let wildX = 0, wildZ = 0;
    if (pw !== null && pw !== undefined) {
      speed *= POWER.serve[0] + POWER.serve[1] * pw;
      const wild = pw * pw * (perfect ? POWER.calm : 1);
      wildX = gauss() * POWER.serveScatter * wild;
      wildZ = gauss() * POWER.serveDepth * wild;
    }
    const from = { x: ball.x, y: Math.max(1, ball.y), z: ball.z };
    const lift = ST ? ST.lift : second ? SPIN.secondServe : SPIN.serve;
    // a slice serve curves away toward the sideline of the box
    const side = ST && ST.side ? ST.side * Math.sign(boxX) * -p.sign : 0;
    if (type === 'flat') {
      // little margin: a touch more of the toss and timing error gets through
      const k = perfect ? 0.5 : 1;
      wildX += gauss() * ST.scatter * k;
      wildZ += gauss() * ST.depth * k;
    }
    const v = planShot(from, tx + wildX, -p.sign * (depth + wildZ), { speed, margin: ST && ST.margin !== undefined ? ST.margin : SERVE.netMargin, lift, side });
    if (e > 0) v.vy -= over * SERVE.lateDrop;
    ball.y = from.y;
    ball.vx = v.vx; ball.vy = v.vy; ball.vz = v.vz;
    ball.spin = type === 'slice' ? 'slice' : 'flat';
    ball.lift = lift;
    ball.side = side;
    ball.bounces = 0;
    ball.lastHitter = p.side;
    lastHitIdx = p.idx;
    ball.hitId++;
    ball.inPlay = true;
    ball.isServe = true;
    ball.letPending = false;
    g.rallyHits = 1;
    g.state = 'rally';
    if (human) events.push({ type: 'timing', kind: perfect ? 'perfect' : e < 0 ? 'early' : 'late', error: e, serve: true });
    if (!second) stats.firstServes[p.side]++;
    stats.fastestServe[p.side] = Math.max(stats.fastestServe[p.side], Math.hypot(v.vx, v.vy, v.vz) * 3.6);
    events.push({ type: 'hit', side: p.side, idx: p.idx, kind: 'serve', serveType: type || 'serve', kmh: Math.hypot(v.vx, v.vy, v.vz) * 3.6 });
  }

  // A serve that clips the net and still lands in the box is a let: replayed, no fault.
  function callLet() {
    if (match.serveNumber === 1) stats.firstServes[match.server]--;
    ball.inPlay = false;
    ball.isServe = false;
    g.state = 'pointOver';
    g.timer = SERVE.faultDelay;
    afterPause = 'serve';
    events.push({ type: 'let', serveNumber: match.serveNumber });
  }

  function serveFault(reason) {
    ball.inPlay = false;
    ball.isServe = false;
    const server = match.server;
    if (match.serveNumber === 1) stats.firstFaults[server]++;
    if (fault(match)) { finishPoint(1 - server, 'doubleFault', reason); return; }
    g.state = 'pointOver';
    g.timer = SERVE.faultDelay;
    afterPause = 'serve';
    events.push({ type: 'fault', server, reason });
  }

  // ------------------------------------------------------------ swings and shots
  function startSwing(p, kind, plan = null, power = null) {
    const zPlane = p.z - p.sign * CONTACT.front;
    const pr = ball.visible ? predictAtPlane(ball, zPlane, p.sign, 0.6, plane) : null;
    const bx = pr ? pr.x : ball.x;
    let hand = (bx - p.x) * p.right >= 0 ? 1 : -1; // 1 forehand, -1 backhand
    // a drive at a ball that will arrive high becomes an overhead smash
    const smash = kind === 'smash' || ((kind === 'drive' || kind === 'flat') && !plan && pr !== null && pr.y >= SMASH.minHeight);
    if (smash) hand = 1;
    // near the net, a ball that will still be in the air at the hitting plane is volleyed
    const volley = !smash && kind !== 'smash' && ball.inPlay && !ball.isServe && ball.lastHitter !== p.side
      && ball.bounces === 0 && Math.abs(p.z) <= VOLLEY.zoneZ && (!pr || pr.bounces === 0);
    // a ball about to pass just beyond reach: dive for it (the CPU decides in its plan)
    const away = pr ? Math.abs(bx - p.x) : 0;
    const dive = !smash && pr !== null && pr.t <= DIVE.lead && pr.y <= DIVE.maxHeight && away <= DIVE.maxStart
      && (plan ? !!plan.dive : away > DIVE.from);
    if (smash) p.action = 'smash';
    else if (dive) p.action = hand > 0 ? 'diveF' : 'diveB';
    else if (volley) p.action = hand > 0 ? 'fhVolley' : 'bhVolley';
    else p.action = hand > 0 ? 'forehand' : 'backhand';
    p.actionT = 0;
    // where the ball should be at contact, for the animation to shape the stroke
    const contactH = pr ? pr.y : 1.0, contactSide = pr ? Math.abs(bx - p.x) : 0.75;
    p.swing = { kind: smash ? 'smash' : kind, hand, plan, volley, done: false, contactH, contactSide, dive, power, run: Math.hypot(p.vx, p.vz) / p.speed };
    splitOthers(p);
    if (dive) {
      endSlide(p, true);
      const dir = Math.sign(bx - p.x) || 1;
      p.vx = dir * Math.max(DIVE.lunge, p.vx * dir);
      p.vz *= 0.4;
      tire(p, STAMINA.dive);
      stats.dives[p.side]++;
      events.push({ type: 'dive', side: p.side, x: p.x, z: p.z, dir });
      return;
    }
    // swinging at the end of a long chase slides into the shot
    if (!p.slide && !smash && p.chaseT >= court.slideChase) startSlide(p);
  }

  // risky: this shot flies low enough to clip the tape, or find the net
  function launch(p, tx, tz, kind, speed, volley = false, risky = false) {
    const tired = tiredness(p);
    speed *= 1 - STAMINA.shotLoss * tired;
    tx += gauss() * STAMINA.scatter * tired * (p.idx === 0 ? 1 : 0.5); // the CPU's own errors grow too (ai.js)
    tire(p, speed >= SHOT.driveSpeed ? STAMINA.power : STAMINA.hit);
    // a shot played under pressure: diving, sliding, at full stretch, or a CPU plan it was stretched for
    const sw = p.swing;
    p.lastShotForced = !!(p.slide || (sw && (sw.dive || sw.contactSide > 1.2 || (sw.plan && sw.plan.stretch > 0.6) || sw.quality < 0.7)));
    const from = { x: ball.x, y: Math.max(SHOT.minContactHeight, ball.y), z: ball.z };
    // spin by shot: drives are topspin, slices and drop shots backspin, smashes flat
    const lift = kind === 'lob' ? SPIN.lob : kind === 'smash' ? SPIN.smash : kind === 'slice' ? SPIN.slice
      : volley ? SPIN.volley : kind === 'flat' ? SPIN.flat : SPIN.drive * (speed >= SHOT.perfectSpeed ? 1.2 : 1);
    let opts;
    if (kind === 'lob') opts = { time: SHOT.lobTime, lift };
    else if (kind === 'smash') opts = { speed, margin: SMASH.netMargin, lift };
    else if (kind === 'flat' && !volley) opts = { speed, margin: FLAT.margin, lift };
    else opts = { speed: kind === 'slice' ? speed * SHOT.sliceFactor : speed, lift };
    const v = planShot(from, tx, tz, opts);
    if (risky && kind !== 'lob' && kind !== 'smash') {
      lowerOverNet(from, v, SHOT.netRiskLow + rng() * (SHOT.netRiskHigh - SHOT.netRiskLow), lift);
    }
    ball.y = from.y;
    ball.vx = v.vx; ball.vy = v.vy; ball.vz = v.vz;
    ball.spin = kind === 'slice' ? 'slice' : 'flat';
    ball.lift = lift;
    ball.side = 0;
    ball.bounces = 0;
    ball.lastHitter = p.side;
    lastHitIdx = p.idx;
    ball.hitId++;
    ball.inPlay = true;
    ball.isServe = false;
    ball.visible = true;
    g.rallyHits++;
    events.push({ type: 'hit', side: p.side, idx: p.idx, kind, volley, kmh: Math.hypot(v.vx, v.vy, v.vz) * 3.6 });
  }

  // Footwork: how well the player met the ball, from 1 (clean, set, at arm's length,
  // around the waist) down towards the floors in FOOTWORK, and the worst problem by name.
  function contactQuality(p, s, smash, volley) {
    const F = FOOTWORK;
    let q = 1, worst = 1, label = null;
    const hurt = (f, name) => { q *= f; if (f < worst) { worst = f; label = name; } };
    const ramp = (v, a, b) => Math.max(0, Math.min(1, (v - a) / (b - a)));
    const side = Math.abs(ball.x - p.x);
    const reach = smash ? SMASH.reachY : CONTACT.reachX;
    if (side < F.idealSide[0]) hurt(1 - (1 - F.floor.jammed) * ramp(F.idealSide[0] - side, 0, F.idealSide[0] - F.jammedAt), 'jammed');
    else if (side > F.idealSide[1] && !smash) hurt(1 - (1 - F.floor.stretched) * ramp(side, F.idealSide[1], reach), 'stretched');
    if (!smash) {
      const low = volley ? F.volleyLow : F.idealHeight[0];
      if (ball.y < low) hurt(1 - (1 - F.floor.low) * ramp(low - ball.y, 0, low - F.lowAt), 'low');
      else if (ball.y > F.idealHeight[1]) hurt(1 - (1 - F.floor.high) * ramp(ball.y, F.idealHeight[1], F.highAt), 'high');
    }
    const run = (1 - F.floor.run) * ramp(s.run || 0, F.runFrom, F.runTo) * (p.slide ? F.slideEase : 1);
    if (run > 0) hurt(1 - run, 'run');
    return { q, label: q < F.label ? label : null };
  }

  // Contact happens when the ball reaches the hitting zone during the swing window.
  function tryContact(p) {
    const s = p.swing;
    if (!s || s.done || !ball.inPlay || ball.lastHitter === p.side) return;
    if (ball.isServe && ball.bounces === 0) return; // a serve must bounce first
    if (p.actionT < SWING.windowStart || p.actionT > SWING.windowEnd) return;
    if (ball.z * p.sign <= 0) return; // still on the other side of the net
    const past = (ball.z - (p.z - p.sign * CONTACT.front)) * p.sign;
    if (past < 0 || past > CONTACT.depth) return;
    if (Math.abs(ball.x - p.x) > (s.dive ? DIVE.reachX : CONTACT.reachX)) return;
    if (ball.y > (s.kind === 'smash' ? SMASH.reachY : s.dive ? DIVE.maxHeight + 0.3 : CONTACT.reachY)) return;
    s.done = true;
    if (s.dive) { diveShot(p, s); return; }
    // a smash needs the ball overhead; if it dropped too low it is just a drive
    const smash = s.kind === 'smash' && ball.y >= SMASH.contactMin;
    const kind = s.kind === 'smash' && !smash ? 'drive' : s.kind;
    const volley = !smash && ball.bounces === 0; // taken out of the air

    const touch = kind === 'lob' || (volley && kind === 'slice');
    const fw = contactQuality(p, s, smash, volley);
    s.quality = fw.q;
    // a badly met ball: slower, wider, shorter and lower over the net (touch shots keep their pace)
    const miss = (1 - fw.q) * (s.plan ? FOOTWORK.cpu : 1);
    const fwSpeed = touch ? 1 : 1 - FOOTWORK.speedLoss * miss;
    const fwScatter = gauss() * FOOTWORK.scatter * miss;
    const fwRisk = !smash && !touch && rng() < FOOTWORK.netRisk * miss;

    if (s.plan) { // CPU shot, already chosen
      let speed = s.plan.speed * fwSpeed;
      if (smash) speed *= SMASH.cpuSpeedFactor;
      else if (volley) speed *= VOLLEY.cpuSpeedFactor;
      // stretched, it is likelier to catch the tape
      // momentum: a confident CPU finds the net a little less often, a rattled one more, and sprays it
      const m = p.mood;
      const risky = fwRisk || (!smash && rng() < (AI.netRisk + AI.netRiskStretch * (s.plan.stretch || 0)) * (1 - MOMENTUM.cpuNetRisk * m));
      const tz = s.plan.tz * (1 - FOOTWORK.depthLoss * miss);
      const shaky = m < 0 ? gauss() * MOMENTUM.cpuScatter * -m : 0;
      launch(p, s.plan.tx + fwScatter + shaky, tz, kind, speed, volley, risky);
      return;
    }
    // Human shot: direction held at contact aims it, timing decides the quality.
    const e = p.actionT - SWING.ideal; // positive: swung too soon
    const perfect = Math.abs(e) <= SWING.perfect;
    const A = smash ? SMASH : volley ? VOLLEY : SHOT;
    let tx = input.x * A.aimX;
    let depth = kind === 'lob' ? SHOT.lobDepth : A.depthDefault;
    if (input.y > 0.3) depth = A.depthDeep;
    else if (input.y < -0.3) depth = A.depthShort;
    let speed = A.perfectSpeed;
    const flat = kind === 'flat' && !smash && !volley;
    // an approach: a groundstroke from inside the court with forward held, played deep, then in to the net
    const approach = !smash && !volley && kind !== 'lob' && Math.abs(p.z) <= APPROACH.zoneZ && input.y > 0.3;
    if (approach) depth = APPROACH.depth;
    // the angled volley: wide and short, out past the sideline's reach
    const angled = volley && kind !== 'slice' && Math.abs(input.x) > 0.5 && input.y < -0.3;
    if (angled) { tx = Math.sign(input.x) * ANGLE_VOLLEY.x; depth = ANGLE_VOLLEY.depth; }
    if (volley && kind === 'slice') { depth = VOLLEY.dropDepth; speed = VOLLEY.dropSpeed / SHOT.sliceFactor; }
    else if (!perfect) speed = smash ? SMASH.speed : volley ? VOLLEY.speed : SHOT.driveSpeed;
    if (angled) speed *= ANGLE_VOLLEY.speed;
    if (approach) speed *= APPROACH.speed;
    if (!perfect) {
      // early pulls the ball across the body, late pushes it the other way
      tx += -s.hand * p.right * e * SHOT.timingShift;
      depth *= 1 - Math.min(SHOT.maxShort, Math.abs(e) * SHOT.shortRate);
    }
    // power: faster, but the errors spread (less so when perfectly timed)
    const pw = s.power ?? POWER.tap;
    let wild = 0;
    if (!touch) {
      const f = volley ? POWER.volley : POWER.shot;
      speed *= f[0] + f[1] * pw;
      wild = pw * pw * (perfect ? POWER.calm : 1);
      const k = approach ? APPROACH.scatter : 1;
      tx += gauss() * POWER.scatter * wild * k;
      depth += gauss() * POWER.depthSpread * wild * k;
    }
    // a bad run: the arm tightens a little
    if (p.mood < 0 && !touch) tx += gauss() * MOMENTUM.humanScatter * -p.mood;
    if (flat) {
      // through the ball: faster, with less margin for error
      speed *= FLAT.speed;
      const k = perfect ? FLAT.calm : 1;
      tx += gauss() * FLAT.scatter * k;
      depth += gauss() * FLAT.depthSpread * k;
    }
    speed *= fwSpeed;
    tx += fwScatter;
    depth *= 1 - FOOTWORK.depthLoss * miss;
    if (approach) p.approachT = APPROACH.boostTime;
    events.push({ type: 'timing', kind: perfect ? 'perfect' : e > 0 ? 'early' : 'late', error: e, smash, volley, power: pw, footwork: fw.label, quality: fw.q, approach, angled });
    // a mistimed shot can fly low and clip the tape
    const risky = fwRisk || (!smash && ((!perfect && rng() < SHOT.netRiskChance * Math.min(1, Math.abs(e) / 0.1)) || rng() < POWER.netRisk * wild
      || (flat && rng() < FLAT.netRisk * (perfect ? FLAT.calm : 1))));
    launch(p, tx, -p.sign * depth, kind, speed, volley, risky);
  }

  // A diving shot: weak, short and scattered, but the ball comes back.
  function diveShot(p, s) {
    const volley = ball.bounces === 0;
    const kind = s.kind === 'smash' ? 'drive' : s.kind;
    let tx, depth;
    if (s.plan) { tx = s.plan.tx; depth = Math.abs(s.plan.tz); }
    else {
      tx = input.x * SHOT.aimX;
      depth = kind === 'lob' ? SHOT.lobDepth : SHOT.depthDefault;
      const e = p.actionT - SWING.ideal;
      events.push({ type: 'timing', kind: Math.abs(e) <= SWING.perfect ? 'perfect' : e > 0 ? 'early' : 'late', error: e, dive: true });
    }
    tx += gauss() * DIVE.scatter;
    depth = Math.abs(depth) * DIVE.depth;
    const speed = (s.plan ? s.plan.speed : SHOT.driveSpeed) * DIVE.speedFactor;
    launch(p, tx, -p.sign * depth, kind, speed, volley, rng() < DIVE.netRisk);
  }

  // ------------------------------------------------------------ rules
  // serveReason: on a double fault, whether the second serve went 'out' or into the 'net'
  function finishPoint(winner, reason, serveReason = null) {
    ball.inPlay = false;
    ball.isServe = false;
    const server = match.server;
    const big = bigPoint(winner, server);
    countPoint(winner, reason, server);
    const result = awardPoint(match, winner);
    const roll = moveMomentum(winner, result, server, big);
    // new balls: after the first NEW_BALLS.first games, then every NEW_BALLS.every
    let newBalls = false;
    if (result.game) {
      ballGames++; gamesPlayed++;
      if (!match.over && (gamesPlayed === NEW_BALLS.first || (gamesPlayed > NEW_BALLS.first && (gamesPlayed - NEW_BALLS.first) % NEW_BALLS.every === 0))) {
        newBalls = true; ballGames = 0;
      }
    }
    // to the benches: at a change of ends after a game (not the first of a set), and at every set break
    const gamesNow = match.games[0] + match.games[1];
    sitDue = match.over ? null : result.set ? 'set' : result.game && result.ends && gamesNow !== 1 ? 'changeover' : null;
    if (result.game) {
      const r = result.set ? STAMINA.setBreak : result.ends ? STAMINA.changeover : STAMINA.gameRest;
      for (const p of players) rest(p, r);
    }
    if (endsNow !== match.ends) { wind.x = -wind.x; wind.z = -wind.z; }
    endsNow = match.ends;
    g.state = 'pointOver';
    g.timer = match.over ? RALLY.matchOverDelay : sitDue ? RALLY.sitDelay : result.ends ? RALLY.changeoverDelay : RALLY.pointDelay;
    afterPause = match.over ? 'matchOver' : 'serve';
    // doubles: partners meet between points (a low five, or a word after a lost one)
    huddle = doubles && !match.over ? { won: winner, done: [false, false] } : null;
    if (huddle && !sitDue) g.timer += DOUBLES.huddle;
    // after a long rally the CPU may walk back for its towel (its own random stream: play is unchanged)
    const cpu = players[1];
    if (!match.over && !sitDue && (g.rallyHits >= TOWEL.rally || (cpu.sweat > TOWEL.sweat && g.rallyHits >= 5)) && lookRng() < TOWEL.chance) {
      const sx = cpu.x !== 0 ? Math.sign(cpu.x) : 1;
      cpu.towel = { x: sx * TOWEL.x, z: cpu.sign * TOWEL.z, t: 0 };
      g.timer += TOWEL.extra;
    }
    events.push({
      type: 'point', winner, reason, serveReason, server, hitter: ball.lastHitter, rallyHits: g.rallyHits,
      game: result.game, set: result.set, match: result.match, tiebreak: result.tiebreak, ends: result.ends,
      newBalls, sit: sitDue, big, mood: [players[0].mood, players[1].mood], roll,
    });
  }

  // a big point: one that can win a game for the receiver (a break point), or a set or the match
  function bigPoint(winner, server) {
    const P = match.points, receiver = 1 - server;
    if (match.tiebreak) return Math.max(P[0], P[1]) >= tiebreakToNow() - 1 && Math.abs(P[0] - P[1]) >= 1;
    return P[receiver] >= 3 && P[receiver] > P[server];
  }
  const tiebreakToNow = () => (match.gamesToWin <= 4 ? 5 : 7);

  // momentum: the winner rises, the loser drops, everything drifts back toward even;
  // returns the side that has just gone on a roll, or -1
  function moveMomentum(winner, result, server, big) {
    const loser = 1 - winner;
    let gain = MOMENTUM.point + (big ? MOMENTUM.bigPoint : 0);
    if (result.game) gain += server === loser ? MOMENTUM.breakGame : MOMENTUM.game;
    const before = players[winner].mood;
    for (const p of players) p.mood *= MOMENTUM.decay;
    players[winner].mood = Math.min(1, players[winner].mood + gain);
    players[loser].mood = Math.max(-1, players[loser].mood - gain);
    if (doubles) { players[2].mood = players[0].mood; players[3].mood = players[1].mood; } // a side's mood is shared
    return before < MOMENTUM.roll && players[winner].mood >= MOMENTUM.roll ? winner : -1;
  }

  // ------------------------------------------------------------ changeovers
  // a walking step toward a spot; true once there
  function walkTo(p, tx, tz, dt, speed = CHANGEOVER.walkSpeed) {
    const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
    if (d < 0.04) { p.vx = p.vz = 0; return true; }
    const sp = Math.min(speed, d * 2.5 + 0.4);
    const k = Math.min(1, sp * dt / d);
    p.vx = (dx / d) * sp; p.vz = (dz / d) * sp;
    p.x += dx * k; p.z += dz * k;
    return false;
  }
  // where each player stands for the next point
  function serveSpots() {
    const server = serverP(), receiver = receiverP(), sx = serverSideX();
    if (doubles) return doublesServeSpots(server, receiver, players, sx, SERVE);
    const spots = [];
    spots[server.idx] = { x: sx * SERVE.standX, z: server.sign * (COURT.halfLength + SERVE.standBehind) };
    spots[receiver.idx] = { x: -sx * SERVE.receiverX, z: receiver.sign * (COURT.halfLength + SERVE.receiverBehind) };
    return spots;
  }
  // each side's bench: partners sit side by side, the second further along it
  const seatZ = (p) => p.sign * (CHANGEOVER.benchZ + (p.idx >= 2 ? DOUBLES.partnerSeat : 0));
  function startBreak(kind) {
    brk = { kind, phase: 'out', t: 0, sit: kind === 'set' ? CHANGEOVER.setSit : CHANGEOVER.sit };
    g.state = 'changeover';
    g.timer = 0;
    ball.visible = false;
    for (const p of players) { setAction(p, 'walk'); p.towel = null; p.approachT = 0; endSlide(p, true); p.charge = null; }
    events.push({ type: 'changeover', kind, sit: brk.sit });
  }
  function stepBreak(dt) {
    brk.t += dt;
    if (brk.phase === 'out') {
      let there = true;
      for (const p of players) {
        if (walkTo(p, CHANGEOVER.benchX, seatZ(p), dt)) { if (p.action !== 'sit') setAction(p, 'sit'); }
        else there = false;
      }
      if (there || brk.t > CHANGEOVER.walkMax) {
        brk.phase = 'sit'; brk.t = 0;
        for (const p of players) { p.x = CHANGEOVER.benchX; p.z = seatZ(p); p.vx = p.vz = 0; if (p.action !== 'sit') setAction(p, 'sit'); }
        events.push({ type: 'seated', kind: brk.kind });
      }
    } else if (brk.phase === 'sit') {
      // back onto the bench, then still
      const u = Math.min(1, brk.t / CHANGEOVER.sitDown);
      for (const p of players) { p.x = CHANGEOVER.benchX + (CHANGEOVER.seatX - CHANGEOVER.benchX) * u * u * (3 - 2 * u); p.vx = p.vz = 0; }
      if (brk.t >= brk.sit) {
        brk.phase = 'back'; brk.t = 0;
        for (const p of players) { p.x = CHANGEOVER.benchX; setAction(p, 'walk'); }
        events.push({ type: 'standUp', kind: brk.kind });
      }
    } else {
      const spots = serveSpots();
      let there = true;
      for (const p of players) if (!walkTo(p, spots[p.idx].x, spots[p.idx].z, dt)) there = false;
      if (there || brk.t > CHANGEOVER.walkMax) endBreak();
    }
  }
  function endBreak() {
    brk = null;
    setupServe();
  }
  // Space during a changeover: straight back to the next point
  function skipBreak() {
    if (g.state !== 'changeover') return false;
    events.push({ type: 'breakSkipped' });
    endBreak();
    return true;
  }

  // the statistics of a finished point (before the score moves on); a player within
  // NET_ZONE metres of the net when it ends played it at the net
  const NET_ZONE = 6;
  function countPoint(winner, reason, server) {
    const receiver = 1 - server, hitter = ball.lastHitter;
    const P = match.points, second = match.serveNumber === 2;
    stats.points[winner]++;
    stats.longestRally = Math.max(stats.longestRally, g.rallyHits);
    if (second) { stats.secondPlayed[server]++; if (winner === server) stats.secondWon[server]++; }
    else if (reason !== 'doubleFault' && winner === server) stats.firstWon[server]++;
    // a break point: the receiver wins the game by winning this point
    if (P[receiver] >= 3 && P[receiver] > P[server]) { stats.bpChances[receiver]++; if (winner === receiver) stats.bpWon[receiver]++; }
    if (reason === 'ace') stats.aces[server]++;
    else if (reason === 'doubleFault') stats.doubleFaults[server]++;
    else if (reason === 'double') stats.winners[hitter]++;
    else if ((reason === 'out' || reason === 'net') && hitter >= 0) {
      if ((players[lastHitIdx] || players[hitter]).lastShotForced) stats.forced[hitter]++; else stats.unforced[hitter]++;
    }
    for (const side of [0, 1]) {
      if (!players.some((p) => p.side === side && Math.abs(p.z) < NET_ZONE)) continue;
      stats.netPlayed[side]++; if (winner === side) stats.netWon[side]++;
    }
  }

  function endPoint(winner, reason) {
    if (g.state !== 'rally') return;
    finishPoint(winner, reason);
  }

  function onBallEvent(e) {
    events.push(e);
    if (!ball.inPlay) return;
    const hitter = ball.lastHitter;
    if (ball.isServe) {
      if (e.type === 'wall') { if (ball.bounces >= 1) endPoint(hitter, 'ace'); else serveFault('out'); return; }
      if (e.type === 'net') serveFault('net');
      else if (e.type === 'netCord') ball.letPending = true;
      else if (e.type === 'bounce') {
        if (e.n === 1) {
          const truth = inServiceBox(e.x, e.z, hitter, serveFromRight(match));
          if (!judge(truth, serviceMargin(e.x, e.z, hitter, serveFromRight(match)), e, true)) { serveFault('out'); closeOutCall(); }
          else if (ball.letPending) callLet();
        } else endPoint(hitter, 'ace');
      }
      return;
    }
    if (e.type === 'wall') {
      // into a fence or wall: out if it had not bounced, a winner if it bounced in first
      if (ball.bounces >= 1) endPoint(hitter, 'double');
      else endPoint(1 - hitter, 'out');
      return;
    }
    if (e.type === 'net') endPoint(1 - hitter, 'net');
    else if (e.type === 'bounce') {
      if (e.n === 1) {
        const truth = inSingles(e.x, e.z, 1 - hitter, courtHalf);
        if (!judge(truth, lineMargin(e.x, e.z, 1 - hitter, courtHalf), e, false)) { endPoint(1 - hitter, 'out'); closeOutCall(); }
      } else endPoint(hitter, 'double');
    }
  }

  // ------------------------------------------------------------ line calls and challenges
  // A close ball can be called wrong. The latest close call is kept so it can be
  // challenged: an 'out' that stopped play by the player who hit it, in the pause
  // after; a ball called good by the player it was hit to, straight away (play stops).
  let call = null;
  const challenges = [CALLS.challenges, CALLS.challenges];
  g.challenges = challenges;
  function judge(truth, lm, e, serve) {
    const near = Math.abs(lm.margin) < CALLS.close;
    let called = truth;
    if (near && rng() < CALLS.missRate * (1 - Math.abs(lm.margin) / CALLS.close)) called = !truth;
    if (near && called) events.push({ type: 'safe', x: e.x, z: e.z }); // a close ball called good: the line judge's "safe" sign
    // every call can be challenged; only close ones can be wrong
    call = {
      serve, truth, called, near, margin: lm.margin, line: lm.line, x: e.x, z: e.z, hitter: ball.lastHitter,
      at: g.time, snapshot: JSON.stringify({ match, stats }), challenger: called ? 1 - ball.lastHitter : ball.lastHitter,
      challenged: false, cpuAt: null,
    };
    if (near && call.challenger === 1 && challenges[1] > 0) {
      // the CPU challenges most wrong calls against it, and the odd correct one
      const wrong = truth !== called;
      if (rng() < (wrong ? CALLS.cpuWrong : CALLS.cpuHopeful)) call.cpuAt = g.time + (called ? 0.35 : 0.8);
    }
    return called;
  }
  // an 'out' call against the human: leave time to challenge it
  function closeOutCall() {
    if (call && call.near && !call.called && call.challenger === 0 && challenges[0] > 0) g.timer = Math.max(g.timer, CALLS.window + 0.6);
  }
  function canChallenge(side) {
    const c = call;
    if (!c || c.challenged || c.challenger !== side || challenges[side] <= 0) return false;
    if (g.time - c.at > CALLS.window + (c.called ? 0 : 0.6)) return false;
    if (c.called) return (g.state === 'rally' || g.state === 'pointOver') && (g.state !== 'rally' || ball.lastHitter === c.hitter);
    return g.state === 'pointOver';
  }
  g.canChallenge = canChallenge;
  // why a challenge is not possible now (for the message when one is attempted)
  function challengeDenied(side) {
    const c = call;
    if (challenges[side] <= 0) return 'none left';
    if (!c || c.challenged || c.challenger !== side) return 'nothing';
    return 'late';
  }
  // a close call the player may want to challenge (the button is shown for these)
  g.challengeHint = (side) => canChallenge(side) && call.near;
  function challenge(side) {
    call.challenged = true;
    g.state = 'review';
    g.timer = CALLS.reviewTime;
    ball.inPlay = false;
    for (const p of players) { endSlide(p, true); }
    events.push({ type: 'challenge', side, x: call.x, z: call.z, margin: call.margin, line: call.line, serve: call.serve, called: call.called, left: challenges[side] });
  }
  function resolveChallenge() {
    const c = call, side = c.challenger;
    const overturned = c.truth !== c.called;
    if (!overturned) challenges[side]--;
    const countChallenge = () => { stats.challenges[side]++; if (overturned) stats.challengesWon[side]++; };
    events.push({ type: 'challengeResult', side, overturned, inside: c.truth, margin: c.margin, line: c.line, left: challenges[side] });
    const restore = () => { const o = JSON.parse(c.snapshot); Object.assign(match, o.match); loadStats(stats, o.stats); };
    for (const p of players) setAction(p, 'ready');
    if (!c.called) { // an 'out' that ended the point
      g.state = 'pointOver';
      g.timer = CALLS.afterReview;
      if (overturned) { // the ball was good: replay the point
        restore();
        afterPause = 'serve';
        events.push({ type: 'replay', serve: c.serve, serveNumber: match.serveNumber });
      }
      countChallenge();
      return;
    }
    // a ball called good: if it was out, the challenger wins it; if not, loses the point
    restore();
    countChallenge();
    ball.isServe = c.serve;
    ball.lastHitter = c.hitter;
    if (overturned && c.serve) serveFault('out');
    else finishPoint(overturned ? side : 1 - side, overturned ? 'out' : 'challenge');
    g.timer = Math.max(g.timer, CALLS.afterReview);
  }

  // Would a first bounce at (x, z) on the CPU side be good? Used by the CPU to leave balls.
  // side: whose half the bounce must be on (the CPU's, 1, unless a doubles brain asks for 0)
  function cpuBounceGood(x, z, margin, side = 1) {
    const d = side === 1 ? -z : z;
    if (d <= 0) return false;
    if (ball.isServe) {
      // judged on the real box, grown by the margin
      const bx = -x * serverSideX();
      return d <= COURT.serviceLine + margin && bx >= -margin && bx <= COURT.singlesHalf + margin;
    }
    return d <= COURT.halfLength + margin && Math.abs(x) <= courtHalf + margin;
  }

  // ------------------------------------------------------------ step
  function start() {
    match = createMatch({ gamesToWin: options.gamesToWin ?? NAMES.gamesToWin, setsToWin: options.setsToWin ?? 1, firstServer: options.firstServer ?? 0 });
    endsNow = 0;
    sitDue = null; brk = null; ballGames = 0; gamesPlayed = 0;
    for (const p of players) { p.mood = 0; p.towel = null; }
    events.push({ type: 'matchStart' });
    challenges[0] = challenges[1] = CALLS.challenges;
    for (const p of players) p.stamina = 1;
    resetStats(stats);
    call = null;
    setupServe();
  }

  // power from how long a shot key was held (a tap is POWER.tap)
  const powerOf = (t) => POWER.tap + (1 - POWER.tap) * Math.max(0, Math.min(1, (t - POWER.minHold) / (POWER.full - POWER.minHold)));
  g.powerOf = powerOf;

  function stepHuman(dt) {
    const human = players[0];
    const press = input.drive ? 'drive' : input.flat ? 'flat' : input.slice ? 'slice' : input.lob ? 'lob' : null;
    const serving = serverP() === human;
    // which shot keys are held (scripted input has none: every press is a tap)
    const held = input.held || null;
    const charge = human.charge;
    if (charge) charge.t += dt;

    if (g.state === 'serveReady' && serving) {
      // shuffle along the baseline on the correct side of the centre mark
      // (real steps: it eases into the move and out of it, and the body sees the speed)
      const sx = serverSideX();
      const want = input.x * PLAYER.speed * SERVE.shuffleSpeed;
      const dv = want - human.vx, maxDv = SERVE.shuffleAccel * dt;
      human.vx += Math.max(-maxDv, Math.min(maxDv, dv));
      human.vz = 0;
      human.x += human.vx * dt;
      const d = Math.max(SERVE.minX, Math.min(SERVE.maxX, human.x * sx));
      if (d * sx !== human.x) human.vx = 0; // reached the end of the allowed stretch
      human.x = d * sx;
      holdBall(human);
      if (press && g.timer >= SERVE.readyDelay) {
        startToss();
        // held through the toss, the serve is charged and struck on release
        human.charge = held && held[press] ? { kind: press, t: 0, serve: true } : null;
      }
      return;
    }
    if (g.state === 'toss' && serving) {
      human.vx = human.vz = 0;
      if (charge && charge.serve && human.action === 'toss') {
        if (!held[charge.kind]) {
          human.charge = null;
          if (charge.t >= POWER.minHold) startServeSwing(charge.kind, powerOf(charge.t));
          // a quick tap just tosses; the next press hits
        }
        return;
      }
      if (press && human.action === 'toss') startServeSwing(press, POWER.tap);
      return;
    }
    if (charge && charge.serve) human.charge = null;
    if (human.action === 'serve') { serveFollow(human, dt); return; }
    if (diving(human)) { human.charge = null; diveMove(human, dt); return; }
    if (human.charge) {
      // charging a shot: it is played when the key is let go
      if (g.state !== 'rally' || human.action !== 'ready') human.charge = null;
      else if (!held || !held[charge.kind] || charge.t >= POWER.maxHold) {
        human.charge = null;
        startSwing(human, charge.kind, null, powerOf(charge.t));
      }
    } else if (g.state === 'rally' && human.action === 'ready' && press) {
      if (held && held[press]) human.charge = { kind: press, t: 0, hand: (ball.x - human.x) * human.right >= 0 ? 1 : -1 };
      else startSwing(human, press, null, POWER.tap);
    }
    if (human.charge) human.charge.hand = (ball.x - human.x) * human.right >= 0 ? 1 : -1;
    if (g.state === 'menu' || g.state === 'matchOver') { drive(human, 0, 0, 0, dt); return; }
    // a jog unless sprinting: flat out is quicker but costs more stamina
    human.sprinting = !!input.sprint && g.state === 'rally';
    drive(human, input.x, -input.y, topSpeed(human) * (human.sprinting || g.state !== 'rally' ? 1 : PLAYER.jog), dt);
  }

  // partners do not run through each other: the CPU one gives way (you only a little)
  function keepApart() {
    for (const [a, b] of TEAMS) {
      const p = players[a], q = players[b];
      const dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz);
      if (d >= DOUBLES.apart) continue;
      const ux = d > 1e-3 ? dx / d : 1, uz = d > 1e-3 ? dz / d : 0, push = DOUBLES.apart - d;
      const k = p.idx === 0 ? 0.15 : 0.5;
      p.x -= ux * push * k; p.z -= uz * push * k;
      q.x += ux * push * (1 - k); q.z += uz * push * (1 - k);
    }
  }
  function stepCpu(dt) {
    for (const p of players) if (p.idx !== 0) stepCpuPlayer(p, dt);
  }
  // Between points in doubles partners come together: your partner walks over to you,
  // the CPU pair meet halfway. Once side by side they touch hands (an event for the view).
  function huddleWalk(cpu, dt) {
    if (!huddle || cpu.towel || cpu.action !== 'ready' || huddle.done[cpu.side]) return false;
    const mate = mateOf(cpu);
    if (mate.action !== 'ready' && mate.action !== 'serveReady') return false;
    let ux = cpu.x - mate.x, uz = cpu.z - mate.z;
    const d = Math.hypot(ux, uz) || 1;
    ux /= d; uz /= d;
    const gap = DOUBLES.huddleGap;
    // with you, your partner comes all the way; two CPUs meet in the middle
    const k = mate.idx === 0 ? 1 : 0.5;
    const tx = mate.x + ux * (gap + (d - gap) * (1 - k)), tz = mate.z + uz * (gap + (d - gap) * (1 - k));
    walkTo(cpu, tx, tz, dt, DOUBLES.huddleSpeed);
    if (Math.hypot(cpu.x - mate.x, cpu.z - mate.z) < gap + 0.2 && (mate.idx === 0 || cpu.idx < mate.idx)) {
      huddle.done[cpu.side] = true;
      events.push({ type: 'huddle', side: cpu.side, a: cpu.idx, b: mate.idx, won: huddle.won === cpu.side });
    }
    return true;
  }
  function stepCpuPlayer(cpu, dt) {
    const serving = serverP() === cpu;
    if (g.state === 'menu' || g.state === 'matchOver') { drive(cpu, 0, 0, 0, dt); return; }
    if (g.state === 'pointOver' && huddleWalk(cpu, dt)) return;
    if (g.state === 'serveReady' || g.state === 'toss') {
      cpu.vx = cpu.vz = 0;
      if (serving) {
        if (g.state === 'serveReady') {
          holdBall(cpu);
          if (g.timer >= SERVE.cpuDelay) startToss();
        } else if (cpu.action === 'toss' && tossOff <= SERVE.letDrop && g.timer >= g.tossApexTime + cpuServeError) {
          const second = match.serveNumber === 2;
          startServeSwing(doubles ? brains.serveType(cpu.idx, second) : ai.serveType(second));
        }
        // a toss gone astray: the CPU lets it drop and tosses again
      }
      return;
    }
    if (cpu.action === 'serve') { serveFollow(cpu, dt); return; }
    if (diving(cpu)) { diveMove(cpu, dt); return; }
    if (cpu.towel && g.state === 'pointOver') { towelTrip(cpu, dt); return; }
    const d = doubles ? brains.think(g, cpu.idx, cpuBounceGood, receiverP().idx) : ai.think(g, cpuBounceGood);
    if (d.swing && cpu.action === 'ready') startSwing(cpu, d.swing.kind, d.swing);
    const dx = d.x - cpu.x, dz = d.z - cpu.z;
    const dist = Math.hypot(dx, dz);
    // like you: a jog to near balls and back into position, a sprint (costing more stamina) to far ones
    cpu.sprinting = g.state === 'rally' && d.speed >= 1 && dist > AI.sprintFrom;
    const top = topSpeed(cpu) * (cpu.sprinting ? d.speed : Math.min(d.speed, PLAYER.jog));
    // brake on a curve that stops on the spot, so it only slides when it has to
    const want = Math.min(top, dist * AI.arrive, Math.sqrt(2 * AI.brake * dist));
    const f = dist > 0.02 ? want / (dist * top || 1) : 0;
    drive(cpu, dx * f, dz * f, top, dt);
  }

  // to the back corner, a wipe with the towel, then back toward the next point
  function towelTrip(p, dt) {
    const T = p.towel;
    if (p.action !== 'ready' && p.action !== 'walk' && p.action !== 'towel') { p.vx = p.vz = 0; return; } // finishing a stroke
    if (!T.phase) {
      T.wait = (T.wait ?? TOWEL.wait) - dt; // a moment for the reaction to the point first
      if (T.wait > 0) { p.vx = p.vz = 0; return; }
      T.phase = 'go'; setAction(p, 'walk');
    }
    if (T.phase === 'go') {
      if (walkTo(p, T.x, T.z, dt)) { T.phase = 'wipe'; setAction(p, 'towel'); events.push({ type: 'towel', side: p.side }); }
    } else if (T.phase === 'wipe') {
      p.vx = p.vz = 0;
      T.t += dt;
      if (T.t >= TOWEL.wipe) { T.phase = 'back'; setAction(p, 'walk'); }
    } else {
      const spot = serveSpots()[p.idx];
      if (walkTo(p, spot.x, spot.z, dt)) setAction(p, 'ready');
    }
  }

  function step(dt, inp) {
    input = inp || NO_INPUT;
    g.time += dt;
    for (const p of players) {
      updateStamina(p, dt);
      if (g.state === 'rally') stats.distance[p.side] += Math.hypot(p.vx, p.vz) * dt;
    }
    if (g.state === 'changeover') {
      for (const p of players) p.actionT += dt;
      if (input.drive || input.flat || input.slice || input.lob) skipBreak();
      else stepBreak(dt);
      return;
    }
    if (g.state === 'review') {
      for (const p of players) drive(p, 0, 0, 0, dt);
      g.timer -= dt;
      if (g.timer <= 0) resolveChallenge();
      return;
    }
    if (input.challenge) {
      if (canChallenge(0)) { challenge(0); return; }
      events.push({ type: 'challengeDenied', side: 0, reason: challengeDenied(0) });
    }
    if (call && call.cpuAt !== null && g.time >= call.cpuAt) {
      call.cpuAt = null;
      if (canChallenge(1)) { challenge(1); return; }
    }
    if (g.state === 'serveReady' || g.state === 'toss') g.timer += dt;

    stepHuman(dt);
    stepCpu(dt);
    if (doubles) keepApart();

    for (const p of players) {
      if (p.action === 'ready' || p.action === 'serveReady' || p.action === 'toss' || p.action === 'walk' || p.action === 'towel' || p.action === 'sit') { p.actionT += dt; continue; }
      p.actionT += dt;
      if (p.action === 'serve') {
        if (!p.swing.done && p.actionT >= SERVE_ANIM.contact) launchServe(p);
        if (p.actionT >= SERVE_ANIM.swingDuration) setAction(p, 'ready');
      } else if (p.actionT >= (diving(p) ? DIVE.duration : SWING.duration)) setAction(p, 'ready');
    }

    const held = g.state === 'serveReady';
    if (ball.visible && !held) {
      ballEvents.length = 0;
      stepBall(ball, dt, ballEvents);
      for (const e of ballEvents) onBallEvent(e);
      if (ball.inPlay && (Math.abs(ball.x) > RALLY.outX || Math.abs(ball.z) > RALLY.outZ)) {
        // left the arena: a winner if it already bounced in, otherwise out
        if (ball.bounces >= 1) endPoint(ball.lastHitter, ball.isServe ? 'ace' : 'double');
        else if (ball.isServe) serveFault('out');
        else endPoint(1 - ball.lastHitter, 'out');
      }
    }

    if (g.state === 'toss') {
      // a toss nobody swings at is caught and retaken, with no penalty
      const p = serverP();
      if (p.action === 'toss' && ball.vy < 0 && ball.y < SERVE.retossHeight) {
        events.push({ type: 'retoss' });
        setupServe();
      }
    } else if (g.state === 'rally') {
      for (const p of players) tryContact(p);
    } else if (g.state === 'pointOver') {
      g.timer -= dt;
      if (g.timer <= 0) {
        if (afterPause === 'matchOver') {
          g.state = 'matchOver';
          ball.visible = false;
          // games: the deciding set's games (or the only set's); score: the whole match, from the player's side
          const last = match.setScores[match.setScores.length - 1] || [match.games[0], match.games[1]];
          events.push({ type: 'matchOver', winner: match.winner, games: [last[0], last[1]], sets: match.sets.slice(), score: scoreText(match, 0), winnerScore: scoreText(match, match.winner) });
        } else if (sitDue) { const k = sitDue; sitDue = null; startBreak(k); }
        else setupServe();
      }
    }
  }

  g.surface = surfaceName;
  return g;
}

// ---------------------------------------------------------------- browser boot
// what the timing label adds when the ball was badly met
const FOOTWORK_NOTES = { jammed: 'JAMMED', stretched: 'STRETCHED', low: 'LOW BALL', high: 'HIGH BALL', run: 'ON THE RUN' };

async function boot() {
  const THREE = await import('three');
  const { RENDER } = await import('./config.js');
  const { pointLabels, gameCall, stakes } = await import('./rules.js');
  const { createWorld } = await import('./scene.js');
  const { createHud } = await import('./hud.js');
  const { createCharacter } = await import('./human.js');
  const { createInput } = await import('./input.js');
  const { createAudio } = await import('./audio.js');

  const canvas = document.getElementById('game');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, RENDER.maxPixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const world = createWorld();
  world.setRenderer(renderer);
  const { createGraphics, QUALITY, QUALITY_ORDER } = await import('./graphics.js');
  const gfx = createGraphics(renderer, world);
  if (import.meta.env.DEV) window.__game = () => game;
  if (import.meta.env.DEV) window.__world = world; // for checking the scene from the browser console
  const hud = createHud();
  const input = createInput();
  hud.onChallenge(() => input.press('challenge'));
  const audio = createAudio();
  let game = createGame();
  const { loadProfile, saveProfile, sanitize, kitFor, cpuOpponent, randomProfile } = await import('./profile.js');

  // The player's look and name come from the customisation panel; the CPU gets an
  // invented name and a non-clashing look for each match.
  let me = loadProfile();
  let cpu = cpuOpponent(me);
  // MakeHuman bodies (see rig.js); if they cannot load, the code-built figures stand in
  const { loadBodies, getBody, loadKit, getKit } = await import('./body.js');
  let bodiesReady = false, kitReady = false;
  try { await loadBodies(); bodiesReady = true; } catch (err) { console.warn('Player bodies did not load:', err); }
  try { await loadKit(); kitReady = true; } catch (err) { console.warn('Player kit did not load:', err); }
  const look = (p, racketColor) => ({
    ...kitFor(p, racketColor),
    styleSeed: p.name, // their own way of moving (human.js)
    body: bodiesReady ? getBody(p.build) : null,
    kit: bodiesReady && kitReady ? getKit(p.build) : null,
  });
  const views = [createCharacter(look(me)), createCharacter(look(cpu, 0xb3261e))];
  let serveBallY = 0;
  world.scene.add(views[0].object3d, views[1].object3d);
  // the ball kids get the players' bodies and real clothes too, in ball-kid kit, kid-sized
  if (bodiesReady) {
    const { createBodyRig } = await import('./rig.js');
    const KID_SKIN = [0xe0ac85, 0x8d5a3b, 0xf1c9a5, 0xb98058, 0xd9a37c, 0x5e3b27, 0xb98058, 0xf1c9a5];
    const KID_HAIR = [0x2a1d14, 0x5a3a22, 0x1a1512, 0x9a6a3a, 0x2a1d14, 0xd8b56e, 0x1a1512, 0x9a6a3a];
    world.upgradeBallKids((i) => {
      const build = i % 2 ? 'female' : 'male';
      try {
        const rig = createBodyRig(getBody(build), {
          skin: KID_SKIN[i], hair: KID_HAIR[i], hairStyle: build === 'female' ? 'long' : 'short', headwear: 'none',
          shirt: 0xe8792f, shorts: 0x1c2333, shoes: 0xf4f4f4, socks: 0xffffff, wristbands: false,
          kit: kitReady ? getKit(build) : null,
        });
        if (rig.racket) rig.racket.visible = false;
        rig.object3d.scale.setScalar(0.8);
        return rig;
      } catch (err) { console.warn('Ball kid body failed:', err); return null; }
    });
  }
  // the spectators: the same bodies, simplified, loaded in the background (blocks until then)
  if (bodiesReady) {
    Promise.all([import('./body.js'), import('./rig.js')])
      .then(([b, r]) => b.loadCrowdBodies().then((bodies) => world.setCrowdBodies(bodies, r.createBodyRig)))
      .catch((err) => console.warn('Spectator bodies did not load:', err));
  }
  function rebuildView(side, kit) {
    views[side].endEmote();
    world.scene.remove(views[side].object3d);
    views[side].object3d.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    views[side] = createCharacter(kit);
    world.scene.add(views[side].object3d);
    hookView(side);
    window.courtRush && (window.courtRush.views = views);
  }
  // doubles: your partner and the far player's partner (null in singles)
  let partner = null, cpu2 = null;
  const surname = (p) => p.name.split(' ').pop();
  const nameOf = (side) => (side === 0 ? (partner ? `${surname(me)} / ${surname(partner)}` : me.name) : (cpu2 ? `${surname(cpu)} / ${surname(cpu2)}` : cpu.name));
  const shortName = (side) => (partner ? nameOf(side) : nameOf(side).split(' ').pop());
  // the partners' figures come and go with doubles
  function setDoublesViews(on) {
    for (const i of [2, 3]) {
      if (views[i]) { views[i].endEmote(); world.scene.remove(views[i].object3d); views[i].object3d.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); views[i] = null; }
    }
    views.length = on ? 4 : 2;
    if (!on) return;
    views[2] = createCharacter(look(partner));
    views[3] = createCharacter(look(cpu2, 0xb3261e));
    world.scene.add(views[2].object3d, views[3].object3d);
    hookView(2); hookView(3);
    window.courtRush && (window.courtRush.views = views);
  }
  hud.setProfile(me);
  hud.setNames(me.name, cpu.name);
  function changeMe(p) {
    me = sanitize(p);
    saveProfile(me);
    rebuildView(0, look(me));
    hud.setNames(nameOf(0), nameOf(1));
  }
  hud.onCustomChange(changeMe);
  hud.onRandomise(() => { const p = { ...randomProfile(), name: me.name }; hud.setProfile(p); changeMe(p); });
  hud.onCustomOpen((open) => world.setShowroom(open));
  let matchTime = 0;
  let clockRunning = false;

  const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  const statsData = () => ({
    names: [shortName(0), shortName(1)], rows: statRows(game.stats),
    longestRally: game.stats.longestRally, time: clock(matchTime),
  });
  const showScore = () => {
    const m = game.match;
    hud.setScore({ games: m.games, points: pointLabels(m), server: m.server, sets: m.setScores, tiebreak: m.tiebreak });
    hud.setWind(game.wind);
    world.setWind(game.wind);
  };
  showScore();

  // court surface: previewed in the menu, remembered on this device
  function applySurface(name) {
    world.setSurface(name);
    audio.setSurface(name);
    try { localStorage.setItem('courtRush.surface', name); } catch { /* storage blocked */ }
  }
  hud.onSurface(applySurface);
  // venue: the stadium or the country club, also remembered
  function applyVenue(name) {
    world.setVenue(name);
    audio.setVenue(name);
    try { localStorage.setItem('courtRush.venue', name); } catch { /* storage blocked */ }
  }
  hud.onVenue(applyVenue);
  let savedVenue = null;
  try { savedVenue = localStorage.getItem('courtRush.venue'); } catch { /* storage blocked */ }
  hud.setVenue(savedVenue === 'club' ? 'club' : 'stadium');
  // the rally on the next court at the club, heard faintly
  world.onAmbientHit((x, z) => audio.distantHit(x, z));
  let savedSurface = null;
  try { savedSurface = localStorage.getItem('courtRush.surface'); } catch { /* storage blocked */ }
  hud.setSurface(SURFACES[savedSurface] ? savedSurface : DEFAULT_SURFACE);

  // ---- tournaments: the draw is kept on this device, so it can be resumed
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
    set(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } },
  };
  let tour = store.get('courtRush.tournament');
  if (tour && !Array.isArray(tour.rounds)) tour = null;
  let matchMode = 'exhibition';
  const saveTour = () => store.set('courtRush.tournament', tour);
  const hashName = (t) => { let h = 2166136261; for (const c of t) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
  const seeded = (seed) => { let x = seed || 1; return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; }; };
  const live = () => tour && tour.status === 'playing';
  // the menu for the chosen mode: the draw, the next match on the button, the court behind
  function refreshMenu() {
    const c = hud.choices();
    store.set('courtRush.choices', { mode: c.mode, eventId: c.eventId, length: c.length, sets: c.sets, format: c.format });
    if (c.mode === 'career') {
      hud.showBracket(null);
      const s = career.summary();
      const up = career.upcoming();
      hud.setTournamentState({ active: false, label: !s ? 'Start a career' : up ? `Play ${up.round.toLowerCase()}` : 'Continue career' });
      hud.setFoot(s ? `${s.retired ? 'Retired' : `Age ${s.age}`} · ${s.stage === 'junior' ? 'Junior' : 'World'} ${s.rank ? `#${s.rank}` : 'unranked'} · season ${s.season}, week ${Math.min(s.week, 12)}` : 'From junior to pro');
      hud.setTitle('CAREER', s ? (s.stage === 'junior' ? 'JUNIORS' : 'PRO TOUR') : 'NEW');
      hud.setCareerPanel(s, up);
      world.setTourName(up ? up.event.name : 'COURT RUSH CAREER');
      // preview the next court, in that event's look
      world.setTheme(up ? themeForEvent(up.event) : DEFAULT_THEME);
      showCourt(up ? up.surface : 'clay', up ? up.venue : 'club');
      return;
    }
    hud.setFoot(c.sets > 1 ? `Best of ${2 * c.sets - 1} sets, tiebreak at ${c.length}-${c.length}` : `${c.length <= 4 ? 'Short set' : 'One set'}: first to ${c.length} games, tiebreak at ${c.length}-${c.length}`);
    showCourt(null, c.venue);
    world.setTheme(c.mode === 'tournament' ? themeForEvent(EVENTS.find((e) => e.id === (tour && live() ? tour.eventId : c.eventId))) : DEFAULT_THEME);
    if (c.mode !== 'tournament') {
      hud.showBracket(null);
      hud.setTournamentState({ active: false, label: 'Play' });
      applySurface(c.surface);
      hud.setTitle(NAMES.tour, 'EXHIBITION');
      world.setTourName(NAMES.tour);
      return;
    }
    const shown = tour && (live() || tour.eventId === c.eventId) ? tour : null;
    const event = EVENTS.find((e) => e.id === (shown ? shown.eventId : c.eventId));
    applySurface(event.surface);
    world.setTourName(event.name);
    if (shown) {
      hud.showBracket(bracket(shown), shown.name);
      const opp = nextOpponent(shown);
      hud.setTournamentState({ active: live(), label: live() ? `Play ${roundName(shown).toLowerCase()} v ${opp.name}` : 'New tournament' });
      hud.setTitle(shown.name, live() ? roundName(shown) : shown.status === 'won' ? 'CHAMPION' : 'DRAW');
    } else {
      hud.showBracket(null);
      hud.setTournamentState({ active: false, label: 'Start tournament' });
      hud.setTitle(event.name, 'QUARTER-FINAL');
    }
  }
  // a court and venue for one match or preview, without changing the saved choices
  function showCourt(surface, venue) {
    if (surface) { world.setSurface(surface); audio.setSurface(surface); }
    if (venue) { world.setVenue(venue); audio.setVenue(venue); }
  }
  // ---- career mode: the hub lives in careerui.js; matches are played here
  const career = createCareerUI(document, {
    getProfile: () => me,
    onClose: () => { hud.showMenu(); refreshMenu(); },
    onPlayMatch: (m) => startMatch({
      mode: 'career', level: m.level, surface: m.surface, venue: m.venue, gamesToWin: m.gamesToWin, setsToWin: m.setsToWin || 1,
      cpu: { ...cpuOpponent(me, seeded(hashName(m.opponent.name))), build: me.build, name: m.opponent.name },
      title: m.event.name, round: m.round, theme: themeForEvent(m.event),
    }),
  });
  hud.onMode(refreshMenu);
  hud.onAbandon(() => { tour = null; saveTour(); refreshMenu(); });
  hud.setChoices(store.get('courtRush.choices') || {});
  refreshMenu();

  hud.onPlay((c) => {
    audio.unlock();
    if (c.mode === 'career') { hud.hideMenu(); career.open(); return; }
    let difficulty = c.level, surface = c.surface, gamesToWin = c.length, setsToWin = c.sets || 1;
    let title = NAMES.tour, round = 'EXHIBITION', cpuNext;
    if (c.mode === 'tournament') {
      if (!live()) {
        tour = createTournament({ eventId: c.eventId, difficulty: c.level, gamesToWin: c.length, setsToWin: c.sets || 1, playerName: me.name, seed: Date.now() });
        saveTour();
      }
      const opp = nextOpponent(tour);
      difficulty = levelFor(tour);
      surface = tour.surface;
      gamesToWin = tour.gamesToWin;
      setsToWin = tour.setsToWin || 1;
      cpuNext = { ...cpuOpponent(me, seeded(hashName(opp.name))), name: opp.name }; // each entrant keeps their look
      title = tour.name;
      round = roundName(tour);
    } else {
      cpuNext = cpuOpponent(me); // a new opponent each match
    }
    applySurface(surface);
    startMatch({ mode: c.mode, difficulty, surface, gamesToWin, setsToWin, cpu: cpuNext, title, round, doubles: c.mode === 'exhibition' && c.format === 'doubles' });
  });
  // the round of the match in play (tournament or career), for the commentary
  let currentRound = null, currentTitle = '';
  function startMatch({ mode, difficulty, level, surface, venue, gamesToWin, setsToWin = 1, cpu: next, title, round, theme, doubles = false }) {
    world.setTheme(theme || (mode === 'tournament' && tour ? themeForEvent(EVENTS.find((e) => e.id === tour.eventId)) : DEFAULT_THEME));
    audio.unlock();
    matchMode = mode;
    currentRound = mode === 'exhibition' ? null : round;
    currentTitle = title;
    if (cut.active) cut.skip();
    cpu = next;
    // doubles: a partner in your colours, and one for your opponent in theirs (all invented names)
    partner = cpu2 = null;
    if (doubles) {
      const taken = new Set([me.name, cpu.name]);
      const pick = (shirt) => { let p; do p = cpuOpponent(me); while (taken.has(p.name)); taken.add(p.name); p.shirt = shirt; return p; };
      partner = pick(me.shirt);
      cpu2 = pick(cpu.shirt);
    }
    hud.setTitle(title, round);
    world.setTourName(title);
    showCourt(surface, venue);
    game = createGame({ difficulty, level, surface, gamesToWin, setsToWin, venue: venue || world.venue, doubles });
    world.clearDeadBalls();
    world.resetWear();
    wasLive = false;
    rebuildView(1, look(cpu, 0xb3261e));
    setDoublesViews(doubles);
    hud.setNames(nameOf(0), nameOf(1));
    game.start();
    hud.setChallenges(game.challenges);
    hud.hideReview();
    matchTime = 0;
    clockRunning = true;
    world.setSpeed(0);
    input.clear();
    hud.hideMenu();
    window.courtRush.game = game;
  }

  // Pause: button, P or Esc, and automatically when the tab or window loses focus.
  let paused = false;
  const inMatch = () => game.state !== 'menu' && game.state !== 'matchOver';
  function pause() {
    if (paused || !inMatch()) return;
    paused = true;
    input.clear();
    audio.pause();
    const m = game.match;
    const labels = pointLabels(m);
    hud.showPause(`${nameOf(0)} ${scoreText(m, 0)} ${nameOf(1)}   (${m.tiebreak ? 'tiebreak ' : ''}${labels[0]} : ${labels[1]})`, statsData());
  }
  function resume() {
    if (!paused) return;
    paused = false;
    input.clear();
    audio.resume();
    hud.hidePause();
  }
  hud.onPause(pause);
  hud.onResume(resume);
  hud.onQuit(() => {
    if (matchMode === 'career' && game.state !== 'matchOver') career.recordResult(false, null, true);
    paused = false;
    audio.resume();
    hud.hidePause();
    hud.hideMessage();
    game = createGame();
    clockRunning = false;
    matchTime = 0;
    world.setSpeed(0);
    showScore();
    hud.showMenu();
    refreshMenu();
    window.courtRush.game = game;
  });
  // sound on or off: M, or the button on the pause screen; remembered on this device
  let muted = false;
  try { muted = localStorage.getItem('courtRush.muted') === '1'; } catch { /* storage blocked */ }
  function setMuted(m) {
    muted = m;
    audio.setMuted(m);
    hud.setSound(!m);
    try { localStorage.setItem('courtRush.muted', m ? '1' : '0'); } catch { /* storage blocked */ }
  }
  setMuted(muted);
  hud.onSound(() => setMuted(!muted));
  // graphics quality: Low, Medium or High, on the pause and start screens; remembered on this device.
  // Touch devices start on Medium, others on High.
  let quality = null;
  try { quality = localStorage.getItem('courtRush.graphics'); } catch { /* storage blocked */ }
  if (!QUALITY[quality]) quality = document.body.classList.contains('touch') || matchMedia('(pointer: coarse)').matches ? 'medium' : 'high';
  // a level the player picked is kept; otherwise the game steps down by itself when the
  // device cannot keep up (see watchFrameRate)
  let qualityChosen = false;
  try { qualityChosen = localStorage.getItem('courtRush.graphicsChosen') === '1'; } catch { /* storage blocked */ }
  function setQuality(q, chosen = false) {
    quality = q;
    gfx.setQuality(q);
    hud.setGraphics(QUALITY[q].label);
    try {
      localStorage.setItem('courtRush.graphics', q);
      if (chosen) { qualityChosen = true; localStorage.setItem('courtRush.graphicsChosen', '1'); }
    } catch { /* storage blocked */ }
  }
  setQuality(quality);
  hud.onGraphics(() => setQuality(QUALITY_ORDER[(QUALITY_ORDER.indexOf(quality) + 1) % QUALITY_ORDER.length], true));
  // Frame rate watch: averaged over 4-second spells of play, two slow spells in a row
  // (under about 40 frames a second) drop the graphics one level, once per level.
  const fps = { t: 0, n: 0, slow: 0, skip: 1 };
  function watchFrameRate(raw) {
    if (qualityChosen || quality === 'low' || document.visibilityState !== 'visible') return;
    if (game.state === 'menu' || game.state === 'matchOver' || cut.holding || raw > 0.25) return;
    fps.t += raw; fps.n++;
    if (fps.t < 4) return;
    const avg = fps.t / fps.n;
    fps.t = 0; fps.n = 0;
    if (fps.skip > 0) { fps.skip--; return; } // the spell after a change settles in
    fps.slow = avg > 1 / 40 ? fps.slow + 1 : 0;
    if (fps.slow < 2) return;
    fps.slow = 0; fps.skip = 1;
    setQuality(QUALITY_ORDER[QUALITY_ORDER.indexOf(quality) - 1]);
    hud.showCall(`GRAPHICS: ${QUALITY[quality].label.toUpperCase()}`);
  }
  // commentary on or off: V, or the pause screen; remembered on this device
  let commentaryOn = true;
  try { commentaryOn = localStorage.getItem('courtRush.commentary') !== '0'; } catch { /* storage blocked */ }
  function setCommentary(on) {
    commentaryOn = on;
    audio.setCommentary(on);
    hud.setCommentary(on);
    try { localStorage.setItem('courtRush.commentary', on ? '1' : '0'); } catch { /* storage blocked */ }
  }
  setCommentary(commentaryOn);
  hud.onCommentary(() => setCommentary(!commentaryOn));
  window.addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT') return; // typing a name
    if (e.code === 'KeyM') { setMuted(!muted); return; }
    if (e.code === 'KeyV') { setCommentary(!commentaryOn); hud.showCall(commentaryOn ? 'COMMENTARY ON' : 'COMMENTARY OFF'); return; }
    if (e.code !== 'KeyP' && e.code !== 'Escape') return;
    e.preventDefault();
    if (paused) resume(); else pause();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  // phones stop the audio when the app is left or the screen locks; any tap or key brings it back
  for (const ev of ['pointerdown', 'touchend', 'keydown']) document.addEventListener(ev, () => audio.wake(), { capture: true, passive: true });
  window.addEventListener('blur', pause);

  // The crowd: applause sized to the point. Clean winners and long rallies get more;
  // your own errors get only a little, and only after a long rally.
  // the stands react with the sound: clapping, and on their feet for the big ones
  function react(kind, i = 0.5) {
    audio.react(kind, i);
    world.cheer(kind === 'ovation' ? 1 : kind === 'roar' ? 0.65 + 0.35 * i : Math.min(0.6, i * 0.75));
  }
  function crowdReact(e) {
    const rally = Math.min(1, e.rallyHits / 12);
    const clean = e.reason === 'ace' || e.reason === 'double';
    const game = e.game ? 0.15 : 0;
    if (e.winner === 0) {
      if (clean && (rally > 0.5 || e.game)) react('roar', 0.5 + 0.5 * rally);
      else react('applause', (clean ? 0.45 : 0.3) + 0.45 * rally + game);
    } else if (clean) {
      react('applause', 0.25 + 0.5 * rally + game);
    } else if (rally > 0.4 || game) {
      react('applause', 0.15 + 0.35 * rally + game);
    }
  }

  // ---- reactions between points: celebrations, frustration, the odd racket thrown down
  const lostRun = [0, 0];
  let reactTimer = 0;
  function hookView(side) {
    // the ball bounced before the serve, heard where it lands
    views[side].onServeBounce(() => {
      const b = game.ball;
      if (game.state === 'serveReady' && game.server.idx === side) audio.play('bounce', { speed: 4.5, x: b.x, z: b.z });
    });
    views[side].onEmoteEvent((ev) => {
      if (ev.type !== 'racketDown') return;
      audio.play('clatter', { x: ev.x, z: ev.z, speed: ev.speed });
      react('applause', 0.05);
      // the umpire has a word
      setTimeout(() => { if (game.state === 'pointOver') hud.showMessage('CODE VIOLATION', `RACKET ABUSE, WARNING, ${shortName(side)}`, 1.8); }, 900);
    });
  }
  hookView(0); hookView(1);
  // a side's reaction: the player, and in doubles (most of the time) the partner too
  function emoteSide(side, name) {
    views[side].emote(name);
    const mate = views[side + 2];
    if (mate && Math.random() < 0.7) mate.emote(name === 'throw' ? 'dejected' : name);
  }
  let cordThisPoint = false; // the ball clipped the net cord in this point
  function reactToPoint(e) {
    const w = e.winner, l = 1 - w;
    lostRun[l]++; lostRun[w] = 0;
    if (game.match.over) {
      emoteSide(w, 'arms');
      emoteSide(l, Math.random() < 0.25 ? 'throw' : 'headInHands');
      // your win: the match cutscene, and the trophy if it was a final
      if (w === 0) {
        const title = currentRound === 'FINAL' && (matchMode === 'tournament' || matchMode === 'career') ? currentTitle : null;
        // a moment more of the point is recorded first, for the replay
        setTimeout(() => cut.play(matchWonShots(title), { done: () => input.clear() }), 900);
      }
      return;
    }
    // who gave the point away: the hitter of a ball out or into the net, the server of a double fault
    const erred = e.reason === 'out' || e.reason === 'net' ? e.hitter : e.reason === 'doubleFault' ? e.server : -1;
    const big = e.game || e.rallyHits >= 9;
    const breakOfServe = e.game && e.server === l;
    let we = null, le = null;
    // momentum shows: a player on a roll pumps the fist more, one on a bad run sags more
    const up = Math.max(0, game.players[w].mood), down = Math.max(0, -game.players[l].mood);
    if (breakOfServe || e.set) we = 'comeOn';
    else if (big) we = Math.random() < 0.6 ? 'fist' : 'comeOn';
    else if (Math.random() < up * 0.45) we = up > 0.6 && Math.random() < 0.5 ? 'comeOn' : 'fist';
    else if (erred === -1) we = Math.random() < 0.45 ? 'fist' : null; // a clean winner or an ace
    else we = Math.random() < 0.15 ? 'fist' : null;
    if (erred === l) {
      // throwing the racket is rare, likelier on a double fault, a lost game or a bad run
      let pThrow = (e.reason === 'doubleFault' ? 0.08 : 0.02) + (e.game ? 0.07 : 0) + (lostRun[l] >= 4 ? 0.06 : 0);
      if (l === 0) pThrow *= 0.6; // your player keeps a slightly cooler head
      const r = Math.random();
      le = r < pThrow ? 'throw' : r < 0.4 ? 'knees' : r < 0.55 ? 'hips' : r < 0.7 ? 'dejected' : null;
    } else if (cordThisPoint && erred === -1) le = Math.random() < 0.6 ? 'shrug' : null; // lost on a net cord: what can you do
    else if (big) le = Math.random() < 0.5 ? 'dejected' : 'knees';
    else if (erred === -1 && game.players[l].mood > -0.3 && Math.random() < 0.14) le = 'applaud'; // a fine winner, acknowledged
    else le = Math.random() < 0.2 + down * 0.4 ? (down > 0.5 && Math.random() < 0.6 ? 'dejected' : 'knees') : null;
    if (!le && down > 0.6 && Math.random() < 0.5) le = 'dejected';
    clearTimeout(reactTimer);
    // key moments: breaking serve gets a close-up; a long rally gets a slow-motion replay
    const gamesNow = game.match.games[0] + game.match.games[1];
    if (breakOfServe && w === 0) {
      reactTimer = setTimeout(() => {
        if (game.state !== 'pointOver') return;
        cut.play(breakShots(), { done: () => { input.clear(); if (le) emoteSide(l, le); } });
      }, 700);
      return;
    }
    if (e.rallyHits >= 10 && gamesNow - lastReplayAt >= 2 && recT - serveAt < 9) {
      lastReplayAt = gamesNow;
      const from = serveAt - 0.3;
      // let a moment more of the point be recorded, then show it again
      reactTimer = setTimeout(() => {
        if (game.state !== 'pointOver') return;
        cut.play(replayShots(from, recT, { maxSource: 5.5 }), { done: () => { input.clear(); if (we) emoteSide(w, we); if (le) emoteSide(l, le); } });
      }, 700);
      return;
    }
    reactTimer = setTimeout(() => {
      if (game.state !== 'pointOver') return;
      if (we) emoteSide(w, we);
      if (le) emoteSide(l, le);
    }, 350);
  }

  // ---- cutscenes (cutscene.js): the shots for each moment, cut together like a broadcast
  const cut = createCutscenes(document, world.scene);
  if (import.meta.env.DEV) window.__cut = { cut, seq: () => ({ matchWonShots, breakShots, replayShots, playerShot, crowdShot, trophyShots, resultCard }) }; // for checking from the console
  // the last few seconds of play, for replays: both players and the ball as drawn, and the sounds
  const rec = [], recPending = [];
  let recT = 0, serveAt = 0, lastReplayAt = -99;
  function record(dt) {
    recT += dt;
    rec.push({ t: recT, p: game.players.map((q, i) => ({ ...drawP[i] })), b: { x: drawBall.x, y: drawBall.y, z: drawBall.z, visible: drawBall.visible }, ev: recPending.splice(0) });
    while (rec.length && rec[0].t < recT - 12) rec.shift();
  }
  const easeIO = (u) => u * u * (3 - 2 * u);
  const STANDS = {
    stadium: [[-15, -10.4, 1.6, 4.4, -18, 14], [10.4, 15, 1.6, 4.4, -18, 14]],
    club: [[-15, -11.4, 0.8, 2.6, -10, 10], [11.4, 15, 0.8, 2.6, -10, 10]],
  };
  // an orbit in front of a player: a0..a1 round from straight on, r0..r1 away
  function playerShot(side, dur, caption, { emote = null, a0 = -0.6, a1 = 0.6, r0 = 5.2, r1 = 4.3, y = 1.7, ty = 1.25, fov = 38, start = null } = {}) {
    return {
      dur, caption,
      start() { if (emote) { views[side].endEmote(); views[side].emote(emote); } if (start) start(); },
      camera(t, u) {
        const p = game.players[side], e = easeIO(u);
        const a = p.facing + a0 + (a1 - a0) * e, r = r0 + (r1 - r0) * e;
        return { pos: [p.x + Math.sin(a) * r, y + 0.15 * e, p.z + Math.cos(a) * r], target: [p.x, ty, p.z], fov };
      },
    };
  }
  // the crowd on its feet: low on the court, panning along the stands
  function crowdShot(dur) {
    return {
      dur, handheld: 1.5,
      start() { world.cheer(1); },
      camera(t, u) {
        const club = world.venue === 'club', e = easeIO(u);
        return { pos: [5.2, 1.0, 3 - 4 * e], target: [13, club ? 1.6 : 3.0, -5 + 9 * e], fov: 44 };
      },
    };
  }
  // the point again, slowed down: along the sideline, then a cut to a low angle behind the
  // player who struck the last ball as it goes; the sounds play back with it
  function replayShots(from, to, { tag = 'REPLAY', speed = 0.45, maxSource = 5 } = {}) {
    from = Math.max(from, to - maxSource);
    let k = rec.findIndex((f) => f.t >= from);
    if (k < 0) k = 0;
    let lastHit = null;
    for (let j = k; j < rec.length && rec[j].t <= to; j++) for (const ev of rec[j].ev) if (ev.type === 'hit') lastHit = { t: rec[j].t, side: ev.side };
    const split = lastHit && lastHit.t - from > 1 ? lastHit.t - 0.2 : from;
    const tgt = [0, 0.9, 0];
    let ball = { x: 0, y: 1, z: 0, visible: false };
    function play(at, dt) {
      while (k < rec.length - 1 && rec[k + 1].t <= at) {
        k++;
        for (const ev of rec[k].ev) {
          if (ev.type === 'hit') audio.play('strike', { kind: ev.kind, power: ev.kmh / 140, x: ev.x, z: ev.z });
          else if (ev.type === 'bounce') audio.play('bounce', { speed: ev.v, x: ev.x, z: ev.z });
        }
      }
      const f = rec[k];
      if (!f) return;
      f.p.forEach((q, i) => { if (views[i]) views[i].update(dt * speed, q); });
      world.updateBall(f.b, dt * speed);
      ball = f.b;
      const bx = ball.visible ? ball.x : tgt[0], bz = ball.visible ? ball.z : tgt[2];
      tgt[0] += (bx * 0.35 - tgt[0]) * Math.min(1, dt * 3);
      tgt[2] += (bz - tgt[2]) * Math.min(1, dt * 3);
    }
    const shots = [];
    if (split > from) {
      shots.push({
        dur: (split - from) / speed, tag, replay: true,
        start() { world.setFxHold(true); for (const v of views) if (v) v.endEmote(); },
        frame(t, dt) { play(from + t * speed, dt); },
        // just inside the side wall, above the line judges
        camera() { return { pos: [9.2, 2.7, tgt[2] * 0.85 + 2.5], target: [tgt[0], 0.8, tgt[2]], fov: 50 }; },
        end() { world.setFxHold(false); },
      });
    }
    const side = lastHit ? lastHit.side : 0;
    shots.push({
      dur: (to - split) / speed, tag, replay: true,
      start() { world.setFxHold(true); for (const v of views) if (v) v.endEmote(); },
      frame(t, dt) { play(split + t * speed, dt); },
      camera(t, u) {
        const p = game.players[side], sgn = Math.sign(p.z) || 1, e = easeIO(u);
        return { pos: [p.x * 0.6 + 1.2, 1.25 + 0.5 * e, p.z + sgn * (4.2 + 1.5 * e)], target: [ball.visible ? ball.x * 0.6 : 0, 0.9, ball.visible ? ball.z : 0], fov: 46 };
      },
      end() { world.setFxHold(false); },
    });
    return shots;
  }
  // the trophy: lifted overhead (photographers' flashes, confetti, an ovation), then a crane up and away
  function trophyShots(eventName) {
    const caption = ['CHAMPION', eventName, 'A TITLE FOR ' + me.name];
    const cleanup = () => {
      cut.trophy.visible = false;
      cut.stopConfetti();
      cut.setFlashes(null);
      views[0].setRacketVisible(true);
      views[0].endEmote();
    };
    const hold = () => {
      views[0].getLeftHand(cut.trophy.position);
      cut.trophy.position.y += 0.03;
      cut.trophy.rotation.y = game.players[0].facing;
    };
    return [{
      dur: 4.4, caption,
      start() {
        const v = views[0], p = game.players[0];
        v.endEmote();
        v.setRacketVisible(false);
        v.emote('trophy');
        cut.trophy.visible = true;
        cut.startConfetti(p.x, p.z);
        cut.setFlashes(STANDS[world.venue] || STANDS.stadium);
        react('ovation');
      },
      frame: hold,
      camera(t, u) {
        const p = game.players[0], e = easeIO(u);
        const a = p.facing + 0.7 - 0.7 * e, r = 4.4 - 0.6 * e;
        return { pos: [p.x + Math.sin(a) * r, 0.85, p.z + Math.cos(a) * r], target: [p.x, 1.8, p.z], fov: 46 - 4 * e };
      },
    }, {
      dur: 3.4, caption, handheld: 0.4,
      frame: hold,
      camera(t, u) {
        const p = game.players[0], e = easeIO(u);
        const a = p.facing - 0.4 - 0.5 * e, r = 6 + 9 * e;
        return { pos: [p.x + Math.sin(a) * r, 2 + 7 * e, p.z + Math.cos(a) * r], target: [p.x, 1.4, p.z], fov: 44 };
      },
      end: cleanup,
      skipped: cleanup,
    }];
  }
  // the result, as a broadcast card over a slow wide shot
  function resultCard(won, title) {
    const G = game.match.games, S = game.stats;
    // each set's games, the tiebreak loser's points in small
    const sets = game.match.setScores.length ? game.match.setScores : [[G[0], G[1], null]];
    const cells = (side) => sets.map((x) => `<b>${x[side]}${x[2] !== null && x[side] < x[1 - side] ? `<sup>${x[2]}</sup>` : ''}</b>`).join('');
    const row = (side) => `<div class="cc-row${(won ? 0 : 1) === side ? ' win' : ''}"><span>${nameOf(side).replace(/[<>&]/g, '')}</span>${cells(side)}</div>`;
    const card = `<div class="cc-event">${(currentTitle || NAMES.tour).replace(/[<>&]/g, '')}</div>
      <div class="cc-round">${currentRound && currentRound !== 'EXHIBITION' ? currentRound : 'EXHIBITION'}</div>
      ${row(0)}${row(1)}
      <div class="cc-stats"><div><b>${S.aces[0]}-${S.aces[1]}</b>Aces</div><div><b>${S.winners[0]}-${S.winners[1]}</b>Winners</div><div><b>${S.longestRally}</b>Longest rally</div></div>
      ${title ? '<div class="cc-badge">CHAMPION</div>' : ''}`;
    return {
      dur: 4, card, handheld: 0,
      camera(t, u) { const a = 0.5 + 0.5 * u; return { pos: [Math.sin(a) * 26, 13, Math.cos(a) * 26], target: [0, 0, 0], fov: 40 }; },
    };
  }
  // your match: the match point again, you, the crowd, your opponent, the trophy for a title, the card
  function matchWonShots(title) {
    return [
      ...replayShots(serveAt - 0.2, recT, { tag: 'MATCH POINT', maxSource: 4 }),
      playerShot(0, 3.3, ['GAME, SET AND MATCH', `${nameOf(0)} ${partner ? 'win' : 'wins'} ${scoreText(game.match, 0)}`, currentTitle || 'EXHIBITION'], { emote: 'arms', start: () => world.cheer(1) }),
      crowdShot(2.2),
      playerShot(1, 1.8, null, { emote: 'headInHands', a0: 0.4, a1: 0.1, r0: 4.6, r1: 4.0, y: 1.3, ty: 0.9 }),
      ...(title ? trophyShots(title) : []),
      resultCard(true, !!title),
    ];
  }
  // your break of serve: the break point again, then you
  function breakShots() {
    return [
      ...replayShots(serveAt - 0.2, recT, { tag: 'BREAK POINT', maxSource: 3.5 }),
      playerShot(0, 2.6, ['BREAK OF SERVE', `${nameOf(0)} ${partner ? 'break' : 'breaks'} ${nameOf(1)}`], { emote: 'comeOn', start: () => world.cheer(0.8) }),
    ];
  }

  // a changeover: the walk to the benches, both seated either side of the chair, a close-up
  // of each (the drink, the towel); at a set break, the set's numbers on a card
  function benchShots(kind) {
    const G = game.match.games, sets = game.match.setScores;
    const setNo = sets.length;
    const score = kind === 'set' ? scoreText(game.match, 0) : `${G[0]}-${G[1]}`;
    const bench = (side) => ({ x: CHANGEOVER.seatX, z: game.players[side].sign * CHANGEOVER.benchZ });
    const closeUp = (side, dur, caption) => ({
      dur, caption, transition: 'cut',
      camera(t, u) {
        const b = bench(side), e = easeIO(u), s = game.players[side].sign;
        return { pos: [b.x + 2.5 - 0.3 * e, 1.15, b.z + s * (1.5 - 0.4 * e)], target: [b.x + 0.1, 0.95, b.z], fov: 36 };
      },
    });
    const shots = [
      { // following your player off the court
        dur: 3.6, handheld: 1,
        camera(t, u) {
          const p = game.players[0], e = easeIO(u);
          return { pos: [p.x + 3.2 - 1.0 * e, 1.9, p.z + 3.4], target: [p.x - 1.2, 1.1, p.z - 1.2], fov: 46 };
        },
      },
      { // both benches, the umpire's chair between them
        dur: 2.8, transition: 'cut',
        caption: [kind === 'set' && setNo ? `SET ${setNo} TO ${shortName(sets[setNo - 1][0] > sets[setNo - 1][1] ? 0 : 1)}` : 'CHANGE OF ENDS', score, kind === 'set' ? 'SET BREAK' : 'CHANGEOVER'],
        camera(t, u) { const e = easeIO(u); return { pos: [-3.4 - 0.6 * e, 1.5, 0.6 - 1.2 * e], target: [-8.4, 0.9, 0], fov: 54 }; },
      },
      closeUp(0, 2.6, null),
      closeUp(1, 2.4, null),
    ];
    if (kind === 'set') shots.push({ dur: 4.2, card: setCard(Math.max(1, setNo)), transition: 'cut', camera(t, u) { const e = easeIO(u); return { pos: [-3.0, 1.6 + 0.2 * e, -2 + 4 * e], target: [-8.4, 0.9, 0], fov: 50 }; } });
    return shots;
  }
  // between sets: the numbers so far, broadcast style
  function setCard(setNo) {
    const S = game.stats, esc = (x) => String(x).replace(/[<>&]/g, '');
    const firstIn = (i) => S.firstServes[i] - S.firstFaults[i];
    const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '-');
    const rows = [
      ['1st serve in', pct(firstIn(0), S.firstServes[0]), pct(firstIn(1), S.firstServes[1])],
      ['Aces', S.aces[0], S.aces[1]],
      ['Double faults', S.doubleFaults[0], S.doubleFaults[1]],
      ['Winners', S.winners[0], S.winners[1]],
      ['Unforced errors', S.unforced[0], S.unforced[1]],
      ['Net points won', `${S.netWon[0]}/${S.netPlayed[0]}`, `${S.netWon[1]}/${S.netPlayed[1]}`],
      ['Break points won', `${S.bpWon[0]}/${S.bpChances[0]}`, `${S.bpWon[1]}/${S.bpChances[1]}`],
    ];
    const sets = game.match.setScores.map((x) => `${x[0]}-${x[1]}`).join('  ');
    return `<div class="cc-event">MATCH STATS AFTER SET ${setNo}</div>
      <div class="sc-head"><span>${esc(nameOf(0))}</span><b>${sets}</b><span>${esc(nameOf(1))}</span></div>
      ${rows.map(([k, a, b]) => `<div class="sc-row"><b>${a}</b><span>${k}</span><b>${b}</b></div>`).join('')}`;
  }

  // Players grunt now and then: often on serves, smashes and big forehands, rarely on touch shots.
  function maybeGrunt(e) {
    const C = AUDIO.gruntChance;
    let chance;
    if (e.kind === 'serve' || e.kind === 'smash') chance = C[e.kind];
    else if (e.volley) chance = C.volley;
    else if (e.kind === 'slice' || e.kind === 'lob') chance = C[e.kind];
    else if (e.kind === 'flat') chance = C.power;
    else chance = e.kmh >= 100 ? C.power : C.hit;
    if (Math.random() >= chance) return;
    const p = game.players[e.idx ?? e.side];
    audio.play('effort', { side: e.side, power: e.kmh / 140, x: p.x, z: p.z });
  }

  // ---- commentary: a two-person booth. The play-by-play voice calls the moment and
  // the analyst follows up; they talk between points and fall silent when play
  // resumes. Each moment has a chance, so it does not talk on every point.
  const say = (cat, chance = 1, delay = 1.0) => (Math.random() < chance ? audio.commentate(cat, { delay }) : false);
  const talk = (cat, chance = 1, delay = 1.0) => (Math.random() < chance ? (audio.converse(cat, { delay }) || audio.commentate(cat, { delay })) : false);
  const lastHit = [null, null];
  let lastBounce = null, saidTired = [-1, -1], bpOpen = false, streak = { side: -1, n: 0 }, fillerSaid = false, openPending = false;
  const gamesPlayed = () => game.match.games[0] + game.match.games[1];
  function openMatch() {
    const round = ['QUARTER-FINAL', 'SEMI-FINAL', 'FINAL'].includes(currentRound) ? currentRound : null;
    const surface = game.surface;
    audio.sequence([round ? `intro.${round}` : 'intro.generic', Math.random() < 0.6 ? `preview.${surface}` : 'preview.generic', 'start'], { delay: 1.0, force: true });
  }
  // before each point: match point, break point, deuce, a tired player
  function previewPoint() {
    const m = game.match, s = m.server, r = 1 - s, P = m.points;
    const st = [stakes(m, 0), stakes(m, 1)];
    bpOpen = !m.tiebreak && st[r] !== null; // the receiver one point from the game
    fillerSaid = false;
    // the stakes on the scoreboard: set point, match point
    const big = st[0] === 'match' || st[1] === 'match' ? 'MATCH POINT' : st[0] === 'set' || st[1] === 'set' ? 'SET POINT' : null;
    if (big) hud.showCall(big);
    if (st[0] === 'match' || st[1] === 'match') {
      const final = currentRound === 'FINAL';
      if (talk(final ? 'championshipPoint' : 'matchPoint', 0.9, 0.4)) return;
    } else if (bpOpen) { if (talk('breakPoint', 0.6, 0.4)) return; }
    else if (!m.tiebreak && P[0] >= 3 && P[0] === P[1]) { if (talk('deuce', 0.35, 0.4)) return; }
    for (const side of [0, 1]) {
      if (game.players[side].stamina < 0.3 && saidTired[side] !== gamesPlayed()) {
        saidTired[side] = gamesPlayed();
        if (talk('tired', 0.5, 0.4)) return;
      }
    }
  }
  // a game just finished: the break, a run of games, or the score
  function commentGame(e) {
    streak = streak.side === e.winner ? { side: e.winner, n: streak.n + 1 } : { side: e.winner, n: 1 };
    if (e.winner !== e.server && talk('break', 0.85)) return true;
    if (streak.n === 3 && talk('momentum', 0.8)) return true;
    if (!e.set && !e.tiebreak && Math.random() < 0.45) {
      const [a, b] = game.match.games, hi = Math.max(a, b), lo = Math.min(a, b);
      const names = hi === lo ? [`score.all.${hi}`, 'react.level'] : [`score.${hi}-${lo}`, hi - lo >= 3 ? 'react.big' : 'react.close'];
      return audio.sequence(names, { delay: 1.1 });
    }
    return false;
  }
  function commentPoint(e) {
    if (e.match) return; // the match is over: matchOver has the last word
    if (e.game && commentGame(e)) return;
    if (bpOpen && e.winner === e.server && !e.game && talk('breakSaved', 0.7)) return;
    const long = e.rallyHits >= 12;
    const hit = e.hitter >= 0 ? lastHit[e.hitter] : null;
    switch (e.reason) {
      case 'ace': talk('ace', 0.6, 0.6); break;
      case 'doubleFault': talk('doubleFault', 0.6); break;
      case 'double':
        if (long) talk('longRally', 0.85);
        else if (hit && hit.kind === 'smash') talk('smashWinner', 0.6);
        else if (hit && hit.volley) talk('volleyWinner', 0.5);
        else talk('winner', 0.4);
        break;
      case 'out': case 'net': {
        if (long) { talk('longRally', 0.8); break; }
        let cat = 'netError';
        if (e.reason === 'out' && lastBounce) cat = lineMargin(lastBounce.x, lastBounce.z, 1 - e.hitter).line === 'base' ? 'longError' : 'wideError';
        if (!talk(cat, 0.3)) talk('unforced', 0.1);
        break;
      }
      default:
    }
  }
  // a quiet spell while a server waits: a little chat
  function idleChat() {
    if (openPending && audio.commentaryReady) {
      openPending = false;
      // only at the very start; a match already under way just carries on
      if (gamesPlayed() === 0 && game.match.points[0] + game.match.points[1] === 0) { openMatch(); fillerSaid = true; }
      return;
    }
    if (fillerSaid || audio.commentaryBusy || game.state !== 'serveReady' || game.timer < 3.5) return;
    fillerSaid = true;
    if (Math.random() < 0.6) talk(Math.random() < 0.35 ? `filler.${game.surface}` : 'filler', 1, 0.2);
  }

  const REASON = { out: 'OUT', net: 'NET', double: 'WINNER', ace: 'ACE', doubleFault: 'DOUBLE FAULT', challenge: 'CALL STANDS' };

  function handleEvents() {
    for (const e of game.events) {
      switch (e.type) {
        case 'hit':
          lastHit[e.side] = e;
          if (e.kind === 'serve') audio.hush(); // play is on: finish the sentence, then quiet
          if (e.kind === 'serve') serveAt = recT; // a replay starts from the serve
          recPending.push({ type: 'hit', side: e.side, kind: e.kind, kmh: e.kmh, x: game.players[e.idx ?? e.side].x, z: game.players[e.idx ?? e.side].z });
          if (e.kind === 'serve' && e.kmh >= 185) say('bigServe', 0.3, 0.5);
          world.setSpeed(e.kmh);
          audio.play('strike', {
            kind: e.volley ? 'volley' : e.kind === 'drive' || e.kind === 'lob' || e.kind === 'flat' ? 'hit' : e.kind,
            power: e.kmh / 140, x: game.players[e.idx ?? e.side].x, z: game.players[e.idx ?? e.side].z,
          });
          maybeGrunt(e);
          break;
        case 'timing':
          hud.showTiming(e.kind, e.smash ? 'SMASH' : e.volley ? 'VOLLEY' : '', FOOTWORK_NOTES[e.footwork] || '');
          break;
        case 'split':
          if (views[e.idx ?? e.side]) views[e.idx ?? e.side].splitStep();
          break;
        case 'plant':
          audio.play('plant', { speed: e.speed, x: e.x, z: e.z });
          world.addPlant(e.x, e.z);
          break;
        case 'slide':
          audio.play('slide', { speed: e.speed, x: e.x, z: e.z });
          break;
        case 'slideEnd':
          world.addSlideTrail(e.x0, e.z0, e.x1, e.z1);
          break;
        case 'dive':
          audio.play('effort', { side: e.side, power: 1.1, x: e.x, z: e.z });
          say('dive', 0.7, 0.25);
          break;
        case 'diveLand':
          audio.play('slide', { speed: e.speed + 2, x: e.x, z: e.z });
          break;
        case 'safe':
          world.lineCall({ x: e.x, z: e.z, kind: 'safe' });
          break;
        case 'wall':
          audio.play('wall', { speed: e.v, kind: e.kind, x: e.x, z: e.z });
          break;
        case 'bounce':
          if (e.n === 1) lastBounce = e;
          recPending.push({ type: 'bounce', x: e.x, z: e.z, v: e.v });
          world.addBounceMark(e.x, e.z);
          audio.play('bounce', { speed: e.v, x: e.x, z: e.z });
          break;
        case 'net':
          audio.play(e.cord ? 'cord' : 'net', { x: e.x, z: 0 });
          break;
        case 'challenge':
          talk('challenge', 0.7, 0.4);
          hud.showMessage('CHALLENGE', shortName(e.side), 1.4);
          hud.showReview({ margin: e.margin, line: e.line, surfaceColor: SURFACES[game.surface].court });
          react('applause', 0.15);
          break;
        case 'challengeDenied':
          hud.showCall(e.reason === 'none left' ? 'NO CHALLENGES LEFT' : e.reason === 'late' ? 'TOO LATE TO CHALLENGE' : 'NO CALL TO CHALLENGE');
          break;
        case 'challengeResult':
          hud.reviewVerdict(e.inside, e.margin);
          hud.setChallenges(game.challenges);
          hud.showMessage(e.overturned ? 'CALL OVERTURNED' : 'CALL STANDS', e.inside ? 'BALL IN' : 'BALL OUT', 1.8);
          if (e.overturned) { audio.call('Correction!'); react('applause', 0.45); }
          talk(e.overturned ? 'overturned' : 'stands', 0.7, 1.2);
          break;
        case 'replay':
          showScore();
          hud.showMessage('REPLAY THE POINT', e.serveNumber === 2 ? 'SECOND SERVE' : 'FIRST SERVE', 1.6);
          break;
        case 'netCord':
          cordThisPoint = true;
          audio.play('cord', { x: e.x, z: 0 });
          hud.showCall('NET CORD');
          say('netCord', 0.6, 0.35);
          break;
        case 'let':
          audio.call('Let!');
          hud.showMessage('LET', e.serveNumber === 1 ? 'FIRST SERVE' : 'SECOND SERVE', 1.2);
          break;
        case 'changeover':
          // the bench cutscene runs alongside the game; skipping it skips the changeover
          if (!cut.active) cut.play(benchShots(e.kind), { holdGame: false, done: (skipped) => { if (skipped) game.skipBreak(); input.clear(); } });
          break;
        case 'breakSkipped':
          if (cut.active) cut.skip();
          break;
        case 'matchStart':
          world.setBallAge(0);
          saidTired = [-1, -1]; streak = { side: -1, n: 0 };
          openPending = true; // the opening, as soon as the voices are ready
          break;
        case 'huddle': {
          // doubles partners side by side between points: turn to each other and touch hands
          const a = game.players[e.a], b = game.players[e.b];
          const turnTo = (p, q) => { const t = Math.atan2(q.x - p.x, q.z - p.z) - p.facing; return Math.atan2(Math.sin(t), Math.cos(t)); };
          for (const [p, q] of [[a, b], [b, a]]) {
            const v = views[p.idx];
            if (v && (!v.emoting || v.emoting === 'fist')) v.emote('five', { turn: turnTo(p, q), won: e.won });
          }
          break;
        }
        case 'serveReady':
          cordThisPoint = false;
          clearTimeout(reactTimer);
          for (const v of views) if (v) v.endEmote(); // racket back in hand for the next point
          showScore();
          // a ball kid feeds the server a ball for each new point
          if (e.serveNumber === 1) { const sv = game.server; world.feedServer(sv.x, sv.z); }
          if (e.serveNumber === 1) previewPoint();
          break;
        case 'fault':
          hud.showMessage('FAULT', 'SECOND SERVE', 1.2);
          if (e.reason === 'out') { audio.call('Fault!'); if (lastBounce) world.lineCall({ x: lastBounce.x, z: lastBounce.z, kind: 'out' }); }
          break;
        case 'point': {
          reactToPoint(e);
          showScore();
          const m = game.match;
          let sub;
          if (e.match) sub = `GAME, SET AND MATCH ${shortName(e.winner)}`;
          else if (e.set) sub = `GAME AND SET ${shortName(e.winner)}`;
          else if (e.tiebreak) sub = 'TIEBREAK';
          else if (e.game) sub = `GAME ${shortName(e.winner)}`;
          else if (m.tiebreak) {
            const labels = pointLabels(m);
            sub = `TIEBREAK ${labels[0]} : ${labels[1]}`;
          }
          else {
            const call = gameCall(m);
            if (call.call === 'deuce') sub = 'DEUCE';
            else if (call.call === 'advantage') sub = `ADVANTAGE ${shortName(call.side)}`;
            else {
              const labels = pointLabels(m);
              sub = `${labels[m.server]} : ${labels[1 - m.server]}`;
            }
          }
          hud.showMessage(REASON[e.reason] || 'POINT', sub, 1.6);
          if (e.reason === 'out') audio.call('Out!');
          else if (e.reason === 'doubleFault' && e.serveReason === 'out') audio.call('Fault!');
          if ((e.reason === 'out' || (e.reason === 'doubleFault' && e.serveReason === 'out')) && lastBounce) world.lineCall({ x: lastBounce.x, z: lastBounce.z, kind: 'out' });
          if (!e.match) crowdReact(e);
          commentPoint(e);
          if (e.roll >= 0) setTimeout(() => hud.showCall(e.roll === 0 ? 'ON A ROLL' : `${shortName(1)} ON A ROLL`), 1200);
          world.setBallAge(game.ballAge);
          if (e.newBalls) {
            // the umpire calls for them; the ball kids bring out a fresh can
            setTimeout(() => { audio.call('New balls, please.'); hud.showCall('NEW BALLS'); }, 2300);
          }
          if (e.ends) {
            // the near player hits toward -z: a wind toward -z is behind them
            const w = game.wind;
            let note = '';
            if (w && w.speed >= 0.3) note = Math.abs(w.z) < Math.abs(w.x) * 0.7 ? 'CROSSWIND' : w.z < 0 ? 'WIND BEHIND YOU' : 'INTO THE WIND';
            setTimeout(() => { if (game.state === 'pointOver' || game.state === 'changeover') hud.showMessage('CHANGE OF ENDS', note, 1.5); }, 1750);
          }
          break;
        }
        case 'matchOver': {
          clockRunning = false;
          audio.converse('matchWon', { delay: 0.8, force: true }) || audio.commentate('matchWon', { delay: 0.8, force: true });
          const won = e.winner === 0;
          hud.hideMessage();
          const score = `${nameOf(0)} ${e.score} ${nameOf(1)}`;
          if (matchMode === 'career') {
            const r = career.recordResult(won, e.games, false, e.winnerScore);
            hud.showMenu({
              headline: r && r.champion ? 'CHAMPION!' : won ? 'YOU WIN' : 'YOU LOSE',
              detail: r ? `${score} | ${r.champion ? `${r.event.name} winner` : won ? `into the ${(r.next || 'next round').toLowerCase()}` : `out in the ${r.round.toLowerCase()}`}` : score,
              button: 'Continue career',
              stats: statsData(),
            });
            refreshMenu();
            hud.setTournamentState({ active: false, label: 'Continue career' });
          } else if (matchMode === 'tournament' && live()) {
            const round = roundName(tour);
            recordResult(tour, won, e.games, e.winnerScore);
            saveTour();
            const champion = tour.status === 'won';
            hud.showMenu({
              headline: champion ? 'CHAMPION!' : won ? 'YOU WIN' : 'YOU LOSE',
              detail: champion ? `${tour.name} winner | ${score}` : won ? `${score} | into the ${roundName(tour).toLowerCase()}` : `${score} | out in the ${round.toLowerCase()}`,
              button: 'Play again',
              stats: statsData(),
            });
            refreshMenu();
          } else {
            hud.showMenu({
              headline: won ? 'YOU WIN' : 'YOU LOSE',
              detail: score,
              button: 'Play again',
              stats: statsData(),
            });
          }
          if (won) react('ovation');
          else react('applause', 1);
          break;
        }
        default:
      }
    }
    game.events.length = 0;
  }

  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    gfx.setSize(w, h);
    world.resize(w, h);
  }
  window.addEventListener('resize', resize);
  resize();

  const frameInput = { x: 0, y: 0, drive: false, flat: false, slice: false, lob: false, challenge: false, sprint: false, held: null };
  let last = performance.now();
  let acc = 0;
  let dustClock = 0;
  let shownChallenge = false;
  let shownStamina = [-1, -1];
  let shownPower = null;
  // render interpolation: positions one physics step back, blended toward the latest
  const prevP = [0, 1, 2, 3].map(() => ({ x: 0, z: 0 })), drawP = [{}, {}, {}, {}];
  const prevBall = { x: 0, y: 0, z: 0 }, drawBall = {};
  const handPos = new Vector3();
  function snapshot() {
    game.players.forEach((p, i) => { prevP[i].x = p.x; prevP[i].z = p.z; });
    prevBall.x = game.ball.x; prevBall.y = game.ball.y; prevBall.z = game.ball.z;
  }
  function between(cur, prev, a, out) {
    Object.assign(out, cur);
    const dx = cur.x - prev.x, dz = cur.z - prev.z, dy = (cur.y ?? 0) - (prev.y ?? 0);
    if (dx * dx + dy * dy + dz * dz > 1) return out; // a jump (new serve, new point): no smearing
    out.x = prev.x + dx * a;
    out.z = prev.z + dz * a;
    if (cur.y !== undefined) out.y = prev.y + dy * a;
    return out;
  }

  // ---- landing marker: where the CPU's shot will bounce, worked out once per shot by
  // running the same physics ahead (net cords included), shown on the player's side
  let markerOn = true;
  try { markerOn = localStorage.getItem('courtRush.marker') !== '0'; } catch { /* storage blocked */ }
  function setMarker(on) {
    markerOn = on;
    hud.setMarker(on);
    try { localStorage.setItem('courtRush.marker', on ? '1' : '0'); } catch { /* storage blocked */ }
  }
  setMarker(markerOn);
  hud.onMarker(() => setMarker(!markerOn));
  const ghost = createBall(), ghostEvents = [];
  let simClock = 0, markerHit = -1, markerAt = null;
  function predictBounce(b) {
    copyBall(ghost, b);
    for (let t = 0; t < 4; t += BALL.fixedDt) {
      ghostEvents.length = 0;
      stepBall(ghost, BALL.fixedDt, ghostEvents);
      if (ghostEvents.some((e) => e.type === 'wall')) return null; // dead before it bounces
      const bounce = ghostEvents.find((e) => e.type === 'bounce');
      if (bounce) return { x: bounce.x, z: bounce.z, at: simClock + t + BALL.fixedDt };
    }
    return null;
  }
  function updateMarker(dt) {
    const b = game.ball;
    const live = markerOn && b.inPlay && b.visible && b.lastHitter === 1 && b.bounces === 0;
    if (live && markerHit !== b.hitId) { markerHit = b.hitId; markerAt = predictBounce(b); }
    const show = live && markerAt && markerAt.z > 0; // only balls coming to your side
    world.setLandingMarker(show ? { x: markerAt.x, z: markerAt.z, remaining: markerAt.at - simClock } : null, dt);
  }

  let wasLive = false;
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    if (!paused) watchFrameRate((now - last) / 1000);
    last = now;
    if (paused) {
      gfx.render();
      requestAnimationFrame(frame);
      return;
    }
    acc += dt;
    if (cut.holding) acc = 0; // play waits while a cutscene runs
    const m = input.move();
    frameInput.x = m.x;
    frameInput.y = m.y;
    frameInput.sprint = input.sprint();
    let first = true;
    if (acc >= BALL.fixedDt) snapshot();
    while (acc >= BALL.fixedDt) {
      if (!first) snapshot();
      // button presses are edges: only the first step of a frame sees them
      frameInput.drive = first && input.consume('drive');
      frameInput.flat = first && input.consume('flat');
      frameInput.slice = first && input.consume('slice');
      frameInput.lob = first && input.consume('lob');
      frameInput.challenge = first && input.consume('challenge');
      frameInput.held = input.held();
      game.step(BALL.fixedDt, frameInput);
      simClock += BALL.fixedDt;
      first = false;
      acc -= BALL.fixedDt;
    }
    handleEvents();
    if (clockRunning) matchTime += dt;
    // draw between the last two physics steps, so motion is smooth at any frame rate
    const alpha = acc / BALL.fixedDt;
    const replaying = cut.replaying;
    game.players.forEach((p, i) => between(p, prevP[i], alpha, drawP[i]));
    // while a cutscene holds play the players stand still (their reactions need that)
    if (cut.holding) for (const d of drawP) { d.vx = 0; d.vz = 0; d.slide = null; }
    // where the ball is, for the players' eyes
    {
      const b = game.ball, st = game.state;
      const lookOn = b.visible !== false && (st === 'rally' || st === 'toss' || st === 'serveReady');
      for (const d of drawP) { d.lookOn = lookOn; d.lookX = b.x; d.lookY = b.y; d.lookZ = b.z; }
    }
    if (!replaying) game.players.forEach((p, i) => { if (views[i]) views[i].update(dt, drawP[i]); });
    // when a point (or a fault) ends, that ball becomes a dead ball for the ball kids
    // to fetch; the next serve uses a fresh one
    const live = game.state === 'serveReady' || game.state === 'toss' || game.state === 'rally';
    if (wasLive && !live && game.ball.visible && game.state !== 'menu') world.spawnDeadBall(game.ball);
    wasLive = live;
    between(game.ball, prevBall, alpha, drawBall);
    if (!live) drawBall.visible = false;
    // the server bounces the ball before serving (drawn only; the game's ball stays in hand),
    // and the drawn ball eases back if the toss comes mid-bounce
    const serverView = views[game.server.idx] || views[0];
    serveBallY = game.state === 'serveReady' ? serverView.serveBallY : serveBallY * Math.max(0, 1 - dt * 30);
    drawBall.y += serveBallY;
    // walking to a new spot before serving, the ball goes along in the left hand
    if (game.state === 'serveReady') {
      const carry = serverView.serveCarry;
      if (carry > 0.01) {
        serverView.getLeftHand(handPos);
        drawBall.x += (handPos.x - drawBall.x) * carry;
        drawBall.y += (handPos.y - 0.03 - drawBall.y) * carry;
        drawBall.z += (handPos.z - drawBall.z) * carry;
      }
    }
    if (!replaying) world.updateBall(drawBall, dt);
    if (!cut.holding) record(dt);
    updateMarker(dt);
    // clay dust kicked up ahead of a sliding foot
    dustClock += dt;
    for (const p of game.players) {
      if (!p.slide && !(p.swing && p.swing.dive && p.swing.landed)) continue;
      const sp = Math.hypot(p.vx, p.vz);
      if (sp < 0.5) continue;
      const ux = p.vx / sp, uz = p.vz / sp;
      const every = 1 / (18 + sp * 6);
      for (let n = 0; n < 3 && dustClock >= every; n++) {
        world.slideDust(p.x + ux * 0.35, p.z + uz * 0.35, ux * sp * 0.3, uz * sp * 0.3, Math.min(1, sp / 6));
        dustClock -= every;
      }
    }
    if (dustClock > 0.2) dustClock = 0.2;
    if (!replaying && !cut.holding && game.state !== 'menu') world.wearStep(game.players, dt);
    world.updateFx(dt);
    // the crowd settles as a player gets ready to serve and stays quiet through the rally
    const st = game.state;
    audio.setCrowd(st === 'serveReady' || st === 'toss' || st === 'rally' ? 'hush' : 'chatter');
    idleChat(); // the opening, and a little chat while a server waits
    const ch = game.players[0].charge;
    const pw = ch ? game.powerOf(ch.t) : null;
    if (pw !== shownPower) { shownPower = pw; hud.setPower(pw); }
    const sa = game.players[0].stamina, sb = game.players[1].stamina;
    if (Math.abs(sa - shownStamina[0]) > 0.005 || Math.abs(sb - shownStamina[1]) > 0.005) { shownStamina = [sa, sb]; hud.setStamina(sa, sb); }
    const canCh = game.challengeHint(0);
    if (canCh !== shownChallenge) { shownChallenge = canCh; hud.setChallengeAvailable(canCh, game.challenges[0]); }
    audio.update(dt);
    world.setClock(matchTime);
    world.setCinematic(cut.update(dt));
    world.updateCamera(dt, game.players[0].x, game.players[0].z);
    gfx.render();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  window.courtRush = { world, hud, renderer, game, audio, views };
}

if (typeof document !== 'undefined') boot();

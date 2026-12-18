// Headless rules test: runs the real game loop with no rendering, driven by a
// scripted player, and checks serving, faults, scoring, and game changes.
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../src/main.js';
import { BALL, CALLS, COURT, FLAT, PLAYER, SHOT, SPIN, SWING, SURFACES, netHeightAt } from '../src/config.js';
import { createBall, stepBall, planShot, predictAtPlane, copyBall, lowerOverNet } from '../src/ball.js';
import { createMatch, awardPoint, fault, pointLabels, serveFromRight, inSingles, inServiceBox, stakes, scoreText, simulatedScore } from '../src/rules.js';
import { createBot, playPoints, seededRng } from './bot.js';
import { cleanName, sanitize, cpuOpponent, randomProfile, CPU_NAMES, PALETTE, DEFAULT_PROFILE } from '../src/profile.js';

// ---------------------------------------------------------------- an independent scorer
// Written separately from rules.js so the game is checked against a second implementation.
// An independent scorer for one set to 6 with a tiebreak to 7 at 6-6.
function mirror(firstServer = 0) {
  return { p: [0, 0], g: [0, 0], server: firstServer, serveNumber: 1, over: false, winner: -1, tb: false, tbFirst: -1, ends: false };
}
function mirrorPoint(m, w) {
  m.serveNumber = 1;
  m.ends = false;
  m.p[w]++;
  const lead = m.p[w] - m.p[1 - w];
  if (m.tb) {
    if (m.p[w] >= 7 && lead >= 2) {
      m.over = true; m.winner = w; m.tb = false;
      m.p = [0, 0]; m.g = [0, 0];
      m.server = 1 - m.tbFirst;
      return true;
    }
    if ((m.p[0] + m.p[1]) % 2 === 1) m.server = 1 - m.server;
    if ((m.p[0] + m.p[1]) % 6 === 0) m.ends = true;
    return false;
  }
  if (m.p[w] >= 4 && lead >= 2) {
    m.g[w]++;
    m.p = [0, 0];
    m.server = 1 - m.server;
    if (m.g[w] >= 6 && m.g[w] - m.g[1 - w] >= 2) { m.over = true; m.winner = w; m.g = [0, 0]; }
    else {
      m.ends = (m.g[0] + m.g[1]) % 2 === 1;
      if (m.g[0] === 6 && m.g[1] === 6) { m.tb = true; m.tbFirst = m.server; }
    }
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- unit checks
test('point labels run 0, 15, 30, 40, deuce, advantage, game', () => {
  const m = createMatch();
  const seen = [];
  for (const w of [0, 0, 0, 1, 1, 1, 0, 1, 1]) {
    awardPoint(m, w);
    seen.push(pointLabels(m).join('-'));
  }
  assert.deepEqual(seen, ['15-0', '30-0', '40-0', '40-15', '40-30', '40-40', 'AD-40', '40-40', '40-AD']);
  const r = awardPoint(m, 1);
  assert.equal(r.game, true);
  assert.deepEqual(m.games, [0, 1]);
  assert.deepEqual(m.points, [0, 0]);
  assert.equal(m.server, 1, 'server changes after a game');
});

test('set needs 6 games and a 2-game lead, with a tiebreak at 6-6', () => {
  const m = createMatch();
  const winGame = (w) => { for (let i = 0; i < 4; i++) awardPoint(m, w); };
  for (let i = 0; i < 5; i++) { winGame(0); winGame(1); } // 5-5
  winGame(0);
  assert.equal(m.over, false, '6-5 is not a set');
  winGame(0);
  assert.equal(m.over, true, '7-5 wins');
  assert.deepEqual(m.setScores, [[7, 5, null]]);
  assert.equal(scoreText(m, 0), '7-5');
  assert.equal(scoreText(m, 1), '5-7');

  const t = createMatch();
  const win = (w) => { for (let i = 0; i < 4; i++) awardPoint(t, w); };
  for (let i = 0; i < 5; i++) { win(0); win(1); }
  win(0);
  let r = null;
  for (let i = 0; i < 4; i++) r = awardPoint(t, 1);
  assert.equal(r.tiebreak, true, '6-6 starts a tiebreak');
  assert.equal(t.tiebreak, true);
  assert.equal(stakes(t, 0), null, 'one point in a tiebreak is not a set point');
  const first = t.server;
  assert.equal(first, t.tbFirst);
  // serve order: A, B, B, A, A, B, B ...
  const order = [];
  for (const w of [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1]) { order.push(t.server); awardPoint(t, w); } // 6-6 in points
  assert.deepEqual(order, [first, 1 - first, 1 - first, first, first, 1 - first, 1 - first, first, first, 1 - first, 1 - first, first]);
  assert.equal(t.over, false, 'a tiebreak needs a 2-point lead');
  assert.deepEqual(pointLabels(t), ['6', '6']);
  awardPoint(t, 1);
  assert.equal(stakes(t, 1), 'match');
  r = awardPoint(t, 1);
  assert.equal(r.set && r.match, true, '8-6 wins the tiebreak');
  assert.equal(t.winner, 1);
  assert.deepEqual(t.setScores, [[6, 7, 6]]);
  assert.equal(scoreText(t, 1), '7-6(6)');
});

test('best of 3 sets: a set each goes to a third, the tiebreak receiver serves next', () => {
  const m = createMatch({ setsToWin: 2 });
  const game = (w) => { for (let i = 0; i < 4; i++) awardPoint(m, w); };
  for (let i = 0; i < 6; i++) game(0); // 6-0
  assert.equal(m.over, false);
  assert.deepEqual(m.sets, [1, 0]);
  assert.deepEqual(m.games, [0, 0]);
  for (let i = 0; i < 6; i++) { game(0); game(1); } // 6-6
  const tbFirst = m.tbFirst;
  for (let i = 0; i < 7; i++) awardPoint(m, 1);
  assert.deepEqual(m.sets, [1, 1]);
  assert.equal(m.server, 1 - tbFirst);
  assert.equal(scoreText(m, 0), '6-0 6-7(0)');
  for (let i = 0; i < 5; i++) game(0);
  assert.equal(stakes(m, 0), null, '5-0 at 0-0 is not yet match point');
  for (let i = 0; i < 3; i++) awardPoint(m, 0);
  assert.equal(stakes(m, 0), 'match');
  assert.equal(stakes(m, 1), null);
  awardPoint(m, 0);
  assert.equal(m.over, true);
  assert.equal(scoreText(m, 0), '6-0 6-7(0) 6-0');
  // short sets play a tiebreak to 5
  const s = createMatch({ gamesToWin: 3 });
  for (let i = 0; i < 3; i++) { for (let k = 0; k < 4; k++) awardPoint(s, 0); for (let k = 0; k < 4; k++) awardPoint(s, 1); }
  assert.equal(s.tiebreak, true);
  for (let i = 0; i < 5; i++) awardPoint(s, 0);
  assert.equal(s.over, true);
  assert.equal(scoreText(s, 0), '4-3(0)');
});

test('players change ends after odd games, every 6 tiebreak points and after an odd set', () => {
  const m = createMatch({ setsToWin: 2 });
  const game = (w) => { let r; for (let i = 0; i < 4; i++) r = awardPoint(m, w); return r; };
  const seen = [];
  for (let i = 0; i < 6; i++) { game(0); game(1); seen.push(m.ends); } // to 6-6
  assert.deepEqual(seen, [1, 0, 1, 0, 1, 0], 'odd games change ends, even games do not');
  const flags = [];
  for (let i = 0; i < 12; i++) flags.push(awardPoint(m, i % 2).ends);
  assert.deepEqual(flags.map((f, i) => (f ? i + 1 : 0)).filter(Boolean), [6, 12], 'every 6 points in a tiebreak');
  const before = m.ends;
  awardPoint(m, 0);
  const r = awardPoint(m, 0); // 8-6: a 13-game set
  assert.equal(r.set && r.ends, true, 'ends change after a tiebreak set');
  assert.equal(m.ends, 1 - before);
  // 6-0 is an even set: no change before the next set
  const e = createMatch({ setsToWin: 2 });
  let last;
  for (let i = 0; i < 6; i++) for (let k = 0; k < 4; k++) last = awardPoint(e, 0);
  assert.equal(last.set, true);
  assert.equal(last.ends, false);
  assert.equal(e.ends, 1, 'three changes in a 6-0 set');
});

test('the wind turns round with the players at a change of ends', () => {
  let w0 = null, flipped = null;
  playPoints(createGame, { difficulty: 'normal', profile: 'solid', points: 40, seed: 4, venue: 'club', onEvent(e, g) {
    if (!w0) w0 = { ...g.wind };
    if (e.type === 'point' && e.ends && flipped === null) flipped = { x: g.wind.x, z: g.wind.z };
  } });
  assert.ok(w0.speed > 0);
  assert.ok(flipped, 'ends changed');
  assert.ok(flipped.x * w0.x < 0 || flipped.z * w0.z < 0, 'the wind now blows the other way');
});

test('simulated scores are plausible', () => {
  const rng = seededRng(5);
  for (const [n, sets] of [[3, 1], [6, 1], [6, 2]]) {
    for (let i = 0; i < 200; i++) {
      const parts = simulatedScore(rng, n, sets).split(' ');
      let won = 0, lost = 0;
      for (const p of parts) {
        const [w, l] = p.replace(/\(\d+\)/, '').split('-').map(Number);
        if (w > l) won++; else lost++;
        const hi = Math.max(w, l), lo = Math.min(w, l);
        assert.ok((hi === n && lo <= n - 2) || (hi === n + 1 && (lo === n - 1 || lo === n)), `${n}: ${p}`);
        assert.equal(p.includes('('), hi === n + 1 && lo === n);
      }
      assert.equal(won, sets);
      assert.ok(lost < sets);
    }
  }
});

test('one fault gives a second serve, two lose the point', () => {
  const m = createMatch();
  assert.equal(fault(m), false);
  assert.equal(m.serveNumber, 2);
  assert.equal(fault(m), true);
  awardPoint(m, 1);
  assert.equal(m.serveNumber, 1);
});

test('service boxes are diagonal and swap with the serve side', () => {
  const deep = COURT.serviceLine - 0.5;
  // near player (side 0) serving from the right (+x) must land in the far box at -x
  assert.equal(inServiceBox(-2, -deep, 0, true), true);
  assert.equal(inServiceBox(2, -deep, 0, true), false);
  assert.equal(inServiceBox(2, -deep, 0, false), true);
  assert.equal(inServiceBox(-2, -(COURT.serviceLine + 0.3), 0, true), false, 'past the service line');
  assert.equal(inServiceBox(-2, deep, 0, true), false, 'own side');
  // far player (side 1) serving from its right (-x) lands in the near box at +x
  assert.equal(inServiceBox(2, deep, 1, true), true);
  assert.equal(inServiceBox(-2, deep, 1, true), false);
});

test('singles court bounds', () => {
  assert.equal(inSingles(COURT.singlesHalf, -COURT.halfLength, 1), true, 'lines are in');
  assert.equal(inSingles(COURT.singlesHalf + 0.2, -5, 1), false, 'doubles alley is out');
  assert.equal(inSingles(0, -COURT.halfLength - 0.2, 1), false, 'past the baseline');
  assert.equal(inSingles(0, 5, 1), false, 'own half');
});

test('fast balls cannot tunnel through the net', () => {
  for (const speed of [30, 80, 200]) {
    const b = createBall();
    Object.assign(b, { x: 0, y: 0.5, z: 0.9, vx: 0, vy: 0, vz: -speed });
    const ev = [];
    for (let i = 0; i < 30; i++) stepBall(b, BALL.fixedDt, ev);
    assert.ok(ev.some((e) => e.type === 'net'), `${speed} m/s hits the net`);
    assert.ok(b.z > 0, `${speed} m/s stays on the hitter's side`);
  }
  const over = createBall();
  Object.assign(over, { x: 0, y: 1.3, z: 0.9, vx: 0, vy: 0, vz: -60 });
  const ev = [];
  stepBall(over, BALL.fixedDt, ev);
  assert.equal(ev.some((e) => e.type === 'net'), false, 'a ball above the net passes');
});

test('slice bounces lower than a flat ball', () => {
  const bounce = (spin) => {
    const b = createBall();
    Object.assign(b, { y: 1, vy: -6, vz: -10, spin });
    stepBall(b, 0.3, null);
    return b.vy;
  };
  assert.ok(bounce('slice') < bounce('flat'));
});

// ---------------------------------------------------------------- forced serve errors
function humanServeGame(serveError, passive = false) {
  const rng = seededRng(5);
  const g = createGame({ difficulty: 'normal', rng, firstServer: 0 });
  const bot = createBot('solid', rng);
  bot.forceServeError = serveError;
  bot.passive = passive;
  g.start();
  const log = [];
  for (let i = 0; i < 120 * 120 && log.filter((e) => e.type === 'point').length < 4; i++) {
    g.step(BALL.fixedDt, bot.think(g));
    for (const e of g.events) if (e.type === 'fault' || e.type === 'point' || e.type === 'retoss') log.push(e);
    g.events.length = 0;
  }
  return { g, log };
}

test('a serve hit far too early goes long, a double fault loses the point', () => {
  const { g, log } = humanServeGame(-0.5); // second serves forgive some error, so this is very early
  const faults = log.filter((e) => e.type === 'fault');
  const points = log.filter((e) => e.type === 'point');
  assert.equal(points.length, 4);
  assert.ok(points.every((p) => p.reason === 'doubleFault' && p.winner === 1));
  assert.equal(faults.length, 4, 'one plain fault before each double fault');
  assert.ok(faults.every((f) => f.reason === 'out'));
  assert.deepEqual(g.match.games, [0, 1], 'four double faults lose the game');
  assert.equal(g.match.server, 1, 'serve passes to the CPU');
});

test('a serve hit far too late drops into the net', () => {
  const { log } = humanServeGame(0.25);
  const faults = log.filter((e) => e.type === 'fault');
  assert.ok(faults.length >= 1);
  assert.ok(faults.every((f) => f.reason === 'net'));
});

// The human's serves with one serve key: speed, whether it was a fault, how high it
// bounced, and how far it bent off the straight line toward the box's sideline.
function serveSample(key, n, serveError = null, profile = 'solid', seed = 21) {
  const rng = seededRng(seed);
  const g = createGame({ difficulty: 'normal', rng, firstServer: 0 });
  const bot = createBot(profile, rng);
  bot.serveKey = key;
  bot.forceServeError = serveError;
  g.start();
  const out = [];
  let cur = null;
  for (let i = 0; i < 120 * 12000 && out.length < n; i++) {
    if (g.state === 'matchOver') g.start(); // keep serving: one match may be too short
    g.step(BALL.fixedDt, bot.think(g));
    const b = g.ball;
    if (cur && !cur.done) {
      if (b.bounces === 0) { cur.path.push([b.x, b.z]); }
      else if (cur.apex === null) { cur.apex = b.y; cur.land = [b.x, b.z]; }
      else if (b.vy > 0 || b.y > cur.apex) cur.apex = Math.max(cur.apex, b.y);
    }
    for (const e of g.events) {
      if (e.type === 'hit' && e.kind === 'serve' && e.side === 0) {
        if (cur) out.push(cur);
        cur = { type: e.serveType, kmh: e.kmh, fault: false, apex: null, path: [[b.x, b.z]], land: null, box: Math.sign(-b.x) };
      } else if (cur && (e.type === 'fault' || (e.type === 'point' && e.reason === 'doubleFault')) && e.server === 0) cur.fault = true;
      else if (cur && e.type === 'hit') cur.done = true;
      if (cur && e.type === 'point') cur.done = true; // an ace: nothing more belongs to this serve
    }
    g.events.length = 0;
  }
  // bend: the furthest the flight strays from the line launch to landing, + toward the box's sideline
  for (const s of out) {
    if (!s.land) { s.bend = 0; continue; }
    const [x0, z0] = s.path[0], [x1, z1] = s.land;
    let bend = 0;
    for (const [x, z] of s.path) {
      const u = (z - z0) / (z1 - z0);
      const off = x - (x0 + (x1 - x0) * u);
      if (Math.abs(off) > Math.abs(bend)) bend = off;
    }
    s.bend = bend * Math.sign(x1 || 1);
  }
  return out;
}

test('serve types: flat is fastest and riskiest, slice curves wide and stays low, kick bounces high and is safest', () => {
  const avg = (a, f) => a.reduce((t, x) => t + f(x), 0) / a.length;
  const clean = {};
  for (const key of ['drive', 'flat', 'slice', 'lob']) clean[key] = serveSample(key, 12, 0).filter((s) => !s.fault && s.apex !== null);
  for (const key in clean) assert.ok(clean[key].length >= 6, `${key}: enough good serves`);
  assert.equal(clean.flat[0].type, 'flat');
  assert.equal(clean.lob[0].type, 'kick');
  const kmh = (k) => avg(clean[k], (s) => s.kmh), apex = (k) => avg(clean[k], (s) => s.apex), bend = (k) => avg(clean[k], (s) => s.bend);
  assert.ok(kmh('flat') > kmh('drive') + 5, `flat ${kmh('flat')} > all-round ${kmh('drive')}`);
  assert.ok(kmh('slice') < kmh('drive') && kmh('lob') < kmh('slice'), 'kick slowest');
  assert.ok(apex('lob') > apex('drive') + 0.2, `kick bounces up: ${apex('lob')} vs ${apex('drive')}`);
  assert.ok(apex('slice') < apex('drive'), `slice stays low: ${apex('slice')} vs ${apex('drive')}`);
  assert.ok(bend('slice') > 0.25, `slice bends toward the sideline: ${bend('slice')}`);
  assert.ok(Math.abs(bend('drive')) < 0.1, 'the all-round serve flies straight');
  // with ordinary timing errors, the flat serve misses most and the kick least
  // pooled over a few seeds: one run of serves is noisy
  const faults = (k) => { const s = [31, 32, 33].flatMap((seed) => serveSample(k, 120, null, 'casual', seed)); return s.filter((x) => x.fault).length / s.length; };
  const f = faults('flat'), d = faults('drive'), kk = faults('lob');
  assert.ok(f > d && d >= kk, `fault rates (360 serves each) flat ${f}, all-round ${d}, kick ${kk}`);
});

test('a flat drive is faster and lower over the net than a topspin drive', () => {
  const ball = createBall();
  const from = { x: 0, y: 1, z: 11 };
  const topspin = planShot(from, 1, -9, { speed: SHOT.perfectSpeed, lift: SPIN.drive * 1.2 });
  const flat = planShot(from, 1, -9, { speed: SHOT.perfectSpeed * FLAT.speed, margin: FLAT.margin, lift: SPIN.flat });
  const crossing = (v, lift) => {
    Object.assign(ball, { x: from.x, y: from.y, z: from.z, vx: v.vx, vy: v.vy, vz: v.vz, lift, side: 0, bounces: 0, walls: [] });
    let y = null, t = 0;
    while (ball.bounces === 0 && t < 3) { const pz = ball.z; stepBall(ball, BALL.fixedDt, null); t += BALL.fixedDt; if (pz > 0 && ball.z <= 0) y = ball.y; }
    return { y, t };
  };
  const a = crossing(topspin, SPIN.drive * 1.2), b = crossing(flat, SPIN.flat);
  assert.ok(b.y < a.y - 0.1, `lower over the net: ${b.y} vs ${a.y}`);
  assert.ok(b.t < a.t, 'gets there sooner');
  // in a rally, J plays it
  const rng = seededRng(3);
  const g = createGame({ difficulty: 'normal', rng, firstServer: 1 });
  const bot = createBot('solid', rng);
  bot.shotKey = 'flat';
  g.start();
  let flats = 0;
  for (let i = 0; i < 120 * 200 && flats < 3; i++) {
    g.step(BALL.fixedDt, bot.think(g));
    for (const e of g.events) if (e.type === 'hit' && e.side === 0 && e.kind === 'flat') flats++;
    g.events.length = 0;
  }
  assert.ok(flats >= 3, 'flat drives played');
});

test('an unhit toss is retaken without a fault', () => {
  const rng = seededRng(9);
  const g = createGame({ rng, firstServer: 0 });
  const bot = createBot('solid', rng);
  bot.passive = true;
  g.start();
  const types = [];
  for (let i = 0; i < 120 * 5; i++) {
    g.step(BALL.fixedDt, bot.think(g));
    for (const e of g.events) types.push(e.type);
    g.events.length = 0;
  }
  assert.ok(types.includes('retoss'));
  assert.equal(types.includes('fault'), false);
  assert.equal(g.match.serveNumber, 1);
});

// ---------------------------------------------------------------- volleys and backhands
// Puts the player at (px, pz) and sends a CPU shot from (fromX, -10) toward (tx, tz).
// Presses `press` when the ball is SWING.ideal seconds from the hitting plane.
function incoming({ px, pz, fromX = 0, tx, tz, speed = 26, press = 'drive', aimY = 0 }) {
  const g = createGame({ rng: seededRng(3), firstServer: 1 });
  g.start();
  g.state = 'rally';
  const p = g.players[0], b = g.ball;
  Object.assign(p, { x: px, z: pz, vx: 0, vz: 0, action: 'ready', actionT: 0, swing: null });
  Object.assign(b, { x: fromX, y: 1.0, z: -10, spin: 'flat', bounces: 0, lastHitter: 1, inPlay: true, isServe: false, visible: true });
  Object.assign(b, planShot(b, tx, tz, { speed }));
  g.events.length = 0;
  const log = [];
  let pressed = false, action = null;
  const pr = {};
  for (let i = 0; i < 120 * 4 && g.state === 'rally'; i++) {
    let inp = { x: 0, y: aimY, drive: false, slice: false, lob: false };
    if (!pressed && b.lastHitter === 1) {
      const hit = predictAtPlane(b, p.z - 0.4, 1, 2, pr);
      if (hit && hit.t <= SWING.ideal) { inp[press] = true; pressed = true; }
    }
    g.step(BALL.fixedDt, inp);
    if (pressed && !action) action = p.action;
    for (const e of g.events) log.push(e);
    g.events.length = 0;
  }
  return { g, log, action };
}

test('a ball taken out of the air near the net is a volley', () => {
  const { log, action } = incoming({ px: -0.8, pz: 4, tx: 0, tz: 10 });
  assert.equal(action, 'fhVolley');
  const hit = log.find((e) => e.type === 'hit' && e.side === 0);
  assert.ok(hit && hit.volley, 'the player volleyed');
  const timing = log.find((e) => e.type === 'timing');
  assert.ok(timing.volley);
  const bounce = log.find((e) => e.type === 'bounce');
  assert.ok(bounce.z < 0 && inSingles(bounce.x, bounce.z, 1), 'the volley lands in the CPU court');
});

test('the same ball from the baseline is a groundstroke, not a volley', () => {
  const { log, action } = incoming({ px: -0.8, pz: 13.5, tx: 0, tz: 10 });
  assert.equal(action, 'forehand');
  const hit = log.find((e) => e.type === 'hit' && e.side === 0);
  assert.ok(hit && !hit.volley);
});

test('a ball on the player\'s left is a backhand, and slice at the net is a drop volley', () => {
  const back = incoming({ px: 0.8, pz: 13.5, tx: 0, tz: 10 });
  assert.equal(back.action, 'backhand');
  const drop = incoming({ px: 0.8, pz: 4, tx: 0, tz: 10, press: 'slice' });
  assert.equal(drop.action, 'bhVolley');
  const bounce = drop.log.find((e) => e.type === 'bounce');
  assert.ok(bounce.z < 0 && bounce.z > -5.5, `drop volley lands short (z ${bounce.z.toFixed(2)})`);
});

// ---------------------------------------------------------------- footwork
test('footwork: a ball into the body is jammed and comes off slower than one met at arm\'s length', () => {
  const shot = (px) => {
    const { log } = incoming({ px, pz: 13.5, tx: 0, tz: 10 });
    return { hit: log.find((e) => e.type === 'hit' && e.side === 0), timing: log.find((e) => e.type === 'timing') };
  };
  const clean = shot(-0.75), jammed = shot(-0.05);
  assert.ok(clean.hit && jammed.hit, 'both balls were hit');
  assert.equal(clean.timing.footwork, null, 'at arm\'s length the ball is met cleanly');
  assert.equal(jammed.timing.footwork, 'jammed');
  assert.ok(jammed.timing.quality < clean.timing.quality);
  assert.ok(jammed.hit.kmh < clean.hit.kmh - 5, `jammed ${jammed.hit.kmh.toFixed(0)} km/h vs clean ${clean.hit.kmh.toFixed(0)} km/h`);
});

test('footwork: a player set as the opponent swings pushes off quicker than one still on the move', () => {
  const pushOff = (set) => {
    const g = createGame({ rng: seededRng(5), firstServer: 1 });
    g.start();
    g.state = 'pointOver'; // free movement
    const p = g.players[0];
    Object.assign(p, { x: 0, z: 12.5, vx: 0, vz: 0, action: 'ready', quickT: set ? 0.9 : 0 });
    for (let i = 0; i < 30; i++) g.step(BALL.fixedDt, { x: 1, y: 0, drive: false, slice: false, lob: false });
    return p.x;
  };
  assert.ok(pushOff(true) > pushOff(false) + 0.05, 'the split step buys a quicker first step');
});

test('wind: a ball into the wind lands shorter, with it longer, across it drifts; only outdoors', () => {
  const land = (windX, windZ) => {
    const b = createBall();
    Object.assign(b, { x: 0, y: 1, z: 12, lift: 0.17, windX, windZ });
    Object.assign(b, planShot(b, 0, -9, { speed: 27, lift: 0.17 }));
    const ev = [];
    for (let i = 0; i < 600; i++) { ev.length = 0; stepBall(b, BALL.fixedDt, ev); const e = ev.find((x) => x.type === 'bounce'); if (e) return e; }
    return null;
  };
  const calm = land(0, 0), into = land(0, 4), behind = land(0, -4), cross = land(4, 0);
  assert.ok(Math.abs(calm.z + 9) < 0.05, 'still air: on target');
  assert.ok(into.z > calm.z + 0.3, `into the wind lands shorter (${into.z.toFixed(2)} vs ${calm.z.toFixed(2)})`);
  assert.ok(behind.z < calm.z - 0.3, 'with the wind lands longer');
  assert.ok(cross.x > 0.2, 'a crosswind pushes it sideways');
  assert.equal(createGame({ rng: seededRng(1) }).wind.speed, 0, 'no wind in the stadium');
  const club = createGame({ rng: seededRng(1), venue: 'club' });
  club.start();
  assert.ok(club.wind.speed > 0.5 && club.ball.windX === club.wind.x, 'a breeze at the club, carried by the ball');
});

test('tosses vary: the timing is judged against each toss\'s own top, and the CPU lets a stray one drop', () => {
  const apexes = new Set();
  let retossed = 0, tosses = 0;
  playPoints(createGame, {
    difficulty: 'normal', profile: 'solid', seed: 9, points: 300,
    onEvent(e, g) {
      if (e.type === 'toss') { tosses++; apexes.add(g.tossApexTime.toFixed(3)); }
      if (e.type === 'retoss' && g.match.server === 1) retossed++;
    },
  });
  assert.ok(apexes.size > 20, `tosses reach different heights (${apexes.size} distinct of ${tosses})`);
  assert.ok(retossed >= 1, `the CPU let at least one stray toss drop (${retossed})`);
});

// ---------------------------------------------------------------- sliding
function runThenRelease(heldAfter, runSeconds = 1.5) {
  const g = createGame({ rng: seededRng(4), firstServer: 1 });
  g.start();
  g.state = 'pointOver'; // free movement, no serve logic
  const p = g.players[0];
  Object.assign(p, { x: -6, z: 13, vx: 0, vz: 0 });
  const log = [];
  const run = { x: 1, y: 0, drive: false, slice: false, lob: false };
  for (let i = 0; i < 120 * runSeconds; i++) { g.timer = 9; g.step(BALL.fixedDt, run); } // sprint to the right
  const startX = p.x;
  g.events.length = 0;
  for (let i = 0; i < 120 * 1.5; i++) {
    g.timer = 9;
    g.step(BALL.fixedDt, heldAfter);
    for (const e of g.events) log.push(e);
    g.events.length = 0;
  }
  return { log, travel: p.x - startX, p };
}

test('only braking out of a long sprint slides; short runs and reversals stop on their feet', () => {
  const short = runThenRelease({ x: 0, y: 0 }, 0.5);
  assert.equal(short.log.some((e) => e.type === 'slide'), false, 'a short run stops without sliding');
  const stop = runThenRelease({ x: 0, y: 0 });
  assert.ok(stop.log.some((e) => e.type === 'slide'), 'braking out of a long sprint starts a slide');
  const end = stop.log.find((e) => e.type === 'slideEnd');
  assert.ok(end && end.x1 - end.x0 > 0.8, `the slide carries the player on (${end && (end.x1 - end.x0).toFixed(2)} m)`);
  assert.equal(stop.p.slide, false, 'the slide ends');
  const back = runThenRelease({ x: -1, y: 0 });
  assert.equal(back.log.some((e) => e.type === 'slide'), false, 'a hard reversal plants and pushes off');
});

// ---------------------------------------------------------------- net cords
// A ball from the near baseline crossing the net at `clear` metres above the tape.
function crossing(clear, x = 0.5, hitId = 1) {
  const b = createBall();
  const from = { x, y: 1, z: 10 };
  const v = planShot(from, x, -9, { speed: 20 });
  lowerOverNet(from, v, clear);
  Object.assign(b, from, { vx: v.vx, vy: v.vy, vz: v.vz, hitId });
  const events = [];
  for (let i = 0; i < 240 && b.z > -11.9; i++) stepBall(b, BALL.fixedDt, events);
  return { b, events };
}

test('balls clipping the tape sometimes trickle over, low ones go into the net', () => {
  assert.equal(crossing(0.2).events.some((e) => e.type === 'net' || e.type === 'netCord'), false, 'clear of the tape');
  const low = crossing(-0.15).events.find((e) => e.type === 'net');
  assert.ok(low && !low.cord, 'well below the tape is the mesh');
  let over = 0, back = 0;
  for (let id = 0; id < 60; id++) {
    const { events, b } = crossing(0.005 - (id % 5) * 0.006, (id % 7) - 3, id);
    if (events.some((e) => e.type === 'netCord')) {
      over++;
      assert.ok(events.some((e) => e.type === 'bounce' && e.z < 0), 'a cord that goes over lands on the far side');
      assert.ok(Math.abs(b.vz) < 20, 'and has lost pace');
    } else if (events.some((e) => e.type === 'net' && e.cord)) back++;
  }
  assert.ok(over > 10 && back > 5, `both outcomes happen (${over} over, ${back} back)`);
});

test('a prediction of a net cord matches what the real ball does', () => {
  for (let id = 0; id < 30; id++) {
    const a = createBall();
    const from = { x: 0.3 * id - 4, y: 1, z: 10 };
    const v = planShot(from, from.x, -9, { speed: 20 });
    lowerOverNet(from, v, 0.01 - (id % 4) * 0.008);
    Object.assign(a, from, { vx: v.vx, vy: v.vy, vz: v.vz, hitId: id });
    const sim = copyBall(createBall(), a);
    const ea = [], es = [];
    for (let i = 0; i < 200; i++) { stepBall(a, BALL.fixedDt, ea); stepBall(sim, BALL.fixedDt, es); }
    assert.deepEqual(es.map((e) => e.type), ea.map((e) => e.type));
  }
});

test('a serve that clips the net and lands in the box is a let, replayed with no fault', () => {
  let found = null;
  for (let id = 0; id < 80 && !found; id++) {
    const g = createGame({ rng: seededRng(2), firstServer: 0 });
    g.start();
    const fromRight = serveFromRight(g.match);
    const tx = inServiceBox(-2.2, -4.5, 0, fromRight) ? -2.2 : 2.2;
    const b = g.ball;
    const from = { x: -tx * 0.3, y: 2.7, z: 12.2 };
    const v = planShot(from, tx, -4.5, { speed: 22, margin: 0.1 });
    lowerOverNet(from, v, 0.006 - (id % 6) * 0.005);
    Object.assign(b, from, { vx: v.vx, vy: v.vy, vz: v.vz, hitId: id, bounces: 0, lastHitter: 0, inPlay: true, isServe: true, visible: true, letPending: false });
    g.state = 'rally';
    g.events.length = 0;
    const types = [];
    for (let i = 0; i < 240 && g.state === 'rally'; i++) {
      g.step(BALL.fixedDt, null);
      for (const e of g.events) types.push(e.type);
      g.events.length = 0;
    }
    if (types.includes('let')) found = { types, g };
  }
  assert.ok(found, 'some cord serve lands in the box');
  assert.equal(found.types.includes('fault'), false, 'a let is not a fault');
  assert.equal(found.g.match.serveNumber, 1, 'still the first serve');
  assert.deepEqual(found.g.match.points ?? [0, 0], [0, 0], 'no point is played');
});

// ---------------------------------------------------------------- surfaces
test('grass bounces lowest and fastest, clay highest and slowest, hard in between', () => {
  const after = (surface) => {
    const b = createBall();
    b.court = SURFACES[surface];
    Object.assign(b, { y: 1, vy: -6, vz: -20, spin: 'flat' });
    stepBall(b, 0.2, null);
    return { up: b.vy, pace: -b.vz };
  };
  const clay = after('clay'), grass = after('grass'), hard = after('hard');
  assert.ok(grass.up < hard.up && hard.up < clay.up, 'bounce height: grass < hard < clay');
  assert.ok(grass.pace > hard.pace && hard.pace > clay.pace, 'pace kept: grass > hard > clay');
});

test('a game on each surface uses that surface; slides are shortest on hard courts', () => {
  const slide = (surface) => {
    const g = createGame({ rng: seededRng(4), surface, firstServer: 1 });
    assert.equal(g.surface, surface);
    assert.equal(g.ball.court, SURFACES[surface]);
    g.start();
    g.state = 'pointOver';
    const p = g.players[0];
    Object.assign(p, { x: -6, z: 13, vx: 0, vz: 0 });
    for (let i = 0; i < 240; i++) { g.timer = 9; g.step(BALL.fixedDt, { x: 1, y: 0 }); }
    g.events.length = 0;
    let len = 0;
    for (let i = 0; i < 240; i++) {
      g.timer = 9; g.step(BALL.fixedDt, { x: 0, y: 0 });
      for (const e of g.events) if (e.type === 'slideEnd') len = e.x1 - e.x0;
      g.events.length = 0;
    }
    return len;
  };
  const clay = slide('clay'), grass = slide('grass'), hard = slide('hard');
  assert.ok(clay > grass && grass > hard && hard > 0, `slide length clay ${clay.toFixed(2)} > grass ${grass.toFixed(2)} > hard ${hard.toFixed(2)}`);
});

// ---------------------------------------------------------------- player profile
test('player names are cleaned and profiles reject unknown values', () => {
  assert.equal(cleanName('  ace   maker!!  '), 'ACE MAKER');
  assert.equal(cleanName('<b>x</b>'), 'BXB');
  assert.equal(cleanName(''), DEFAULT_PROFILE.name);
  assert.equal(cleanName('A'.repeat(40)).length, 14);
  const p = sanitize({ name: 'k. day', shirt: 0x123456, hairStyle: 'mohawk', headwear: 'cap', skin: PALETTE.skin[0] });
  assert.equal(p.name, 'K. DAY');
  assert.equal(p.shirt, DEFAULT_PROFILE.shirt, 'a colour not on the palette falls back');
  assert.equal(p.hairStyle, DEFAULT_PROFILE.hairStyle);
  assert.equal(p.headwear, 'cap');
  assert.equal(p.skin, PALETTE.skin[0]);
});

test('the CPU opponent has an invented name and never wears the player\'s shirt colour', () => {
  const rng = seededRng(12);
  for (let i = 0; i < 200; i++) {
    const me = randomProfile(rng);
    const cpu = cpuOpponent(me, rng);
    assert.ok(CPU_NAMES.includes(cpu.name), `${cpu.name} comes from the invented list`);
    assert.notEqual(cpu.shirt, me.shirt);
  }
});

// ---------------------------------------------------------------- split step
test('players split-step only when set, not on every shot', () => {
  let splits = 0, swings = 0, bad = 0;
  playPoints(createGame, {
    difficulty: 'normal', profile: 'solid', seed: 21, points: 120,
    onEvent(e, g) {
      if (e.type === 'hit') swings++;
      if (e.type !== 'split') return;
      splits++;
      const p = g.players[e.side];
      // checked right after the step that emitted it, so allow for one step of movement
      if (p.action !== 'ready' || p.slide || Math.hypot(p.vx, p.vz) > 2.2 + 0.6) bad++;
    },
  });
  assert.equal(bad, 0, 'nobody split-steps mid-stroke, mid-slide or at a sprint');
  assert.ok(splits > swings * 0.3, `split steps still happen often (${splits} for ${swings} shots)`);
  assert.ok(splits < swings * 0.95, `but not on every shot (${splits} for ${swings} shots)`);
});

// ---------------------------------------------------------------- long run with invariants
test('several hundred points of play keep the rules and score consistent', () => {
  // with a perfect line judge, so every call can be checked against the rules
  const saved = { ...CALLS };
  CALLS.missRate = 0; CALLS.cpuHopeful = 0;
  let totalFaults = 0;
  for (const [difficulty, profile, seed] of [['easy', 'casual', 11], ['normal', 'solid', 12], ['hard', 'sharp', 13]]) {
    let m = null;
    let lastHit = null; // { side, serve }
    let firstBounce = null;
    let deuces = 0, games = 0;
    const where = () => `${difficulty}/${profile}`;
    const stats = playPoints(createGame, {
      difficulty, profile, seed, points: 300,
      onEvent(e, g) {
        if (e.type === 'matchStart') m = mirror(g.match.server);
        if (!m) m = mirror(g.match.server);
        switch (e.type) {
          case 'serveReady': {
            assert.equal(e.server, m.server, `${where()}: right player serves`);
            assert.equal(e.serveNumber, m.serveNumber, `${where()}: first or second serve`);
            const fromRight = (m.p[0] + m.p[1]) % 2 === 0;
            assert.equal(serveFromRight(g.match), fromRight);
            const s = g.players[m.server];
            assert.equal(s.x * s.right > 0, fromRight, `${where()}: serve side alternates each point`);
            assert.ok(Math.abs(s.z) > COURT.halfLength, `${where()}: server stands behind the baseline`);
            break;
          }
          case 'hit':
            lastHit = { side: e.side, serve: e.kind === 'serve' };
            firstBounce = null;
            break;
          case 'bounce':
            if (e.n === 1 && lastHit) firstBounce = { x: e.x, z: e.z };
            break;
          case 'fault':
            assert.equal(m.serveNumber, 1, `${where()}: a fault on a first serve gives a second`);
            m.serveNumber = 2;
            if (e.reason === 'out' && firstBounce) {
              assert.equal(inServiceBox(firstBounce.x, firstBounce.z, e.server, (m.p[0] + m.p[1]) % 2 === 0), false);
            }
            break;
          case 'point': {
            assert.equal(e.server, m.server);
            if (e.reason === 'doubleFault') {
              assert.equal(m.serveNumber, 2, `${where()}: double fault only on a second serve`);
              assert.equal(e.winner, 1 - e.server);
            } else if (e.reason === 'out' && firstBounce && lastHit && !lastHit.serve) {
              assert.equal(inSingles(firstBounce.x, firstBounce.z, 1 - lastHit.side), false, `${where()}: out means out`);
              assert.equal(e.winner, 1 - lastHit.side, `${where()}: the hitter loses an out ball`);
            } else if (e.reason === 'double') {
              assert.equal(e.winner, lastHit.side, `${where()}: two bounces win for the hitter`);
              if (firstBounce) assert.equal(inSingles(firstBounce.x, firstBounce.z, 1 - lastHit.side), true);
            } else if (e.reason === 'net') {
              assert.equal(e.winner, 1 - lastHit.side);
            } else if (e.reason === 'ace') {
              assert.equal(e.winner, e.server);
            }
            if (m.p[0] >= 3 && m.p[1] >= 3 && m.p[0] === m.p[1]) deuces++;
            const gameDone = mirrorPoint(m, e.winner);
            if (gameDone) games++;
            assert.equal(e.game, gameDone, `${where()}: game flag`);
            assert.deepEqual(g.match.points, m.p, `${where()}: points`);
            assert.deepEqual(g.match.games, m.g, `${where()}: games`);
            assert.equal(g.match.server, m.server, `${where()}: server alternates each game`);
            assert.equal(g.match.over, m.over, `${where()}: set end`);
            assert.equal(g.match.tiebreak, m.tb, `${where()}: tiebreak`);
            assert.equal(e.set, m.over);
            assert.equal(!!e.ends, m.ends, `${where()}: change of ends`);
            lastHit = null;
            firstBounce = null;
            break;
          }
          case 'matchOver':
            assert.equal(e.winner, m.winner);
            m = null;
            break;
          default:
        }
      },
    });
    assert.equal(stats.stuck, false, `${where()}: play never stalls`);
    assert.equal(stats.points, 300);
    assert.ok(games >= 30, `${where()}: games change (${games})`);
    assert.ok(stats.matches >= 1, `${where()}: at least one full set completes`);
    assert.ok(deuces >= 1, `${where()}: deuce comes up`);
    totalFaults += stats.faults; // the sharp bot can go a whole run without one
    assert.ok(stats.reasons['cpu wins: out'] || stats.reasons['human wins: out'], `${where()}: out balls`);
    assert.ok(stats.human > 0 && stats.cpu > 0, `${where()}: both players win points`);
  }
  assert.ok(totalFaults >= 1, 'faults happen');
  Object.assign(CALLS, saved);
});

test('line judge errors and challenges keep the score consistent', () => {
  // a very fallible line judge and a CPU that challenges every wrong call against it
  const saved = { ...CALLS };
  Object.assign(CALLS, { close: 0.4, missRate: 0.9, cpuWrong: 1, cpuHopeful: 0.2 });
  try {
    let atStart = null, open = null, results = 0, overturned = 0, replays = 0;
    let lost = 0, game = null;
    const stats = playPoints(createGame, {
      difficulty: 'normal', profile: 'solid', seed: 21, points: 250,
      onStep(g) { game = g; },
      onEvent(e, g) {
        if (e.type === 'serveReady') atStart = { points: g.match.points.slice(), games: g.match.games.slice(), serveNumber: g.match.serveNumber };
        if (e.type === 'challenge') { assert.equal(open, null, 'one review at a time'); assert.equal(e.side, 1, 'only the CPU challenges here'); open = e; }
        if (e.type === 'challengeResult') {
          assert.ok(open, 'a verdict follows a challenge');
          open = null; results++;
          if (e.overturned) overturned++; else lost++;
          assert.equal(e.inside, e.margin >= 0, 'the verdict matches the ball mark');
          assert.equal(g.challenges[1], Math.max(0, 3 - lost), 'only unsuccessful challenges are used up');
        }
        if (e.type === 'replay') {
          replays++;
          assert.deepEqual(g.match.points, atStart.points, 'a replayed point restores the score');
          assert.deepEqual(g.match.games, atStart.games);
        }
        if (e.type === 'matchStart') lost = 0;
      },
    });
    assert.equal(stats.stuck, false, 'play never stalls');
    assert.ok(results >= 3, `challenges happen (${results})`);
    assert.ok(overturned >= 1, 'some calls are overturned');
    assert.ok(game.challenges[1] >= 0);
    void replays;
  } finally { Object.assign(CALLS, saved); }
});

test('match statistics add up', () => {
  // the first complete match
  const reasons = {};
  let s = null, last = null;
  const st = playPoints(createGame, {
    difficulty: 'normal', profile: 'solid', seed: 31, points: 200,
    onEvent(e, game) {
      if (s) return;
      // a point replayed after a challenge is taken back, stats and all
      if (e.type === 'replay') { reasons[last]--; return; }
      if (e.type !== 'point') return;
      last = e.reason;
      reasons[e.reason] = (reasons[e.reason] || 0) + 1;
      if (e.set) s = JSON.parse(JSON.stringify(game.stats));
    },
  });
  assert.ok(s, 'a match was completed');
  const total = Object.values(reasons).reduce((a, b) => a + b, 0);
  assert.ok(st.points > 0);
  assert.equal(s.points[0] + s.points[1], total, 'points won add up to points played this match');
  assert.equal(s.aces[0] + s.aces[1], reasons.ace || 0, 'aces');
  assert.equal(s.doubleFaults[0] + s.doubleFaults[1], reasons.doubleFault || 0, 'double faults');
  assert.equal(s.winners[0] + s.winners[1], reasons.double || 0, 'winners');
  const errors = (reasons.out || 0) + (reasons.net || 0);
  assert.equal(s.unforced[0] + s.unforced[1] + s.forced[0] + s.forced[1], errors, 'every out or net ball is an error');
  for (const i of [0, 1]) {
    assert.ok(s.firstFaults[i] <= s.firstServes[i], 'first serve faults within first serves');
    assert.ok(s.firstWon[i] <= s.firstServes[i] - s.firstFaults[i]);
    assert.ok(s.secondWon[i] <= s.secondPlayed[i]);
    assert.ok(s.bpWon[i] <= s.bpChances[i]);
    assert.ok(s.distance[i] > 0, 'both players run');
  }
  assert.ok(s.fastestServe[0] > 100 && s.fastestServe[1] > 100, 'serve speeds recorded');
  assert.ok(s.longestRally >= 2);
});

test('tournaments: a draw of eight, three rounds, a champion', async () => {
  const { createTournament, nextOpponent, recordResult, levelFor, roundName, bracket } = await import('../src/tournament.js');
  for (const seed of [1, 2, 3, 4]) {
    const t = createTournament({ eventId: 'ashbridge', difficulty: 'normal', gamesToWin: 3, playerName: 'L. MARLOW', seed });
    assert.equal(t.surface, 'grass');
    assert.equal(new Set(t.entrants.map((e) => e.name)).size, 8, 'eight different players');
    assert.equal(t.entrants.filter((e) => !e.cpu).length, 1, 'the player is in the draw once');
    // win every match
    const seen = new Set();
    for (let r = 0; r < 3; r++) {
      assert.equal(roundName(t), ['QUARTER-FINAL', 'SEMI-FINAL', 'FINAL'][r]);
      assert.equal(levelFor(t), r === 2 ? 'hard' : 'normal', 'the final is a level up');
      const opp = nextOpponent(t);
      assert.ok(opp && opp.cpu && !seen.has(opp.name), 'a new CPU opponent each round');
      seen.add(opp.name);
      recordResult(t, true, [3, 1]);
    }
    assert.equal(t.status, 'won');
    assert.equal(nextOpponent(t), null);
    const b = bracket(t);
    assert.deepEqual(b.map((r) => r.matches.length), [4, 2, 1]);
    assert.ok(b.every((r) => r.matches.every((m) => m.winner)), 'every match has a result');
    // lose in the semi-final: the draw is still played out
    const u = createTournament({ eventId: 'porto', difficulty: 'easy', gamesToWin: 6, playerName: 'L. MARLOW', seed: seed + 10 });
    recordResult(u, true, [6, 2]);
    recordResult(u, false, [4, 6]);
    assert.equal(u.status, 'lost');
    assert.ok(bracket(u)[2].matches[0].winner, 'the final was simulated');
    assert.deepEqual(JSON.parse(JSON.stringify(u)), u, 'a tournament is plain data (saved and resumed)');
  }
});

test('career: a whole career from fourteen to retirement, with the story', async () => {
  const C = await import('../src/career.js');
  const S = await import('../src/story.js');
  const { AI } = await import('../src/config.js');
  // opponents get stronger with rating, within the game's limits
  const lv = [20, 35, 55, 75, 95].map((r) => C.levelForRating(r));
  for (let i = 1; i < lv.length; i++) {
    assert.ok(lv[i].speed >= lv[i - 1].speed && lv[i].errorRate <= lv[i - 1].errorRate, 'stronger with rating');
  }
  assert.equal(lv[2].speed, AI.levels.normal.speed, 'rating 55 is the Normal level');
  for (const seed of [11, 12]) {
    const c = C.createCareer({ name: 'L. MARLOW', seed });
    S.storyIntro(c);
    const names = c.players.map((p) => p.name);
    assert.equal(new Set(names).size, names.length, 'invented names are all different');
    assert.ok(!names.some((n) => CPU_NAMES.includes(n) && n === 'L. MARLOW'));
    assert.equal(c.you.age, 14);
    assert.ok(C.rankings(c, 'junior').length > 60 && C.rankings(c, 'pro').length >= 128, 'both tours are full');
    let guard = 0, sawPro = false, sawDecision = false;
    while (!c.you.retired && guard++ < 4000) {
      while (c.story.queue.length) {
        const card = c.story.queue[0];
        assert.ok(card.text && !card.text.includes('{') && !card.text.includes('—'), 'story text is filled in, no em dashes');
        if (card.choices) S.choose(c, 0); else S.dismiss(c);
      }
      if (c.pending) { sawDecision = true; assert.equal(c.you.age, 18); C.turnPro(c); S.storyAfter(c); continue; }
      if (c.current) {
        const m = C.nextMatch(c);
        assert.ok(m && m.opponent.name && m.level.speed > 0);
        C.recordMatch(c, null);
        S.storyAfter(c);
        continue;
      }
      const evs = C.thisWeek(c).filter((e) => C.entryFor(c, e).ok);
      if (!evs.length || c.week % 5 === 4) C.restWeek(c);
      else assert.ok(C.enterEvent(c, evs[evs.length - 1].id));
      S.storyAfter(c);
      if (c.you.stage === 'pro') sawPro = true;
      if (c.current) assert.equal(c.current.draw.entrants.filter((id) => id === 0).length, 1, 'you are in the draw once');
    }
    assert.ok(sawDecision && sawPro, 'the junior years end in the decision, then the pro tour');
    assert.ok(c.you.retired && c.you.age >= 30 && c.you.age <= 36);
    assert.equal(c.you.history.length, c.you.age - 14, "one season per year of age");
    assert.ok(C.rankings(c, 'pro').length >= 120 && C.rankings(c, 'pro').length <= 140, 'the tour stays its size');
    assert.ok(JSON.stringify(c).length < 200000, 'the save stays small');
    assert.deepEqual(JSON.parse(JSON.stringify(c)), c, 'a career is plain data');
  }
});

test('the landing marker predicts exactly where the CPU\'s shots bounce', async () => {
  const { copyBall: copy, stepBall: step, createBall: make } = await import('../src/ball.js');
  const ghost = make(), ev = [];
  const predict = (b) => {
    copy(ghost, b);
    for (let t = 0; t < 4; t += BALL.fixedDt) {
      ev.length = 0;
      step(ghost, BALL.fixedDt, ev);
      const e = ev.find((x) => x.type === 'bounce');
      if (e) return e;
    }
    return null;
  };
  let pending = null, hit = -1, checked = 0, worst = 0;
  for (const [surface, venue] of [['clay'], ['grass'], ['hard', 'club']]) { // the club has wind
    playPoints(createGame, {
      difficulty: 'normal', profile: 'solid', seed: 5, points: 40, surface, venue,
      onStep: (g) => {
        const b = g.ball;
        if (b.inPlay && b.lastHitter === 1 && b.bounces === 0 && b.hitId !== hit) { hit = b.hitId; pending = { id: b.hitId, at: predict(b) }; }
      },
      onEvent: (e, g) => {
        if (e.type !== 'bounce' || !pending || g.ball.hitId !== pending.id || g.ball.bounces !== 1) return;
        assert.ok(pending.at, 'a bounce was predicted');
        const d = Math.hypot(e.x - pending.at.x, e.z - pending.at.z);
        worst = Math.max(worst, d);
        checked++;
        pending = null;
      },
    });
  }
  assert.ok(checked > 40, `checked ${checked} bounces`);
  assert.ok(worst < 0.01, `predictions within 1 cm (worst ${worst.toFixed(4)} m)`);
});

test('balls come off the club fences and stadium walls instead of passing through', async () => {
  const { WALLS, CLUB, ARENA } = await import('../src/config.js');
  const run = (walls, from, v, seconds = 3) => {
    const b = createBall();
    Object.assign(b, from, v, { walls, visible: true });
    const ev = [], all = [];
    for (let t = 0; t < seconds; t += BALL.fixedDt) { ev.length = 0; stepBall(b, BALL.fixedDt, ev); all.push(...ev); }
    return { b, walls: all.filter((e) => e.type === 'wall') };
  };
  // a long ball into the back fence at the club
  let r = run(WALLS.club, { x: 0, y: 1.2, z: -15 }, { vx: 0, vy: 2, vz: -30 });
  assert.equal(r.walls.length >= 1, true, 'hits the fence');
  assert.equal(r.walls[0].kind, 'fence');
  assert.ok(r.b.z > ARENA.backWallZ, 'stays inside the fence');
  // a wide ball into the side fence
  r = run(WALLS.club, { x: 6, y: 1, z: 2 }, { vx: 25, vy: 3, vz: 3 });
  assert.ok(r.walls.length >= 1 && r.b.x < CLUB.fenceX, 'side fence');
  // a ball high over the fence flies on
  r = run(WALLS.club, { x: 0, y: 6, z: 15 }, { vx: 0, vy: 6, vz: 20 }, 1);
  assert.equal(r.walls.length, 0, 'over the top');
  // the stadium's back wall stops it; above the low side boards it carries on into the stands
  r = run(WALLS.stadium, { x: 0, y: 1.2, z: -15 }, { vx: 0, vy: 2, vz: -30 });
  assert.ok(r.walls.length >= 1 && r.b.z > ARENA.backWallZ, 'stadium back wall');
  r = run(WALLS.stadium, { x: 5, y: 3, z: 0 }, { vx: 25, vy: 4, vz: 0 }, 0.6);
  assert.equal(r.walls.length, 0, 'over the side boards');
});

test('ball kids fetch dead balls, go round the net, feed the server, and leave balls in the stands alone', async () => {
  const THREE = await import('three');
  const { createBallKids } = await import('../src/ballkids.js');
  const { WALLS, ARENA } = await import('../src/config.js');
  const scene = new THREE.Scene();
  const fig = () => { const o = new THREE.Object3D(); const hand = new THREE.Object3D(); o.add(hand); return { object3d: o, leftHand: hand, setPose() {} }; };
  const kids = [-1, 1].map((s) => ({ fig: fig(), home: [s * 7.05, 1.15], ry: 0, homePose: {} }));
  // and the corner kids at each end
  for (const [x, z] of [[-8.6, -18.6], [8.6, -18.6], [-8.6, 17.4], [8.6, 17.4]]) kids.push({ fig: fig(), home: [x, z], ry: 0, homePose: {}, baseline: true });
  const bk = createBallKids(scene, kids, () => new THREE.Mesh());
  bk.setVenue(WALLS.stadium, { x: 9.3, zMin: ARENA.backWallZ + 0.3, zMax: 17 });
  const base = { spin: 'flat', lift: 0, bounces: 2, lastHitter: 0, hitId: 1, inPlay: false, visible: true, y: 0.033, vy: 0, vx: 0, vz: 0 };
  bk.spawn({ ...base, x: -3, z: -2.5 }); // just over the net on the far side, left: the near net kid goes round the post
  bk.spawn({ ...base, x: 0, y: 4, z: 3, vx: 30, vy: 3 }); // over the side boards into the stands
  let crossedAtPost = true, maxDist = 0;
  for (let t = 0; t < 14; t += 1 / 60) {
    bk.update(1 / 60);
    const k = kids[0].fig.object3d.position;
    // crossing the net line only outside the net posts
    if (Math.abs(k.z) < 0.1 && Math.abs(k.x) < 6.6) crossedAtPost = false;
    maxDist = Math.max(maxDist, Math.hypot(k.x + 7.05, k.z - 1.15));
  }
  assert.ok(maxDist > 4, 'the left kid ran out to the far-side ball');
  assert.ok(crossedAtPost, 'and went round the net post, not through the net');
  const k = kids[0].fig.object3d.position;
  assert.ok(Math.hypot(k.x + 7.05, k.z - 1.15) < 0.1, 'and came back to the post');
  assert.equal(scene.children.length, 0, 'the fetched ball is pocketed, the one in the stands is let go');
  const k2 = kids[1].fig.object3d.position;
  assert.ok(Math.hypot(k2.x - 7.05, k2.z - 1.15) < 0.1, 'nobody chased the ball into the stands');
  // a deep ball in the far right corner goes to the far right corner kid, not a net kid
  bk.spawn({ ...base, x: 7, z: -17 });
  let cornerRan = 0, netRan = 0;
  for (let t = 0; t < 8; t += 1 / 60) {
    bk.update(1 / 60);
    const c = kids[3].fig.object3d.position, n = kids[1].fig.object3d.position;
    cornerRan = Math.max(cornerRan, Math.hypot(c.x - 8.6, c.z + 18.6));
    netRan = Math.max(netRan, Math.hypot(n.x - 7.05, n.z - 1.15));
  }
  assert.ok(cornerRan > 1 && netRan < 0.01, 'the corner kid fetched it');
  // feeding: the near-end kid on the server's side bounces a ball over, which then disappears
  assert.ok(bk.feed(2, 12.4));
  assert.equal(scene.children.length, 1, 'a ball on its way to the server');
  for (let t = 0; t < 2; t += 1 / 60) bk.update(1 / 60);
  assert.equal(scene.children.length, 0, 'caught by the server');
});

test('ball kids: a ball in the far half near the net goes to a far-side net kid', async () => {
  const THREE = await import('three');
  const { createBallKids } = await import('../src/ballkids.js');
  const { WALLS, ARENA } = await import('../src/config.js');
  const scene = new THREE.Scene();
  const fig = () => { const o = new THREE.Object3D(); const hand = new THREE.Object3D(); o.add(hand); return { object3d: o, leftHand: hand, setPose() {} }; };
  const spots = [[-7.05, 1.15], [7.05, 1.15], [-7.05, -1.15], [7.05, -1.15]];
  const kids = spots.map(([x, z]) => ({ fig: fig(), home: [x, z], ry: 0, homePose: {} }));
  const bk = createBallKids(scene, kids, () => new THREE.Mesh());
  bk.setVenue(WALLS.stadium, { x: 9.3, zMin: ARENA.backWallZ + 0.3, zMax: 17 });
  bk.spawn({ spin: 'flat', lift: 0, bounces: 2, lastHitter: 0, hitId: 1, inPlay: false, visible: true, x: 4, y: 0.033, z: -0.2, vx: 0, vy: 0, vz: 0 });
  const moved = kids.map(() => 0);
  for (let t = 0; t < 4; t += 1 / 60) {
    bk.update(1 / 60);
    kids.forEach((k, i) => { const p = k.fig.object3d.position; moved[i] = Math.max(moved[i], Math.hypot(p.x - k.home[0], p.z - k.home[1])); });
  }
  assert.ok(moved[3] > 1 && moved[1] < 0.01, 'the far-side net kid on that side fetched it, not the near one');
});

test('reactions: every one plays out, and a thrown racket lands on the court and comes back for the next point', async () => {
  const THREE = await import('three');
  const { createCharacter, EMOTES } = await import('../src/human.js');
  // the racket's strings are drawn on a canvas: a stand-in that accepts any drawing call
  const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop() {} })), set: (t, k, v) => { t[k] = v; return true; } });
  globalThis.document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
  const scene = new THREE.Scene();
  const ch = createCharacter({});
  scene.add(ch.object3d);
  const s = { x: 0, z: 12.5, vx: 0, vz: 0, facing: Math.PI, action: 'ready', actionT: 0 };
  for (const name of Object.keys(EMOTES)) {
    ch.endEmote();
    ch.emote(name);
    assert.equal(ch.emoting, name);
    for (let t = 0; t < EMOTES[name].dur + 0.2; t += 1 / 60) ch.update(1 / 60, s);
    assert.equal(ch.emoting, null, `${name} ends by itself`);
    for (const [k, v] of Object.entries(ch.lastPose)) assert.ok(Number.isFinite(v), `${name}: ${k} is a number`);
  }
  // the racket: thrown, lands, stays down until the next point
  ch.endEmote();
  let downs = 0;
  ch.onEmoteEvent((e) => { if (e.type === 'racketDown') downs++; });
  ch.emote('throw');
  for (let t = 0; t < 2.5; t += 1 / 60) ch.update(1 / 60, s);
  const lying = scene.children.find((o) => o !== ch.object3d);
  assert.ok(lying, 'a racket lies on the court');
  assert.ok(lying.position.y < 0.1, 'on the ground');
  assert.equal(downs, 1, 'one clatter as it lands');
  ch.endEmote();
  assert.equal(scene.children.length, 1, 'picked up for the next point');
  // moving off cuts a reaction short
  ch.emote('arms');
  ch.update(1 / 60, { ...s, vx: 3 });
  assert.equal(ch.emoting, null);
});

// One full set against the bot, with everything between points watched.
function watchSet(seed = 5) {
  const rng = seededRng(seed);
  const g = createGame({ difficulty: 'normal', rng, gamesToWin: 6, setsToWin: 2 });
  const bot = createBot('solid', rng);
  g.start();
  const log = [], seats = [];
  let games = 0;
  for (let i = 0; i < 120 * 60 * 40 && g.state !== 'matchOver' && (g.match.sets[0] + g.match.sets[1] < 1 || g.state !== 'serveReady'); i++) {
    g.step(BALL.fixedDt, bot.think(g));
    if (g.state === 'changeover' && g.breakInfo.phase === 'sit' && g.breakInfo.t > 2) {
      seats.push(g.players.map((p) => ({ x: p.x, z: p.z, action: p.action })));
    }
    for (const e of g.events) {
      if (e.type === 'point' && e.game) games++;
      log.push({ ...e, games, state: g.state, mood: g.players.map((p) => p.mood) });
    }
    g.events.length = 0;
  }
  return { g, log, seats };
}

test('changeovers: to the benches after odd games (not the first), and at the set break', () => {
  const { log, seats } = watchSet();
  const games = log.filter((e) => e.type === 'point' && e.game);
  assert.ok(games.length >= 6, 'a set was played');
  for (const e of games) {
    const total = e.set ? null : e.games; // games so far in this set (the first set)
    const want = e.set ? 'set' : total % 2 === 1 && total !== 1 ? 'changeover' : null;
    assert.equal(e.sit, want, `after game ${e.games}: ${e.sit}`);
  }
  const breaks = log.filter((e) => e.type === 'changeover');
  assert.equal(breaks.length, games.filter((e) => e.sit).length, 'every one is taken');
  // each goes walk, seated, stand up, and the next point is set up
  for (const b of breaks) {
    const after = log.slice(log.indexOf(b));
    const order = ['seated', 'standUp', 'serveReady'].map((t) => after.findIndex((e) => e.type === t));
    assert.ok(order[0] > 0 && order[1] > order[0] && order[2] > order[1], 'seated, up, then the next serve');
  }
  // sitting on their own bench, either side of the umpire's chair
  assert.ok(seats.length > 0);
  for (const s of seats) {
    assert.ok(s.every((p) => p.action === 'sit' && Math.abs(p.x + 8.6) < 0.05));
    assert.ok(s[0].z > 2.5 && s[1].z < -2.5);
  }
});

test('a changeover can be skipped straight to the next point', () => {
  const rng = seededRng(2);
  const g = createGame({ difficulty: 'normal', rng });
  g.start();
  g._startBreak('changeover');
  for (let i = 0; i < 60; i++) g.step(BALL.fixedDt, null);
  assert.equal(g.state, 'changeover');
  assert.ok(g.players[0].action === 'walk');
  g.step(BALL.fixedDt, { x: 0, y: 0, drive: true, flat: false, slice: false, lob: false });
  assert.equal(g.state, 'serveReady');
  assert.ok(g.events.some((e) => e.type === 'breakSkipped'));
});

test('new balls after the first 7 games, then every 9', () => {
  const m = [];
  const rng = seededRng(11);
  const g = createGame({ difficulty: 'hard', rng, gamesToWin: 6, setsToWin: 3 });
  const bot = createBot('sharp', rng);
  g.start();
  let games = 0;
  for (let i = 0; i < 120 * 60 * 90 && g.state !== 'matchOver' && games < 17; i++) {
    g.step(BALL.fixedDt, bot.think(g));
    for (const e of g.events) if (e.type === 'point' && e.game) { games++; if (e.newBalls) m.push(games); }
    g.events.length = 0;
  }
  assert.ok(games >= 17, `games played: ${games}`);
  assert.deepEqual(m, [7, 16]);
});

test('momentum: a run of points lifts the winner and weighs on the loser, then fades', () => {
  const { log } = watchSet(8);
  const points = log.filter((e) => e.type === 'point');
  for (const e of points) assert.ok(Math.abs(e.mood[0]) <= 1 && Math.abs(e.mood[1]) <= 1);
  // after any three points in a row to one side, that side is up and the other down
  let checked = 0;
  for (let k = 2; k < points.length; k++) {
    const w = points[k].winner;
    if (points[k - 1].winner === w && points[k - 2].winner === w) {
      assert.ok(points[k].mood[w] > points[k - 3 >= 0 ? k - 3 : 0].mood[w] + 0.1 || points[k].mood[w] > 0.3, 'the winner rises');
      assert.ok(points[k].mood[w] > points[k].mood[1 - w], 'and is above the loser');
      checked++;
    }
  }
  assert.ok(checked > 3, 'runs were seen');
  assert.ok(points.some((e) => e.roll >= 0), 'someone went on a roll');
});

test('after a long rally the CPU may walk back for its towel, and is in place for the next point', () => {
  const rng = seededRng(6);
  const g = createGame({ difficulty: 'hard', rng });
  const bot = createBot('sharp', rng);
  g.start();
  let towels = 0, wiped = false, readyAfter = 0;
  for (let i = 0; i < 120 * 60 * 20 && towels < 2 && g.state !== 'matchOver'; i++) {
    g.step(BALL.fixedDt, bot.think(g));
    if (g.players[1].action === 'towel') {
      wiped = true;
      assert.ok(Math.abs(g.players[1].z) > 16 && Math.abs(g.players[1].x) > 7, 'at the back corner');
    }
    for (const e of g.events) {
      if (e.type === 'towel') towels++;
      if (e.type === 'serveReady' && wiped) { readyAfter++; assert.equal(g.players[1].towel, null); }
    }
    g.events.length = 0;
  }
  assert.ok(towels >= 1 && wiped && readyAfter >= 1, `towel trips: ${towels}`);
});

test('running: an ordinary jog, a sprint with Shift that is quicker and tires more', () => {
  const run = (sprint) => {
    const g = createGame({ rng: seededRng(1) });
    g.start();
    // put the point in play and keep the ball out of the way: just a run across the court
    g.state = 'rally';
    g.ball.inPlay = false; g.ball.visible = false;
    const p = g.players[0];
    p.x = -4; p.z = 12; p.stamina = 1; p.action = 'ready';
    let top = 0;
    for (let i = 0; i < 120 * 1.3; i++) {
      g.step(BALL.fixedDt, { x: 1, y: 0, drive: false, flat: false, slice: false, lob: false, challenge: false, sprint });
      top = Math.max(top, Math.hypot(p.vx, p.vz));
    }
    return { top, used: 1 - p.stamina };
  };
  const jog = run(false), sprint = run(true);
  assert.ok(Math.abs(sprint.top - PLAYER.speed) < 0.15, `sprint top ${sprint.top}`);
  assert.ok(Math.abs(jog.top - PLAYER.speed * PLAYER.jog) < 0.15, `jog top ${jog.top}`);
  assert.ok(sprint.used > jog.used * 1.8, `sprinting tires more: ${sprint.used} vs ${jog.used}`);
});

test('the CPU jogs to near balls and sprints to far ones', () => {
  const rng = seededRng(12);
  const g = createGame({ difficulty: 'normal', rng });
  const bot = createBot('solid', rng);
  g.start();
  let sprintSteps = 0, jogMax = 0, sprintMax = 0;
  for (let i = 0; i < 120 * 120; i++) {
    g.step(BALL.fixedDt, bot.think(g));
    g.events.length = 0;
    const c = g.players[1], v = Math.hypot(c.vx, c.vz);
    if (g.state !== 'rally' || c.action !== 'ready' || c.slide) continue;
    if (c.sprinting) { sprintSteps++; sprintMax = Math.max(sprintMax, v); } else jogMax = Math.max(jogMax, v);
  }
  assert.ok(sprintSteps > 100, 'it sprints');
  assert.ok(sprintMax > jogMax + 0.3, `sprinting is quicker: ${sprintMax} vs ${jogMax}`);
});

test('doubles: four players, partners serve in turn, the right player receives', () => {
  const rng = seededRng(4);
  const g = createGame({ difficulty: 'normal', rng, doubles: true, gamesToWin: 6 });
  const bot = createBot('solid', rng);
  g.start();
  assert.equal(g.players.length, 4);
  assert.deepEqual(g.players.map((p) => p.side), [0, 1, 0, 1]);
  const servers = [], hitters = new Set();
  let volleys = 0, games = 0;
  for (let i = 0; i < 120 * 60 * 30 && g.state !== 'matchOver'; i++) {
    if (g.state === 'serveReady' && g.timer === 0) {
      // the receiver is on the receiving side, diagonal from the server; partners at the net and service line
      const s = g.server, r = g.receiver;
      assert.notEqual(s.side, r.side);
      assert.ok(Math.sign(s.x) === -Math.sign(r.x), 'diagonal');
      const sm = g.players.find((p) => p.side === s.side && p !== s);
      assert.ok(Math.abs(sm.z) < 6, 'the server\'s partner is up at the net');
    }
    g.step(BALL.fixedDt, bot.think(g));
    for (const e of g.events) {
      if (e.type === 'hit') { hitters.add(e.idx); if (e.volley) volleys++; if (e.kind === 'serve' && servers.at(-1) !== e.idx) servers.push(e.idx); }
      if (e.type === 'point' && e.game) games++;
    }
    g.events.length = 0;
  }
  assert.ok(games >= 6, 'a set was played');
  const n = Math.min(8, servers.length);
  assert.ok(n >= 6, 'a service game each, and more');
  assert.deepEqual(servers.slice(0, n), [0, 1, 2, 3, 0, 1, 2, 3].slice(0, n), 'serve order: you, them, your partner, their partner');
  assert.equal(hitters.size, 4, 'everyone plays');
  assert.ok(volleys > 10, 'net play');
});

test('doubles: partners meet between points and touch hands', () => {
  const rng = seededRng(6);
  const g = createGame({ difficulty: 'normal', rng, doubles: true });
  const bot = createBot('solid', rng);
  g.start();
  const huddles = [0, 0];
  let points = 0;
  for (let i = 0; i < 60 * 60 * 20 && points < 12; i++) {
    g.step(BALL.fixedDt, bot.think(g));
    for (const e of g.events) {
      if (e.type === 'point') points++;
      if (e.type === 'huddle') {
        huddles[e.side]++;
        const a = g.players[e.a], b = g.players[e.b];
        assert.equal(a.side, b.side, 'partners');
        assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 1.45, 'side by side');
        assert.equal(g.state, 'pointOver');
      }
    }
    g.events.length = 0;
  }
  // (the other pair less often: their player sometimes goes for a towel instead)
  assert.ok(huddles[0] >= 8 && huddles[1] >= 4, `both pairs meet after points (${huddles})`);
});

test('doubles: partners keep apart and share the court', () => {
  const rng = seededRng(5);
  const g = createGame({ difficulty: 'normal', rng, doubles: true });
  const bot = createBot('solid', rng);
  g.start();
  let steps = 0, apart = Infinity, split = 0;
  for (let i = 0; i < 120 * 60 * 6 && g.state !== 'matchOver'; i++) {
    g.step(BALL.fixedDt, bot.think(g));
    g.events.length = 0;
    if (g.state !== 'rally') continue;
    steps++;
    for (const [a, b] of [[0, 2], [1, 3]]) {
      const p = g.players[a], q = g.players[b];
      apart = Math.min(apart, Math.hypot(p.x - q.x, p.z - q.z));
    }
    const [p, q] = [g.players[1], g.players[3]];
    if (Math.abs(Math.abs(p.z) - Math.abs(q.z)) > 3 || Math.abs(p.x - q.x) > 2.5) split++;
  }
  assert.ok(steps > 1000);
  assert.ok(apart >= 0.8, `closest partners: ${apart}`);
  assert.ok(split / steps > 0.8, 'the opponents cover different parts of the court');
});

test('doubles: the line is the doubles sideline after the serve', () => {
  const rng = seededRng(1);
  const g = createGame({ rng, doubles: true });
  g.start();
  // a rally ball from the far side landing in the near alley is good
  Object.assign(g.ball, { x: 4.8, y: 0.4, z: 8, vx: 0, vy: -3, vz: 2, inPlay: true, isServe: false, bounces: 0, lastHitter: 1, visible: true });
  g.state = 'rally';
  let out = false;
  for (let i = 0; i < 30; i++) { g.step(BALL.fixedDt, null); for (const e of g.events) if (e.type === 'point' && e.reason === 'out') out = true; g.events.length = 0; }
  assert.equal(out, false, 'in the alley is in');
  const s = createGame({ rng: seededRng(1) });
  s.start();
  Object.assign(s.ball, { x: 4.8, y: 0.4, z: 8, vx: 0, vy: -3, vz: 2, inPlay: true, isServe: false, bounces: 0, lastHitter: 1, visible: true });
  s.state = 'rally';
  let sOut = false;
  for (let i = 0; i < 30; i++) { s.step(BALL.fixedDt, null); for (const e of s.events) if (e.type === 'point' && e.reason === 'out') sOut = true; s.events.length = 0; }
  assert.equal(sOut, true, 'but out in singles');
});

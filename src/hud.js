// HTML overlay: scoreboard, centre message, timing label.
import { BALL, NAMES } from './config.js';
import { PALETTE, BUILDS, HAIR_STYLES, HEADWEAR, WRISTBANDS, BOTTOMS, cleanName } from './profile.js';

// The statistics table: the player's value, the stat, the opponent's value.
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function renderStats(el, data) {
  if (!el) return;
  if (!data) { el.innerHTML = ''; el.style.display = 'none'; return; }
  el.style.display = '';
  const rows = data.rows.map(([label, a, b]) => `<tr><td>${esc(a)}</td><th>${esc(label)}</th><td>${esc(b)}</td></tr>`).join('');
  el.innerHTML = `<table>
    <thead><tr><td>${esc(data.names[0])}</td><th>MATCH STATS</th><td>${esc(data.names[1])}</td></tr></thead>
    <tbody>${rows}</tbody></table>
    <div class="stats-foot">Longest rally ${data.longestRally} shots | Match time ${esc(data.time)}</div>`;
}

export function createHud(doc = document) {
  const rows = [...doc.querySelectorAll('.sb-row')];
  const powerEl = doc.getElementById('power'), powerFill = doc.getElementById('power-fill');
  const BALL_R = BALL.radius;
  const challengeBtn = doc.getElementById('challenge-btn'), challengeLeft = doc.getElementById('challenge-left');
  const review = doc.getElementById('review'), rvSvg = doc.getElementById('rv-svg');
  const rvVerdict = doc.getElementById('rv-verdict'), rvLine = doc.getElementById('rv-line');
  let challengeHandler = null, reviewTimer = 0;
  challengeBtn.addEventListener('click', () => { if (challengeHandler) challengeHandler(); challengeBtn.blur(); });
  const els = rows.map((row) => ({
    row,
    name: row.querySelector('.sb-nm'),
    ch: row.querySelector('.sb-ch'),
    sets: row.querySelector('.sb-sets'),
    games: row.querySelector('.sb-games'),
    points: row.querySelector('.sb-points'),
  }));
  const message = doc.getElementById('message');
  const messageMain = doc.getElementById('message-main');
  const messageSub = doc.getElementById('message-sub');
  const timing = doc.getElementById('timing');
  const menu = doc.getElementById('menu');
  const playButton = doc.getElementById('play');
  const levelButtons = [...doc.querySelectorAll('#menu-levels button')];
  let level = 'normal';
  let playHandler = null;
  doc.getElementById('menu-tour').textContent = NAMES.tour;
  for (const b of levelButtons) {
    b.addEventListener('click', () => {
      level = b.dataset.level;
      for (const o of levelButtons) o.classList.toggle('on', o === b);
    });
  }
  // court surface: picking one previews it behind the menu
  const surfaceButtons = [...doc.querySelectorAll('#menu-surfaces button')];
  let surface = 'clay';
  let surfaceHandler = null;
  const pickSurface = (name) => {
    surface = name;
    for (const o of surfaceButtons) o.classList.toggle('on', o.dataset.surface === name);
    if (surfaceHandler) surfaceHandler(name);
  };
  for (const b of surfaceButtons) b.addEventListener('click', () => pickSurface(b.dataset.surface));
  // venue: the stadium show court or the country club, previewed behind the menu
  const venueButtons = [...doc.querySelectorAll('#menu-venues button')];
  let venue = 'stadium', venueHandler = null;
  const pickVenue = (name) => {
    venue = name;
    for (const o of venueButtons) o.classList.toggle('on', o.dataset.venue === name);
    if (venueHandler) venueHandler(name);
  };
  for (const b of venueButtons) b.addEventListener('click', () => pickVenue(b.dataset.venue));
  // mode (exhibition or tournament), the tournament event, and the match length
  const modeButtons = [...doc.querySelectorAll('#menu-modes button')];
  const eventButtons = [...doc.querySelectorAll('#menu-events button')];
  const lengthButtons = [...doc.querySelectorAll('#menu-length button')];
  const eventsEl = doc.getElementById('menu-events'), surfacesEl = doc.getElementById('menu-surfaces');
  const bracketEl = doc.getElementById('bracket'), abandonButton = doc.getElementById('abandon');
  let mode = 'exhibition', eventId = 'porto', length = 6, sets = 1, modeHandler = null, abandonHandler = null;
  // singles or doubles (exhibition only for now)
  const formatButtons = [...doc.querySelectorAll('#menu-format button')];
  let format = 'singles';
  const pickFormat = (f) => {
    format = f;
    for (const o of formatButtons) o.classList.toggle('on', o.dataset.format === f);
    if (modeHandler) modeHandler({ mode, eventId, length, sets });
  };
  for (const b of formatButtons) b.addEventListener('click', () => pickFormat(b.dataset.format));
  const lengthText = (n, s) => (s > 1 ? `Best of ${2 * s - 1} sets, tiebreak at ${n}-${n}` : n <= 4 ? `Short set: first to ${n} games, tiebreak at ${n}-${n}` : `One set: first to ${n} games, tiebreak at ${n}-${n}`);
  const pickMode = (m) => {
    mode = m;
    for (const o of modeButtons) o.classList.toggle('on', o.dataset.mode === m);
    // only the settings that apply to this mode are shown
    doc.getElementById('row-surfaces').classList.toggle('hidden', m !== 'exhibition');
    doc.getElementById('row-format').classList.toggle('hidden', m !== 'exhibition');
    doc.getElementById('row-events').classList.toggle('hidden', m !== 'tournament');
    eventsEl.classList.remove('hidden');
    surfacesEl.classList.remove('hidden');
    // a career sets its own courts, opponents and match length
    for (const id of ['row-venues', 'row-levels', 'row-length']) doc.getElementById(id).classList.toggle('hidden', m === 'career');
    doc.getElementById('mn-career').classList.toggle('hidden', m !== 'career');
    menu.dataset.mode = m;
    if (modeHandler) modeHandler({ mode, eventId, length, sets });
  };
  const pickEvent = (id) => {
    eventId = id;
    for (const o of eventButtons) o.classList.toggle('on', o.dataset.event === id);
    if (modeHandler) modeHandler({ mode, eventId, length, sets });
  };
  // match length: games to win a set, and sets to win the match (best of 3 is 2)
  const pickLength = (n, s = 1) => {
    length = n; sets = s;
    for (const o of lengthButtons) o.classList.toggle('on', +o.dataset.len === n && +(o.dataset.sets || 1) === s);
    doc.getElementById('menu-foot').textContent = lengthText(n, s);
    if (modeHandler) modeHandler({ mode, eventId, length, sets });
  };
  for (const b of modeButtons) b.addEventListener('click', () => pickMode(b.dataset.mode));
  for (const b of eventButtons) b.addEventListener('click', () => pickEvent(b.dataset.event));
  for (const b of lengthButtons) b.addEventListener('click', () => pickLength(+b.dataset.len, +(b.dataset.sets || 1)));
  abandonButton.addEventListener('click', () => { if (abandonHandler) abandonHandler(); });
  playButton.addEventListener('click', () => { if (playHandler) playHandler({ level, surface, venue, mode, eventId, length, sets, format }); });
  // How to play: the controls, in a panel of their own
  const howtoEl = doc.getElementById('howto');
  const howtoOpen = doc.getElementById('howto-open');
  const showHowto = (on) => {
    howtoEl.classList.toggle('hidden', !on);
    if (on) doc.getElementById('howto-close').focus(); else howtoOpen.focus();
  };
  howtoOpen.addEventListener('click', () => showHowto(true));
  doc.getElementById('howto-close').addEventListener('click', () => showHowto(false));
  howtoEl.addEventListener('click', (e) => { if (e.target === howtoEl) showHowto(false); });
  doc.addEventListener('keydown', (e) => {
    if (howtoEl.classList.contains('hidden') || e.key !== 'Escape') return;
    e.stopImmediatePropagation();
    showHowto(false);
  }, true);
  // About: why the game exists, and thanks to everyone whose work it uses
  const aboutEl = doc.getElementById('about');
  const aboutOpen = doc.getElementById('about-open');
  const showAbout = (on) => {
    aboutEl.classList.toggle('hidden', !on);
    if (on) doc.getElementById('about-close').focus();
    else aboutOpen.focus();
  };
  aboutOpen.addEventListener('click', () => showAbout(true));
  doc.getElementById('about-close').addEventListener('click', () => showAbout(false));
  aboutEl.addEventListener('click', (e) => { if (e.target === aboutEl) showAbout(false); });
  doc.addEventListener('keydown', (e) => {
    if (aboutEl.classList.contains('hidden') || e.key !== 'Escape') return;
    e.stopImmediatePropagation();
    showAbout(false);
  }, true);
  const pauseEl = doc.getElementById('pause');
  const pauseButton = doc.getElementById('pause-btn');
  const resumeButton = doc.getElementById('resume');
  let pauseHandler = null, resumeHandler = null, quitHandler = null;
  pauseButton.addEventListener('click', () => { if (pauseHandler) pauseHandler(); });
  resumeButton.addEventListener('click', () => { if (resumeHandler) resumeHandler(); });
  doc.getElementById('quit').addEventListener('click', () => { if (quitHandler) quitHandler(); });
  const soundButton = doc.getElementById('sound');
  let soundHandler = null;
  soundButton.addEventListener('click', () => { if (soundHandler) soundHandler(); });
  // graphics quality buttons (pause screen and start screen)
  const graphicsButtons = [...doc.querySelectorAll('.graphics-btn')];
  let graphicsHandler = null;
  for (const b of graphicsButtons) b.addEventListener('click', () => { if (graphicsHandler) graphicsHandler(); });
  const markerButton = doc.getElementById('marker');
  let markerHandler = null;
  markerButton.addEventListener('click', () => { if (markerHandler) markerHandler(); });
  const commentaryButton = doc.getElementById('commentary');
  let commentaryHandler = null;
  commentaryButton.addEventListener('click', () => { if (commentaryHandler) commentaryHandler(); });
  // ---- player customisation panel
  const custom = doc.getElementById('custom');
  const nameInput = doc.getElementById('custom-name');
  const rowsEl = doc.getElementById('custom-rows');
  let profile = null, customHandler = null, customOpenHandler = null, randomHandler = null;
  const hex = (c) => '#' + c.toString(16).padStart(6, '0');
  const ROWS = [
    ['build', 'Body', BUILDS],
    ['shirt', 'Shirt', PALETTE.shirt], ['bottoms', 'Bottoms', BOTTOMS], ['shorts', 'Bottoms colour', PALETTE.shorts], ['shoes', 'Shoes', PALETTE.shoes],
    ['headwear', 'Headwear', HEADWEAR], ['wristbands', 'Wrists', WRISTBANDS], ['skin', 'Skin tone', PALETTE.skin], ['hair', 'Hair colour', PALETTE.hair],
    ['hairStyle', 'Hair', HAIR_STYLES],
  ];
  const rowButtons = {};
  for (const [key, label, opts] of ROWS) {
    const row = doc.createElement('div');
    row.className = 'custom-row';
    row.innerHTML = `<span>${label}</span><div class="custom-opts" role="group" aria-label="${label}"></div>`;
    const box = row.querySelector('.custom-opts');
    rowButtons[key] = opts.map((opt, i) => {
      const b = doc.createElement('button');
      b.type = 'button';
      if (typeof opt === 'number') {
        b.className = 'swatch';
        b.style.background = hex(opt);
        b.setAttribute('aria-label', `${label} ${i + 1}`);
        b.dataset.value = String(opt);
      } else {
        b.className = 'pill';
        b.textContent = opt[1];
        b.dataset.value = opt[0];
      }
      b.addEventListener('click', () => {
        profile[key] = typeof opt === 'number' ? opt : opt[0];
        syncCustom();
        if (customHandler) customHandler({ ...profile });
      });
      box.appendChild(b);
      return b;
    });
    rowsEl.appendChild(row);
  }
  // the player card on the start screen: initials on the shirt colour, ringed in the shorts colour
  function syncPlayerCard() {
    if (!profile) return;
    const av = doc.getElementById('mn-avatar');
    av.style.setProperty('--shirt', hex(profile.shirt));
    av.style.setProperty('--shorts', hex(profile.shorts));
    av.style.setProperty('--skin', hex(profile.skin));
    const parts = profile.name.replace(/[^A-Z ]/g, ' ').trim().split(/\s+/);
    av.querySelector('span').textContent = (parts[0][0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '');
    const lum = ((profile.shirt >> 16) & 255) * 0.3 + ((profile.shirt >> 8) & 255) * 0.59 + (profile.shirt & 255) * 0.11;
    av.style.setProperty('--ink', lum > 150 ? '#10140a' : '#ffffff');
    doc.getElementById('mn-pname').textContent = profile.name;
    doc.getElementById('mn-pbuild').textContent = profile.build === 'female' ? 'Plays on the women\'s tour' : 'Plays on the men\'s tour';
  }
  function syncCustom() {
    syncPlayerCard();
    nameInput.value = profile.name;
    for (const [key, buttons] of Object.entries(rowButtons)) {
      for (const b of buttons) {
        const on = b.dataset.value === String(profile[key]);
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
    }
  }
  nameInput.addEventListener('input', () => {
    profile.name = cleanName(nameInput.value);
    syncPlayerCard();
    if (customHandler) customHandler({ ...profile });
  });
  nameInput.addEventListener('blur', () => { nameInput.value = profile.name; });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); });
  const closeCustom = () => {
    custom.classList.add('hidden');
    doc.body.classList.remove('customising');
    if (customOpenHandler) customOpenHandler(false);
    doc.getElementById('customise').focus({ preventScroll: true });
  };
  doc.getElementById('customise').addEventListener('click', () => {
    syncCustom();
    custom.classList.remove('hidden');
    doc.body.classList.add('customising');
    if (customOpenHandler) customOpenHandler(true);
  });
  doc.getElementById('custom-done').addEventListener('click', closeCustom);
  doc.getElementById('custom-random').addEventListener('click', () => { if (randomHandler) randomHandler(); });
  custom.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeCustom(); } });

  let messageTimer = 0;
  let timingTimer = 0;

  doc.getElementById('sb-tour').textContent = `${NAMES.tour} | ${NAMES.round}`;
  doc.body.classList.add('in-menu');
  doc.getElementById('menu-result').style.display = 'none';

  return {
    onPlay(handler) { playHandler = handler; },
    onMode(handler) { modeHandler = handler; },
    onAbandon(handler) { abandonHandler = handler; },
    // restore remembered choices
    setChoices({ mode: m, eventId: e, length: n, sets: st, format: f } = {}) {
      if (n === 3 || n === 6) pickLength(n, st === 2 ? 2 : 1);
      if (f === 'singles' || f === 'doubles') pickFormat(f);
      if (e && eventButtons.some((b) => b.dataset.event === e)) pickEvent(e);
      if (m === 'exhibition' || m === 'tournament' || m === 'career') pickMode(m);
    },
    choices() { return { mode, eventId, length, sets, level, surface, venue, format }; },
    // a running tournament locks the event and length; the play button names the next match
    setTournamentState({ active, label }) {
      for (const b of [...eventButtons, ...lengthButtons, ...levelButtons]) b.disabled = !!active && mode === 'tournament';
      abandonButton.classList.toggle('hidden', !(active && mode === 'tournament'));
      if (label) playButton.textContent = label;
    },
    // rounds: [{ title, current, matches: [{ a, b, winner: 'a' | 'b' | null, score }] }]
    showBracket(rounds, eventName = '') {
      menu.classList.toggle('has-bracket', !!rounds);
      if (!rounds) { bracketEl.classList.add('hidden'); bracketEl.innerHTML = ''; return; }
      const name = (e) => esc(e.cpu ? `${e.name} [${e.seed}]` : e.name);
      bracketEl.innerHTML = `<div class="br-title">${esc(eventName)}</div><div class="br-rounds">${rounds.map((r) => `
        <div class="br-round${r.current ? ' current' : ''}"><div class="br-rt">${esc(r.title)}</div>${
  r.matches.length ? r.matches.map((m) => `<div class="br-match">
          <div class="${m.winner === 'a' ? 'win' : m.winner ? 'lose' : ''}${m.a.cpu ? '' : ' you'}">${name(m.a)}</div>
          <div class="${m.winner === 'b' ? 'win' : m.winner ? 'lose' : ''}${m.b.cpu ? '' : ' you'}">${name(m.b)}</div>
          ${m.score ? `<span>${esc(m.score)}</span>` : ''}</div>`).join('') : '<div class="br-tbd">TBD</div>'}</div>`).join('')}</div>`;
      bracketEl.classList.remove('hidden');
    },
    // career mode's summary on the start screen: s from careerui.summary(), next match or null
    setCareerPanel(s, next) {
      const el = doc.getElementById('mn-career');
      if (!s) {
        el.innerHTML = `<p>Live a whole career, from a 14-year-old at the Halvik Academy to your last match on tour.</p>
          <ol class="mn-steps"><li>Juniors: club events, Junior Opens and the junior Crowns</li><li>At eighteen: turn pro, or take the college road</li><li>The pro tour: the Circuit up to the four Crowns</li></ol>`;
        return;
      }
      const rank = s.rank ? `#${s.rank}` : 'Unranked';
      el.innerHTML = `<p><b>${esc(s.name)}</b>, ${s.retired ? 'retired' : `age ${s.age}`}, ${s.stage === 'junior' ? 'on the junior circuit' : 'on the pro tour'}. Season ${s.season}, week ${Math.min(s.week, 12)}.</p>
        <div class="mn-cstats"><div><b>${rank}</b><span>${s.stage === 'junior' ? 'Junior' : 'World'} ranking</span></div>
        <div><b>${s.record.w}-${s.record.l}</b><span>Win-loss</span></div><div><b>${s.titles}</b><span>Titles</span></div></div>
        ${next ? `<div class="mn-next">Next: <b>${esc(next.round.toLowerCase())}</b> at the ${esc(next.event.name)} v ${esc(next.opponent.name)}</div>` : ''}`;
    },
    // the line under the play button
    setFoot(text) { doc.getElementById('menu-foot').textContent = text; },
    setTitle(tour, round) {
      doc.getElementById('sb-tour').textContent = `${tour} | ${round}`;
      doc.getElementById('menu-tour').textContent = tour;
    },
    // customisation: handler(profile) on every change; open(bool) when the panel opens or closes
    onCustomChange(handler) { customHandler = handler; },
    onCustomOpen(handler) { customOpenHandler = handler; },
    onRandomise(handler) { randomHandler = handler; },
    setProfile(p) { profile = { ...p }; syncCustom(); },
    setNames(player, cpu) {
      els[0].name.textContent = player;
      els[1].name.textContent = cpu;
    },
    onSurface(handler) { surfaceHandler = handler; },
    onVenue(handler) { venueHandler = handler; },
    setVenue(name) { if (venueButtons.some((b) => b.dataset.venue === name)) pickVenue(name); },
    setSurface(name) { if (surfaceButtons.some((b) => b.dataset.surface === name)) pickSurface(name); },
    onPause(handler) { pauseHandler = handler; },
    onResume(handler) { resumeHandler = handler; },
    onQuit(handler) { quitHandler = handler; },
    onSound(handler) { soundHandler = handler; },
    onCommentary(handler) { commentaryHandler = handler; },
    onMarker(handler) { markerHandler = handler; },
    onGraphics(handler) { graphicsHandler = handler; },
    setGraphics(label) { for (const b of graphicsButtons) b.textContent = `Graphics: ${label}`; },
    setMarker(on) { markerButton.textContent = on ? 'Landing marker: on' : 'Landing marker: off'; markerButton.setAttribute('aria-pressed', String(on)); },
    setCommentary(on) { commentaryButton.textContent = on ? 'Commentary: on' : 'Commentary: off'; commentaryButton.setAttribute('aria-pressed', String(on)); },
    setSound(on) { soundButton.textContent = on ? 'Sound: on' : 'Sound: off'; soundButton.setAttribute('aria-pressed', String(on)); },
    // data: { names: [a, b], rows: [[label, a, b]], longestRally, time }
    showPause(scoreLine, data = null) {
      doc.getElementById('pause-score').textContent = scoreLine;
      renderStats(doc.getElementById('pause-stats'), data);
      pauseEl.classList.remove('hidden');
      doc.body.classList.add('paused');
      pauseButton.blur();
      resumeButton.focus({ preventScroll: true });
    },
    hidePause() {
      pauseEl.classList.add('hidden');
      doc.body.classList.remove('paused');
      if (doc.activeElement && doc.activeElement.blur) doc.activeElement.blur();
    },
    // result: { headline, detail, button } shown above the Play button after a match
    showMenu(result = null) {
      doc.getElementById('menu-headline').textContent = result ? result.headline : '';
      doc.getElementById('menu-detail').textContent = result ? result.detail : '';
      doc.getElementById('menu-result').style.display = result ? 'block' : 'none';
      renderStats(doc.getElementById('menu-stats'), result && result.stats);
      menu.classList.toggle('has-result', !!(result && result.stats)); // the stats take the controls' place
      playButton.textContent = result && result.button ? result.button : 'Play';
      menu.classList.remove('hidden');
      doc.body.classList.add('in-menu');
    },
    hideMenu() {
      menu.classList.add('hidden');
      doc.body.classList.remove('in-menu');
      playButton.blur();
    },
    // score: { games: [a, b], points: ['15', '30'], server: 0 | 1, sets: [[a, b, tiebreak loser's points]], tiebreak }
    setScore(score) {
      const sets = score.sets || [];
      doc.getElementById('scoreboard').classList.toggle('tiebreak', !!score.tiebreak);
      for (let i = 0; i < 2; i++) {
        els[i].sets.innerHTML = sets.map((x) => `<i class="${x[i] > x[1 - i] ? 'won' : ''}">${x[i]}${x[2] !== null && x[i] < x[1 - i] ? `<sup>${x[2]}</sup>` : ''}</i>`).join('');
        els[i].games.textContent = score.games[i];
        els[i].points.textContent = score.points[i];
        els[i].row.classList.toggle('serving', score.server === i);
      }
    },
    // the power meter: level 0..1 while charging, null to fade it out
    setPower(level) {
      if (level === null) { powerEl.classList.add('hidden'); return; }
      powerEl.classList.remove('hidden');
      powerFill.style.width = `${Math.round(level * 100)}%`;
      powerEl.classList.toggle('max', level >= 0.99);
      powerEl.classList.toggle('high', level >= 0.75);
    },
    // stamina bars under the names, 0..1
    setStamina(a, b) {
      [a, b].forEach((v, i) => {
        els[i].row.style.setProperty('--st', v.toFixed(3));
        els[i].row.classList.toggle('tired', v < 0.6);
        els[i].row.classList.toggle('spent', v < 0.25);
      });
    },
    // challenges left, one pip each
    setChallenges(left) {
      for (let i = 0; i < 2; i++) els[i].ch.textContent = '\u25cf'.repeat(Math.max(0, left[i]));
    },
    // the challenge button: shown while the player can challenge the last call
    setChallengeAvailable(on, left) {
      challengeBtn.classList.toggle('hidden', !on);
      challengeLeft.textContent = on ? `${left} left` : '';
    },
    onChallenge(handler) { challengeHandler = handler; },
    // The review: the line and, after a moment, the ball's mark against it, drawn to
    // scale (1 px = 2 mm). margin: metres inside (positive) or outside the line.
    showReview({ margin, line, surfaceColor = '#2f5d93' }) {
      const S = 500, R = BALL_R * S, edge = 190; // the line's outer edge
      const cx = Math.max(20, Math.min(285, edge + (BALL_R - margin) * S));
      const names = { side: 'SIDELINE', base: 'BASELINE', service: 'SERVICE LINE', centre: 'CENTRE LINE' };
      rvLine.textContent = `| ${names[line] || 'LINE'}`;
      rvSvg.innerHTML = `
        <rect x="0" y="0" width="300" height="170" fill="${surfaceColor}"/>
        <rect x="${edge}" y="0" width="110" height="170" fill="#1d3b24" opacity="0.55"/>
        <rect x="${edge - 25}" y="0" width="25" height="170" fill="#f4f4ef"/>
        <text x="${edge - 34}" y="160" text-anchor="end" class="rv-lbl">IN</text>
        <text x="${edge + 10}" y="160" class="rv-lbl">OUT</text>
        <ellipse id="rv-ball" cx="${cx}" cy="80" rx="${R}" ry="${R * 1.6}" fill="#d8f23a" fill-opacity="0.85" stroke="#10140a" stroke-width="1.5"/>`;
      rvVerdict.textContent = '';
      rvVerdict.className = '';
      review.classList.remove('hidden', 'landed');
      clearTimeout(reviewTimer);
      reviewTimer = setTimeout(() => review.classList.add('landed'), 1100);
    },
    reviewVerdict(inside, margin) {
      review.classList.add('landed');
      rvVerdict.textContent = inside ? 'IN' : `OUT ${Math.max(1, Math.round(-margin * 1000))} MM`;
      rvVerdict.className = inside ? 'in' : 'out';
      clearTimeout(reviewTimer);
      reviewTimer = setTimeout(() => review.classList.add('hidden'), 2800);
    },
    hideReview() { clearTimeout(reviewTimer); review.classList.add('hidden'); },
    showMessage(main, sub = '', seconds = 1.6) {
      messageMain.textContent = main;
      messageSub.textContent = sub;
      message.classList.add('show');
      clearTimeout(messageTimer);
      if (seconds > 0) messageTimer = setTimeout(() => message.classList.remove('show'), seconds * 1000);
    },
    hideMessage() {
      clearTimeout(messageTimer);
      message.classList.remove('show');
    },
    // wind over the court, as seen from behind the player: an arrow the way it blows, and its speed
    setWind(w) {
      const el = doc.getElementById('sb-wind');
      if (!el) return;
      if (!w || w.speed < 0.3) { el.classList.add('hidden'); return; }
      el.classList.remove('hidden');
      const deg = Math.atan2(w.x, -w.z) * 180 / Math.PI;
      el.querySelector('.sb-wind-arrow').style.transform = `rotate(${deg.toFixed(0)}deg)`;
      el.querySelector('.sb-wind-kmh').textContent = `WIND ${Math.round(w.speed * 3.6)} KM/H`;
    },
    // a short call in the timing spot, such as NET CORD
    showCall(text) {
      timing.textContent = text;
      timing.className = 'show call';
      clearTimeout(timingTimer);
      timingTimer = setTimeout(() => timing.classList.remove('show'), 1100);
    },
    // kind: 'perfect' | 'early' | 'late'
    // note: how the ball was met, when it was met badly (JAMMED, STRETCHED...)
    showTiming(kind, prefix = '', note = '') {
      timing.textContent = (prefix ? prefix + ' ' : '') + kind.toUpperCase();
      if (note) {
        const n = doc.createElement('span');
        n.className = 'note';
        n.textContent = note;
        timing.appendChild(n);
      }
      timing.className = `show ${kind}`;
      clearTimeout(timingTimer);
      timingTimer = setTimeout(() => timing.classList.remove('show'), note ? 1000 : 700);
    },
  };
}

// The TV: hosts the room, runs the games, and tells every phone what to show.
// Games are async functions built from a few helpers:
//   ask(players, p => [screen, ...], secs)  every player answers their screens; resolves Map id -> [answers]
//   choose(title, prompt, options)          the person running the night picks (or a click on the TV)
//   pause(ms)                               wait, or until Next
// "End game" (the ⭐ phone, the TV button or Esc twice) throws END out of whatever the game is waiting on.

const H = {
  ws: null, code: '', connected: false, players: [], vipId: null, sid: 0, mode: 'lobby',
  pending: null, waiter: null, inGame: null, stop: false, showScore: false, peek: new Map(),
  lanURL: '', sound: true,
};
const END = new Error('game ended');
const BOT_NAMES = ['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Flo', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kit', 'Lou'];
const $ = (id) => document.getElementById(id);
const first = (m, p) => (m.get(p.id) || [])[0];
const names = (list) => list.map((p) => p.name).join(', ');
const faceRow = (list, cls = '') => `<span class="faceRow ${cls}">${list.map((p) => `<span class="chip" style="--c:${p.color}">${p.face} ${esc(p.name)}</span>`).join('')}</span>`;

const GAMES_LIST = [
  { id: 'trivia', name: 'Know-It-All', emoji: '🧠', min: 1, max: 16, run: trivia,
    blurb: 'Quick trivia. Easy questions for kids, harder ones for grown-ups, or your own family questions.' },
  { id: 'fibs', name: 'Big Fibs', emoji: '🤥', min: 3, max: 16, run: fibs,
    blurb: 'Write a fake answer that fools everyone, then spot the real one.' },
  { id: 'sketch', name: 'Sketch Chain', emoji: '✏️', min: 3, max: 16, run: sketch, scored: false,
    blurb: 'Draw it, guess it, draw the guess… and watch the message fall apart.' },
  { id: 'faceoff', name: 'Face-Off', emoji: '🥊', min: 3, max: 16, run: faceoff,
    blurb: 'Two players answer the same prompt. Everyone else votes for the better one.' },
  { id: 'yeti', name: 'Yeti in the Family', emoji: '👣', min: 5, max: 12, run: yeti, scored: false,
    blurb: 'For the older crowd: snowed in at the lodge, and some of the family are yetis in disguise.' },
];

// ── Sound ──
let AC = null;
function tone(f, d = 0.12, type = 'sine', vol = 0.12, when = 0) {
  if (!H.sound) return;
  try {
    AC = AC || new AudioContext();
    if (AC.state === 'suspended') AC.resume();
    const o = AC.createOscillator(), g = AC.createGain(), t = AC.currentTime + when;
    o.type = type; o.frequency.value = f;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + d);
    o.connect(g).connect(AC.destination);
    o.start(t); o.stop(t + d + 0.05);
  } catch (e) { /* no audio */ }
}
const sfx = {
  join: () => { tone(660); tone(880, 0.15, 'sine', 0.12, 0.1); },
  tick: () => tone(1200, 0.04, 'square', 0.04),
  ding: () => { tone(784, 0.2); tone(1047, 0.35, 'sine', 0.12, 0.15); },
  boo: () => { tone(260, 0.3, 'sawtooth', 0.06); tone(190, 0.45, 'sawtooth', 0.06, 0.2); },
  fanfare: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i === 3 ? 0.6 : 0.22, 'triangle', 0.14, i * 0.16)),
};

// ── Room ──
function startTV() {
  document.body.className = 'tv';
  const bots = +(new URLSearchParams(location.search).get('bots') || 0);
  history.replaceState(null, '', '?tv');
  $('app').innerHTML = `<div id="tvTop"></div><div id="stage"></div>
    <div id="tvCtl"><button id="cNext" title="Next (Space)">⏭</button><button id="cEnd" title="End game (Esc twice)">⏹</button>
    <button id="cSound" title="Sound">🔊</button><button id="cFull" title="Full screen">⛶</button></div>`;
  $('cNext').onclick = () => cmd('next');
  let armed = 0;
  const endPress = () => {
    if (H.mode !== 'game') return;
    if (Date.now() - armed < 2500) cmd('end');
    else { armed = Date.now(); toast('Press again to end the game'); }
  };
  $('cEnd').onclick = endPress;
  $('cSound').onclick = () => { H.sound = !H.sound; $('cSound').textContent = H.sound ? '🔊' : '🔇'; };
  $('cFull').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight') { e.preventDefault(); cmd('next'); }
    if (e.key === 'Escape') endPress();
  });
  if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {});
  fetch('/party-data/lan').then((r) => r.json()).then((j) => { H.lanURL = j.url; renderTop(); if (H.mode === 'lobby') renderLobby(); }).catch(() => {});
  openHost(String(100 + Math.floor(Math.random() * 900)));
  for (let i = 0; i < Math.min(bots, 12); i++) addPlayer({ id: 'bot' + i, name: 'Bot ' + BOT_NAMES[i], face: FACES[(i * 5 + 3) % FACES.length], bot: true, online: true });
  setInterval(renderStatus, 250);
  lobby();
}

function openHost(code) {
  H.code = code;
  const ws = new WebSocket(wsURL(code, true));
  H.ws = ws;
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'code_taken') { ws.onclose = null; openHost(String(100 + Math.floor(Math.random() * 900))); return; }
    if (m.type === 'seat') {
      H.connected = true;
      H.players.forEach((p) => { if (!p.bot) { p.online = false; p.seat = null; } });
      describeRoom(); renderTop();
      if (H.mode === 'lobby') renderLobby();
      return;
    }
    if (m.type === 'leave') {
      const p = H.players.find((x) => x.seat === m.seat && !x.bot);
      if (p) { p.online = false; p.seat = null; playerChanged(p, false); }
      return;
    }
    if (m.from != null) fromPhone(m.from, m);
  };
  ws.onclose = () => {
    if (H.ws !== ws) return;
    H.connected = false; renderTop();
    setTimeout(() => openHost(H.code), 1500);
  };
}
function describeRoom() {
  if (H.ws && H.ws.readyState === 1) H.ws.send(JSON.stringify({ t: 'room', name: 'Party Pack', players: 1 + H.players.filter((p) => p.online && !p.bot).length, started: false }));
}
function addPlayer(o) {
  const used = new Set(H.players.map((p) => p.color));
  const p = Object.assign({ score: 0, online: false, seat: null, screen: null, color: COLORS.find((c) => !used.has(c)) || pick(COLORS) }, o);
  H.players.push(p);
  return p;
}
function fromPhone(seat, m) {
  if (m.t === 'hi') {
    let p = H.players.find((x) => x.id === m.id && !x.bot);
    H.players.forEach((x) => { if (x !== p && x.seat === seat && !x.bot) { x.seat = null; x.online = false; } });
    if (!p) {
      if (H.players.filter((x) => !x.bot).length >= 16) {
        sendRaw(seat, { kind: 'wait', sid: -1, emoji: '😬', title: 'This game is full', text: '16 phones is the most.' });
        return;
      }
      p = addPlayer({ id: String(m.id).slice(0, 20) });
    }
    p.name = String(m.name || '').trim().slice(0, 12) || 'Player';
    p.face = FACES.includes(m.face) ? m.face : pick(FACES);
    p.seat = seat; p.online = true;
    sfx.join();
    playerChanged(p, true);
    return;
  }
  const p = H.players.find((x) => x.seat === seat && x.online && !x.bot);
  if (!p) return;
  if (m.t === 'ans') handleAns(p, m.sid, m.v);
  else if (m.t === 'cmd' && p.id === H.vipId) cmd(m.c);
}
function getVip() {
  let v = H.players.find((p) => p.id === H.vipId && p.online && !p.bot);
  if (!v) {
    v = H.players.find((p) => p.online && !p.bot) || null;
    const old = H.players.find((p) => p.id === H.vipId);
    H.vipId = v ? v.id : null;
    if (H.mode === 'lobby') setTimeout(lobby);
    else { if (old) sendScreen(old); if (v) sendScreen(v); }
  }
  return v;
}
function playerChanged(p, joined) {
  getVip();
  describeRoom(); renderTop();
  if (H.mode === 'lobby') { lobby(); return; }
  if (joined) {
    if (!H.inGame || !H.inGame.includes(p)) setScreen(p, { kind: 'wait', emoji: '⏳', title: 'A game is on', text: "You're in for the next one. Watch the TV!" });
    else sendScreen(p);
  } else if (H.pending) checkAll(H.pending);
}
function sendRaw(seat, s, vip) {
  if (H.ws && H.ws.readyState === 1) H.ws.send(JSON.stringify({ to: seat, t: 'screen', s, vip: vip || null }));
}
function sendScreen(p) {
  if (!p.screen || p.bot || !p.online) return;
  const st = H.pending;
  if (st && st.ids.has(p.id) && !st.done.has(p.id)) p.screen.secs = Math.max(1, Math.round((st.deadline - Date.now()) / 1000));
  sendRaw(p.seat, p.screen, p.id === H.vipId && H.mode === 'game' ? { next: 'Skip ⏭' } : null);
}
function setScreen(p, s) {
  s = Object.assign({}, s, { sid: ++H.sid });
  if (H.peek.has(p.id)) s.peek = H.peek.get(p.id);
  if (H.showScore && H.inGame && H.inGame.includes(p)) s.score = p.score;
  p.screen = s;
  if (p.bot) botAct(p, s); else sendScreen(p);
}
function waitAll(list, emoji, title, text) { list.forEach((p) => setScreen(p, { kind: 'wait', emoji, title, text })); }

// ── Asking ──
let ASKN = 0;
function ask(list, screensFn, secs, opt = {}) {
  if (H.stop) return Promise.reject(END);
  return new Promise((resolve, reject) => {
    const st = { id: ++ASKN, list, ids: new Set(list.map((p) => p.id)), screens: new Map(), res: new Map(), step: new Map(),
      done: new Set(), times: new Map(), start: Date.now(), deadline: Date.now() + secs * 1000, resolve, reject, opt };
    list.forEach((p) => { st.screens.set(p.id, screensFn(p)); st.res.set(p.id, []); st.step.set(p.id, 0); });
    H.pending = st;
    st.timer = setTimeout(() => finishAsk(st), secs * 1000);
    list.forEach((p) => showStep(st, p));
    checkAll(st);
  });
}
function showStep(st, p) {
  const i = st.step.get(p.id), arr = st.screens.get(p.id);
  if (i >= arr.length) {
    st.done.add(p.id);
    setScreen(p, { kind: 'wait', emoji: '✅', title: st.opt.doneMsg || 'Got it!', text: 'Look at the TV' });
    checkAll(st);
    return;
  }
  setScreen(p, Object.assign({}, arr[i], { secs: Math.max(1, Math.round((st.deadline - Date.now()) / 1000)), key: `${st.id}-${i}` }));
}
function checkAll(st) {
  if (H.pending !== st || (st.opt.manual && !st.list.length)) return;
  if (st.list.every((p) => st.done.has(p.id) || !(p.online || p.bot))) finishAsk(st);
}
function finishAsk(st) {
  if (H.pending !== st) return;
  clearTimeout(st.timer);
  H.pending = null;
  st.list.forEach((p) => { if (!st.done.has(p.id)) setScreen(p, { kind: 'wait', emoji: '⏰', title: "Time's up!", text: 'Look at the TV' }); });
  st.res.times = st.times;
  st.resolve(st.res);
}
function handleAns(p, sid, v) {
  if (H.mode === 'lobby') {
    if (p.screen && p.screen.sid === sid && p.screen.lobby && p.id === H.vipId) {
      const g = GAMES_LIST.find((x) => x.id === v);
      if (g && gameOK(g)) runGame(g);
    }
    return;
  }
  const st = H.pending, s = p.screen;
  if (!st || !s || s.sid !== sid || !st.ids.has(p.id) || st.done.has(p.id)) return;
  v = clean(s, v);
  if (v === undefined) return;
  if (s.check) {
    const err = s.check(v);
    if (err) { setScreen(p, Object.assign({}, s, { err })); return; }
  }
  st.res.get(p.id).push(v);
  st.times.set(p.id, Date.now() - st.start);
  st.step.set(p.id, st.step.get(p.id) + 1);
  sfx.tick();
  showStep(st, p);
}
// Only accept answers that fit the screen.
function clean(s, v) {
  if (s.kind === 'choice') {
    const ok = s.options.filter((o) => !o.disabled).map((o) => o.v);
    if (s.pick) return Array.isArray(v) && v.length === s.pick && new Set(v).size === s.pick && v.every((x) => ok.includes(x)) ? v : undefined;
    return ok.includes(v) ? v : undefined;
  }
  if (s.kind === 'text') { const t = String(v || '').trim().slice(0, s.max || 60); return t || undefined; }
  if (s.kind === 'card') return 'ok';
  if (s.kind === 'draw') {
    if (!Array.isArray(v)) return [];
    let n = 0;
    return v.slice(0, 500).filter((st) => st && INK.includes(st.c) && Array.isArray(st.p) && (n += st.p.length) < 30000)
      .map((st) => ({ c: st.c, w: Math.max(2, Math.min(60, +st.w || 10)), p: st.p.slice(0, st.p.length & ~1).map((x) => Math.max(0, Math.min(1000, Math.round(+x) || 0))) }));
  }
}
function pause(ms) {
  if (H.stop) return Promise.reject(END);
  return new Promise((res, rej) => {
    const w = { res, rej };
    H.waiter = w;
    w.t = setTimeout(() => { if (H.waiter === w) H.waiter = null; res(); }, ms);
  });
}
function cmd(c) {
  if (c === 'next') {
    if (H.pending) finishAsk(H.pending);
    else if (H.waiter) { const w = H.waiter; H.waiter = null; clearTimeout(w.t); w.res(); }
  } else if (c === 'end' && H.mode === 'game') {
    H.stop = true;
    const st = H.pending, w = H.waiter;
    H.pending = H.waiter = null;
    if (st) { clearTimeout(st.timer); st.reject(END); }
    if (w) { clearTimeout(w.t); w.rej(END); }
  }
}
// The person running the night chooses a setting on their phone (or anyone clicks it on the TV).
async function choose(game, prompt, options) {
  const vip = getVip();
  (H.inGame || []).forEach((p) => { if (p !== vip) setScreen(p, { kind: 'wait', emoji: '⚙️', title: 'Setting up', text: vip ? `${vip.name} is picking the settings.` : '' }); });
  tv(`<div class="setup"><div class="gname">${game}</div><h1>${esc(prompt)}</h1>
    <div class="chooseOpts">${options.map((o, i) => `<button class="copt" data-i="${i}" ${o.disabled ? 'disabled' : ''}>${o.icon ? `<span class="ico">${o.icon}</span>` : ''}<b>${esc(o.label)}</b>${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</button>`).join('')}</div>
    <p class="dim">${vip ? `${vip.face} ${esc(vip.name)} picks on their phone (or click one here)` : 'Click one'}</p></div>`);
  const p = ask(vip ? [vip] : [], () => [{ kind: 'choice', title: game, prompt, options }], 300, { manual: true });
  const st = H.pending;
  $('stage').querySelectorAll('.copt').forEach((b) => b.onclick = () => {
    if (H.pending !== st) return;
    st.res.set('tv', [options[+b.dataset.i].v]);
    finishAsk(st);
  });
  const m = await p;
  const tvPick = (m.get('tv') || [])[0];
  return tvPick !== undefined ? tvPick : (vip && first(m, vip) !== undefined ? first(m, vip) : options.find((o) => !o.disabled).v);
}

// ── Bots (?bots=N on the TV): fake players for trying things out ──
function botAct(p, s) {
  if (!['choice', 'text', 'draw', 'card'].includes(s.kind) || s.lobby) return;
  setTimeout(() => {
    if (!p.screen || p.screen.sid !== s.sid) return;
    let v;
    if (s.kind === 'choice') {
      const ok = s.options.filter((o) => !o.disabled);
      if (ok.length < (s.pick || 1)) return;
      v = s.pick ? shuffle(ok).slice(0, s.pick).map((o) => o.v) : pick(ok).v;
    } else if (s.kind === 'text') v = pick(BOT_WORDS) + (Math.random() < 0.5 ? '' : ' ' + pick(BOT_WORDS));
    else if (s.kind === 'draw') v = botDrawing();
    else v = 'ok';
    handleAns(p, s.sid, v);
  }, 500 + Math.random() * 2500);
}
function botDrawing() {
  const out = [];
  for (let k = 0; k < 4 + Math.random() * 5; k++) {
    const p = [];
    let x = 200 + Math.random() * 600, y = 200 + Math.random() * 600;
    for (let i = 0; i < 12; i++) { p.push(Math.round(x), Math.round(y)); x = Math.max(0, Math.min(1000, x + (Math.random() - 0.5) * 160)); y = Math.max(0, Math.min(1000, y + (Math.random() - 0.5) * 160)); }
    out.push({ c: pick(INK.slice(0, 8)), w: pick([6, 14, 34]), p });
  }
  return out;
}

// ── TV screens ──
function tv(html) { $('stage').innerHTML = html; renderStatus(); }
function toast(text) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2500);
}
function joinURL() { return H.lanURL || location.origin + '/party/'; }
function renderTop() {
  const el = $('tvTop');
  if (!el) return;
  if (H.mode === 'lobby') { el.innerHTML = ''; el.style.display = 'none'; return; }
  el.style.display = 'flex';
  const vip = H.players.find((p) => p.id === H.vipId);
  el.innerHTML = `<span class="joinMini">Join: <b>${esc(joinURL().replace(/^https?:\/\//, ''))}</b> · code <b>${esc(H.code)}</b>${H.connected ? '' : ' · <span class="warn">reconnecting…</span>'}</span>
    <span class="who">${H.players.filter((p) => p.online || p.bot).map((p) => `<span class="chip${p === vip ? ' vip' : ''}" style="--c:${p.color}">${p.face} ${esc(p.name)}${H.showScore && H.inGame && H.inGame.includes(p) ? ` <b>${p.score.toLocaleString()}</b>` : ''}</span>`).join('')}</span>`;
}
// Who still has to answer, and the clock.
function renderStatus() {
  const el = $('status');
  if (!el) return;
  const st = H.pending;
  if (!st || !st.list.length) { el.innerHTML = ''; return; }
  const left = Math.max(0, Math.ceil((st.deadline - Date.now()) / 1000));
  const total = (st.deadline - st.start) / 1000;
  el.innerHTML = `<div class="timer"><i style="width:${left / total * 100}%"></i><span class="${left <= 5 ? 'low' : ''}">${left}</span></div>
    <div class="faceRow">${st.list.map((p) => `<span class="chip ${st.done.has(p.id) ? 'done' : ''} ${p.online || p.bot ? '' : 'off'}" style="--c:${p.color}">${p.face} ${esc(p.name)}${st.done.has(p.id) ? ' ✓' : ''}</span>`).join('')}</div>`;
}
const gameOK = (g) => { const n = H.players.filter((p) => p.online || p.bot).length; return n >= g.min && n <= g.max; };

function lobby() {
  H.mode = 'lobby';
  renderTop();
  renderLobby();
  const vip = getVip();
  H.players.forEach((p) => {
    if (p === vip) {
      setScreen(p, { kind: 'choice', lobby: true, title: "⭐ You're running the game", prompt: 'Everyone in? Pick a game:',
        options: GAMES_LIST.map((g) => ({ v: g.id, icon: g.emoji, label: g.name, sub: gameOK(g) ? `${g.min === 1 ? 'Any number' : g.min + '–' + g.max} players` : `Needs ${g.min}–${g.max} players`, disabled: !gameOK(g) })) });
    } else {
      setScreen(p, { kind: 'wait', emoji: p.face || '🎉', title: "You're in!", text: vip ? `${vip.name} picks the games. Watch the TV!` : 'Watch the TV!' });
    }
  });
}
function renderLobby() {
  const url = joinURL();
  const ps = H.players.filter((p) => p.online || p.bot);
  const vip = H.players.find((p) => p.id === H.vipId);
  tv(`<div class="lobby">
    <div class="joinBox">
      <h1>🎉 Party Pack</h1>
      <div class="qr">${QR.svg(url + '?code=' + H.code)}</div>
      <div class="steps">Scan with your phone's camera, or go to<br><b class="url">${esc(url.replace(/^https?:\/\//, ''))}</b></div>
      <div class="code"><small>Room code</small>${esc(H.code)}</div>
      ${H.connected ? '' : '<div class="warn">Connecting to the arcade…</div>'}
    </div>
    <div class="lobbyRight">
      <h2>Players ${ps.length ? `(${ps.length})` : ''}</h2>
      <div class="players">${ps.length ? ps.map((p) => `<div class="pl" style="--c:${p.color}"><span class="f">${p.face}</span><span>${esc(p.name)}${p === vip ? ' ⭐' : ''}</span></div>`).join('') : '<div class="dim">Nobody yet. Grab your phones!</div>'}</div>
      ${vip ? `<p class="dim">⭐ ${esc(vip.name)} picks the games on their phone. You can click one here too.</p>` : ''}
      <div class="games">${GAMES_LIST.map((g) => `<button class="game ${gameOK(g) ? '' : 'no'}" data-g="${g.id}"><span class="ge">${g.emoji}</span><b>${g.name}</b><small>${g.blurb}</small><em>${g.min === 1 ? 'Any number of players' : `${g.min}–${g.max} players`}</em></button>`).join('')}</div>
    </div></div>`);
  $('stage').querySelectorAll('.game').forEach((b) => b.onclick = () => {
    const g = GAMES_LIST.find((x) => x.id === b.dataset.g);
    if (gameOK(g)) runGame(g); else toast(`${g.name} needs ${g.min}–${g.max} players`);
  });
}
async function runGame(g) {
  if (H.mode !== 'lobby') return;
  const ps = H.players.filter((p) => p.online || p.bot);
  H.mode = 'game'; H.stop = false; H.inGame = ps; H.showScore = g.scored !== false;
  ps.forEach((p) => { p.score = 0; });
  H.players.filter((p) => !ps.includes(p)).forEach((p) => setScreen(p, { kind: 'wait', emoji: '⏳', title: 'A game is on', text: "You're in for the next one." }));
  renderTop();
  try {
    await g.run(ps, g);
  } catch (e) {
    if (e !== END) {
      console.error(e);
      tv(`<div class="center"><h1>😵 Something broke</h1><p>${esc(e.message)}</p></div>`);
      await sleepMs(4000);
    }
  }
  if (H.pending) { clearTimeout(H.pending.timer); H.pending = null; }
  if (H.waiter) { clearTimeout(H.waiter.t); H.waiter = null; }
  H.peek.clear(); H.inGame = null; H.showScore = false; H.stop = false;
  lobby();
}
function rankOf(ps, p) { return 1 + ps.filter((x) => x.score > p.score).length; }
async function scoreboard(ps, title, ms, gains) {
  const sorted = [...ps].sort((a, b) => b.score - a.score);
  const max = Math.max(1, sorted[0].score);
  tv(`<div class="board"><h1>${esc(title)}</h1>${sorted.map((p) => `<div class="row" style="--c:${p.color}">
    <span class="rk">${rankOf(ps, p)}</span><span class="fc">${p.face}</span><span class="nm">${esc(p.name)}</span>
    <span class="bar"><i style="width:${p.score / max * 100}%"></i></span>
    <span class="sc">${p.score.toLocaleString()}${gains && gains.get(p.id) ? `<em>+${gains.get(p.id).toLocaleString()}</em>` : ''}</span></div>`).join('')}</div>`);
  ps.forEach((p) => { const r = rankOf(ps, p); setScreen(p, { kind: 'wait', emoji: r === 1 ? '🏆' : r <= 3 ? '🥈' : '📊', title: `You're #${r}`, text: `${p.score.toLocaleString()} points` }); });
  renderTop();
  await pause(ms);
}
async function finale(ps) {
  const top = Math.max(...ps.map((p) => p.score));
  const winners = ps.filter((p) => p.score === top);
  sfx.fanfare();
  ps.forEach((p) => setScreen(p, { kind: 'wait', emoji: winners.includes(p) ? '🏆' : '👏', title: winners.includes(p) ? 'You win!' : `You came #${rankOf(ps, p)}`, text: `${p.score.toLocaleString()} points` }));
  const sorted = [...ps].sort((a, b) => b.score - a.score);
  tv(`<div class="finale">${confetti()}<div class="crown">🏆</div><h1>${winners.map((p) => `${p.face} ${esc(p.name)}`).join(' & ')} ${winners.length > 1 ? 'win' : 'wins'}!</h1>
    <div class="podium">${sorted.slice(0, 8).map((p) => `<div style="--c:${p.color}"><b>#${rankOf(ps, p)}</b> ${p.face} ${esc(p.name)} <span>${p.score.toLocaleString()}</span></div>`).join('')}</div></div>`);
  await pause(10000);
}
function confetti() {
  let s = '<div class="confetti">';
  for (let i = 0; i < 70; i++) s += `<i style="left:${Math.random() * 100}%;background:${pick(COLORS)};animation-delay:${(Math.random() * 3).toFixed(2)}s;animation-duration:${(2.5 + Math.random() * 2.5).toFixed(2)}s"></i>`;
  return s + '</div>';
}
async function intro(ps, g, lines, ms = 9000) {
  waitAll(ps, g.emoji, g.name, 'Watch the TV for how to play');
  tv(`<div class="intro"><div class="ge">${g.emoji}</div><h1>${g.name}</h1>${lines.map((l) => `<p>${l}</p>`).join('')}<div class="dim">⭐ Skip to start right away</div></div>`);
  await pause(ms);
}
async function familyQuestions() {
  try { return await (await fetch('/party-data/questions')).json(); } catch (e) { return []; }
}
const blank = (q) => esc(q).replace('___', '<span class="blank">_____</span>');

// ── Know-It-All: trivia ──
async function trivia(ps, g) {
  const fam = (await familyQuestions()).filter((q) => q.w && q.w.length >= 3);
  const pack = await choose('🧠 Know-It-All', 'Which questions?', [
    { v: 'e', icon: '🧒', label: 'Easy', sub: 'Kids can play' },
    { v: 'mix', icon: '🎄', label: 'Mixed', sub: 'Easy and grown-up' },
    { v: 'h', icon: '🎓', label: 'Grown-up' },
    { v: 'f', icon: '👪', label: 'Family questions', sub: fam.length >= 3 ? `${fam.length} written` : 'Write some first (✏️ on the start page)', disabled: fam.length < 3 },
    { v: 'fmix', icon: '🎲', label: 'Family + mixed', sub: fam.length ? `${fam.length} family questions` : 'Write some first', disabled: !fam.length },
  ]);
  const count = await choose('🧠 Know-It-All', 'How many questions?', [8, 12, 16].map((n) => ({ v: n, label: `${n} questions` })));
  let qs;
  if (pack === 'e' || pack === 'h') qs = shuffle(TRIVIA.filter((q) => q.d === pack)).slice(0, count);
  else if (pack === 'f') qs = shuffle(fam).slice(0, count);
  else if (pack === 'fmix') { const f = shuffle(fam).slice(0, Math.ceil(count / 2)); qs = shuffle(f.concat(shuffle(TRIVIA).slice(0, count - f.length))); }
  else qs = shuffle(TRIVIA).slice(0, count);
  await intro(ps, g, ['A question pops up here, and the answers show on your phone.', 'Tap the right one. <b>Faster answers score more.</b>'], 6000);
  const SECS = 20;
  for (let n = 0; n < qs.length; n++) {
    const q = qs[n];
    const opts = shuffle([q.a, ...q.w.slice(0, 3)]);
    const right = opts.indexOf(q.a);
    const tiles = (reveal) => `<div class="tiles">${opts.map((o, i) => `<div class="tile ${reveal ? (i === right ? 'right' : 'wrong') : ''}" style="--c:${TILES[i][1]}">
      <span class="shape">${TILES[i][0]}</span><span class="txt">${esc(o)}</span>${reveal ? `<span class="pickers">${reveal[i]}</span>` : ''}</div>`).join('')}</div>`;
    tv(`<div class="quiz"><div class="qn">Question ${n + 1} of ${qs.length}</div><div class="q">${esc(q.q)}</div>${tiles()}<div id="status"></div></div>`);
    const m = await ask(ps, () => [{ kind: 'choice', tiles: true, title: `Question ${n + 1} of ${qs.length}`, prompt: q.q,
      options: opts.map((o, i) => ({ v: i, icon: TILES[i][0], label: o, color: TILES[i][1] })) }], SECS, { doneMsg: 'Locked in!' });
    const gains = new Map();
    ps.forEach((p) => {
      if (first(m, p) !== right) return;
      const t = m.times.get(p.id) || SECS * 1000;
      const pts = 500 + Math.round(500 * Math.max(0, 1 - t / (SECS * 1000)));
      p.score += pts; gains.set(p.id, pts);
    });
    gains.size ? sfx.ding() : sfx.boo();
    const pickers = opts.map((_, i) => ps.filter((p) => first(m, p) === i).map((p) => `<span title="${esc(p.name)}">${p.face}</span>`).join(''));
    tv(`<div class="quiz"><div class="qn">Question ${n + 1} of ${qs.length}</div><div class="q">${esc(q.q)}</div>${tiles(pickers)}
      <div class="gains">${gains.size ? [...gains].sort((a, b) => b[1] - a[1]).map(([id, pts]) => { const p = ps.find((x) => x.id === id); return `<span class="chip" style="--c:${p.color}">${p.face} ${esc(p.name)} <b>+${pts}</b></span>`; }).join('') : 'Nobody got it! 😱'}</div></div>`);
    renderTop();
    ps.forEach((p) => {
      const v = first(m, p);
      setScreen(p, gains.has(p.id) ? { kind: 'wait', emoji: '🎉', title: `+${gains.get(p.id)}`, text: 'Correct!' }
        : { kind: 'wait', emoji: v === undefined ? '⏰' : '❌', title: v === undefined ? "Time's up" : 'Not quite', text: `It was: ${q.a}` });
    });
    await pause(5500);
    if ((n + 1) % 4 === 0 && n + 1 < qs.length) await scoreboard(ps, 'Scores so far', 5000);
  }
  await finale(ps);
}

// ── Big Fibs: write a fake answer, find the real one ──
async function fibs(ps, g) {
  const fam = (await familyQuestions()).map((q) => ({ q: q.q, a: q.a }));
  const src = await choose('🤥 Big Fibs', 'Which questions?', [
    { v: 'facts', icon: '🤯', label: 'Weird true facts' },
    { v: 'fam', icon: '👪', label: 'Family questions', sub: fam.length >= 3 ? `${fam.length} written` : 'Write some first (✏️ on the start page)', disabled: fam.length < 3 },
    { v: 'both', icon: '🎲', label: 'Both', disabled: !fam.length },
  ]);
  const rounds = await choose('🤥 Big Fibs', 'How many rounds?', [4, 6, 8].map((n) => ({ v: n, label: `${n} rounds` })));
  const pool = src === 'facts' ? FIBS : src === 'fam' ? fam : FIBS.concat(fam);
  const items = shuffle(pool).slice(0, rounds);
  await intro(ps, g, ['A true fact shows up with a word missing.', 'Everyone writes a <b>fake answer</b> that sounds true. Then find the real one among the fibs.',
    '<b>+1000</b> for finding the truth. <b>+500</b> for each person your fib fools. The last round counts double.']);
  for (let r = 0; r < items.length; r++) {
    const it = items[r], mult = r === items.length - 1 ? 2 : 1;
    const truths = [it.a].concat(it.ok || []).map(norm);
    tv(`<div class="fib"><div class="qn">Round ${r + 1} of ${items.length}${mult > 1 ? ' · <b class="hot">DOUBLE POINTS</b>' : ''}</div>
      <div class="q">${blank(it.q)}</div><p class="hint">🤥 Write a fake answer that sounds true</p><div id="status"></div></div>`);
    const m = await ask(ps, () => [{ kind: 'text', title: 'Write a fib 🤥', prompt: it.q, max: 40, ph: 'Something believable',
      check: (v) => (truths.includes(norm(v)) ? "Ha, that's actually the truth! Write a fake one." : null) }], 75, { doneMsg: 'Sneaky!' });
    const lies = [];
    ps.forEach((p) => {
      const v = first(m, p);
      if (!v) return;
      let l = lies.find((x) => x.k === norm(v));
      if (!l) { l = { k: norm(v), text: v, authors: [], voters: [] }; lies.push(l); }
      l.authors.push(p);
    });
    const options = shuffle([{ v: 'T', label: it.a }].concat(lies.map((l, i) => ({ v: 'L' + i, label: l.text }))));
    tv(`<div class="fib"><div class="q small">${blank(it.q)}</div><div class="choices">${options.map((o) => `<div class="cho">${esc(o.label)}</div>`).join('')}</div>
      <p class="hint">Which one is the truth? Vote on your phone</p><div id="status"></div></div>`);
    const vm = await ask(ps, (p) => [{ kind: 'choice', title: 'Find the truth 🔍', prompt: it.q,
      options: options.filter((o) => o.v === 'T' || !lies[+o.v.slice(1)].authors.includes(p)) }], 30, { doneMsg: 'Vote in!' });
    const gains = new Map(), add = (p, n) => { p.score += n; gains.set(p.id, (gains.get(p.id) || 0) + n); };
    const truthers = [];
    ps.forEach((p) => { const v = first(vm, p); if (v === 'T') truthers.push(p); else if (v) lies[+v.slice(1)].voters.push(p); });
    waitAll(ps, '📺', 'The reveal!', 'Look at the TV');
    for (const l of lies.filter((x) => x.voters.length)) {
      const pts = 500 * mult * l.voters.length;
      l.authors.forEach((p) => add(p, pts));
      sfx.boo();
      tv(`<div class="reveal"><div class="q small">${blank(it.q)}</div><div class="ans lie">${esc(l.text)}</div>
        <div class="fell">${faceRow(l.voters)} fell for it</div><div class="verdict">🤥 A fib by ${faceRow(l.authors)} <b>+${pts.toLocaleString()}</b></div></div>`);
      await pause(4500);
    }
    truthers.forEach((p) => add(p, 1000 * mult));
    sfx.ding();
    tv(`<div class="reveal"><div class="q small">${blank(it.q)}</div><div class="ans truth">${esc(it.a)}</div>
      <div class="verdict">✅ THE TRUTH</div><div class="fell">${truthers.length ? `${faceRow(truthers)} found it <b>+${(1000 * mult).toLocaleString()}</b>` : 'Nobody found it! 😱'}</div></div>`);
    await pause(5000);
    await scoreboard(ps, r + 1 < items.length ? `After round ${r + 1}` : 'Final scores', 5500, gains);
  }
  await finale(ps);
}

// ── Sketch Chain: draw, guess, draw the guess ──
async function sketch(ps, g) {
  const own = await choose('✏️ Sketch Chain', 'Where do the starting phrases come from?', [
    { v: false, icon: '🎲', label: 'Make them up for us' },
    { v: true, icon: '✍️', label: 'Everyone writes one' },
  ]);
  const dsecs = await choose('✏️ Sketch Chain', 'How long to draw?', [{ v: 60, label: '60 seconds' }, { v: 90, label: '90 seconds' }, { v: 120, label: '2 minutes' }]);
  const N = ps.length, S = Math.min(N, 8);
  await intro(ps, g, ['Everyone starts with a phrase and draws it. No letters or numbers!', 'Your drawing goes to the next person, who guesses what it is. The guess goes on to be drawn, and so on.',
    'At the end we watch every chain unfold. 😂'], 8000);
  const deck = shuffle(SKETCH);
  const chains = ps.map((p, i) => ({ owner: p, prompt: deck[i % deck.length], steps: [] }));
  if (own) {
    tv(`<div class="center"><h1>✍️ Write a phrase for someone to draw</h1><p>Something fun but drawable, like "a sloth at the gym"</p><div id="status"></div></div>`);
    const m = await ask(ps, () => [{ kind: 'text', title: 'Write something to draw', prompt: 'Fun but drawable', max: 50, ph: 'A sloth at the gym' }], 60, { doneMsg: 'Nice one!' });
    chains.forEach((c) => { const v = first(m, c.owner); if (v) c.prompt = v; });
  }
  for (let k = 0; k < S; k++) {
    const drawing = k % 2 === 0;
    const job = (p) => chains[(ps.indexOf(p) + k) % N];
    tv(`<div class="center"><div class="qn">Step ${k + 1} of ${S}</div><h1>${drawing ? (k === 0 ? '✏️ Draw your phrase!' : '✏️ Draw what they guessed!') : '🤔 Guess the drawing!'}</h1>
      <p>${drawing ? 'No letters or numbers allowed 😉' : 'What do you think it is?'}</p><div id="status"></div></div>`);
    const m = await ask(ps, (p) => {
      const c = job(p), prev = c.steps[k - 1];
      if (drawing) return [{ kind: 'draw', title: 'Draw this:', prompt: k === 0 ? c.prompt : (prev.text || 'anything you like') }];
      return [{ kind: 'text', title: 'What is this?', img: prev.strokes, max: 50, ph: 'Your best guess' }];
    }, drawing ? dsecs : 40, { doneMsg: drawing ? 'Masterpiece!' : 'Guess in!' });
    ps.forEach((p) => {
      const v = first(m, p);
      job(p).steps[k] = drawing ? { by: p, strokes: v || [] } : { by: p, text: v || '' };
    });
  }
  waitAll(ps, '📺', 'Show time!', 'Watch the chains on the TV');
  for (let ci = 0; ci < chains.length; ci++) {
    const c = chains[ci];
    const cards = [{ by: c.owner, text: c.prompt, start: true }];
    const show = () => {
      tv(`<div class="chain"><h2>Chain ${ci + 1} of ${chains.length}: ${c.owner.face} ${esc(c.owner.name)}'s</h2><div class="cards n${Math.min(9, c.steps.length + 1)}">${cards.map((cd, i) =>
        `<div class="ccard ${i === cards.length - 1 ? 'new' : ''}" style="--c:${cd.by.color}">${cd.strokes ? `<div class="pic" data-i="${i}"></div>` : `<div class="said">${cd.start ? '' : '“'}${esc(cd.text || '(no guess)')}${cd.start ? '' : '”'}</div>`}<div class="by">${cd.start ? '🎬 ' : ''}${cd.by.face} ${esc(cd.by.name)}</div></div>`).join('')}</div></div>`);
      $('stage').querySelectorAll('.pic').forEach((el) => el.appendChild(drawingCanvas(cards[+el.dataset.i].strokes, 500)));
    };
    show();
    await pause(3000);
    for (const st of c.steps) { cards.push(st); show(); if (!st.strokes) sfx.tick(); await pause(st.strokes ? 4000 : 3500); }
    sfx.ding();
    await pause(5000);
  }
  sfx.fanfare();
  tv(`<div class="finale">${confetti()}<div class="crown">🎨</div><h1>What a gallery!</h1><p>Thanks, artists.</p></div>`);
  await pause(5000);
}

// ── Face-Off: two answers, everyone votes ──
async function faceoff(ps, g) {
  const N = ps.length;
  await intro(ps, g, ['You get <b>two prompts</b> on your phone. Write something funny for each.', 'Every prompt goes to two people. Everyone else votes for the one they like best.',
    'Points for every vote. Win them all for a <b>WIPEOUT</b> bonus. Round 2 counts double, then everyone answers the final one.']);
  const deck = shuffle(FACEOFF);
  let di = 0;
  for (let r = 1; r <= 2; r++) {
    const P = ps.map(() => deck[di++ % deck.length]);
    tv(`<div class="center"><div class="qn">Round ${r} of 2${r === 2 ? ' · <b class="hot">DOUBLE POINTS</b>' : ''}</div><h1>✍️ Answer your two prompts</h1><p>Somebody else got each one too. Beat them!</p><div id="status"></div></div>`);
    const m = await ask(ps, (p) => { const i = ps.indexOf(p); return [
      { kind: 'text', title: 'Prompt 1 of 2', prompt: P[i], max: 70, ph: 'Your answer' },
      { kind: 'text', title: 'Prompt 2 of 2', prompt: P[(i - 1 + N) % N], max: 70, ph: 'Your answer' }]; }, 110, { doneMsg: 'Nice!' });
    const gains = new Map(), add = (p, n) => { p.score += n; gains.set(p.id, (gains.get(p.id) || 0) + n); };
    for (let k = 0; k < N; k++) {
      const a = ps[k], b = ps[(k + 1) % N];
      const sides = shuffle([{ p: a, text: (m.get(a.id) || [])[0] }, { p: b, text: (m.get(b.id) || [])[1] }]);
      const voters = ps.filter((p) => p !== a && p !== b);
      if (!sides[0].text && !sides[1].text) continue;   // neither answered: nothing to vote on
      const duel = (res) => `<div class="duel"><div class="prompt">${esc(P[k])}</div><div class="sides">${sides.map((s, i) => `
        <div class="side s${i} ${res && res.win === i ? 'win' : ''}"><div class="ans">${s.text ? esc(s.text) : '<i>(no answer)</i>'}</div>
        ${res ? `<div class="who">${s.p.face} ${esc(s.p.name)} ${res.pts[i] ? `<b>+${res.pts[i]}</b>` : ''}</div><div class="votes">${res.votes[i].map((v) => v.face).join(' ')}</div>${res.wipe === i ? '<div class="wipe">WIPEOUT!</div>' : ''}` : ''}</div>
        ${i === 0 ? '<div class="vs">VS</div>' : ''}`).join('')}</div><div id="status"></div></div>`;
      tv(duel());
      [a, b].forEach((p) => setScreen(p, { kind: 'wait', emoji: '🤞', title: 'Your answer is up!', text: 'Everyone else is voting' }));
      const vm = await ask(voters, () => [{ kind: 'choice', title: 'Which is better?', prompt: P[k],
        options: sides.map((s, i) => ({ v: i, label: s.text || '(no answer)', color: i ? '#2f80ed' : '#e8495a', disabled: !s.text })) }], 25, { doneMsg: 'Voted!' });
      const votes = [[], []];
      voters.forEach((p) => { const v = first(vm, p); if (v === 0 || v === 1) votes[v].push(p); });
      const per = Math.round(1000 * r / Math.max(1, voters.length));
      const pts = votes.map((v) => v.length * per);
      let wipe = -1;
      if (voters.length >= 2) [0, 1].forEach((i) => { if (votes[i].length === voters.length) { wipe = i; pts[i] += 250 * r; } });
      sides.forEach((s, i) => { if (pts[i]) add(s.p, pts[i]); });
      const win = votes[0].length === votes[1].length ? -1 : votes[0].length > votes[1].length ? 0 : 1;
      wipe >= 0 ? sfx.fanfare() : sfx.ding();
      tv(duel({ votes, pts, win, wipe }));
      renderTop();
      await pause(wipe >= 0 ? 6500 : 5500);
    }
    await scoreboard(ps, `After round ${r}`, 6000, gains);
  }
  // Final round: everybody answers the same prompt, everybody votes.
  const fp = pick(FACEOFF_FINAL);
  tv(`<div class="center"><div class="qn">🔥 Final round</div><h1>${esc(fp)}</h1><p>Everyone answers this one. 400 points for every vote.</p><div id="status"></div></div>`);
  const m = await ask(ps, () => [{ kind: 'text', title: '🔥 Final round', prompt: fp, max: 80, ph: 'Your answer' }], 80, { doneMsg: 'Nice!' });
  const entries = ps.map((p) => ({ p, text: first(m, p), votes: [] })).filter((e) => e.text);
  if (entries.length >= 2) {
    tv(`<div class="fib"><div class="q small">${esc(fp)}</div><div class="choices">${entries.map((e) => `<div class="cho">${esc(e.text)}</div>`).join('')}</div><p class="hint">Vote for your favorite (not your own!)</p><div id="status"></div></div>`);
    const vm = await ask(ps, (p) => [{ kind: 'choice', title: 'Vote for your favorite', prompt: fp,
      options: entries.filter((e) => e.p !== p).map((e) => ({ v: entries.indexOf(e), label: e.text })) }], 35, { doneMsg: 'Voted!' });
    ps.forEach((p) => { const v = first(vm, p); if (v !== undefined && entries[v]) entries[v].votes.push(p); });
    entries.forEach((e) => { e.p.score += 400 * e.votes.length; });
    entries.sort((x, y) => y.votes.length - x.votes.length);
    sfx.ding();
    tv(`<div class="finalVotes"><div class="q small">${esc(fp)}</div>${entries.map((e) => `<div class="fv" style="--c:${e.p.color}"><span class="t">${esc(e.text)}</span>
      <span class="w">${e.p.face} ${esc(e.p.name)}</span><span class="v">${e.votes.map((v) => v.face).join('')} ${e.votes.length ? `<b>+${400 * e.votes.length}</b>` : ''}</span></div>`).join('')}</div>`);
    renderTop();
    await pause(9000);
  }
  await finale(ps);
}

// ── Yeti in the Family: hidden roles for the older crowd ──
// Snowed in at the lodge. Most of the family is human, but a few are yetis in disguise.
// Each round a trail boss picks a crew for the next job and everyone votes on it. On the job, humans
// always help, and yetis may secretly sabotage. 3 jobs done: humans win. 3 wrecked, or 5 crews
// turned down in a row: the yetis win. With the Tracker, one human knows the yetis, and if the
// humans win, the yetis get one guess at who the Tracker is to steal the win.
const YETI_COUNT = { 5: 2, 6: 2, 7: 3, 8: 3, 9: 3, 10: 4, 11: 4, 12: 4 };
const YETI_CREW = { 5: [2, 3, 2, 3, 3], 6: [2, 3, 4, 3, 4], 7: [2, 3, 3, 4, 4], 8: [3, 4, 4, 5, 5], 9: [3, 4, 4, 5, 5], 10: [3, 4, 4, 5, 5], 11: [3, 4, 4, 5, 5], 12: [3, 4, 4, 5, 5] };
async function yeti(ps, g) {
  const N = ps.length;
  const mode = await choose('👣 Yeti in the Family', 'Which rules?', [
    { v: 'tracker', icon: '🔦', label: 'With the Tracker', sub: 'One human secretly knows the yetis (best)' },
    { v: 'classic', icon: '👣', label: 'Classic', sub: 'Just humans and yetis. Good for a first game' },
    { v: 'boots', icon: '🥾', label: 'Tracker + boot checks', sub: 'After a wrecked job, the trail boss secretly checks one crew member' },
  ]);
  const useTracker = mode !== 'classic', boots = mode === 'boots';
  const crew = YETI_CREW[N], Y = YETI_COUNT[N];
  const order = shuffle(ps), yetis = order.slice(0, Y), humans = order.slice(Y);
  const tracker = useTracker ? pick(humans) : null;
  const isY = (p) => yetis.includes(p);
  ps.forEach((p) => {
    const others = yetis.filter((x) => x !== p);
    H.peek.set(p.id, isY(p)
      ? { emoji: '👣', head: 'You are a YETI', color: '#4dabf7', lines: ["You're a yeti in disguise! Wreck 3 of the 5 jobs without getting caught.",
        others.length ? `Your fellow yetis: ${names(others)}` : '', tracker ? 'If the humans win, you get one guess at who the Tracker is. Guess right and the yetis win.' : ''].filter(Boolean) }
      : p === tracker
        ? { emoji: '🔦', head: 'You are the TRACKER', color: '#fcc419', lines: ["You're human, and you saw the footprints. The yetis are:", names(yetis),
          'Steer the family toward the truth, but stay subtle: if the humans win, the yetis get one guess at who you are.'] }
        : { emoji: '🧑', head: 'You are HUMAN', color: '#51cf66', lines: ['Finish 3 of the 5 jobs to keep the lodge running.', 'Some of the family are yetis in disguise. Figure out who, and keep them off the crews!'] });
  });
  tv(`<div class="intro yeti"><div class="ge">🏔️</div><h1>Yeti in the Family</h1>
    <p>A blizzard has snowed the family in at the lodge. Five jobs stand between you and a cozy holiday.</p>
    <p>But <b>${Y} of you</b> are not who you seem: <b>yetis in disguise</b>, out to wreck everything.</p>
    <p>📱 <b>Hold your phone close</b> and hold the card to see who you are. Don't let anyone peek!</p><div id="status"></div></div>`);
  await ask(ps, (p) => [{ kind: 'card', title: 'Your secret role', card: H.peek.get(p.id), ack: 'Got it 🤫' }], 150, { doneMsg: 'Keep it secret!' });
  tv(`<div class="intro yeti rules"><h1>How it works</h1>
    <p>🧭 Each round the <b>trail boss</b> picks a crew for the next job. Talk it over out loud first!</p>
    <p>🗳️ Everyone votes on the crew. More than half say yes, and the crew goes out. If not, the next person is boss, and the storm gets worse.</p>
    <p>✅ On the job, humans always help. ❄️ Yetis can secretly <b>sabotage</b>. One sabotage wrecks the job${N >= 7 ? ' (job 4 needs two)' : ''}.</p>
    <p>🏆 Humans win with <b>3 jobs done</b>. Yetis win with <b>3 jobs wrecked</b>, or if <b>5 crews in a row</b> get turned down.</p>
    ${tracker ? '<p>🔦 One human is the <b>Tracker</b> and knows the yetis. If the humans win, the yetis get one guess at the Tracker to steal the win.</p>' : ''}
    ${boots ? '<p>🥾 After a wrecked job, the trail boss secretly checks one crew member\'s boots. They can tell the truth… or lie.</p>' : ''}
    <div class="dim">⭐ Skip when everyone's ready. Hold 👁 on your phone any time to see your role again.</div></div>`);
  waitAll(ps, '🏔️', 'Read the rules on the TV', 'Hold 👁 at the top to see your role again');
  await pause(30000);

  const st = { jobs: [null, null, null, null, null], storm: 0, boss: Math.floor(Math.random() * N), round: 0 };
  const board = (o = {}) => tv(yetiBoard(ps, crew, st, o));
  const countJobs = (v) => st.jobs.filter((j) => j === v).length;
  let ending = null;
  while (!ending) {
    if (countJobs('ok') >= 3) { ending = 'humans'; break; }
    if (countJobs('bad') >= 3) { ending = 'wrecked'; break; }
    const r = st.round, k = crew[r], need = r === 3 && N >= 7 ? 2 : 1, boss = ps[st.boss], job = YETI_JOBS[r];
    board({ msg: `🧭 <b>${boss.face} ${esc(boss.name)}</b> is trail boss. Talk it over, then the boss picks <b>${k}</b> for the crew.`, status: true });
    waitAll(ps.filter((p) => p !== boss), '🗣️', 'Talk it over!', `${boss.name} is picking ${k} for the crew.`);
    const cm = await ask([boss], () => [{ kind: 'choice', pick: k, title: "You're the trail boss 🧭", prompt: `Pick ${k} for the crew: ${job[0]} ${job[1]}`,
      options: ps.map((p) => ({ v: p.id, icon: p.face, label: p.name + (p === boss ? ' (you)' : '') })) }], 300);
    let chosen = (first(cm, boss) || []).map((id) => ps.find((p) => p.id === id)).filter(Boolean);
    if (chosen.length !== k) chosen = shuffle(ps).slice(0, k);
    board({ crew: chosen, msg: `${boss.face} ${esc(boss.name)} picked this crew. <b>Everyone vote!</b>`, status: true });
    const vm = await ask(ps, () => [{ kind: 'choice', title: 'Vote on the crew 🗳️', prompt: `${boss.name} picked ${names(chosen)} for "${job[1]}"`,
      options: [{ v: 'y', icon: '👍', label: 'Approve', color: '#2b8a3e' }, { v: 'n', icon: '👎', label: 'Reject', color: '#c92a2a' }] }], 120, { doneMsg: 'Voted!' });
    const yes = ps.filter((p) => first(vm, p) === 'y'), no = ps.filter((p) => first(vm, p) !== 'y');
    const ok = yes.length > N / 2;
    st.boss = (st.boss + 1) % N;
    if (!ok) st.storm++;
    ok ? sfx.ding() : sfx.boo();
    board({ crew: chosen, votes: { yes, no }, msg: ok ? '✅ Crew approved! They head out into the snow…' : st.storm >= 5 ? '🌨️ Turned down a fifth time…' : `❌ Turned down. The storm gets worse (${st.storm} of 5).` });
    await pause(7000);
    if (!ok) { if (st.storm >= 5) ending = 'storm'; continue; }
    st.storm = 0;
    board({ crew: chosen, msg: `The crew is out: ${job[0]} <b>${esc(job[1])}</b>. Crew, choose on your phones…`, status: true });
    waitAll(ps.filter((p) => !chosen.includes(p)), '🥶', 'The crew is out working', 'Will the job get done?');
    const jm = await ask(chosen, (p) => [{ kind: 'choice', title: `${job[0]} ${job[1]}`, prompt: isY(p) ? 'Help the family… or wreck the job?' : 'Humans always help. (Tap Help.)',
      options: [{ v: 'help', icon: '✅', label: 'Help', color: '#2b8a3e' }, { v: 'sab', icon: '❄️', label: 'Sabotage', color: '#1c7ed6', disabled: !isY(p), sub: isY(p) ? '' : 'Only yetis can' }] }], 90, { doneMsg: 'Done!' });
    const cards = shuffle(chosen.map((p) => (first(jm, p) === 'sab' ? 'sab' : 'help')));
    const sabs = cards.filter((c) => c === 'sab').length, success = sabs < need;
    waitAll(ps, '📺', 'Checking the work…', 'Watch the TV');
    for (let i = 1; i <= cards.length; i++) {
      board({ cards: cards.slice(0, i), total: cards.length, msg: 'Checking the work…' });
      cards[i - 1] === 'sab' ? sfx.boo() : sfx.tick();
      await pause(1300);
    }
    st.jobs[r] = success ? 'ok' : 'bad';
    success ? sfx.ding() : sfx.boo();
    board({ cards, total: cards.length, msg: success ? `✅ <b>${esc(job[1])}</b>: done!${sabs ? ` (${sabs} sabotage, but job 4 needs two)` : ''}` : `❄️ <b>Sabotaged!</b> ${sabs} sabotage${sabs > 1 ? 's' : ''} in the pile.` });
    await pause(7000);
    st.round++;
    if (!success && boots && countJobs('bad') < 3) {
      const cand = chosen.filter((p) => p !== boss);
      if (cand.length) {
        board({ msg: `🥾 ${boss.face} ${esc(boss.name)} gets to secretly check one crew member's boots.`, status: true });
        waitAll(ps.filter((p) => p !== boss), '🥾', 'Boot check', `${boss.name} is checking someone's boots.`);
        const bm = await ask([boss], () => [{ kind: 'choice', title: 'Boot check 🥾', prompt: 'Whose boots do you check?', options: cand.map((p) => ({ v: p.id, icon: p.face, label: p.name })) }], 120);
        const tgt = ps.find((p) => p.id === first(bm, boss)) || pick(cand);
        await ask([boss], () => [{ kind: 'card', title: 'Boot check 🥾', ack: 'Got it',
          card: { emoji: isY(tgt) ? '👣' : '🥾', head: `${tgt.name}: ${isY(tgt) ? 'YETI' : 'human'} footprints`, color: isY(tgt) ? '#4dabf7' : '#51cf66', lines: ["Tell everyone what you saw… or don't. You could even lie."] } }], 60);
        board({ msg: `🥾 ${boss.face} ${esc(boss.name)} checked <b>${tgt.face} ${esc(tgt.name)}</b>'s boots. What did they see?` });
        await pause(6000);
      }
    }
  }
  let caught = null;
  if (ending === 'humans' && tracker) {
    const hunter = yetis.find((p) => p.online || p.bot) || yetis[0];
    sfx.boo();
    tv(`<div class="intro yeti"><div class="ge">🔦</div><h1>3 jobs done… but wait!</h1><p>Yetis, reveal yourselves: ${faceRow(yetis)}</p>
      <p>The yetis get one last chance. Talk it over out loud: <b>who is the Tracker?</b></p><p>${hunter.face} ${esc(hunter.name)} makes the final pick. Guess right and the yetis win.</p><div id="status"></div></div>`);
    waitAll(ps.filter((p) => p !== hunter), '🔦', 'The yetis are hunting the Tracker', 'Act natural…');
    const hm = await ask([hunter], () => [{ kind: 'choice', title: 'Find the Tracker 🔦', prompt: 'Who saw your footprints?', options: humans.map((p) => ({ v: p.id, icon: p.face, label: p.name })) }], 300);
    caught = ps.find((p) => p.id === first(hm, hunter)) || pick(humans);
    if (caught === tracker) ending = 'caught';
  }
  const humansWin = ending === 'humans';
  humansWin ? sfx.fanfare() : sfx.boo();
  const why = { humans: caught && tracker ? `The yetis guessed ${caught.name}, but the Tracker was ${tracker.name}!` : 'Three jobs done. The lodge is warm, the feast is ready.',
    caught: `The yetis found the Tracker (${tracker && tracker.name}) and steal the win!`, wrecked: 'Three jobs wrecked. The lodge is a frozen mess.', storm: 'Five crews turned down in a row. The storm buries the lodge.' }[ending];
  ps.forEach((p) => setScreen(p, { kind: 'wait', emoji: humansWin !== isY(p) ? '🏆' : '😩', title: humansWin !== isY(p) ? 'You win!' : 'You lose', text: why }));
  tv(`<div class="finale yetiEnd ${humansWin ? '' : 'cold'}">${humansWin ? confetti() : '<div class="snow"></div>'}<div class="crown">${humansWin ? '🏡' : '👣'}</div>
    <h1>${humansWin ? 'The humans win!' : 'The yetis win!'}</h1><p>${esc(why)}</p>
    <div class="roles">${ps.map((p) => `<div class="role ${isY(p) ? 'y' : p === tracker ? 't' : 'h'}"><span class="f">${p.face}</span><b>${esc(p.name)}</b><small>${isY(p) ? '👣 Yeti' : p === tracker ? '🔦 Tracker' : '🧑 Human'}</small></div>`).join('')}</div></div>`);
  await pause(20000);
}
function yetiBoard(ps, crew, st, o) {
  const N = ps.length;
  const jobs = YETI_JOBS.map((j, i) => `<div class="job ${st.jobs[i] || ''} ${i === st.round && !st.jobs[i] ? 'cur' : ''}">
    <div class="je">${st.jobs[i] === 'ok' ? '✅' : st.jobs[i] === 'bad' ? '❄️' : j[0]}</div><div class="jn">${esc(j[1])}</div>
    <div class="jc">👥 ${crew[i]}${i === 3 && N >= 7 ? ' · 2 ❄️ to wreck' : ''}</div></div>`).join('');
  const storm = [0, 1, 2, 3, 4].map((i) => `<span class="${i < st.storm ? 'on' : ''}">🌨️</span>`).join('');
  const bossRow = ps.map((p, i) => `<span class="chip ${i === st.boss ? 'boss' : ''}" style="--c:${p.color}">${i === st.boss ? '🧭 ' : ''}${p.face} ${esc(p.name)}</span>`).join('');
  let mid = '';
  if (o.votes) {
    mid = `<div class="votes"><div class="vcol yes"><h3>👍 Approve (${o.votes.yes.length})</h3>${faceRow(o.votes.yes)}</div><div class="vcol no"><h3>👎 Reject (${o.votes.no.length})</h3>${faceRow(o.votes.no)}</div></div>`;
  } else if (o.cards) {
    mid = `<div class="jobCards">${Array.from({ length: o.total }, (_, i) => o.cards[i] ? `<div class="jcard ${o.cards[i]} flip">${o.cards[i] === 'sab' ? '❄️<small>Sabotage</small>' : '✅<small>Help</small>'}</div>` : '<div class="jcard back">?</div>').join('')}</div>`;
  } else if (o.crew) {
    mid = `<div class="crew"><h3>The crew</h3>${faceRow(o.crew, 'large')}</div>`;
  }
  return `<div class="yetiBoard"><div class="jobs">${jobs}</div>
    <div class="row2"><div class="storm" title="Crews turned down in a row">Storm ${storm}</div><div class="order">${bossRow}</div></div>
    ${mid}<div class="msg">${o.msg || ''}</div>${o.status ? '<div id="status"></div>' : ''}</div>`;
}

// ── Family questions editor (?edit) ──
async function editor() {
  document.body.className = 'edit';
  let qs = await familyQuestions();
  const app = $('app');
  const row = (q, i) => `<div class="eq" data-i="${i}">
    <input class="q" placeholder="Question, e.g. Who got lost at Zion in 2019?" value="${esc(q.q)}" maxlength="200">
    <input class="a" placeholder="Right answer" value="${esc(q.a)}" maxlength="60">
    <input class="w" placeholder="Wrong answer" value="${esc((q.w || [])[0] || '')}" maxlength="60">
    <input class="w" placeholder="Wrong answer" value="${esc((q.w || [])[1] || '')}" maxlength="60">
    <input class="w" placeholder="Wrong answer" value="${esc((q.w || [])[2] || '')}" maxlength="60">
    <button class="del" title="Delete">🗑</button></div>`;
  const read = () => [...app.querySelectorAll('.eq')].map((el) => ({ q: el.querySelector('.q').value.trim(), a: el.querySelector('.a').value.trim(),
    w: [...el.querySelectorAll('.w')].map((x) => x.value.trim()).filter(Boolean) }));
  const draw = () => {
    app.innerHTML = `<div class="editor"><h1>👪 Family questions</h1>
      <p>Questions about your own family, for <b>Know-It-All</b> and <b>Big Fibs</b>. Know-It-All needs the three wrong answers too. Big Fibs only needs the question and the right answer (players make up the fakes).</p>
      <p class="dim">Tip for Big Fibs: write it with a blank, like "Grandpa's first car was a ___."</p>
      <div id="list">${qs.map(row).join('')}</div>
      <div class="ebtns"><button id="add">＋ Add a question</button><button id="save" class="big">💾 Save</button><a href="./">← Back</a></div><div id="msg"></div></div>`;
    $('add').onclick = () => { qs = read(); qs.push({ q: '', a: '', w: [] }); draw(); app.querySelector('.eq:last-child .q').focus(); };
    $('list').onclick = (e) => { if (e.target.classList.contains('del')) { qs = read(); qs.splice(+e.target.parentNode.dataset.i, 1); draw(); } };
    $('save').onclick = async () => {
      qs = read().filter((q) => q.q && q.a);
      try {
        const r = await fetch('/party-data/questions', { method: 'POST', body: JSON.stringify(qs) });
        if (!r.ok) throw new Error(r.status);
        qs = await r.json();
        draw();
        $('msg').textContent = `Saved ${qs.length} question${qs.length === 1 ? '' : 's'} ✓ (${qs.filter((q) => q.w.length >= 3).length} ready for Know-It-All)`;
      } catch (err) { $('msg').textContent = 'Could not save: ' + err.message; }
    };
  };
  if (!qs.length) qs = [{ q: '', a: '', w: [] }];
  draw();
}

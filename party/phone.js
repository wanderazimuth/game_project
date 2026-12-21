// The phone: a controller that shows whatever screen the TV sends it.
// Screens: wait, choice (one pick, or exactly `pick` of them), text, draw, card (a secret, hold to see).

const P = {
  ws: null, code: '', seat: null, joined: false, leaving: false, retry: null, giveUpAt: 0,
  id: localStorage.getItem('party-id') || Math.random().toString(36).slice(2, 12),
  name: localStorage.getItem('party-name') || '',
  face: localStorage.getItem('party-face') || pick(FACES),
  screen: null, vip: null, sent: false, got: 0, drafts: {}, strokes: [], ink: INK[0], width: 14,
};
localStorage.setItem('party-id', P.id);

function phoneJoin(prefill) {
  document.body.className = 'phone';
  const app = document.getElementById('app');
  app.innerHTML = `
    <div class="join">
      <h1>🎉 Party Pack</h1>
      <label>Your name<input id="nm" maxlength="12" autocomplete="off" value="${esc(P.name)}" placeholder="Name"></label>
      <div class="lbl">Pick your face</div>
      <div class="faces" id="faces">${FACES.map((f) => `<button class="${f === P.face ? 'on' : ''}">${f}</button>`).join('')}</div>
      <div class="lbl">Tap your game</div>
      <div id="rooms" class="rooms"><div class="dim">Looking for a game on the TV…</div></div>
      <div class="codeRow"><input id="code" inputmode="numeric" maxlength="3" placeholder="Code" value="${esc(prefill || '')}"><button id="go" class="big">Join</button></div>
      <div id="err" class="err"></div>
    </div>`;
  const faces = document.getElementById('faces');
  faces.onclick = (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    P.face = e.target.textContent;
    faces.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.target));
  };
  const go = (code) => {
    const name = document.getElementById('nm').value.trim();
    if (!name) { document.getElementById('err').textContent = 'Type your name first'; document.getElementById('nm').focus(); return; }
    if (!/^\d{3}$/.test(code)) { document.getElementById('err').textContent = 'The code is the 3 numbers on the TV'; return; }
    P.name = name; P.code = code;
    localStorage.setItem('party-name', name);
    localStorage.setItem('party-face', P.face);
    clearInterval(P.roomPoll);
    P.leaving = false;
    P.giveUpAt = Date.now() + 90000;
    connect();
  };
  document.getElementById('go').onclick = () => go(document.getElementById('code').value.trim());
  document.getElementById('rooms').onclick = (e) => { const b = e.target.closest('button'); if (b) go(b.dataset.code); };
  const poll = () => fetch('/rooms/party').then((r) => r.json()).then((rooms) => {
    const el = document.getElementById('rooms');
    if (!el) return;
    el.innerHTML = rooms.length ? rooms.map((r) => `<button class="room" data-code="${esc(r.code)}">📺 ${esc(r.name || 'Party')} <b>${esc(r.code)}</b> <span>${r.players - 1} 📱</span></button>`).join('')
      : '<div class="dim">No game yet. Open Party Pack on the TV, or type the code.</div>';
  }).catch(() => {});
  poll();
  clearInterval(P.roomPoll);
  P.roomPoll = setInterval(poll, 2500);
  if (prefill && P.name) go(prefill);
}

function connect() {
  clearTimeout(P.retry);
  try { P.ws = new WebSocket(wsURL(P.code, false)); } catch (e) { return retryLater(); }
  const ws = P.ws;
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'seat') {
      P.seat = m.seat; P.joined = true;
      send({ t: 'hi', id: P.id, name: P.name, face: P.face });
      banner('');
    } else if (m.type === 'no_room' || m.type === 'room_full' || m.type === 'started') {
      if (P.joined && m.type === 'no_room' && Date.now() < P.giveUpAt) return;   // the TV is coming back: keep trying
      P.leaving = true;
      phoneJoin();
      document.getElementById('err').textContent = m.type === 'room_full' ? 'That game is full (16 phones).' : 'No game with that code. Check the TV.';
    } else if (m.type === 'host_left') {
      banner('The TV disconnected. Waiting for it to come back…');
      P.giveUpAt = Date.now() + 90000;
    } else if (m.t === 'screen') {
      showScreen(m.s, m.vip);
    }
  };
  ws.onclose = () => { if (ws === P.ws && !P.leaving) retryLater(); };
}
function retryLater() {
  if (P.leaving) return;
  if (P.joined && Date.now() > P.giveUpAt) {
    P.leaving = true; P.joined = false;
    phoneJoin();
    document.getElementById('err').textContent = 'Lost the game. Join again when the TV is ready.';
    return;
  }
  banner('Reconnecting…');
  P.retry = setTimeout(connect, 1500);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && P.joined && !P.leaving && (!P.ws || P.ws.readyState > 1)) {
    P.giveUpAt = Date.now() + 90000;
    connect();
  }
});
function send(o) { if (P.ws && P.ws.readyState === 1) P.ws.send(JSON.stringify(o)); }
function banner(text) {
  let b = document.getElementById('banner');
  if (!b) { b = document.createElement('div'); b.id = 'banner'; document.body.appendChild(b); }
  b.textContent = text;
  b.style.display = text ? 'block' : 'none';
  if (text === '' && P.joined) P.giveUpAt = Date.now() + 90000;
}

function answer(v) {
  if (!P.screen || P.sent) return;
  P.sent = true;
  send({ t: 'ans', sid: P.screen.sid, v });
  if (navigator.vibrate) navigator.vibrate(30);
  const body = document.getElementById('body');
  if (body) body.innerHTML = `<div class="wait"><div class="emoji">✅</div><h2>Got it!</h2><p>Look at the TV</p></div>`;
}

// Draw the screen the TV sent. The same screen sent again (after reconnecting) keeps what you typed or drew.
function showScreen(s, vip) {
  const same = P.screen && P.screen.sid === s.sid;
  P.vip = vip;
  if (same && P.sent) { renderVip(); return; }
  if (!same) { P.screen = s; P.sent = false; P.got = Date.now(); if (s.kind === 'draw') P.strokes = []; }
  else { P.screen.secs = s.secs; P.got = Date.now(); }
  document.body.className = 'phone';
  const app = document.getElementById('app');
  if (same && (s.kind === 'text' || s.kind === 'draw') && document.getElementById('body')) { renderVip(); return; }
  document.querySelectorAll('.peekPop').forEach((e) => e.remove());
  app.innerHTML = `
    <div class="top"><span class="me">${esc(P.face)} ${esc(P.name)}</span><span id="clock" class="clock"></span>${s.score != null ? `<span class="pts">${s.score.toLocaleString()}</span>` : ''}</div>
    ${s.peek ? `<button class="peekBtn" id="peek">👁 Hold to see your role</button>` : ''}
    <div id="body" class="body"></div>
    <div id="vipbar"></div>`;
  const body = document.getElementById('body');
  const head = (s.title ? `<div class="title">${esc(s.title)}</div>` : '') + (s.prompt ? `<div class="prompt">${esc(s.prompt)}</div>` : '');
  if (s.kind === 'wait') {
    body.innerHTML = `<div class="wait"><div class="emoji">${esc(s.emoji || '📺')}</div><h2>${esc(s.title || '')}</h2><p>${esc(s.text || '')}</p></div>`;
  } else if (s.kind === 'choice') {
    const chosen = new Set();
    body.innerHTML = head + (s.img ? '<div id="img" class="imgBox"></div>' : '') + `<div class="opts ${s.tiles ? 'tiles' : ''}">${s.options.map((o, i) =>
      `<button class="opt" data-i="${i}" ${o.disabled ? 'disabled' : ''} style="${o.color ? `background:${o.color};color:#fff` : ''}">
        ${o.icon ? `<span class="ico">${esc(o.icon)}</span>` : ''}<span>${esc(o.label)}</span>${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</button>`).join('')}</div>
      ${s.pick ? `<button id="send" class="big" disabled>Pick ${s.pick}</button>` : ''}`;
    if (s.img) document.getElementById('img').appendChild(drawingCanvas(s.img, 600));
    body.querySelectorAll('.opt').forEach((b) => b.onclick = () => {
      const o = s.options[+b.dataset.i];
      if (!s.pick) return answer(o.v);
      if (chosen.has(o.v)) chosen.delete(o.v); else if (chosen.size < s.pick) chosen.add(o.v);
      b.classList.toggle('on', chosen.has(o.v));
      const btn = document.getElementById('send');
      btn.disabled = chosen.size !== s.pick;
      btn.textContent = chosen.size === s.pick ? 'Send' : `Pick ${s.pick - chosen.size} more`;
    });
    if (s.pick) document.getElementById('send').onclick = () => answer([...chosen]);
  } else if (s.kind === 'text') {
    body.innerHTML = head + (s.img ? '<div id="img" class="imgBox"></div>' : '') + (s.err ? `<div class="err">${esc(s.err)}</div>` : '') +
      `<textarea id="txt" maxlength="${s.max || 60}" rows="2" placeholder="${esc(s.ph || '')}" autocomplete="off"></textarea><button id="send" class="big">Send</button>`;
    if (s.img) document.getElementById('img').appendChild(drawingCanvas(s.img, 600));
    const txt = document.getElementById('txt');
    txt.value = P.drafts[s.key || s.sid] || '';
    txt.oninput = () => { P.drafts[s.key || s.sid] = txt.value; };
    txt.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('send').click(); } };
    document.getElementById('send').onclick = () => { const v = txt.value.trim(); if (v) answer(v); else txt.focus(); };
    if (!s.img) setTimeout(() => txt.focus(), 50);
  } else if (s.kind === 'draw') {
    renderDraw(body, head);
  } else if (s.kind === 'card') {
    body.innerHTML = head + `<div class="secret" id="secret"><div class="cover">🤫 Hold to see<br><small>(don't let anyone peek)</small></div><div class="inside">${cardHTML(s.card)}</div></div>
      ${s.ack ? `<button id="send" class="big">${esc(s.ack)}</button>` : ''}`;
    holdToShow(document.getElementById('secret'));
    if (s.ack) document.getElementById('send').onclick = () => answer('ok');
  }
  if (s.peek) {
    const pk = document.getElementById('peek');
    const pop = document.createElement('div');
    pop.className = 'peekPop';
    pop.innerHTML = cardHTML(s.peek);
    document.body.appendChild(pop);
    const show = (on) => (e) => { e.preventDefault(); pop.style.display = on ? 'flex' : 'none'; };
    pk.addEventListener('pointerdown', show(true));
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => pk.addEventListener(t, show(false)));
  }
  renderVip();
}
function cardHTML(c) {
  return `<div class="cardFace" style="--c:${c.color || '#4dabf7'}"><div class="emoji">${esc(c.emoji || '')}</div><h2>${esc(c.head || '')}</h2>${(c.lines || []).map((l) => `<p>${esc(l)}</p>`).join('')}</div>`;
}
function holdToShow(el) {
  const on = (e) => { e.preventDefault(); el.classList.add('show'); };
  const off = () => el.classList.remove('show');
  el.addEventListener('pointerdown', on);
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => el.addEventListener(t, off));
}
// The person running the night (the first phone to join) also gets Next and End game.
function renderVip() {
  const bar = document.getElementById('vipbar');
  if (!bar) return;
  bar.innerHTML = P.vip ? `<div class="vip"><span>⭐ You're running the game</span>${P.vip.next ? `<button data-c="next">${esc(P.vip.next)}</button>` : ''}<button data-c="end" class="endBtn">End game</button></div>` : '';
  bar.querySelectorAll('button').forEach((b) => b.onclick = () => {
    if (b.dataset.c === 'end') {
      if (b.dataset.armed) send({ t: 'cmd', c: 'end' });
      else { b.dataset.armed = 1; b.textContent = 'Tap again to end'; setTimeout(() => { b.textContent = 'End game'; delete b.dataset.armed; }, 3000); }
    } else send({ t: 'cmd', c: b.dataset.c });
  });
}
setInterval(() => {
  const el = document.getElementById('clock');
  if (!el || !P.screen || !P.screen.secs || P.sent) { if (el) el.textContent = ''; return; }
  const left = Math.max(0, Math.ceil(P.screen.secs - (Date.now() - P.got) / 1000));
  el.textContent = `⏱ ${left}`;
  el.classList.toggle('low', left <= 5);
}, 250);

function renderDraw(body, head) {
  const size = Math.min(window.innerWidth - 20, window.innerHeight - (P.vip ? 310 : 250), 560);
  body.innerHTML = head + `<canvas id="pad" style="width:${size}px;height:${size}px"></canvas>
    <div class="inks">${INK.map((c) => `<button data-c="${c}" style="background:${c}" class="${c === P.ink ? 'on' : ''}"></button>`).join('')}</div>
    <div class="tools"><button data-w="6">·</button><button data-w="14">●</button><button data-w="34">⬤</button><button id="undo">↶ Undo</button><button id="send" class="big">Done</button></div>`;
  const cv = document.getElementById('pad');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = cv.height = Math.round(size * dpr);
  drawStrokes(cv, P.strokes);
  const ctx = cv.getContext('2d');
  let cur = null;
  const pt = (e) => { const r = cv.getBoundingClientRect(); return [Math.round((e.clientX - r.left) / r.width * 1000), Math.round((e.clientY - r.top) / r.height * 1000)]; };
  cv.onpointerdown = (e) => {
    cv.setPointerCapture(e.pointerId);
    cur = { c: P.ink, w: P.width, p: pt(e) };
    P.strokes.push(cur);
    drawStrokes(cv, P.strokes);
  };
  cv.onpointermove = (e) => {
    if (!cur) return;
    const [x, y] = pt(e), p = cur.p, lx = p[p.length - 2], ly = p[p.length - 1];
    if (Math.hypot(x - lx, y - ly) < 5) return;
    p.push(Math.max(0, Math.min(1000, x)), Math.max(0, Math.min(1000, y)));
    const s = cv.width / 1000;
    ctx.strokeStyle = cur.c; ctx.lineWidth = cur.w * s; ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(lx * s, ly * s); ctx.lineTo(x * s, y * s); ctx.stroke();
  };
  cv.onpointerup = cv.onpointercancel = () => { cur = null; };
  body.querySelectorAll('.inks button').forEach((b) => b.onclick = () => {
    P.ink = b.dataset.c;
    body.querySelectorAll('.inks button').forEach((x) => x.classList.toggle('on', x === b));
  });
  const widths = body.querySelectorAll('[data-w]');
  const markW = () => widths.forEach((x) => x.classList.toggle('on', +x.dataset.w === P.width));
  widths.forEach((b) => b.onclick = () => { P.width = +b.dataset.w; markW(); });
  markW();
  document.getElementById('undo').onclick = () => { P.strokes.pop(); drawStrokes(cv, P.strokes); };
  document.getElementById('send').onclick = () => answer(P.strokes);
}

let playerToken = sessionStorage.getItem('pacHunterToken');
if (!playerToken) {
  playerToken = Math.random().toString(36).slice(2) + Date.now().toString(36);
  sessionStorage.setItem('pacHunterToken', playerToken);
}

const socket = io({ transports: ['websocket'], auth: { token: playerToken } });

const screens = {
  menu: document.getElementById('screen-menu'),
  lobby: document.getElementById('screen-lobby'),
  game: document.getElementById('screen-game'),
  results: document.getElementById('screen-results'),
};

let currentCode = null;
let myRole = null;
let lobbyState = null;
let maze = null;
let pellets = new Set();
let gameState = null;
let camX = 0;
let camY = 0;
let lastFrameTime = performance.now();
const RUNNER_ROLES = ['runner1', 'runner2', 'runner3'];
const HUNTER_ROLES = ['hunter1', 'hunter2'];
const ALL_ROLES = [...RUNNER_ROLES, ...HUNTER_ROLES];
const isHunterRole = (role) => role === 'hunter1' || role === 'hunter2';
const ROLE_META = {
  runner1: { label: 'RUNNER 1', color: '#FACC15', cls: 'c-yellow' },
  runner2: { label: 'RUNNER 2', color: '#F472B6', cls: 'c-pink' },
  runner3: { label: 'RUNNER 3', color: '#38BDF8', cls: 'c-cyan' },
  hunter1: { label: 'HUNTER 1', color: '#FF3B3B', cls: 'c-red' },
  hunter2: { label: 'HUNTER 2', color: '#FB923C', cls: 'c-orange' },
};

const renderPos = {
  runner1: { x: 1, y: 1 },
  runner2: { x: 43, y: 1 },
  runner3: { x: 1, y: 21 },
  hunter1: { x: 43, y: 43 },
  hunter2: { x: 1, y: 43 },
};
const dashTrails = { runner1: [], runner2: [], runner3: [] };
let lastClockTickAt = 0;
let lastDashSoundAt = 0;
let lastPelletCount = 0;

const cornerControls = document.getElementById('corner-controls');

function showScreen(name, path) {
  Object.values(screens).forEach((el) => el.classList.remove('active'));
  screens[name].classList.add('active');
  document.body.classList.toggle('in-game', name === 'game');
  cornerControls.classList.toggle('hidden', name !== 'lobby' && name !== 'game');
  if (path && window.location.pathname !== path) {
    history.pushState({}, '', path);
  }
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = String(Math.floor(s / 60)).padStart(2, '0');
  const rem = String(s % 60).padStart(2, '0');
  return `${m}:${rem}`;
}

// --- MAIN MENU ---
const btnCreate = document.getElementById('btn-create');
const btnJoinToggle = document.getElementById('btn-join-toggle');
const joinForm = document.getElementById('join-form');
const inputCode = document.getElementById('input-room-code');
const btnJoinEnter = document.getElementById('btn-join-enter');
const btnHowTo = document.getElementById('btn-how-to-play');
const modalHowTo = document.getElementById('modal-howto');
const btnCloseHowTo = document.getElementById('btn-close-howto');
const menuError = document.getElementById('menu-error');

btnCreate.addEventListener('click', () => {
  SFX.click();
  menuError.classList.add('hidden');
  socket.emit('createRoom');
});

btnJoinToggle.addEventListener('click', () => {
  SFX.click();
  joinForm.classList.toggle('hidden');
  if (!joinForm.classList.contains('hidden')) {
    inputCode.focus();
  }
});

function submitJoin() {
  SFX.click();
  const code = inputCode.value.trim().toUpperCase();
  if (code.length !== 4) {
    menuError.textContent = 'ENTER A 4-CHAR CODE';
    menuError.classList.remove('hidden');
    return;
  }
  menuError.classList.add('hidden');
  socket.emit('joinRoom', { code });
}

btnJoinEnter.addEventListener('click', submitJoin);
inputCode.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') submitJoin();
});

btnHowTo.addEventListener('click', () => {
  SFX.click();
  modalHowTo.classList.remove('hidden');
});
btnCloseHowTo.addEventListener('click', () => {
  SFX.click();
  modalHowTo.classList.add('hidden');
});

// --- LOBBY ---
const lobbyCodeEl = document.getElementById('lobby-code');
const lobbyCountEl = document.getElementById('lobby-count');
const lobbyQrEl = document.getElementById('lobby-qr');
const lobbyUrlEl = document.getElementById('lobby-lan-url');
const btnStartGame = document.getElementById('btn-start-game');
const roleSlots = document.querySelectorAll('.role-slot');

roleSlots.forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!currentCode) return;
    socket.emit('selectRole', { code: currentCode, role: btn.dataset.role });
  });
});

btnStartGame.addEventListener('click', () => {
  if (!currentCode) return;
  socket.emit('startGame', { code: currentCode });
});

let lastJoinUrl = '';
let copyTimer = null;
lobbyUrlEl.addEventListener('click', () => {
  const url = lastJoinUrl || lobbyUrlEl.textContent;
  if (!url || url.includes('----')) return;
  navigator.clipboard?.writeText(url).catch(() => {});
  SFX.click();
  lastJoinUrl = url;
  lobbyUrlEl.textContent = 'COPIED!';
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    lobbyUrlEl.textContent = lastJoinUrl;
  }, 1200);
});

function renderLobby(lobby) {
  lobbyState = lobby;
  currentCode = lobby.code;
  lobbyCodeEl.textContent = lobby.code;

  let count = 0;
  myRole = null;

  ALL_ROLES.forEach((role) => {
    const slotData = lobby.roles[role];
    const slotBtn = document.querySelector(`.role-slot[data-role="${role}"]`);
    const statusEl = document.getElementById(`status-${role}`);

    slotBtn.classList.remove('mine', 'ready');
    if (!slotData) {
      statusEl.textContent = 'JOIN';
    } else {
      count++;
      if (slotData.id === socket.id) {
        myRole = role;
        slotBtn.classList.add('mine');
      }
      if (slotData.ready) {
        slotBtn.classList.add('ready');
        statusEl.textContent = 'READY';
      } else {
        statusEl.textContent = slotData.id === socket.id ? 'CLICK TO READY' : 'TAKEN';
      }
    }
  });

  lobbyCountEl.textContent = count;
  const isHost = lobby.hostToken === playerToken;
  const occupied = ALL_ROLES.filter((r) => lobby.roles[r]);
  const canStart =
    occupied.some((r) => !isHunterRole(r)) &&
    occupied.some((r) => isHunterRole(r)) &&
    occupied.every((r) => lobby.roles[r].ready);
  btnStartGame.disabled = !(isHost && canStart);
  btnStartGame.textContent = isHost ? 'START GAME' : 'WAITING FOR HOST';
}

// --- IN-GAME CANVAS & CONTROLS ---
const canvas = document.getElementById('game-canvas');
const ctx = canvas.getContext('2d');
const hudLeft = document.getElementById('hud-left');
const hudCenter = document.getElementById('hud-center');
const hudRight = document.getElementById('hud-right');
const spectatorBanner = document.getElementById('spectator-banner');
const proximityWarn = document.getElementById('proximity-warning');
const btnShot = document.getElementById('btn-shot');
const btnDash = document.getElementById('btn-dash');
const dualBarWrap = document.getElementById('dual-bar-wrap');
const barTopFill = document.getElementById('bar-top-fill');
const barBotFill = document.getElementById('bar-bot-fill');
const btnView = document.getElementById('btn-view');

const hitFlashUntil = { runner1: 0, runner2: 0, runner3: 0, hunter1: 0, hunter2: 0 };
let fireTimer = null;
let lastShotSoundAt = 0;

const viewAnim = {
  active: false,
  startTime: 0,
  duration: 5000,
  playedClose: false,
};

function resizeCanvas() {
  const wrap = canvas.parentElement;
  canvas.width = wrap.clientWidth;
  canvas.height = wrap.clientHeight;
}
window.addEventListener('resize', resizeCanvas);

function sendDir(dir) {
  if (!currentCode || !screens.game.classList.contains('active')) return;
  socket.emit('playerInput', { code: currentCode, dir });
}

function sendDash() {
  if (!currentCode || !screens.game.classList.contains('active')) return;
  if (myRole && !isHunterRole(myRole) && gameState?.players[myRole]?.alive) {
    const now = performance.now();
    const me = gameState.players[myRole];
    if (now - lastDashSoundAt >= 250) {
      if (me.pellets >= 10 && !me.dashing) {
        SFX.dash();
        lastDashSoundAt = now;
      } else if (me.pellets < 10) {
        SFX.dashLocked();
        lastDashSoundAt = now;
      }
    }
  }
  socket.emit('playerDash', { code: currentCode });
}

function sendView() {
  if (!currentCode || !screens.game.classList.contains('active') || !myRole) return;
  socket.emit(isHunterRole(myRole) ? 'hunterView' : 'runnerView', { code: currentCode });
}

function fireShot() {
  if (!currentCode || !screens.game.classList.contains('active') || !gameState || !myRole) return;
  const me = gameState.players[myRole];
  if (!me) return;
  if (isHunterRole(myRole)) {
    if (!me.alive || me.hp <= 0 || (me.viewCharge || 0) < 8) return;
  } else if (!me.alive || me.hp <= 0) {
    return;
  }
  const now = performance.now();
  if (now - lastShotSoundAt >= 180) {
    SFX.shoot();
    lastShotSoundAt = now;
  }
  socket.emit('playerShot', { code: currentCode });
}

function startFiring() {
  if (fireTimer) return;
  fireShot();
  fireTimer = setInterval(fireShot, 220);
}

function stopFiring() {
  if (fireTimer) {
    clearInterval(fireTimer);
    fireTimer = null;
  }
}

const DEFAULT_KEYBINDS = { view: 'KeyV', shot: 'KeyF', dash: 'Space' };
let keybinds = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem('pacHunterKeybinds') || 'null');
    return saved && saved.view && saved.shot && saved.dash ? saved : { ...DEFAULT_KEYBINDS };
  } catch {
    return { ...DEFAULT_KEYBINDS };
  }
})();
let listeningAction = null;

function formatKeyCode(code) {
  if (code === 'Space') return 'SPACE';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Shift')) return 'SHIFT';
  if (code.startsWith('Control')) return 'CTRL';
  if (code.startsWith('Alt')) return 'ALT';
  return code.toUpperCase();
}

function matchesBind(e, bindCode) {
  if (e.code === bindCode) return true;
  if (bindCode.startsWith('Shift') && e.key === 'Shift') return true;
  return false;
}

let currentInput = { dx: 0, dy: 0 };
const heldKeys = new Set();
const KEY_DIR = {
  w: { dx: 0, dy: -1 },
  arrowup: { dx: 0, dy: -1 },
  s: { dx: 0, dy: 1 },
  arrowdown: { dx: 0, dy: 1 },
  a: { dx: -1, dy: 0 },
  arrowleft: { dx: -1, dy: 0 },
  d: { dx: 1, dy: 0 },
  arrowright: { dx: 1, dy: 0 },
};

function emitInput(dx, dy) {
  if (currentInput.dx === dx && currentInput.dy === dy) return;
  currentInput = { dx, dy };
  if (currentCode && screens.game.classList.contains('active')) {
    socket.emit('playerInput', { code: currentCode, dx, dy });
  }
}

window.addEventListener('keydown', (e) => {
  if (listeningAction) {
    e.preventDefault();
    if (e.code !== 'Escape') {
      keybinds[listeningAction] = e.code;
      localStorage.setItem('pacHunterKeybinds', JSON.stringify(keybinds));
      SFX.click();
    }
    listeningAction = null;
    renderKeybinds();
    return;
  }

  if (e.key === 'Escape' && (!modalLeave.classList.contains('hidden') || !modalOptions.classList.contains('hidden') || !alertModal.classList.contains('hidden'))) {
    closeOverlays();
    return;
  }

  if (!screens.game.classList.contains('active')) return;
  if (!modalLeave.classList.contains('hidden') || !modalOptions.classList.contains('hidden')) return;

  const key = e.key.toLowerCase();
  if (KEY_DIR[key]) {
    e.preventDefault();
    if (!e.repeat) {
      heldKeys.add(key);
      emitInput(KEY_DIR[key].dx, KEY_DIR[key].dy);
    }
  } else if (matchesBind(e, keybinds.dash)) {
    e.preventDefault();
    if (isHunterRole(myRole)) sendView();
    else sendDash();
  } else if (matchesBind(e, keybinds.view)) {
    e.preventDefault();
    sendView();
  } else if (matchesBind(e, keybinds.shot) || e.key === 'Enter') {
    e.preventDefault();
    if (!e.repeat) startFiring();
  }
});

window.addEventListener('keyup', (e) => {
  const key = e.key.toLowerCase();
  if (KEY_DIR[key]) {
    heldKeys.delete(key);
    if (heldKeys.size === 0 && activeJoyPointerId === null) {
      emitInput(0, 0);
    } else if (heldKeys.size > 0) {
      const lastKey = Array.from(heldKeys).pop();
      emitInput(KEY_DIR[lastKey].dx, KEY_DIR[lastKey].dy);
    }
  }
  if (matchesBind(e, keybinds.shot) || e.key === 'Enter') {
    stopFiring();
  }
});

window.addEventListener('blur', () => {
  stopFiring();
  heldKeys.clear();
  if (activeJoyPointerId === null) emitInput(0, 0);
});

const joystickBase = document.getElementById('joystick-base');
const joystickStick = document.getElementById('joystick-stick');
let activeJoyPointerId = null;

function updateJoystickFromPointer(e) {
  const rect = joystickBase.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  let ox = e.clientX - cx;
  let oy = e.clientY - cy;
  const dist = Math.hypot(ox, oy);
  const maxR = 36;
  if (dist > maxR) {
    ox = (ox / dist) * maxR;
    oy = (oy / dist) * maxR;
  }
  joystickStick.style.transform = `translate(${ox.toFixed(1)}px, ${oy.toFixed(1)}px)`;

  if (dist < 10) {
    emitInput(0, 0);
  } else if (Math.abs(ox) > Math.abs(oy)) {
    emitInput(Math.sign(ox), 0);
  } else {
    emitInput(0, Math.sign(oy));
  }
}

joystickBase.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  activeJoyPointerId = e.pointerId;
  joystickBase.setPointerCapture(e.pointerId);
  joystickStick.classList.add('active');
  updateJoystickFromPointer(e);
});

joystickBase.addEventListener('pointermove', (e) => {
  if (e.pointerId !== activeJoyPointerId) return;
  updateJoystickFromPointer(e);
});

function releaseJoystick(e) {
  if (e.pointerId !== activeJoyPointerId) return;
  activeJoyPointerId = null;
  joystickStick.classList.remove('active');
  joystickStick.style.transform = 'translate(0px, 0px)';
  if (heldKeys.size === 0) emitInput(0, 0);
}
joystickBase.addEventListener('pointerup', releaseJoystick);
joystickBase.addEventListener('pointercancel', releaseJoystick);

btnShot.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  startFiring();
});
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => {
  btnShot.addEventListener(ev, stopFiring);
});

btnDash.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  sendDash();
});

btnView.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  sendView();
});

function updateViewBtn(p, pct, isRunner) {
  btnView.classList.remove('hidden', 'ready', 'active', 'r2', 'r3', 'h2', 'runner-view');
  if (isRunner) {
    btnView.classList.add('runner-view');
    if (myRole === 'runner2') btnView.classList.add('r2');
    else if (myRole === 'runner3') btnView.classList.add('r3');
  } else if (myRole === 'hunter2') {
    btnView.classList.add('h2');
  }
  if (p.viewing) {
    btnView.disabled = false;
    btnView.classList.add('active');
    btnView.innerHTML = 'VIEW<br/>[ACT]';
  } else if (pct >= 100) {
    btnView.disabled = false;
    btnView.classList.add('ready');
    btnView.innerHTML = 'VIEW<br/>[RDY]';
  } else {
    btnView.disabled = true;
    btnView.innerHTML = `VIEW<br/>[${Math.floor(pct)}%]`;
  }
}

function updateHUD() {
  if (!gameState || !myRole) return;
  const { timeLeft, pelletsLeft, players } = gameState;

  hudCenter.textContent = `TIME: ${formatTime(timeLeft)}`;
  hudCenter.classList.toggle('danger', timeLeft < 30);
  hudRight.textContent = `MAP LEFT: ${pelletsLeft} / 65`;

  dualBarWrap.classList.remove('ready', 'active');

  if (isHunterRole(myRole)) {
    const activeRunners = RUNNER_ROLES.filter((r) => players[r]?.occupied);
    const caught = activeRunners.filter((r) => !players[r].alive).length;
    const h = players[myRole];
    const pct = Math.max(0, Math.min(100, h.viewCharge || 0));
    const hpPct = Math.max(0, Math.min(100, ((h.hp ?? 100) / (h.maxHp || 100)) * 100));
    const baseColor = ROLE_META[myRole].color;

    hudLeft.textContent = `CAUGHT: ${caught}/${activeRunners.length}`;
    btnDash.classList.add('hidden');
    proximityWarn.classList.add('hidden');
    if (!h.alive || h.hp <= 0) {
      spectatorBanner.textContent = 'ELIMINATED - SPECTATING';
      spectatorBanner.classList.remove('hidden');
    } else {
      spectatorBanner.classList.add('hidden');
    }

    dualBarWrap.classList.toggle('hidden', !h.alive || h.hp <= 0);
    barTopFill.style.width = `${hpPct.toFixed(1)}%`;
    barTopFill.style.backgroundColor = baseColor;
    barBotFill.style.width = `${pct.toFixed(1)}%`;
    barBotFill.style.backgroundColor = h.viewing ? '#EF4444' : pct >= 100 ? '#FACC15' : baseColor;
    barBotFill.style.boxShadow = !h.viewing && pct >= 100 ? `0 0 8px ${baseColor}` : 'none';
    dualBarWrap.classList.toggle('ready', !h.viewing && pct >= 100);
    dualBarWrap.classList.toggle('active', !!h.viewing);

    btnShot.disabled = !h.alive || h.hp <= 0 || pct < 8;
    if (h.alive && h.hp > 0) {
      updateViewBtn(h, pct, false);
    } else {
      btnView.classList.add('hidden');
      stopFiring();
    }
  } else {
    const me = players[myRole];
    const hpPct = Math.max(0, Math.min(100, me.hp ?? 100));
    const pct = Math.max(0, Math.min(100, me.viewCharge || 0));
    const roleColor = ROLE_META[myRole].color;

    if (me.pellets > lastPelletCount) {
      SFX.eatPellet();
      lastPelletCount = me.pellets;
    } else if (me.pellets <= lastPelletCount - 10) {
      lastPelletCount = me.pellets;
    }
    hudLeft.textContent = `PELLETS: ${me.pellets}`;
    btnDash.classList.remove('hidden', 'dashing');
    if (me.dashing) {
      btnDash.classList.add('dashing');
      btnDash.disabled = true;
      const secs = Math.max(1, Math.ceil((me.dashLeftMs || 0) / 1000));
      btnDash.innerHTML = `DASH<br/>[${secs}s]`;
    } else {
      btnDash.disabled = !me.alive || me.pellets < 10;
      btnDash.innerHTML = 'DASH<br/>[-10]';
    }
    btnShot.disabled = !me.alive || me.hp <= 0;
    if (!me.alive) {
      spectatorBanner.textContent = me.eliminatedReason || 'ELIMINATED - SPECTATING';
    }
    spectatorBanner.classList.toggle('hidden', me.alive);

    dualBarWrap.classList.toggle('hidden', !me.alive);
    barTopFill.style.width = `${hpPct.toFixed(1)}%`;
    barTopFill.style.backgroundColor = hpPct > 50 ? '#22C55E' : hpPct > 25 ? '#FACC15' : '#EF4444';
    barBotFill.style.width = `${pct.toFixed(1)}%`;
    barBotFill.style.backgroundColor = roleColor;
    barBotFill.style.boxShadow = pct >= 100 ? `0 0 8px ${roleColor}` : 'none';

    if (me.alive) {
      updateViewBtn(me, pct, true);
      const aliveHunters = HUNTER_ROLES.map((r) => players[r]).filter((h) => h?.occupied && h.alive);
      const minDist = aliveHunters.reduce(
        (min, h) => Math.min(min, Math.hypot(h.x - me.x, h.y - me.y)),
        Infinity
      );
      proximityWarn.classList.toggle('hidden', minDist > 7);
      if (minDist <= 7) {
        SFX.tickHeartbeat(minDist);
      }
    } else {
      btnView.classList.add('hidden');
      proximityWarn.classList.add('hidden');
      stopFiring();
    }
  }

  if (timeLeft > 0 && timeLeft < 30) {
    const now = performance.now();
    const tickInterval = timeLeft < 10 ? 500 : 1000;
    if (now - lastClockTickAt >= tickInterval) {
      lastClockTickAt = now;
      SFX.clockTick();
    }
  }
}

function drawPacman(cx, cy, r, color, dx, dy) {
  const chomp = (Math.floor(Date.now() / 120) % 2) === 0 ? 0.24 : 0.06;
  let angle = 0;
  if (dx < 0) angle = Math.PI;
  else if (dy < 0) angle = -Math.PI / 2;
  else if (dy > 0) angle = Math.PI / 2;

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, r, angle + chomp * Math.PI, angle + (2 - chomp) * Math.PI);
  ctx.closePath();
  ctx.fill();
}

function drawGhost(cx, cy, r, bodyColor = '#EF4444') {
  const s = r * 2;
  const left = cx - r;
  const top = cy - r;
  ctx.fillStyle = bodyColor;
  ctx.fillRect(left + s * 0.15, top, s * 0.7, s * 0.2);
  ctx.fillRect(left, top + s * 0.2, s, s * 0.65);
  // Feet
  ctx.fillRect(left, top + s * 0.85, s * 0.25, s * 0.15);
  ctx.fillRect(left + s * 0.37, top + s * 0.85, s * 0.26, s * 0.15);
  ctx.fillRect(left + s * 0.75, top + s * 0.85, s * 0.25, s * 0.15);
  // Eyes
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(left + s * 0.2, top + s * 0.28, s * 0.22, s * 0.25);
  ctx.fillRect(left + s * 0.58, top + s * 0.28, s * 0.22, s * 0.25);
  ctx.fillStyle = '#1E3A8A';
  ctx.fillRect(left + s * 0.26, top + s * 0.35, s * 0.12, s * 0.14);
  ctx.fillRect(left + s * 0.64, top + s * 0.35, s * 0.12, s * 0.14);
}

function easeInOut(t) {
  return t * t * (3 - 2 * t);
}

function renderLoop(now = performance.now()) {
  const dt = Math.min(0.05, Math.max(0, (now - lastFrameTime) / 1000));
  lastFrameTime = now;

  if (screens.game.classList.contains('active') && maze && gameState && myRole) {
    const w = canvas.width;
    const h = canvas.height;
    const baseTile = Math.max(28, Math.floor(Math.min(w, h) / 11));
    const fullMapTile = Math.min(w, h) / 47;

    // Synced Hunter VIEW zoom-out & fog-of-war expansion
    let zoomProgress = 0;
    if (viewAnim.active) {
      const elapsed = now - viewAnim.startTime;
      const rampMs = 600;
      const dur = viewAnim.duration;
      if (elapsed < rampMs) {
        zoomProgress = easeInOut(elapsed / rampMs);
      } else if (elapsed < dur - rampMs) {
        zoomProgress = 1;
      } else if (elapsed < dur) {
        if (!viewAnim.playedClose) {
          viewAnim.playedClose = true;
          SFX.sonarClose();
        }
        zoomProgress = easeInOut((dur - elapsed) / rampMs);
      } else {
        dashTrails.runner1.length = 0;
  dashTrails.runner2.length = 0;
  viewAnim.active = false;
        zoomProgress = 0;
      }
    }

    const tile = baseTile + (fullMapTile - baseTile) * zoomProgress;

    // Frame-rate-independent prediction + smooth 60fps reconciliation
    const canWalkClient = (tx, ty) =>
      tx >= 0 && ty >= 0 && ty < maze.length && tx < maze[0].length && maze[ty][tx] === 0;
    const lerpAlpha = 1 - Math.exp(-26 * dt); // ~0.35 at 60fps
    for (const role of ALL_ROLES) {
      const p = gameState.players[role];
      const rp = renderPos[role];
      if (!p?.occupied) continue;

      if (role === myRole && p.alive && (currentInput.dx !== 0 || currentInput.dy !== 0)) {
        const step = (isHunterRole(role) ? 5.5 : 5.2 * (p.dashing ? 1.5 : 1)) * dt;
        if (currentInput.dx !== 0) {
          const row = Math.round(rp.y);
          rp.y += (row - rp.y) * Math.min(1, 20 * dt);
          const nextX = rp.x + currentInput.dx * step;
          const frontCol = Math.round(nextX + currentInput.dx * 0.46);
          if (canWalkClient(frontCol, row)) {
            rp.x = nextX;
          }
        } else if (currentInput.dy !== 0) {
          const col = Math.round(rp.x);
          rp.x += (col - rp.x) * Math.min(1, 20 * dt);
          const nextY = rp.y + currentInput.dy * step;
          const frontRow = Math.round(nextY + currentInput.dy * 0.46);
          if (canWalkClient(col, frontRow)) {
            rp.y = nextY;
          }
        }
      }

      const err = Math.hypot(p.x - rp.x, p.y - rp.y);
      if (err > 1.5) {
        rp.x = p.x;
        rp.y = p.y;
      } else {
        rp.x += (p.x - rp.x) * lerpAlpha;
        rp.y += (p.y - rp.y) * lerpAlpha;
      }
    }

    // Predictive local pellet pickup audio (removes pellet locally to avoid duplicate trigger)
    if (!isHunterRole(myRole) && gameState.players[myRole].alive) {
      const pKey = `${Math.round(renderPos[myRole].x)},${Math.round(renderPos[myRole].y)}`;
      if (pellets.has(pKey)) {
        pellets.delete(pKey);
        lastPelletCount += 1;
        SFX.eatPellet();
      }
    }

    // Determine camera target (self, or surviving teammate/player if eliminated)
    let targetRole = myRole;
    if (!gameState.players[myRole]?.alive) {
      targetRole =
        ALL_ROLES.find((r) => gameState.players[r]?.occupied && gameState.players[r].alive) || myRole;
    }
    const targetPos = renderPos[targetRole];
    const camAlpha = 1 - Math.exp(-18 * dt);
    camX += (targetPos.x - camX) * camAlpha;
    camY += (targetPos.y - camY) * camAlpha;

    const drawCamX = camX + (22 - camX) * zoomProgress;
    const drawCamY = camY + (22 - camY) * zoomProgress;

    // Pitch-black fog of war base (#050508)
    ctx.fillStyle = '#050508';
    ctx.fillRect(0, 0, w, h);

    const centerX = w / 2;
    const centerY = h / 2;
    const fullMapDiagonal = Math.hypot(w, h) / 2;
    const visionRadiusPx = 3.4 * tile + (fullMapDiagonal - 3.4 * tile) * zoomProgress;

    // Radial lighting mask synced with camera zoom
    ctx.save();
    ctx.beginPath();
    ctx.arc(centerX, centerY, visionRadiusPx, 0, Math.PI * 2);
    ctx.clip();

    // Subtle floor grid inside light circle
    ctx.fillStyle = '#0A0D14';
    ctx.fillRect(centerX - visionRadiusPx, centerY - visionRadiusPx, visionRadiusPx * 2, visionRadiusPx * 2);

    const viewHalfCols = Math.ceil(w / (2 * tile)) + 1;
    const viewHalfRows = Math.ceil(h / (2 * tile)) + 1;
    const minTX = Math.max(0, Math.floor(drawCamX - viewHalfCols));
    const maxTX = Math.min(maze[0].length - 1, Math.ceil(drawCamX + viewHalfCols));
    const minTY = Math.max(0, Math.floor(drawCamY - viewHalfRows));
    const maxTY = Math.min(maze.length - 1, Math.ceil(drawCamY + viewHalfRows));

    // Draw floor grid & walls
    const tileCeil = Math.ceil(tile);
    for (let ty = minTY; ty <= maxTY; ty++) {
      for (let tx = minTX; tx <= maxTX; tx++) {
        const sx = Math.floor(centerX + (tx - drawCamX - 0.5) * tile);
        const sy = Math.floor(centerY + (ty - drawCamY - 0.5) * tile);

        if (maze[ty][tx] === 1) {
          ctx.fillStyle = '#1E3A8A';
          ctx.fillRect(sx, sy, tileCeil, tileCeil);
          if (tile >= 14) {
            ctx.fillStyle = '#0A0D14';
            ctx.fillRect(sx + 2, sy + 2, tileCeil - 4, tileCeil - 4);
            ctx.strokeStyle = '#3B5BDB';
            ctx.lineWidth = 2;
            ctx.strokeRect(sx + 3, sy + 3, tileCeil - 6, tileCeil - 6);
          } else {
            ctx.strokeStyle = '#3B5BDB';
            ctx.lineWidth = 1;
            ctx.strokeRect(sx + 1, sy + 1, tileCeil - 2, tileCeil - 2);
          }
        } else {
          ctx.strokeStyle = '#111827';
          ctx.lineWidth = 1;
          ctx.strokeRect(sx, sy, tileCeil, tileCeil);

          if (pellets.has(`${tx},${ty}`)) {
            const ps = Math.max(3, Math.floor(tile * 0.28));
            ctx.fillStyle = '#FDBA74';
            ctx.fillRect(
              Math.floor(sx + (tile - ps) / 2),
              Math.floor(sy + (tile - ps) / 2),
              ps,
              ps
            );
          }
        }
      }
    }

    // Draw Projectiles inside light circle
    if (gameState.projectiles) {
      const bs = Math.max(4, Math.floor(tile * 0.22));
      for (const b of gameState.projectiles) {
        const bx = Math.floor(centerX + (b.x - drawCamX) * tile - bs / 2);
        const by = Math.floor(centerY + (b.y - drawCamY) * tile - bs / 2);
        ctx.fillStyle = isHunterRole(b.role) ? ROLE_META[b.role].color : '#38BDF8';
        ctx.fillRect(bx, by, bs, bs);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(bx + 1, by + 1, Math.max(2, bs - 2), Math.max(2, bs - 2));
      }
    }

    // Draw Players inside light circle
    const pr = Math.max(4, Math.floor(tile * 0.41));

    for (const role of RUNNER_ROLES) {
      const color = ROLE_META[role].color;
      const r = gameState.players[role];
      const trail = dashTrails[role];
      if (!r?.occupied || !r.alive) {
        trail.length = 0;
        continue;
      }

      const fdx =
        role === myRole && (currentInput.dx !== 0 || currentInput.dy !== 0)
          ? currentInput.dx
          : r.facingDx ?? r.dx;
      const fdy =
        role === myRole && (currentInput.dx !== 0 || currentInput.dy !== 0)
          ? currentInput.dy
          : r.facingDy ?? r.dy;

      const rx = renderPos[role].x;
      const ry = renderPos[role].y;
      const lastPt = trail[trail.length - 1];
      const moved = !lastPt || Math.hypot(rx - lastPt.x, ry - lastPt.y) >= 0.01;

      if (r.dashing && (r.dx !== 0 || r.dy !== 0) && moved) {
        trail.push({ x: rx, y: ry, dx: fdx, dy: fdy });
        if (trail.length > 9) trail.shift();
      } else if (!r.dashing || (r.dx === 0 && r.dy === 0)) {
        trail.length = 0;
      }

      if (r.dashing && trail.length > 1) {
        for (let i = 0; i < trail.length - 1; i++) {
          const pt = trail[i];
          const t = (i + 1) / trail.length;
          ctx.save();
          ctx.globalAlpha = 0.04 + t * (0.32 - 0.04);
          drawPacman(
            centerX + (pt.x - drawCamX) * tile,
            centerY + (pt.y - drawCamY) * tile,
            pr * (0.45 + t * (0.88 - 0.45)),
            color,
            pt.dx,
            pt.dy
          );
          ctx.restore();
        }
      }

      const px = centerX + (rx - drawCamX) * tile;
      const py = centerY + (ry - drawCamY) * tile;
      drawPacman(px, py, pr, now < hitFlashUntil[role] ? '#FFFFFF' : color, fdx, fdy);

      if (r.dashing) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(px, py, pr + 3, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    for (const hRole of HUNTER_ROLES) {
      const h = gameState.players[hRole];
      if (!h?.occupied || !h.alive) continue;
      drawGhost(
        centerX + (renderPos[hRole].x - drawCamX) * tile,
        centerY + (renderPos[hRole].y - drawCamY) * tile,
        pr,
        now < hitFlashUntil[hRole] ? '#FFFFFF' : ROLE_META[hRole].color
      );
    }

    ctx.restore();

    // Crisp 1px pixel ring at 4.5-tile edge
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(centerX, centerY, visionRadiusPx, 0, Math.PI * 2);
    ctx.stroke();
  }
  requestAnimationFrame(renderLoop);
}
requestAnimationFrame(renderLoop);

// --- RESULTS ---
const resultsBanner = document.getElementById('results-banner');
const resultsReason = document.getElementById('results-reason');
const resTime = document.getElementById('res-time');
const resPelletsLeft = document.getElementById('res-pellets-left');
const resultsTable = document.getElementById('results-table');

document.getElementById('btn-return-lobby').addEventListener('click', () => {
  SFX.click();
  if (currentCode) socket.emit('returnToLobby', { code: currentCode });
});

// --- SOCKET EVENTS ---
socket.on('errorMsg', (msg) => {
  SFX.error();
  menuError.textContent = msg;
  menuError.classList.remove('hidden');
  window.history.replaceState({}, '', '/');
  showScreen('menu');
});

socket.on('joinError', ({ code, message }) => {
  SFX.error();
  window.history.replaceState({}, '', '/');
  showScreen('menu');
  if (code === 'ROOM_FULL' || (message && message.includes('FULL'))) {
    menuError.classList.add('hidden');
    showAlertModal(
      'ROOM FULL',
      'ALL 5 PLAYER SLOTS ARE ALREADY FILLED. TRY ANOTHER CODE OR CREATE A NEW GAME.'
    );
  } else {
    menuError.textContent = message || 'CANNOT JOIN ROOM';
    menuError.classList.remove('hidden');
  }
});

socket.on('roomJoined', ({ lobby, lanUrl, qrDataUrl }) => {
  lobbyQrEl.src = qrDataUrl;
  lastJoinUrl = lanUrl;
  lobbyUrlEl.textContent = lanUrl;
  renderLobby(lobby);
  showScreen('lobby', `/lobby/${lobby.code}`);
});

socket.on('lobbyUpdate', (lobby) => {
  if (screens.lobby.classList.contains('active')) {
    SFX.chime();
  }
  renderLobby(lobby);
});

socket.on('gameStarted', ({ maze: m, pellets: pList, state }) => {
  maze = m;
  pellets = new Set(pList);
  gameState = state;
  lastClockTickAt = 0;
  lastDashSoundAt = 0;
  lastPelletCount = 0;
  RUNNER_ROLES.forEach((r) => { dashTrails[r].length = 0; });
  viewAnim.active = false;
  SFX.matchStart();
  for (const role of ALL_ROLES) {
    if (state.players[role]) {
      renderPos[role].x = state.players[role].x;
      renderPos[role].y = state.players[role].y;
    }
  }
  if (myRole && gameState.players[myRole]) {
    camX = gameState.players[myRole].x;
    camY = gameState.players[myRole].y;
  }
  showScreen('game', `/game/${currentCode}`);
  resizeCanvas();
  updateHUD();
});

socket.on('pelletsUpdate', (pList) => {
  pellets = new Set(pList);
});

socket.on('gameState', (state) => {
  gameState = state;
  updateHUD();
});

socket.on('runnerEaten', () => {
  SFX.runnerEaten();
});

socket.on('playerHit', ({ targetRole }) => {
  hitFlashUntil[targetRole] = performance.now() + 180;
  SFX.hit();
});

function triggerViewAnim(duration) {
  const now = performance.now();
  if (viewAnim.active && now - viewAnim.startTime >= 600) {
    // Already zoomed out: hold full map for the fresh duration without re-zooming
    viewAnim.startTime = now - 600;
    viewAnim.duration = (duration || 5000) + 600;
  } else {
    viewAnim.active = true;
    viewAnim.startTime = now;
    viewAnim.duration = duration || 5000;
  }
  viewAnim.playedClose = false;
  SFX.sonarOpen();
}

socket.on('hunterView', ({ duration }) => triggerViewAnim(duration));
socket.on('runnerView', ({ duration }) => triggerViewAnim(duration));

socket.on('gameOver', (res) => {
  stopFiring();
  SFX.gameOver(res.winner);
  if (res.winner === 'hunter') {
    resultsBanner.textContent = 'HUNTERS WIN!';
    resultsBanner.className = 'results-banner c-red';
  } else {
    resultsBanner.textContent = 'RUNNERS WIN!';
    resultsBanner.className = 'results-banner c-yellow';
  }
  resultsReason.textContent = res.reason || '';

  resTime.textContent = formatTime(res.timeSurvived);
  resPelletsLeft.textContent = res.pelletsLeft;

  const header = resultsTable.querySelector('.res-header');
  resultsTable.innerHTML = '';
  if (header) resultsTable.appendChild(header);

  for (const role of ALL_ROLES) {
    const p = res.players?.[role];
    if (!p?.occupied) continue;
    const meta = ROLE_META[role];
    const isH = isHunterRole(role);
    const isMvp = res.mvp === role;
    const eliminated = !p.alive || p.hp <= 0;
    const statusText = eliminated ? 'ELIMINATED' : isH ? 'ACTIVE' : 'SURVIVED';
    const statusCls = eliminated ? 'c-red' : meta.cls;

    const row = document.createElement('div');
    row.className = `res-row${isMvp ? ' mvp-row' : ''}`;
    row.innerHTML = `
      <span class="${meta.cls}">${meta.label}${isMvp ? ' <span class="mvp-tag">[MVP]</span>' : ''}</span>
      <span class="${meta.cls}">${isH ? '—' : `${p.pellets} PEL`}</span>
      <span class="${meta.cls}">${p.hp ?? 0} HP</span>
      <span class="${meta.cls}">${p.shotsLanded ?? 0} HITS</span>
      <span class="res-status ${statusCls}">${statusText}</span>
    `;
    resultsTable.appendChild(row);
  }

  showScreen('results', `/results/${currentCode}`);
});

socket.on('returnedToLobby', (lobby) => {
  renderLobby(lobby);
  showScreen('lobby', `/lobby/${lobby.code}`);
});

// Auto-join if visiting /join/:code or /lobby/:code directly
(() => {
  const match = window.location.pathname.match(/^\/(?:join|lobby)\/([A-Za-z0-9]{4})$/);
  if (match) {
    socket.emit('joinRoom', { code: match[1].toUpperCase() });
  }
})();

// --- CORNER CONTROLS & OVERLAY MODALS ---
const modalBackdrop = document.getElementById('modal-backdrop');
const modalLeave = document.getElementById('modal-leave');
const modalOptions = document.getElementById('modal-options');
const alertModal = document.getElementById('alert-modal');
const alertModalTitle = document.getElementById('alert-modal-title');
const alertModalMsg = document.getElementById('alert-modal-msg');
const volBar = document.getElementById('vol-bar');
const keybindBtns = document.querySelectorAll('.keybind-btn');

// Build 20-segment volume bar
for (let i = 0; i < 20; i++) {
  const seg = document.createElement('div');
  seg.className = 'vol-seg';
  volBar.appendChild(seg);
}

function renderVolume() {
  const filled = Math.round((SFX.getVolume() / 100) * 20);
  volBar.querySelectorAll('.vol-seg').forEach((seg, idx) => {
    seg.classList.toggle('filled', idx < filled);
  });
}

function renderKeybinds() {
  keybindBtns.forEach((btn) => {
    const action = btn.dataset.action;
    const isListening = listeningAction === action;
    btn.classList.toggle('listening', isListening);
    btn.textContent = isListening ? '[ ... ]' : `[ ${formatKeyCode(keybinds[action])} ]`;
  });
}

function openOverlay(modal) {
  stopFiring();
  modalBackdrop.classList.remove('hidden');
  modalLeave.classList.add('hidden');
  modalOptions.classList.add('hidden');
  alertModal.classList.add('hidden');
  modal.classList.remove('hidden');
}

function showAlertModal(title, msg) {
  alertModalTitle.textContent = title;
  alertModalMsg.textContent = msg;
  openOverlay(alertModal);
}

function closeOverlays() {
  listeningAction = null;
  renderKeybinds();
  modalBackdrop.classList.add('hidden');
  modalLeave.classList.add('hidden');
  modalOptions.classList.add('hidden');
  alertModal.classList.add('hidden');
}

document.getElementById('alert-modal-ok').addEventListener('click', () => {
  SFX.click();
  closeOverlays();
  inputCode.value = '';
  window.history.replaceState({}, '', '/');
  showScreen('menu');
  if (!joinForm.classList.contains('hidden')) inputCode.focus();
});

document.getElementById('btn-corner-home').addEventListener('click', () => {
  SFX.click();
  openOverlay(modalLeave);
});

document.getElementById('btn-corner-options').addEventListener('click', () => {
  SFX.click();
  renderVolume();
  renderKeybinds();
  openOverlay(modalOptions);
});

document.getElementById('btn-leave-no').addEventListener('click', () => {
  SFX.click();
  closeOverlays();
});

document.getElementById('btn-leave-yes').addEventListener('click', () => {
  SFX.click();
  if (currentCode) {
    socket.emit('leaveRoom', { code: currentCode });
  }
  stopFiring();
  currentCode = null;
  myRole = null;
  lobbyState = null;
  maze = null;
  pellets = new Set();
  gameState = null;
  dashTrails.runner1.length = 0;
  dashTrails.runner2.length = 0;
  viewAnim.active = false;
  closeOverlays();
  window.history.replaceState({}, '', '/');
  showScreen('menu');
});

document.getElementById('btn-options-done').addEventListener('click', () => {
  SFX.click();
  closeOverlays();
});

modalBackdrop.addEventListener('click', closeOverlays);

let draggingVol = false;
function updateVolFromPointer(e) {
  const rect = volBar.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const snapped = Math.round(ratio * 20) * 5;
  if (snapped !== SFX.getVolume()) {
    SFX.setVolume(snapped);
    renderVolume();
    SFX.clockTick();
  }
}

volBar.addEventListener('pointerdown', (e) => {
  draggingVol = true;
  volBar.setPointerCapture(e.pointerId);
  updateVolFromPointer(e);
});
volBar.addEventListener('pointermove', (e) => {
  if (draggingVol) updateVolFromPointer(e);
});
['pointerup', 'pointercancel'].forEach((ev) => {
  volBar.addEventListener(ev, () => { draggingVol = false; });
});

keybindBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    SFX.click();
    listeningAction = btn.dataset.action;
    renderKeybinds();
  });
});

renderVolume();
renderKeybinds();

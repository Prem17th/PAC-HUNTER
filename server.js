const express = require('express');
const http = require('http');
const os = require('os');
const path = require('path');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const MAZE_SIZE = 45;
const TOTAL_PELLETS = 65;
const MATCH_DURATION_SEC = 270;
const RUNNER_SPEED = 5.2;
const HUNTER_SPEED = 5.5;
const DASH_MULT = 1.5;
const DASH_MS = 10000;
const DASH_COST = 10;
const TURN_BUFFER_MS = 150;
const VIEW_CHARGE_SEC = 15;
const VIEW_DURATION_MS = 5000;
const KILL_VIEW_DURATION_MS = 10000;
const RUNNER_MAX_HP = 100;
const HUNTER_MAX_HP = 100;
const RUNNER_REGEN_MS = 15000;
const SHOT_COOLDOWN_MS = 200;
const RUNNER_SHOT_SPEED = 14;
const HUNTER_SHOT_SPEED = 16;
const RUNNER_SHOT_DMG = 10;
const HUNTER_SHOT_DMG = 15;
const HUNTER_SHOT_COST = 8;

app.use(express.static(path.join(__dirname, 'public')));

// SPA routes
app.get(['/', '/lobby/:code', '/join/:code', '/game/:code', '/results/:code'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

function getLocalIP() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return 'localhost';
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

// 45x45 Maze Generator: recursive backtracker + braiding for loops & long corridors
function generateMaze() {
  const grid = Array.from({ length: MAZE_SIZE }, () => Array(MAZE_SIZE).fill(1));
  const dirs = [
    [0, -2],
    [2, 0],
    [0, 2],
    [-2, 0],
  ];

  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  // Iterative DFS to avoid call stack issues
  const stack = [[1, 1]];
  grid[1][1] = 0;

  while (stack.length > 0) {
    const [cx, cy] = stack[stack.length - 1];
    const shuffled = shuffle([...dirs]);
    let carved = false;
    for (const [dx, dy] of shuffled) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx > 0 && nx < MAZE_SIZE - 1 && ny > 0 && ny < MAZE_SIZE - 1 && grid[ny][nx] === 1) {
        grid[cy + dy / 2][cx + dx / 2] = 0;
        grid[ny][nx] = 0;
        stack.push([nx, ny]);
        carved = true;
        break;
      }
    }
    if (!carved) stack.pop();
  }

  // Braid ~35% of dead ends to create loops and intersections while keeping dead ends
  for (let y = 1; y < MAZE_SIZE - 1; y += 2) {
    for (let x = 1; x < MAZE_SIZE - 1; x += 2) {
      const neighbors = [
        [x, y - 1, x, y - 2],
        [x + 1, y, x + 2, y],
        [x, y + 1, x, y + 2],
        [x - 1, y, x - 2, y],
      ];
      const openCount = neighbors.filter(([wx, wy]) => grid[wy][wx] === 0).length;
      if (openCount === 1 && Math.random() < 0.35) {
        const closed = neighbors.filter(
          ([wx, wy, nx, ny]) =>
            grid[wy][wx] === 1 && nx > 0 && nx < MAZE_SIZE - 1 && ny > 0 && ny < MAZE_SIZE - 1
        );
        if (closed.length > 0) {
          const [wx, wy] = closed[Math.floor(Math.random() * closed.length)];
          grid[wy][wx] = 0;
        }
      }
    }
  }

  // Scatter exactly 65 sparse pellets across walkable tiles (excluding spawns)
  const spawns = new Set(['1,1', '43,1', '1,21', '43,43', '1,43']);
  const candidates = [];
  for (let y = 1; y < MAZE_SIZE - 1; y++) {
    for (let x = 1; x < MAZE_SIZE - 1; x++) {
      if (grid[y][x] === 0 && !spawns.has(`${x},${y}`)) {
        candidates.push(`${x},${y}`);
      }
    }
  }
  shuffle(candidates);
  const pellets = new Set(candidates.slice(0, TOTAL_PELLETS));
  return { grid, pellets };
}

const rooms = new Map();

const RUNNER_ROLES = ['runner1', 'runner2', 'runner3'];
const HUNTER_ROLES = ['hunter1', 'hunter2'];
const ALL_ROLES = [...RUNNER_ROLES, ...HUNTER_ROLES];
const isHunterRole = (role) => role === 'hunter1' || role === 'hunter2';
const ROLE_SPAWNS = {
  runner1: { x: 1, y: 1, fx: 1, fy: 0 },
  runner2: { x: 43, y: 1, fx: -1, fy: 0 },
  runner3: { x: 1, y: 21, fx: 1, fy: 0 },
  hunter1: { x: 43, y: 43, fx: 0, fy: -1 },
  hunter2: { x: 1, y: 43, fx: 0, fy: -1 },
};

function canStartRoom(room) {
  const occupied = ALL_ROLES.filter((r) => room.roles[r]);
  const hasRunner = occupied.some((r) => !isHunterRole(r));
  const hasHunter = occupied.some((r) => isHunterRole(r));
  return hasRunner && hasHunter && occupied.every((r) => room.roles[r].ready);
}

function createRoom(hostToken) {
  const code = generateRoomCode();
  const room = {
    code,
    hostToken,
    hostGraceTimer: null,
    phase: 'lobby',
    roles: {
      runner1: null,
      runner2: null,
      runner3: null,
      hunter1: null,
      hunter2: null,
    },
    maze: null,
    pellets: new Set(),
    game: null,
    interval: null,
  };
  rooms.set(code, room);
  return room;
}

function serializeLobby(room) {
  const roles = {};
  for (const key of ALL_ROLES) {
    roles[key] = room.roles[key]
      ? { id: room.roles[key].id, ready: room.roles[key].ready }
      : null;
  }
  return {
    code: room.code,
    hostToken: room.hostToken,
    phase: room.phase,
    canStart: canStartRoom(room),
    roles,
  };
}

const DIR_VEC = {
  up: { dx: 0, dy: -1 },
  down: { dx: 0, dy: 1 },
  left: { dx: -1, dy: 0 },
  right: { dx: 1, dy: 0 },
};

function startMatch(room) {
  if (room.interval) clearInterval(room.interval);
  const { grid, pellets } = generateMaze();
  room.maze = grid;
  room.pellets = pellets;
  room.phase = 'playing';

  const now = Date.now();
  const players = {};
  for (const role of ALL_ROLES) {
    const slot = room.roles[role];
    const sp = ROLE_SPAWNS[role];
    const occupied = Boolean(slot);
    players[role] = {
      role,
      socketId: slot ? slot.id : null,
      occupied,
      x: sp.x,
      y: sp.y,
      dx: 0,
      dy: 0,
      facingX: sp.fx,
      facingY: sp.fy,
      alive: occupied,
      pellets: 0,
      dashUntil: 0,
      hp: occupied ? (isHunterRole(role) ? HUNTER_MAX_HP : RUNNER_MAX_HP) : 0,
      lastHitAt: now,
      lastShotAt: 0,
      shotsLanded: 0,
      viewCharge: 0,
      viewUntil: 0,
      viewDuration: VIEW_DURATION_MS,
    };
  }

  room.game = {
    startedAt: now,
    lastTick: now,
    timeLeft: MATCH_DURATION_SEC,
    players,
    projectiles: [],
    results: null,
  };

  io.to(room.code).emit('gameStarted', {
    maze: room.maze,
    pellets: Array.from(room.pellets),
    state: getGameSnapshot(room),
  });

  room.interval = setInterval(() => tickRoom(room), 1000 / 60);
}

function getGameSnapshot(room) {
  const g = room.game;
  const now = Date.now();
  const snapPlayer = (p) => ({
    x: p.x,
    y: p.y,
    dx: p.dx,
    dy: p.dy,
    facingDx: p.facingX,
    facingDy: p.facingY,
    occupied: p.occupied,
    alive: p.alive,
    pellets: p.pellets,
    dashing: now < p.dashUntil,
    dashLeftMs: Math.max(0, p.dashUntil - now),
    hp: p.hp,
    maxHp: isHunterRole(p.role) ? HUNTER_MAX_HP : RUNNER_MAX_HP,
    viewCharge: p.viewCharge,
    viewing: now < p.viewUntil,
    viewDuration: p.viewDuration,
    eliminatedReason: p.eliminatedReason || null,
  });

  const players = {};
  for (const role of ALL_ROLES) {
    players[role] = snapPlayer(g.players[role]);
  }

  return {
    timeLeft: Math.max(0, Math.ceil(g.timeLeft)),
    pelletsLeft: room.pellets.size,
    projectiles: g.projectiles.map((b) => ({ x: b.x, y: b.y, role: b.role })),
    players,
  };
}

function canWalk(maze, tx, ty) {
  if (tx < 0 || ty < 0 || tx >= MAZE_SIZE || ty >= MAZE_SIZE) return false;
  return maze[ty][tx] === 0;
}

function movePlayer(p, maze, dt, now) {
  if (!p.alive || (p.dx === 0 && p.dy === 0)) return;
  p.facingX = p.dx;
  p.facingY = p.dy;

  let speed = isHunterRole(p.role) ? HUNTER_SPEED : RUNNER_SPEED;
  if (!isHunterRole(p.role) && now < p.dashUntil) {
    speed *= DASH_MULT;
  }

  const step = speed * dt;
  if (p.dx !== 0) {
    const row = Math.round(p.y);
    p.y += (row - p.y) * Math.min(1, 20 * dt);
    const nextX = p.x + p.dx * step;
    const frontCol = Math.round(nextX + p.dx * 0.46);
    if (canWalk(maze, frontCol, row)) {
      p.x = nextX;
    } else {
      const edge = p.dx > 0 ? frontCol - 0.96 : frontCol + 0.96;
      p.x = p.dx > 0 ? Math.min(edge, nextX) : Math.max(edge, nextX);
    }
  } else if (p.dy !== 0) {
    const col = Math.round(p.x);
    p.x += (col - p.x) * Math.min(1, 20 * dt);
    const nextY = p.y + p.dy * step;
    const frontRow = Math.round(nextY + p.dy * 0.46);
    if (canWalk(maze, col, frontRow)) {
      p.y = nextY;
    } else {
      const edge = p.dy > 0 ? frontRow - 0.96 : frontRow + 0.96;
      p.y = p.dy > 0 ? Math.min(edge, nextY) : Math.max(edge, nextY);
    }
  }
}

function endMatch(room, winner, reason) {
  if (room.interval) {
    clearInterval(room.interval);
    room.interval = null;
  }
  room.phase = 'results';
  const g = room.game;
  const elapsedSec = Math.min(MATCH_DURATION_SEC, Math.round((Date.now() - g.startedAt) / 1000));

  let mvp = null;
  if (winner === 'runners') {
    const aliveRunners = RUNNER_ROLES.map((r) => g.players[r]).filter((p) => p.occupied && p.alive);
    const pool = aliveRunners.length > 0 ? aliveRunners : RUNNER_ROLES.map((r) => g.players[r]).filter((p) => p.occupied);
    if (pool.length > 0) {
      mvp = pool.reduce((best, p) => (p.pellets > best.pellets ? p : best), pool[0]).role;
    }
  } else {
    const hunters = HUNTER_ROLES.map((r) => g.players[r]).filter((p) => p.occupied);
    if (hunters.length > 0) {
      mvp = hunters.reduce((best, p) => (p.shotsLanded > best.shotsLanded ? p : best), hunters[0]).role;
    }
  }

  const players = {};
  for (const role of ALL_ROLES) {
    const p = g.players[role];
    players[role] = {
      occupied: p.occupied,
      pellets: p.pellets,
      alive: p.alive && p.hp > 0,
      hp: p.hp,
      shotsLanded: p.shotsLanded,
    };
  }

  g.results = {
    winner,
    reason,
    timeSurvived: elapsedSec,
    pelletsLeft: room.pellets.size,
    mvp,
    players,
  };

  io.to(room.code).emit('gameOver', g.results);
}

function grantHuntersKillView(room, now) {
  for (const hRole of HUNTER_ROLES) {
    const h = room.game.players[hRole];
    if (!h.occupied || !h.alive) continue;
    h.viewDuration = KILL_VIEW_DURATION_MS;
    h.viewUntil = now + KILL_VIEW_DURATION_MS;
    h.viewCharge = 100;
    io.to(h.socketId).emit('hunterView', { duration: KILL_VIEW_DURATION_MS });
  }
}

function tickRoom(room) {
  const g = room.game;
  if (!g || room.phase !== 'playing') return;

  const now = Date.now();
  const dt = Math.min(0.1, (now - g.lastTick) / 1000);
  g.lastTick = now;
  g.timeLeft -= dt;

  const prevPos = ALL_ROLES.map((role) => {
    const p = g.players[role];
    return [p, p.x, p.y];
  });
  for (const role of ALL_ROLES) {
    movePlayer(g.players[role], room.maze, dt, now);
  }

  // 15s active movement VIEW charge & drain for all alive players
  for (const [p, px, py] of prevPos) {
    if (!p.alive) continue;
    if (now < p.viewUntil) {
      p.viewCharge = ((p.viewUntil - now) / p.viewDuration) * 100;
    } else {
      if (p.viewUntil > 0) {
        p.viewUntil = 0;
        p.viewCharge = 0;
        p.viewDuration = VIEW_DURATION_MS;
      }
      if (Math.hypot(p.x - px, p.y - py) > 0.001) {
        p.viewCharge = Math.min(100, p.viewCharge + (100 / VIEW_CHARGE_SEC) * dt);
      }
    }
  }

  const runners = RUNNER_ROLES.map((r) => g.players[r]);
  const hunters = HUNTER_ROLES.map((r) => g.players[r]);
  const anyRunnerAlive = () => runners.some((r) => r.occupied && r.alive);
  const anyHunterAlive = () => hunters.some((h) => h.occupied && h.alive && h.hp > 0);

  // Pellet collection
  let pelletChanged = false;
  for (const r of runners) {
    if (!r.alive) continue;
    const key = `${Math.round(r.x)},${Math.round(r.y)}`;
    if (room.pellets.has(key)) {
      room.pellets.delete(key);
      r.pellets += 1;
      pelletChanged = true;
    }
  }

  if (pelletChanged) {
    io.to(room.code).emit('pelletsUpdate', Array.from(room.pellets));
  }

  // Projectiles update & collision
  const nextProjectiles = [];
  for (const b of g.projectiles) {
    b.x += b.dx * b.speed * dt;
    b.y += b.dy * b.speed * dt;
    if (!canWalk(room.maze, Math.round(b.x), Math.round(b.y))) {
      continue;
    }
    const shooterIsHunter = isHunterRole(b.role);
    const targets = shooterIsHunter
      ? runners
      : ALL_ROLES.map((r) => g.players[r]).filter((pl) => pl.role !== b.role);
    let hit = false;
    for (const t of targets) {
      if (!t.occupied || !t.alive || t.hp <= 0) continue;
      if (Math.hypot(b.x - t.x, b.y - t.y) < 0.55) {
        hit = true;
        t.hp = Math.max(0, t.hp - b.dmg);
        t.lastHitAt = now;
        if (shooterIsHunter || isHunterRole(t.role)) {
          g.players[b.role].shotsLanded += 1;
        }
        io.to(room.code).emit('playerHit', { targetRole: t.role, shooterRole: b.role, dmg: b.dmg });
        if (t.hp <= 0) {
          t.alive = false;
          if (!isHunterRole(t.role)) {
            t.eliminatedReason = 'ELIMINATED - SPECTATING';
            io.to(room.code).emit('runnerEaten', { role: t.role });
            if (anyRunnerAlive()) {
              grantHuntersKillView(room, now);
            }
          }
        }
        break;
      }
    }
    if (!hit) nextProjectiles.push(b);
  }
  g.projectiles = nextProjectiles;

  // Hunter contact collision check
  for (const h of hunters) {
    if (!h.occupied || !h.alive) continue;
    for (const r of runners) {
      if (!r.occupied || !r.alive) continue;
      if (Math.hypot(h.x - r.x, h.y - r.y) < 0.65) {
        r.alive = false;
        r.hp = 0;
        r.eliminatedReason = 'YOU WERE EATEN - SPECTATING';
        io.to(room.code).emit('runnerEaten', { role: r.role });
        if (anyRunnerAlive()) {
          grantHuntersKillView(room, now);
        }
      }
    }
  }

  // Win/Lose checks
  if (!anyRunnerAlive()) {
    return endMatch(room, 'hunter', 'ALL RUNNERS ELIMINATED!');
  }
  if (!anyHunterAlive()) {
    return endMatch(room, 'runners', 'HUNTERS ELIMINATED!');
  }
  if (room.pellets.size === 0) {
    return endMatch(room, 'runners', 'ALL 65 PELLETS COLLECTED!');
  }
  if (g.timeLeft <= 0) {
    return endMatch(room, 'runners', 'TIME EXPIRED - RUNNERS SURVIVED!');
  }

  io.to(room.code).emit('gameState', getGameSnapshot(room));
}

function promoteNextHost(room) {
  const socketIds = io.sockets.adapter.rooms.get(room.code);
  if (!socketIds || socketIds.size === 0) return false;

  // Prefer a connected player who already holds a role, otherwise any connected socket in the room
  for (const key of ALL_ROLES) {
    const roleSocketId = room.roles[key]?.id;
    if (roleSocketId && socketIds.has(roleSocketId)) {
      const s = io.sockets.sockets.get(roleSocketId);
      if (s?.data.token) {
        room.hostToken = s.data.token;
        return true;
      }
    }
  }
  for (const sid of socketIds) {
    const s = io.sockets.sockets.get(sid);
    if (s?.data.token) {
      room.hostToken = s.data.token;
      return true;
    }
  }
  return false;
}

function getJoinUrl(socket, code) {
  const headers = socket.handshake.headers || {};
  const host = (headers['x-forwarded-host'] || headers['host'] || '').split(',')[0].trim();
  const proto = (headers['x-forwarded-proto'] || (socket.handshake.secure ? 'https' : 'http')).split(',')[0].trim();
  const isLocal = !host || host.startsWith('localhost') || host.startsWith('127.0.0.1');
  return isLocal
    ? `http://${getLocalIP()}:${PORT}/join/${code}`
    : `${proto}://${host}/join/${code}`;
}

async function emitRoomJoined(socket, room) {
  const lanUrl = getJoinUrl(socket, room.code);
  const qrDataUrl = await QRCode.toDataURL(lanUrl, {
    margin: 1,
    width: 180,
    color: { dark: '#050508', light: '#FFFFFF' },
  });
  socket.emit('roomJoined', {
    lobby: serializeLobby(room),
    lanUrl,
    qrDataUrl,
  });
}

io.on('connection', (socket) => {
  const token = socket.handshake.auth?.token || socket.id;
  socket.data.token = token;

  socket.on('createRoom', async () => {
    const room = createRoom(token);
    socket.join(room.code);
    socket.data.roomCode = room.code;
    await emitRoomJoined(socket, room);
  });

  socket.on('joinRoom', async ({ code }) => {
    const clean = String(code || '').trim().toUpperCase();
    const room = rooms.get(clean);
    if (!room) {
      socket.emit('joinError', { code: 'ROOM_NOT_FOUND', message: 'ROOM NOT FOUND' });
      socket.emit('errorMsg', 'ROOM NOT FOUND');
      return;
    }
    if (room.phase !== 'lobby') {
      socket.emit('joinError', { code: 'GAME_IN_PROGRESS', message: 'GAME ALREADY IN PROGRESS' });
      return;
    }
    const occupiedCount = ALL_ROLES.filter((r) => room.roles[r]).length;
    if (occupiedCount >= 5) {
      socket.emit('joinError', { code: 'ROOM_FULL', message: 'ROOM FULL (5/5 PLAYERS)' });
      return;
    }
    socket.join(room.code);
    socket.data.roomCode = room.code;
    if (room.hostToken === token && room.hostGraceTimer) {
      clearTimeout(room.hostGraceTimer);
      room.hostGraceTimer = null;
    }
    await emitRoomJoined(socket, room);
  });

  socket.on('selectRole', ({ code, role }) => {
    const room = rooms.get(code);
    if (!room || room.phase !== 'lobby') return;
    if (!ALL_ROLES.includes(role)) return;

    const current = room.roles[role];
    if (current && current.id === socket.id) {
      current.ready = !current.ready;
    } else if (!current) {
      // Release any previous role held by this socket
      for (const key of ALL_ROLES) {
        if (room.roles[key] && room.roles[key].id === socket.id) {
          room.roles[key] = null;
        }
      }
      room.roles[role] = { id: socket.id, ready: false };
    }
    io.to(room.code).emit('lobbyUpdate', serializeLobby(room));
  });

  socket.on('startGame', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostToken !== token || room.phase !== 'lobby') return;
    if (!canStartRoom(room)) return;
    startMatch(room);
  });

  socket.on('playerInput', ({ code, dx, dy, dir }) => {
    const room = rooms.get(code);
    if (!room || room.phase !== 'playing') return;
    const p = Object.values(room.game.players).find((pl) => pl.socketId === socket.id);
    if (!p || !p.alive) return;
    if (typeof dx === 'number' && typeof dy === 'number') {
      if (dx === 0 && dy === 0) {
        p.dx = 0;
        p.dy = 0;
      } else if ((Math.abs(dx) === 1 && dy === 0) || (dx === 0 && Math.abs(dy) === 1)) {
        p.dx = dx;
        p.dy = dy;
        p.facingX = dx;
        p.facingY = dy;
      }
      return;
    }
    if (DIR_VEC[dir]) {
      p.dx = DIR_VEC[dir].dx;
      p.dy = DIR_VEC[dir].dy;
      p.facingX = p.dx;
      p.facingY = p.dy;
    }
  });

  socket.on('playerShot', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.phase !== 'playing') return;
    const p = Object.values(room.game.players).find((pl) => pl.socketId === socket.id);
    const now = Date.now();
    if (!p || !p.alive || p.hp <= 0) return;
    if (now - p.lastShotAt < SHOT_COOLDOWN_MS) return;

    if (isHunterRole(p.role)) {
      if (p.viewCharge < HUNTER_SHOT_COST) return;
      p.viewCharge = Math.max(0, p.viewCharge - HUNTER_SHOT_COST);
    }

    p.lastShotAt = now;
    const dx = p.dx !== 0 || p.dy !== 0 ? p.dx : p.facingX;
    const dy = p.dx !== 0 || p.dy !== 0 ? p.dy : p.facingY;
    room.game.projectiles.push({
      role: p.role,
      x: p.x + dx * 0.45,
      y: p.y + dy * 0.45,
      dx,
      dy,
      speed: isHunterRole(p.role) ? HUNTER_SHOT_SPEED : RUNNER_SHOT_SPEED,
      dmg: isHunterRole(p.role) ? HUNTER_SHOT_DMG : RUNNER_SHOT_DMG,
    });
  });

  socket.on('playerDash', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.phase !== 'playing') return;
    const p = Object.values(room.game.players).find((pl) => pl.socketId === socket.id);
    const now = Date.now();
    if (!p || !p.alive || isHunterRole(p.role)) return;
    if (p.pellets >= DASH_COST && now >= p.dashUntil) {
      p.pellets -= DASH_COST;
      p.dashUntil = now + DASH_MS;
    }
  });

  function handleViewActivate(code) {
    const room = rooms.get(code);
    if (!room || room.phase !== 'playing') return;
    const p = Object.values(room.game.players).find((pl) => pl.socketId === socket.id);
    const now = Date.now();
    if (!p || !p.alive || p.hp <= 0) return;
    if (p.viewCharge >= 100 && now >= p.viewUntil) {
      p.viewDuration = VIEW_DURATION_MS;
      p.viewUntil = now + VIEW_DURATION_MS;
      socket.emit(isHunterRole(p.role) ? 'hunterView' : 'runnerView', {
        duration: VIEW_DURATION_MS,
      });
    }
  }

  socket.on('hunterView', ({ code }) => handleViewActivate(code));
  socket.on('runnerView', ({ code }) => handleViewActivate(code));
  socket.on('activateView', ({ code }) => handleViewActivate(code));

  socket.on('returnToLobby', ({ code }) => {
    const room = rooms.get(code);
    if (!room) return;
    if (room.interval) {
      clearInterval(room.interval);
      room.interval = null;
    }
    room.phase = 'lobby';
    for (const key of ALL_ROLES) {
      if (room.roles[key]) room.roles[key].ready = false;
    }
    io.to(room.code).emit('returnedToLobby', serializeLobby(room));
  });

  socket.on('leaveRoom', ({ code } = {}) => {
    const targetCode = code || socket.data.roomCode;
    const room = rooms.get(targetCode);
    if (!room) return;
    socket.leave(room.code);
    socket.data.roomCode = null;

    for (const key of ALL_ROLES) {
      if (room.roles[key] && room.roles[key].id === socket.id) {
        room.roles[key] = null;
      }
    }

    if (room.hostToken === token) {
      if (room.hostGraceTimer) {
        clearTimeout(room.hostGraceTimer);
        room.hostGraceTimer = null;
      }
      promoteNextHost(room);
    }

    const remaining = io.sockets.adapter.rooms.get(room.code)?.size || 0;
    if (remaining === 0) {
      if (room.interval) clearInterval(room.interval);
      if (room.hostGraceTimer) clearTimeout(room.hostGraceTimer);
      rooms.delete(room.code);
      return;
    }

    if (room.phase === 'lobby') {
      io.to(room.code).emit('lobbyUpdate', serializeLobby(room));
    }
  });

  socket.on('disconnect', () => {
    for (const [code, room] of rooms.entries()) {
      let changed = false;
      for (const key of ALL_ROLES) {
        if (room.roles[key] && room.roles[key].id === socket.id) {
          if (room.phase === 'lobby') {
            room.roles[key] = null;
          }
          changed = true;
        }
      }
      if (changed && room.phase === 'lobby') {
        io.to(code).emit('lobbyUpdate', serializeLobby(room));
      }
      if (room.hostToken === token) {
        if (room.hostGraceTimer) clearTimeout(room.hostGraceTimer);
        // ponytail: 1s grace window lets a refreshing host tab reclaim hostToken before promoting next player
        room.hostGraceTimer = setTimeout(() => {
          room.hostGraceTimer = null;
          if (promoteNextHost(room) && room.phase === 'lobby') {
            io.to(code).emit('lobbyUpdate', serializeLobby(room));
          }
        }, 1000);
      }
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`PAC-HUNTER running at http://0.0.0.0:${PORT} (LAN: http://${getLocalIP()}:${PORT})`);
});

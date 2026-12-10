/**
 * DOM update benchmark for NRI Board.
 *
 * Loads the real built client, replaces the session and WebSocket transport
 * with a local mock, feeds realistic `room:state` / `sheet:updated` frames and
 * measures how long the synchronous update takes. It also wraps
 * `Element.replaceChildren` for the main list containers to count how many
 * times each renderer is rebuilt.
 *
 * Usage: node scripts/dom-update-bench.mjs
 * Set CHROME_BIN to override the browser executable.
 */
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

const identity = { participantId: 'p-gm', name: 'Ведущий', role: 'gm' };
const players = [
  { participantId: 'p-1', name: 'Аня', role: 'player' },
  { participantId: 'p-2', name: 'Борис', role: 'player' },
  { participantId: 'p-3', name: 'Вера', role: 'player' },
];

function makeFixture() {
  const layers = [0, 1, 2, 3].map((index) => ({
    id: `layer-${index}`, name: `Слой ${index + 1}`, orderIndex: index,
    visible: true, locked: false, audience: 'all-players', scene: 'board',
  }));
  const assets = Array.from({ length: 80 }, (_, index) => ({
    id: `asset-${index}`, sha256: `sha-${index}`, mimeType: 'image/png',
    originalName: `Изображение ${index}.png`, size: 20_000 + index,
    width: 640, height: 480, createdAt: '2026-01-01T00:00:00.000Z',
  }));
  const sheets = Array.from({ length: 40 }, (_, index) => {
    const assigned = index % 3 === 0 ? players[index % players.length] : undefined;
    return {
      id: `sheet-${index}`, kind: 'character', creatorId: 'p-gm', creatorName: 'Ведущий',
      assignedPlayerId: assigned?.participantId ?? null,
      assignedPlayerName: assigned?.name ?? null,
      systemId: 'pbta-2d6', systemVersion: '1.0.0', schemaVersion: 1,
      characterName: `Персонаж ${index}`,
      portraitAssetId: index % 5 === 0 ? `asset-${index}` : null,
      tokenAssetId: null,
      characteristics: { might: 1 + (index % 3), insight: 1, glory: 0, will: -1 },
      fate: 3, fontFamily: 'default', counters: [], abilities: [], systemData: null,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    };
  });
  const tokenFolders = Array.from({ length: 5 }, (_, index) => ({
    id: `folder-${index}`, name: `Папка ${index}`, orderIndex: index, createdAt: '2026-01-01T00:00:00.000Z',
  }));
  const tokens = Array.from({ length: 40 }, (_, index) => ({
    id: `token-${index}`, name: `Токен ${index}`, assetId: `asset-${index + 10}`,
    sheetId: `sheet-${index + 40}`, folderId: index < 10 ? 'folder-0' : null,
    visibleToPlayers: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }));
  const boardTokens = Array.from({ length: 25 }, (_, index) => ({
    id: `placement-${index}`, tokenId: `token-${index}`, sheetId: null,
    layerId: layers[index % layers.length].id, x: 40 + index * 30, y: 40 + (index % 5) * 30,
    width: 64, height: 64, orderIndex: index, name: `Токен ${index}`,
    assetId: `asset-${index + 10}`, ownerId: null, statuses: [], visibleToPlayers: true,
  }));
  const objects = Array.from({ length: 20 }, (_, index) => ({
    id: `object-${index}`, assetId: `asset-${index}`, layerId: layers[index % layers.length].id,
    x: 20 + index * 10, y: 20 + index * 5, width: 100, height: 80, orderIndex: index,
    flipX: false, flipY: false, crop: null, allowPlayerMove: true, freeStretch: false,
  }));
  const stickers = Array.from({ length: 10 }, (_, index) => ({
    id: `sticker-${index}`, creatorId: 'p-gm', layerId: layers[index % layers.length].id,
    text: `Заметка на стикере ${index}`, x: 30 + index * 8, y: 30 + index * 4,
    width: 160, height: 90, bgColor: 'butter', textColor: 'black',
    fontSize: 16, fontFamily: 'default', orderIndex: index,
  }));
  const noteMarkers = Array.from({ length: 10 }, (_, index) => ({
    id: `marker-${index}`, noteId: `note-${index}`, layerId: layers[index % layers.length].id,
    x: 10 + index * 12, y: 10 + index * 9, width: 120, height: 90, orderIndex: index,
    type: 'text', text: `Метка заметки ${index}`, fontFamily: 'default',
  }));
  const shapes = Array.from({ length: 5 }, (_, index) => ({
    id: `shape-${index}`, type: 'rectangle', layerId: layers[0].id,
    x: 10 + index * 20, y: 10 + index * 20, width: 80, height: 60, points: null,
    color: 'red', strokeWidth: 2, creatorId: 'p-gm', orderIndex: index,
  }));
  const diceRolls = Array.from({ length: 40 }, (_, index) => ({
    id: `roll-${index}`, authorId: 'p-gm', authorName: 'Ведущий', actorId: 'p-gm',
    actorName: `Персонаж ${index}`, createdAt: '2026-01-01T00:00:00.000Z',
    kind: 'pbta', systemId: 'pbta-2d6', systemVersion: '1.0.0',
    dice: [3, 4], keptDice: [3, 4], discardedDie: null,
    characteristicName: 'Мощь', characterId: `sheet-${index}`, characterOwnerId: null,
    characteristicBonus: 1, situationalModifier: 0, disadvantage: false, sides: 6,
    total: 8, category: 'success', critical: null, rerollOf: null,
    abilityId: null, abilitySheetId: null, abilityCharacterName: null, abilityName: null,
    abilityAssetId: null, abilitySummary: null, abilityDescription: null,
    abilityFontFamily: null, reference: null, bleachRoll: null,
  }));

  return {
    type: 'room:state', roomName: 'Бенч-комната', identity,
    participants: [{ participantId: 'p-gm', name: 'Ведущий', role: 'gm' }, ...players],
    maxUploadBytes: 25 * 1024 * 1024,
    activeScene: 'board', background: 'gray',
    layers, objects, boardTokens, stickers, noteMarkers, shapes,
    tokens, tokenFolders,
    assets, availableAssets: assets,
    sheets, diceRolls,
    personalNotes: [],
    system: {
      fixed: true, id: 'pbta-2d6', version: '1.0.0', name: 'PbtA 2d6',
      config: {}, capabilities: { battleMap: false, tokens: true },
    },
    initiative: { round: 0, entries: [], generatedAt: null, updatedAt: null },
  };
}

const mock = `(() => {
  const watched = new Set(['layers-list','assets-list','dice-history','initiative-list','sheets-list','tokens-list','notes-list','personal-notes-list']);
  const originalReplace = Element.prototype.replaceChildren;
  const counts = {};
  const marks = [];
  window.__benchCounts = counts;
  window.__benchMarks = marks;
  Element.prototype.replaceChildren = function (...args) {
    const id = this.id;
    if (watched.has(id)) {
      counts[id] = (counts[id] || 0) + 1;
      marks.push({ id, t: performance.now() });
    }
    return originalReplace.apply(this, args);
  };

  const sockets = [];
  window.__benchSockets = sockets;
  window.__benchSent = [];
  class BenchWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.listeners = new Map();
      sockets.push(this);
      setTimeout(() => {
        this.readyState = 1;
        this.dispatch('open', {});
      }, 0);
    }
    addEventListener(type, callback) {
      const list = this.listeners.get(type) || [];
      list.push(callback);
      this.listeners.set(type, list);
    }
    removeEventListener(type, callback) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(type, list.filter((entry) => entry !== callback));
    }
    dispatch(type, extra) {
      const event = { type, target: this, currentTarget: this, ...extra };
      for (const callback of this.listeners.get(type) || []) callback.call(this, event);
    }
    send(data) { window.__benchSent.push(data); }
    close(code = 1000) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dispatch('close', { code, reason: '', wasClean: true });
    }
  }
  window.WebSocket = BenchWebSocket;

  window.__benchReset = () => {
    for (const key of Object.keys(counts)) delete counts[key];
    marks.length = 0;
  };
  window.__benchEmit = (message) => {
    const socket = sockets[sockets.length - 1];
    if (!socket) throw new Error('No mock WebSocket');
    const data = JSON.stringify(message);
    const event = { type: 'message', data, target: socket, currentTarget: socket };
    const started = performance.now();
    for (const callback of socket.listeners.get('message') || []) callback.call(socket, event);
    return performance.now() - started;
  };
  window.__benchFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
})();`;

const chromeCandidates = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

async function findChrome() {
  for (const candidate of chromeCandidates.filter(Boolean)) {
    try { await access(candidate); return candidate; } catch {}
  }
  throw new Error('Chrome not found. Set CHROME_BIN.');
}

async function startServer() {
  const indexHtml = (await readFile(join(dist, 'index.html'), 'utf8'))
    .replace('</head>', '<script src="/bench-mock.js"></script></head>');
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const path = url.pathname;
    if (path === '/api/session') {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ identity, room: { id: 'bench' } }));
      return;
    }
    if (path.startsWith('/api/assets/')) {
      response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      response.end(PNG);
      return;
    }
    if (path === '/favicon.ico') { response.writeHead(204).end(); return; }
    if (path === '/bench-mock.js') {
      response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      response.end(mock);
      return;
    }
    if (path === '/' || path.startsWith('/room/')) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(indexHtml);
      return;
    }
    const file = normalize(join(dist, path)).replace(/^([.][.][/\\\\])+/, '');
    try {
      const info = await stat(file);
      if (!info.isFile()) throw new Error('not a file');
      response.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      response.end(await readFile(file));
    } catch {
      response.writeHead(404).end('not found');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

function launchChrome(chrome, profile) {
  return new Promise((resolve, reject) => {
    const child = spawn(chrome, [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
      '--no-default-browser-check', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let output = '';
    let settled = false;
    const timer = setTimeout(() => { if (!settled) reject(new Error('Chrome DevTools did not start')); }, 20000);
    child.stderr.on('data', (chunk) => {
      output += chunk.toString();
      const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ child, wsUrl: match[1] });
      }
    });
    child.on('error', (error) => { if (!settled) { settled = true; clearTimeout(timer); reject(error); } });
  });
}

function connect(wsUrl) {
  const socket = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const entry = message.id ? pending.get(message.id) : undefined;
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
    else entry.resolve(message.result);
  });
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  return {
    socket,
    async send(method, params = {}) {
      await opened;
      const id = nextId++;
      const promise = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
      socket.send(JSON.stringify({ id, method, params }));
      return promise;
    },
  };
}

async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  }
  return result.result?.value;
}

async function waitForApp(client) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const ready = await evaluate(client, 'window.__benchSockets && window.__benchSockets.length > 0');
    if (ready) return;
    await sleep(50);
  }
  throw new Error('The client never opened the mock socket.');
}

const scenarios = [
  { key: 'connect', reps: 1, message: 'initial' },
  { key: 'unchanged', reps: 15 },
  { key: 'token-move', reps: 15 },
  { key: 'hp-state', reps: 10 },
  { key: 'hp-sheet', reps: 10, sheet: 'fate' },
  { key: 'characteristic-state', reps: 10 },
  { key: 'characteristic-sheet', reps: 10, sheet: 'might' },
  { key: 'note-add', reps: 8 },
  { key: 'layer-toggle', reps: 10 },
  { key: 'token-move-open-sheet', reps: 10, openSheet: true },
  { key: 'sheet-rename-state', reps: 3 },
  { key: 'sheet-rename-sheet', reps: 3, sheet: 'name' },
  { key: 'sheet-assign-state', reps: 3 },
  { key: 'sheet-portrait-state', reps: 3 },
  { key: 'asset-add', reps: 3 },
  { key: 'token-rename', reps: 3 },
  { key: 'token-visibility', reps: 3 },
  { key: 'token-place', reps: 3 },
];

function pageFixture(fixture) {
  return JSON.stringify(fixture);
}

async function runScenario(client, fixture, scenario) {
  const key = JSON.stringify(scenario.key);
  const expression = `(async () => {
    const base = ${pageFixture(fixture)};
    const key = ${key};
    const reps = ${scenario.reps};
    const before = window.__benchCounts;
    window.__benchReset();
    const durations = [];
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    if (key === 'connect') {
      const started = performance.now();
      window.__benchEmit(base);
      durations.push(performance.now() - started);
      await tick(); await tick();
    } else {
      for (let index = 0; index < reps; index += 1) {
        let message;
        if (key === 'hp-sheet' || key === 'characteristic-sheet' || key === 'sheet-rename-sheet') {
          const sheet = structuredClone(base.sheets[0]);
          if (key === 'hp-sheet') sheet.fate += index + 1;
          else if (key === 'characteristic-sheet') sheet.characteristics.might += index + 1;
          else sheet.characterName = 'Новое имя ' + (index + 1);
          sheet.updatedAt = new Date(Date.now() + index * 1000).toISOString();
          message = { type: 'sheet:updated', sheet };
        } else {
          const state = structuredClone(base);
          if (key === 'token-move' || key === 'token-move-open-sheet') state.boardTokens[0].x += index + 1;
          else if (key === 'hp-state') { state.sheets[0].fate += index + 1; state.sheets[0].updatedAt = new Date(Date.now() + index * 1000).toISOString(); }
          else if (key === 'characteristic-state') { state.sheets[0].characteristics.might += index + 1; state.sheets[0].updatedAt = new Date(Date.now() + index * 1000).toISOString(); }
          else if (key === 'note-add') state.noteMarkers.push({ ...state.noteMarkers[0], id: 'new-marker-' + index, noteId: 'new-note-' + index, x: 200 + index });
          else if (key === 'layer-toggle') state.layers[0].visible = index % 2 === 1;
          else if (key === 'sheet-rename-state') state.sheets[0].characterName = 'Новое имя ' + (index + 1);
          else if (key === 'sheet-assign-state') { state.sheets[1].assignedPlayerId = 'p-2'; state.sheets[1].assignedPlayerName = 'Борис'; }
          else if (key === 'sheet-portrait-state') state.sheets[0].portraitAssetId = 'asset-' + (index + 70);
          else if (key === 'asset-add') state.assets.push({ ...state.assets[0], id: 'new-asset-' + index, originalName: 'Новый ассет ' + index });
          else if (key === 'token-rename') state.tokens[0].name = 'Новый токен ' + (index + 1);
          else if (key === 'token-visibility') state.tokens[0].visibleToPlayers = index % 2 === 1;
          else if (key === 'token-place' && !state.boardTokens.some((entry) => entry.tokenId === 'token-39')) {
            state.boardTokens.push({ ...state.boardTokens[0], id: 'new-placement', tokenId: 'token-39', name: 'Токен 39' });
          }
          message = state;
        }
        await window.__benchFrame();
        const started = performance.now();
        window.__benchEmit(message);
        durations.push(performance.now() - started);
        await window.__benchFrame();
      }
    }
    return { durations, counts: { ...window.__benchCounts } };
  })()`;
  return evaluate(client, expression);
}

function summarize(results) {
  const rows = [];
  for (const [key, value] of Object.entries(results)) {
    const durations = value.durations.slice().sort((a, b) => a - b);
    const median = durations[Math.floor(durations.length / 2)] || 0;
    const max = durations[durations.length - 1] || 0;
    const total = durations.reduce((sum, entry) => sum + entry, 0);
    rows.push({ scenario: key, updates: durations.length, totalMs: total, medianMs: median, maxMs: max, counts: value.counts });
  }
  return rows;
}

const profile = await mkdtemp(join(tmpdir(), 'nri-dom-bench-'));
let chrome;
let server;
try {
  const started = await startServer();
  server = started.server;
  const launched = await launchChrome(await findChrome(), profile);
  chrome = launched.child;
  const debugPort = new URL(launched.wsUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const page = targets.find((target) => target.type === 'page');
  const client = connect(page.webSocketDebuggerUrl);
  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await client.send('Page.navigate', { url: `http://127.0.0.1:${started.port}/room/bench` });
  await waitForApp(client);

  const fixture = makeFixture();
  await evaluate(client, `window.__benchEmit(${JSON.stringify(fixture)}); true`);
  await sleep(800);

  const results = {};
  for (const scenario of scenarios) {
    if (scenario.openSheet) {
      await evaluate(client, `(() => {
        const open = [...document.querySelectorAll('#sheets-list button')].find((button) => button.textContent === 'Открыть');
        if (open) open.click();
        return Boolean(open);
      })()`);
      await sleep(400);
    }
    results[scenario.key] = await runScenario(client, fixture, scenario);
  }

  const rows = summarize(results);
  console.log('scenario                     updates  totalMs  medianMs  maxMs   list rebuilds');
  for (const row of rows) {
    const counts = Object.entries(row.counts).map(([id, count]) => `${id.replace('-list', '').replace('dice-history', 'dice')}=${count}`).join(' ');
    console.log([
      row.scenario.padEnd(28),
      String(row.updates).padStart(7),
      row.totalMs.toFixed(1).padStart(8),
      row.medianMs.toFixed(2).padStart(9),
      row.maxMs.toFixed(2).padStart(7),
      counts,
    ].join(' '));
  }

  const checks = await evaluate(client, `(async () => {
    const base = ${JSON.stringify(fixture)};
    const state = structuredClone(base);
    state.sheets[0].characterName = 'Проверка имени';
    state.tokens[10].name = 'Проверка токена';
    state.assets.push({ ...state.assets[0], id: 'check-asset', originalName: 'Проверка ассета' });
    state.boardTokens.push({ ...state.boardTokens[0], id: 'check-placement', tokenId: 'token-39', name: 'Токен 39' });
    window.__benchEmit(state);
    await window.__benchFrame();
    return {
      sheets: document.querySelector('#sheets-list').textContent.includes('Проверка имени'),
      tokens: document.querySelector('#tokens-list').textContent.includes('Проверка токена'),
      placed: document.querySelector('#tokens-list').textContent.includes('На этой сцене'),
      assets: document.querySelector('#assets-list').textContent.includes('Проверка ассета'),
    };
  })()`);
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
  if (failed.length) throw new Error(`Stale DOM after a relevant change: ${failed.join(', ')}`);
  console.log('relevant-change DOM checks: ok', JSON.stringify(checks));
  client.socket.close();
} finally {
  chrome?.kill('SIGKILL');
  server?.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}

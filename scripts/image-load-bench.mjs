/**
 * Reproducible image-load redraw benchmark.
 *
 * Runs the real `createFrameBatcher` implementation and a real Konva scene in
 * headless Chrome. It compares the previous "rebuild on every image load"
 * behaviour with the batched behaviour and reports per-frame scene rebuilds,
 * actual Konva layer draws, time to the last loaded image becoming visible and
 * total completion time.
 *
 * Usage: node scripts/image-load-bench.mjs
 * Set CHROME_BIN to override the browser executable.
 *
 * This is a measurement tool, not part of the application build or test suite.
 */
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const harness = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>image-load redraw bench</title>
<style>html,body{margin:0;background:#111}#stage{width:1200px;height:800px}</style>
<script src="/konva.min.js"></script></head><body><div id="stage"></div>
<script type="module">
import { createFrameBatcher } from '/frame-batcher.js';
window.addEventListener('error', (event) => { window.__benchError = String(event.message); });
window.addEventListener('unhandledrejection', (event) => { window.__benchError = String(event.reason); });
const params = new URLSearchParams(location.search);
const mode = params.get('mode') || 'batched';
const count = Number(params.get('count') || '15');
const delayBase = Number(params.get('delayBase') || '0');
const delayStep = Number(params.get('delayStep') || '0');
const failEvery = Number(params.get('failEvery') || '0');
const token = params.get('token') || '';
const layer = new Konva.Layer({ listening: true });
const stage = new Konva.Stage({ container: 'stage', width: 1200, height: 800 });
stage.add(layer);
let rebuildCalls = 0;
let canvasDraws = 0;
let loaded = 0;
let failed = 0;
let lastLoadAt = 0;
let lastVisibleAt = 0;
let finished = false;
let startedAt = 0;
let firstLoadAt = 0;
const originalDraw = layer.draw.bind(layer);
layer.draw = function patchedDraw(...args) {
  canvasDraws += 1;
  originalDraw(...args);
  if (loaded === count && lastVisibleAt === 0) lastVisibleAt = performance.now();
  return layer;
};
const images = [];
for (let index = 0; index < count; index += 1) {
  const image = new Image();
  image.crossOrigin = 'use-credentials';
  images.push(image);
}
// The real board paints a drawable transparent bitmap until an asset is ready,
// so one broken asset cannot abort the whole scene. The harness uses the same
// rule in both modes so the redraw counts stay comparable.
const blankImage = new Image();
blankImage.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
function drawable(image) {
  return image.complete && image.naturalWidth > 0 ? image : blankImage;
}
function rebuild() {
  rebuildCalls += 1;
  layer.destroyChildren();
  for (let index = 0; index < count; index += 1) {
    const column = index % 6;
    const row = Math.floor(index / 6);
    const x = 20 + column * 190;
    const y = 20 + row * 150;
    const width = 150;
    const height = 110;
    const group = new Konva.Group({ x, y, width, height, clipFunc: (context) => { context.rect(0, 0, width, height); } });
    const imageNode = new Konva.Image({ image: drawable(images[index]), width, height });
    const shades = [0, 1, 2, 3].map(() => new Konva.Rect({ fill: '#1119', listening: false }));
    const border = new Konva.Rect({ x: 0, y: 0, width, height, stroke: '#1684d4', strokeWidth: 2, dash: [5, 3] });
    group.add(imageNode, ...shades, border);
    layer.add(group);
  }
  layer.batchDraw();
}
const batcher = createFrameBatcher(() => { rebuild(); });
function maybeFinish() {
  if (loaded !== count || finished) return;
  finished = true;
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => {
    const completedAt = performance.now();
    window.__benchResult = {
      token, mode, count, delayBase, delayStep, failEvery, rebuildCalls, canvasDraws, failed,
      firstLoadMs: Math.round((firstLoadAt - startedAt) * 10) / 10,
      lastLoadMs: Math.round((lastLoadAt - startedAt) * 10) / 10,
      lastVisibleMs: lastVisibleAt ? Math.round((lastVisibleAt - startedAt) * 10) / 10 : null,
      completeMs: Math.round((completedAt - startedAt) * 10) / 10,
    };
  })));
}
// The room update draws once with unloaded images, like the real board.
rebuild();
startedAt = performance.now();
for (let index = 0; index < count; index += 1) {
  const image = images[index];
  image.onload = () => {
    loaded += 1;
    const now = performance.now();
    if (!firstLoadAt) firstLoadAt = now;
    lastLoadAt = now;
    if (mode === 'naive') rebuild();
    else batcher.request();
    maybeFinish();
  };
  image.onerror = () => {
    failed += 1;
    loaded += 1;
    lastLoadAt = performance.now();
    maybeFinish();
  };
  image.src = failEvery && index % failEvery === 0
    ? '/missing/' + index
    : '/img/' + index + '?delay=' + (delayBase + index * delayStep);
}
</script></body></html>`;

async function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {}
  }
  throw new Error('Chrome not found. Set CHROME_BIN to the browser executable.');
}

async function compileBatcher(directory) {
  const compiler = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      compiler,
      join(root, 'src', 'client', 'frame-batcher.ts'),
      '--outDir', directory,
      '--target', 'es2022',
      '--module', 'es2022',
      '--moduleResolution', 'bundler',
      '--skipLibCheck',
    ], { cwd: root, stdio: 'inherit' });
    child.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`tsc exited with ${code}`)));
    child.on('error', reject);
  });
}

function startServer(compiled, konvaPath) {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/favicon.ico') {
      response.writeHead(204).end();
      return;
    }
    if (url.pathname.startsWith('/missing/')) {
      response.writeHead(404).end('missing');
      return;
    }
    if (url.pathname.startsWith('/img/')) {
      const delay = Math.max(0, Number(url.searchParams.get('delay') || '0'));
      await sleep(delay);
      response.writeHead(200, {
        'content-type': 'image/png',
        'content-length': png.length,
        'cache-control': 'no-store',
      });
      response.end(png);
      return;
    }
    try {
      let body;
      if (url.pathname === '/') body = Buffer.from(harness);
      else if (url.pathname === '/frame-batcher.js') body = compiled;
      else if (url.pathname === '/konva.min.js') body = await readFile(konvaPath);
      else {
        response.writeHead(404).end('not found');
        return;
      }
      const type = url.pathname === '/'
        ? 'text/html; charset=utf-8'
        : url.pathname.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/octet-stream';
      response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      response.end(body);
    } catch {
      response.writeHead(404).end('not found');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

function launchChrome(chrome, profile) {
  return new Promise((resolve, reject) => {
    const child = spawn(chrome, [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let output = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) reject(new Error('Chrome DevTools did not start'));
    }, 20000);
    child.stderr.on('data', (chunk) => {
      output += chunk.toString();
      const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ child, wsUrl: match[1] });
      }
    });
    child.on('error', (error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    });
  });
}

function connect(wsUrl, onEvent) {
  const socket = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (!message.id) {
      onEvent?.(message);
      return;
    }
    const entry = pending.get(message.id);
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

async function measure(client, port, scenario, index) {
  const token = `run-${Date.now()}-${index}`;
  const params = new URLSearchParams({
    mode: scenario.mode,
    count: String(scenario.count),
    delayBase: String(scenario.delayBase),
    delayStep: String(scenario.delayStep),
    failEvery: String(scenario.failEvery ?? 0),
    token,
  });
  await client.send('Page.navigate', { url: `http://127.0.0.1:${port}/?${params}` });
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const evaluated = await client.send('Runtime.evaluate', {
      expression: `(() => { const r = window.__benchResult; return r && r.token === ${JSON.stringify(token)} ? r : null; })()`,
      returnByValue: true,
    });
    if (evaluated.result?.value) return evaluated.result.value;
    await sleep(50);
  }
  const diagnostics = await client.send('Runtime.evaluate', {
    expression: `({ error: window.__benchError || null, konva: typeof Konva, stageCount: document.querySelectorAll('canvas').length, ready: document.readyState, title: document.title, text: document.body?.innerText?.slice(0, 300) || null, resources: performance.getEntriesByType('resource').map((entry) => entry.name).slice(0, 10), result: window.__benchResult || null })`,
    returnByValue: true,
  });
  throw new Error(`Benchmark did not finish: ${JSON.stringify(scenario)} ${JSON.stringify(diagnostics.result?.value)}`);
}

const scenarios = [];
for (const mode of ['naive', 'batched']) {
  for (const count of [1, 5, 15, 30]) {
    scenarios.push({ mode, count, delayBase: 5, delayStep: 0, scenario: 'burst' });
  }
  for (const count of [5, 15, 30]) {
    scenarios.push({ mode, count, delayBase: 0, delayStep: 10, scenario: 'sequential-fast' });
  }
  for (const count of [5, 15, 30]) {
    scenarios.push({ mode, count, delayBase: 0, delayStep: 100, scenario: 'sequential-slow' });
  }
  scenarios.push({ mode, count: 10, delayBase: 5, delayStep: 0, failEvery: 3, scenario: 'burst-with-errors' });
}

const profile = await mkdtemp(join(tmpdir(), 'nri-image-bench-'));
const compiledDirectory = await mkdtemp(join(tmpdir(), 'nri-image-batcher-'));
let chrome;
let server;
try {
  await compileBatcher(compiledDirectory);
  const compiled = await readFile(join(compiledDirectory, 'frame-batcher.js'))
    .catch(() => readFile(join(compiledDirectory, 'src', 'client', 'frame-batcher.js')));
  const konvaPath = join(root, 'node_modules', 'konva', 'konva.min.js');
  const started = await startServer(compiled, konvaPath);
  server = started.server;
  const launched = await launchChrome(await findChrome(), profile);
  chrome = launched.child;
  const debugPort = new URL(launched.wsUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const page = targets.find((target) => target.type === 'page');
  const client = connect(page.webSocketDebuggerUrl, (message) => {
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params?.exceptionDetails;
      console.error('PAGE EXCEPTION', details?.text, details?.exception?.description || details?.exception?.value);
    }
    if (message.method === 'Log.entryAdded' && message.params?.entry?.level === 'error') {
      console.error('PAGE LOG', message.params.entry.text);
    }
  });
  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await client.send('Log.enable');

  const results = [];
  for (let index = 0; index < scenarios.length; index += 1) {
    results.push(await measure(client, started.port, scenarios[index], index));
  }
  client.socket.close();

  console.log('scenario            mode     images rebuilds failed canvasDraws lastVisibleMs completeMs');
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    const scenario = scenarios[index];
    console.log([
      scenario.scenario,
      result.mode,
      String(result.count),
      String(result.rebuildCalls),
      String(result.failed),
      String(result.canvasDraws),
      String(result.lastVisibleMs),
      String(result.completeMs),
    ].map((value, column) => column === 0 ? value.padEnd(19) : value.padStart(column === 1 ? 9 : 12)).join(' '));
  }
} finally {
  chrome?.kill('SIGKILL');
  server?.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  await rm(compiledDirectory, { recursive: true, force: true }).catch(() => {});
}

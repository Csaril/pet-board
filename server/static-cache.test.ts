import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildServer } from './index.js';
import { RoomStore } from './store.js';
import { configFor } from './test-helpers.js';

const distReady = existsSync('dist/_astro') && existsSync('dist/index.html');

test('hashed build assets cache immutably while the HTML shell always revalidates', { skip: distReady ? false : 'run npm run build first' }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-static-cache-'));
  const config = configFor(dataDir);
  const store = new RoomStore(dataDir, config.roomName);
  const app = await buildServer({ config, store, logger: false });
  try {
    const hashedAsset = readdirSync('dist/_astro').find((file) => file.endsWith('.js'));
    assert.ok(hashedAsset, 'the build must contain at least one hashed script');

    const hashed = await app.inject({ method: 'GET', url: `/_astro/${hashedAsset}` });
    assert.equal(hashed.statusCode, 200);
    assert.equal(hashed.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.ok(hashed.headers.etag, 'static responses keep an ETag');

    const shell = await app.inject({ method: 'GET', url: '/index.html' });
    assert.equal(shell.statusCode, 200);
    assert.equal(shell.headers['cache-control'], 'no-cache');
    assert.match(String(shell.headers['content-type']), /text\/html/);

    const fallback = await app.inject({ method: 'GET', url: '/' });
    assert.equal(fallback.statusCode, 200);
    assert.equal(fallback.headers['cache-control'], 'no-cache');
  } finally {
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

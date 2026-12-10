import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const distReady = existsSync('dist/_astro') && existsSync('dist-server/server');

test('production build splits client and server system code', { skip: distReady ? false : 'run npm run build first' }, () => {
  const jsFiles = readdirSync('dist/_astro').filter((file) => file.endsWith('.js'));
  assert.ok(jsFiles.length >= 3, `expected shell plus two system chunks, got ${jsFiles.join(', ')}`);
  const sources = new Map(jsFiles.map((file) => [file, readFileSync(join('dist/_astro', file), 'utf8')]));

  const pbtaChunk = [...sources].find(([, source]) => source.includes('Проверка PbtA'));
  const nechronicaChunk = [...sources].find(([file]) => file.startsWith('client-1.3.0.'));
  const nechronicaAdvancedChunk = [...sources].find(([, source]) => source.includes('Узы и безумие'));
  const bleachChunk = [...sources].find(([, source]) => source.includes('Структура листа Bleach-WTM будет добавлена на следующем этапе'));
  const bleachV2Chunk = [...sources].find(([file, source]) => file.startsWith('client-1.1.0.') && source.includes('Модификатор Силы'));
  const bleachV3Chunk = [...sources].find(([file, source]) => file !== bleachV2Chunk?.[0] && source.includes('Защитная реакция') && source.includes('Тип броска') && !source.includes('Revancha'));
  const bleachV4Chunk = [...sources].find(([, source]) => source.includes('Revancha') && source.includes('Игромех'));
  const cocChunk = [...sources].find(([, source]) => source.includes('Лист персонажа находится в разработке.'));
  assert.ok(pbtaChunk, 'the PbtA client implementation must live in its own chunk');
  assert.ok(nechronicaChunk, 'the Nechronica client implementation must live in its own chunk');
  assert.ok(nechronicaAdvancedChunk, 'the Nechronica 1.3.0 sheet must live in its own chunk');
  assert.ok(bleachChunk, 'the Bleach-WTM 1.0.0 client implementation must live in its own chunk');
  assert.ok(bleachV2Chunk, 'the Bleach-WTM 1.1.0 client implementation must live in its own chunk');
  assert.ok(bleachV3Chunk, 'the Bleach-WTM 1.2.0 client implementation must live in its own chunk');
  assert.ok(bleachV4Chunk, 'the Bleach-WTM 1.3.0 client implementation must live in its own chunk');
  assert.ok(cocChunk, 'the CoC-7th client placeholder must live in its own chunk');
  assert.notEqual(pbtaChunk[0], nechronicaChunk[0], 'PbtA and Nechronica must not share a chunk');
  assert.notEqual(bleachChunk[0], pbtaChunk[0], 'Bleach-WTM must not share the PbtA chunk');
  assert.notEqual(bleachChunk[0], nechronicaChunk[0], 'Bleach-WTM must not share the Nechronica chunk');
  assert.notEqual(bleachV2Chunk[0], bleachChunk[0], 'Bleach-WTM 1.0.0 and 1.1.0 must not share a chunk');
  assert.notEqual(bleachV2Chunk[0], nechronicaChunk[0], 'Bleach-WTM 1.1.0 must not share the Nechronica chunk');
  assert.notEqual(bleachV3Chunk[0], bleachChunk[0], 'Bleach-WTM 1.0.0 and 1.2.0 must not share a chunk');
  assert.notEqual(bleachV3Chunk[0], bleachV2Chunk[0], 'Bleach-WTM 1.1.0 and 1.2.0 must not share a chunk');
  assert.notEqual(bleachV3Chunk[0], nechronicaChunk[0], 'Bleach-WTM 1.2.0 must not share the Nechronica chunk');
  assert.notEqual(bleachV4Chunk[0], bleachChunk[0], 'Bleach-WTM 1.0.0 and 1.3.0 must not share a chunk');
  assert.notEqual(bleachV4Chunk[0], bleachV2Chunk[0], 'Bleach-WTM 1.1.0 and 1.3.0 must not share a chunk');
  assert.notEqual(bleachV4Chunk[0], bleachV3Chunk[0], 'Bleach-WTM 1.2.0 and 1.3.0 must not share a chunk');
  assert.notEqual(bleachV4Chunk[0], nechronicaChunk[0], 'Bleach-WTM 1.3.0 must not share the Nechronica chunk');
  assert.notEqual(cocChunk[0], pbtaChunk[0], 'CoC-7th must not share the PbtA chunk');
  assert.notEqual(cocChunk[0], nechronicaChunk[0], 'CoC-7th must not share the Nechronica chunk');
  assert.notEqual(cocChunk[0], bleachChunk[0], 'CoC-7th must not share the Bleach-WTM chunk');
  assert.notEqual(cocChunk[0], bleachV4Chunk[0], 'CoC-7th must not share the Bleach-WTM 1.3.0 chunk');

  // The entry shell must not statically carry either system implementation.
  const entry = readFileSync('dist/index.html', 'utf8');
  const entryScripts = [...entry.matchAll(/src="([^"]+\.js)"/g)].map((match) => match[1]!);
  assert.ok(entryScripts.length > 0);
  for (const script of entryScripts) {
    const file = script.split('/').at(-1)!;
    const source = sources.get(file);
    if (!source) continue;
    assert.doesNotMatch(source, /Проверка PbtA/);
    assert.doesNotMatch(source, /Броски Nechronica/);
    assert.doesNotMatch(source, /Структура листа Bleach-WTM/);
    assert.doesNotMatch(source, /Лист персонажа находится в разработке\./);
  }

  assert.ok(existsSync('dist-server/server/modules/pbta-2d6/server.js'));
  assert.ok(existsSync('dist-server/server/modules/nechronica/server.js'));
  assert.ok(existsSync('dist-server/server/modules/nechronica/server-1.1.0.js'));
  assert.ok(existsSync('dist-server/server/modules/nechronica/server-1.2.0.js'));
  assert.ok(existsSync('dist-server/server/modules/nechronica/server-1.3.0.js'));
  assert.ok(existsSync('dist-server/server/modules/bleach-wtm/server.js'));
  assert.ok(existsSync('dist-server/server/modules/bleach-wtm/server-1.1.0.js'));
  assert.ok(existsSync('dist-server/server/modules/bleach-wtm/server-1.2.0.js'));
  assert.ok(existsSync('dist-server/server/modules/bleach-wtm/server-1.3.0.js'));
  assert.ok(existsSync('dist-server/server/modules/coc-7th/server.js'));
  assert.equal(existsSync('dist-server/src/modules/system/pbta-2d6/client.js'), false, 'server build must not emit client chunks');

  const registry = readFileSync('dist-server/server/system-registry.js', 'utf8');
  assert.match(registry, /import\(/);
  assert.match(registry, /pbta-2d6@1\.0\.0/);
  assert.match(registry, /nechronica@1\.0\.0/);
  assert.match(registry, /nechronica@1\.1\.0/);
  assert.match(registry, /nechronica@1\.2\.0/);
  assert.match(registry, /nechronica@1\.3\.0/);
  assert.match(registry, /bleach-wtm@1\.0\.0/);
  assert.match(registry, /bleach-wtm@1\.1\.0/);
  assert.match(registry, /bleach-wtm@1\.2\.0/);
  assert.match(registry, /bleach-wtm@1\.3\.0/);
  assert.match(registry, /coc-7th@1\.0\.0/);

  const entryServer = readFileSync('dist-server/server/index.js', 'utf8');
  assert.doesNotMatch(entryServer, /calculatePbtARoll/);
  assert.doesNotMatch(entryServer, /Проверка PbtA/);
  const sheetsServer = readFileSync('dist-server/server/sheets.js', 'utf8');
  assert.doesNotMatch(sheetsServer, /calculatePbtARoll/);
});

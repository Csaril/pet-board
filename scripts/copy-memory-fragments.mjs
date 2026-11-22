import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(root, 'Mwemory fragments.xlsx');
const targetDir = resolve(root, 'dist-server');
const target = resolve(targetDir, 'Mwemory fragments.xlsx');

if (!existsSync(source)) {
  console.warn('[build] Mwemory fragments.xlsx not found; the random memory fragment feature will report a missing catalog at runtime.');
  process.exit(0);
}

mkdirSync(targetDir, { recursive: true });
copyFileSync(source, target);
console.log('[build] copied Mwemory fragments.xlsx to dist-server');

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const indexSource = readFileSync('src/pages/index.astro', 'utf8');
const clientSource = readFileSync('src/client/app.ts', 'utf8');
const styleSource = readFileSync('src/styles/global.css', 'utf8');

function sliceBetween(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Не найден фрагмент ${start}`);
  return source.slice(from, to);
}

test('theme: local light/dark interface theme', async (t) => {
  await t.test('1. Dark theme defines the shared semantic palette', () => {
    const dark = sliceBetween(styleSource, ':root[data-theme="dark"] {', '}');
    for (const variable of [
      '--background', '--surface', '--surface-secondary', '--border',
      '--text-primary', '--text-secondary', '--accent', '--input-background',
    ]) {
      assert.match(dark, new RegExp(`${variable}:\\s*#[0-9a-f]{6}`, 'i'), `В тёмной теме нет ${variable}`);
    }
    assert.match(dark, /--background:\s*#252c29/i);
    assert.match(dark, /--surface:\s*#303a34/i);
    assert.match(dark, /--accent:\s*#596c5d/i);
    assert.match(dark, /color-scheme:\s*dark/);
  });

  await t.test('2. Theme toggle lives in the Settings menu with both choices', () => {
    const settingsMenu = sliceBetween(indexSource, '<div id="topbar-settings-menu"', '<button id="leave"');
    assert.match(settingsMenu, /id="theme-light"[^>]*aria-pressed="true"/);
    assert.match(settingsMenu, /id="theme-dark"[^>]*aria-pressed="false"/);
    assert.match(indexSource, /id="topbar-theme-control"/);
    const head = sliceBetween(indexSource, '<head>', '</head>');
    assert.doesNotMatch(head, /id="theme-(light|dark)"/, 'Переключатель темы не должен находиться вне интерфейса участника');
  });

  await t.test('3. Theme is stored per participant and applied before the workspace is shown', () => {
    const loginBody = sliceBetween(clientSource, 'function login(', 'function connect()');
    assert.ok(loginBody.indexOf('setupTheme(nextIdentity.participantId)') >= 0);
    assert.ok(loginBody.indexOf('setupTheme(nextIdentity.participantId)') < loginBody.indexOf('workspace.hidden = false'));
    assert.match(clientSource, /function uiStorageKey\(participantId: string, panel: 'dice-tools' \| 'dice-history' \| 'layers' \| 'theme'\)/);
    assert.match(clientSource, /`tabletop:ui:v1:\$\{roomStorageScope\(\)\}:\$\{participantId\}:\$\{panel\}`/);
    assert.match(clientSource, /localStorage\.getItem\(uiStorageKey\(participantId, 'theme'\)\) === 'dark'/);
    assert.match(clientSource, /function setThemePreference\(theme: ThemePreference\)/);
    assert.match(clientSource, /setupParticipantUi[\s\S]*?setupTheme\(participantId\)/);
    assert.doesNotMatch(clientSource, /socket[^\n]*theme|theme[^\n]*socket/i, 'Тема не должна синхронизироваться через WebSocket');
  });

  await t.test('4. Ability apply button is constrained by its flex card', () => {
    const rule = /\.sheet-ability-header \.sheet-ability-apply\s*\{([^}]*)\}/.exec(styleSource)?.[1] ?? '';
    assert.match(rule, /width:\s*fit-content/);
    assert.match(rule, /max-width:\s*100%/);
    assert.match(rule, /min-width:\s*0/);
    assert.match(styleSource, /\.sheet-ability \.sheet-ability-apply\s*\{[^}]*max-width:\s*100%/s);
  });

  await t.test('5. Board background stays independent from the interface theme', () => {
    assert.match(styleSource, /\.canvas-wrap\[data-board-background="black"\]\s*\{\s*background:\s*#171a19/);
    assert.match(styleSource, /\.canvas-wrap\[data-board-background="gray"\]\s*\{\s*background:\s*#e9ece8/);
    assert.match(clientSource, /canvasWrap\.dataset\.boardBackground = selected/);
    assert.doesNotMatch(clientSource, /setThemePreference[\s\S]{0,200}applyBoardBackground/);
  });
});

test('theme: Bleach-WTM owns scoped ice-blue and burnt-orange palettes', async (t) => {
  await t.test('1. Light palette is ice blue, white and blue', () => {
    const light = sliceBetween(styleSource, '.bleach-wtm-theme {', '}');
    assert.match(light, /--background:\s*#DCEBF5/i);
    assert.match(light, /--workspace-background:\s*#DCEBF5/i);
    assert.match(light, /--surface:\s*#EAF4FA/i);
    assert.match(light, /--surface-secondary:\s*#C5DDED/i);
    assert.match(light, /--content-surface:\s*#FFFFFF/i);
    assert.match(light, /--hover-bg:\s*#EAF4FA/i);
    assert.match(light, /--text-primary:\s*#172B3B/i);
    assert.match(light, /--text-secondary:\s*#506675/i);
    assert.match(light, /--border:\s*#A9C9DE/i);
    assert.match(light, /--accent:\s*#286FA8/i);
    assert.match(light, /--accent-hover:\s*#1D5689/i);
    assert.match(light, /--accent-contrast:\s*#FFFFFF/i);
    assert.match(light, /color-scheme:\s*light/);
    assert.match(styleSource, /\.bleach-wtm-theme \.note-dialog,[\s\S]*?\.bleach-wtm-placeholder\s*\{\s*background:\s*var\(--content-surface\)/);
  });

  await t.test('2. Dark palette is black, white and burnt orange', () => {
    const dark = sliceBetween(styleSource, ':root[data-theme="dark"].bleach-wtm-theme,', '}');
    assert.match(dark, /--background:\s*#101010/i);
    assert.match(dark, /--workspace-background:\s*#101010/i);
    assert.match(dark, /--surface:\s*#191919/i);
    assert.match(dark, /--surface-secondary:\s*#252525/i);
    assert.match(dark, /--content-surface:\s*#191919/i);
    assert.match(dark, /--accent-soft:\s*#30251E/i);
    assert.match(dark, /--hover:\s*#30251E/i);
    assert.match(dark, /--hover-bg:\s*#202020/i);
    assert.match(dark, /--text-primary:\s*#FFFFFF/i);
    assert.match(dark, /--text-secondary:\s*#C9C9C9/i);
    assert.match(dark, /--border:\s*#454545/i);
    assert.match(dark, /--accent:\s*#F07818/i);
    assert.match(dark, /--accent-hover:\s*#FF9638/i);
    assert.match(dark, /--accent-contrast:\s*#111111/i);
    assert.match(dark, /color-scheme:\s*dark/);
  });

  await t.test('3. Shared buttons use the palette-specific readable text colour', () => {
    assert.match(styleSource, /button \{[^}]*background:\s*var\(--accent\);[^}]*color:\s*var\(--accent-contrast\)/s);
    assert.match(styleSource, /\.asset-picker-modes button\.active \{[^}]*background:\s*var\(--accent\);[^}]*color:\s*var\(--accent-contrast\)/s);
    assert.match(styleSource, /\.bleach-wtm-theme \.dice-new-count \{\s*background:\s*var\(--accent\);\s*color:\s*var\(--accent-contrast\)/s);
    assert.match(styleSource, /\.sheet-gallery-badge \{[^}]*background:\s*var\(--accent\);[^}]*color:\s*var\(--accent-contrast\)/s);
  });

  await t.test('4. The room theme is chosen by the active fixed system only', () => {
    const body = sliceBetween(clientSource, 'function applySystemTheme(): void {', '\n}');
    assert.match(body, /system\.id === 'nechronica'/);
    assert.match(body, /system\.id === 'bleach-wtm'/);
    assert.match(body, /system\.id === 'coc-7th'/);
    assert.match(body, /classList\.toggle\('nechronica-theme', nechronica\)/);
    assert.match(body, /classList\.toggle\('bleach-wtm-theme', bleachWtm\)/);
    assert.match(body, /classList\.toggle\('coc-7th-theme', coc7th\)/);
    assert.match(body, /system\?\.fixed/);
    assert.doesNotMatch(body, /localStorage|room:state|socket/i);
  });

  await t.test('5. Nechronica keeps its Gothic Monochrome / Burgundy palette', () => {
    const light = sliceBetween(styleSource, '.nechronica-theme {', '}');
    assert.match(light, /--accent:\s*#762D46/i);
    assert.match(light, /--background:\s*#F7F5F6/i);
    const dark = sliceBetween(styleSource, ':root[data-theme="dark"].nechronica-theme,', '}');
    assert.match(dark, /--accent:\s*#A94D68/i);
    assert.match(dark, /--background:\s*#171416/i);
  });

  await t.test('6. Token chrome follows the Bleach palette', () => {
    assert.match(styleSource, /\.bleach-wtm-theme \.token-library-thumb,[\s\S]*?border-color:\s*var\(--text-primary\)/);
    assert.match(styleSource, /\.bleach-wtm-theme \.token-image-preview/);
  });

  await t.test('7. CoC-7th keeps its archive palette and placeholder', () => {
    const light = sliceBetween(styleSource, '.coc-7th-theme {', '}');
    assert.match(light, /--accent:\s*#6E3F49/i);
    assert.match(light, /--background:\s*#F1ECE3/i);
    assert.match(light, /--surface:\s*#FAF6ED/i);
    const dark = sliceBetween(styleSource, ':root[data-theme="dark"].coc-7th-theme,', '}');
    assert.match(dark, /--accent:\s*#B39A6A/i);
    assert.match(dark, /--background:\s*#261E2B/i);
    assert.match(dark, /--surface:\s*#33283A/i);
    assert.match(dark, /--text-primary:\s*#EAE1D2/i);
    assert.match(styleSource, /\.coc7th-placeholder \{/);
    assert.match(styleSource, /\.coc7th-placeholder-glyph \{/);
  });
});

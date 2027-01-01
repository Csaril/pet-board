import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { shouldHideGmOnlyElement } from '../src/shared/role-ui.js';

const indexSource = readFileSync('src/pages/index.astro', 'utf8');
const clientSource = readFileSync('src/client/app.ts', 'utf8');
const styleSource = readFileSync('src/styles/global.css', 'utf8');
const serverSource = readFileSync('server/index.ts', 'utf8');

function sliceBetween(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Не найден фрагмент ${start}`);
  return source.slice(from, to);
}

test('player POV and compact board view controls are present in shared topbar', () => {
  const viewSection = sliceBetween(indexSource, '<section class="topbar-group" data-topbar-group="view"', '</section>');
  assert.match(viewSection, /id="player-pov-toggle"[^>]*gm-only/);
  assert.match(viewSection, /id="board-view-toggle"[\s\S]*Вид доски/);
  assert.match(viewSection, /id="board-view-menu"/);
  assert.match(viewSection, /id="zoom-reset"/);
  assert.match(viewSection, /id="fit-board"/);
  assert.match(viewSection, /id="board-background"/);
  assert.match(viewSection, /<span aria-hidden="true">⟳<\/span> Масштаб 100%/);
  assert.doesNotMatch(viewSection, /<span aria-hidden="true">100%<\/span> Масштаб 100%/);
  assert.match(indexSource, /id="player-pov-banner"[^>]*gm-only/);
  assert.match(indexSource, /Вы смотрите на доску от лица игрока/);
  assert.match(indexSource, /id="player-pov-exit"[^>]*>Выйти из режима/);
  assert.match(clientSource, /room:pov:set/);
  assert.match(clientSource, /enabled: !playerPov|!playerPov/);
  assert.match(styleSource, /\.player-pov-banner\s*\{[^}]*z-index:\s*90/s);
  assert.match(serverSource, /participantId: '', name: 'Virtual player preview', role: 'player'/);
});

test('settings popover holds only theme and sound controls', () => {
  const settingsMenu = sliceBetween(indexSource, '<div id="topbar-settings-menu"', '<button id="leave"');
  const themeIndex = settingsMenu.indexOf('id="topbar-theme-control"');
  const soundIndex = settingsMenu.indexOf('id="topbar-sound-control"');
  assert.ok(themeIndex >= 0, 'theme control exists inside Settings');
  assert.ok(soundIndex > themeIndex, 'sound volume sits below theme inside Settings');
  assert.match(indexSource, /id="topbar-settings-toggle"[^>]*aria-label="Настройки"/);
  assert.match(settingsMenu, /class="topbar-settings-title">Настройки</);
  assert.match(settingsMenu, /id="sound-volume-range"[^>]*min="0" max="100"/);
  assert.doesNotMatch(settingsMenu, /id="notes-toggle"|id="library-toggle"|id="system-catalog-open"|id="drawing-toggle"/);
});

test('topbar: three zones, a tools overflow and a shared create menu for GM and players', async (t) => {
  await t.test('1. GM sees both creation actions, player only sticker creation', () => {
    assert.equal(shouldHideGmOnlyElement('gm', { manual: false, hidden: true }), false);
    assert.equal(shouldHideGmOnlyElement('player', { manual: false, hidden: false }), true);
    assert.match(indexSource, /id="note-create" class="menu-item gm-only"/);
    const sticker = /<button id="sticker-create"[^>]*>/.exec(indexSource)?.[0] ?? '';
    assert.ok(sticker, 'Кнопка создания стикера отсутствует.');
    assert.doesNotMatch(sticker, /gm-only/);
  });

  await t.test('2. Create toggle lives in the centre nav and not in the tail menus', () => {
    const centre = sliceBetween(indexSource, '<nav id="topbar-groups"', '</nav>');
    const toolsMenu = sliceBetween(indexSource, '<div id="topbar-tools-menu"', '<button id="topbar-settings-toggle"');
    const settingsMenu = sliceBetween(indexSource, '<div id="topbar-settings-menu"', '<button id="leave"');
    assert.match(centre, /id="create-toggle"/);
    assert.match(centre, /id="create-menu"/);
    assert.doesNotMatch(toolsMenu, /id="create-toggle"/);
    assert.doesNotMatch(toolsMenu, /id="create-menu"/);
    assert.doesNotMatch(settingsMenu, /id="create-toggle"/);
    assert.doesNotMatch(settingsMenu, /id="create-menu"/);
    assert.equal(indexSource.match(/id="create-toggle"/g)?.length, 1);
  });

  await t.test('3. Tools overflow keeps the remaining GM actions outside Settings', () => {
    const toolsMenu = sliceBetween(indexSource, '<div id="topbar-tools-menu"', '<button id="topbar-settings-toggle"');
    assert.match(toolsMenu, /id="notes-toggle"/);
    assert.match(toolsMenu, /id="soundboard-toggle"/);
    assert.match(toolsMenu, /id="library-toggle"/);
    assert.match(toolsMenu, /id="system-catalog-open"/);
    assert.match(toolsMenu, /id="drawing-toggle"/);
    assert.match(toolsMenu, /id="topbar-tools-static"/);
    assert.doesNotMatch(toolsMenu, /topbar-theme-control|topbar-sound-control/);
    assert.match(indexSource, /id="topbar-tools-toggle"[^>]*aria-controls="topbar-tools-menu"/);
    assert.doesNotMatch(indexSource, /topbar-more-(?:toggle|menu|static)/);
    assert.doesNotMatch(sliceBetween(indexSource, '<header class="topbar">', '</header>'), /Ещё/);
  });

  await t.test('4. Topbar uses three grid columns and keeps create out of overflow', () => {
    assert.match(styleSource, /\.topbar\s*\{[^}]*display:\s*grid/s);
    assert.match(styleSource, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\)/);
    assert.match(clientSource, /topbarGroups\.insertBefore\(group, topbarCreate\)/);
    assert.match(clientSource, /topbarToolsStaticItems\.some/);
    assert.match(clientSource, /topbarToolsMenu\.append\(group\)/);
  });
});

test('side navigation panels close each other but keep game panels open', () => {
  const entries = sliceBetween(clientSource, 'const sidePanelEntries', 'function setSidePanelOpen');
  for (const panel of ['libraryPanel', 'sheetsPanel', 'tokensPanel', 'notesPanel']) {
    assert.match(entries, new RegExp(`panel: ${panel}`), `В списке боковых панелей нет ${panel}`);
  }
  assert.doesNotMatch(entries, /diceToolsPanel|diceHistoryPanel|initiativePanel|sheetRollPanel|sheetPanel/,
    'Игровые панели не должны закрываться вместе с боковыми');

  const helper = sliceBetween(clientSource, 'function setSidePanelOpen', 'function toggleSidePanel');
  assert.match(helper, /if \(open\) \{[\s\S]*?entry\.panel\.hidden = true;[\s\S]*?\}/,
    'Открытие боковой панели скрывает ранее открытую');
  assert.match(helper, /panel\.hidden = !open;/);

  assert.match(clientSource, /#library-toggle'\)\.addEventListener\('click', \(\) => \{ toggleSidePanel\(libraryPanel\)/);
  assert.match(clientSource, /#sheets-toggle'\)\.addEventListener\('click', \(\) => \{\s*toggleSidePanel\(sheetsPanel\)/);
  assert.match(clientSource, /#tokens-toggle'\)\.addEventListener\('click', \(\) => \{[\s\S]*?toggleSidePanel\(tokensPanel\)/);
  assert.match(clientSource, /#notes-toggle'\)\.addEventListener\('click', \(\) => \{ toggleSidePanel\(notesPanel\)/);
  assert.doesNotMatch(clientSource, /(?:libraryPanel|notesPanel|sheetsPanel|tokensPanel)\.hidden = !/,
    'Боковые панели должны переключаться через общий помощник');
});

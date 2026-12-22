import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const client = readFileSync('src/modules/system/nechronica/client-1.3.0.ts', 'utf8');
const app = readFileSync('src/client/app.ts', 'utf8');
const index = readFileSync('src/pages/index.astro', 'utf8');
const css = readFileSync('src/styles/global.css', 'utf8');

function contains(source: string, needle: string, label: string): void {
  assert.ok(source.includes(needle), `${label}: не найден фрагмент ${needle}`);
}

function cssBlock(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, 'g');
  let match: RegExpExecArray | null;
  let last: RegExpExecArray | null = null;
  while ((match = pattern.exec(css)) !== null) last = match;
  assert.ok(last, `В CSS нет правила ${selector}`);
  return last[1]!;
}

test('Nechronica exposes its card font scale through the shared settings window', () => {
  contains(client, 'renderSheetSettings(sheet) {', 'системный модуль рисует содержимое окна настроек');
  contains(client, '--nechronica-card-font-scale', 'масштаб передаётся CSS-переменной');
  contains(client, 'tabletop:sheet:v1:${scope}:${participantId}:${sheetId}:card-font-scale', 'масштаб сохраняется по комнате, участнику и листу');
  contains(client, 'localStorage.setItem(cardFontScaleKey(sheetId), String(scale))', 'выбор записывается в localStorage');
  contains(client, 'readCardFontScale(sheet.id)', 'сохранённый масштаб читается при открытии листа');
  contains(client, 'applyCardFontScale(sheet.id);', 'масштаб применяется при каждом рендере листа');
  contains(client, 'writeCardFontScale(sheet.id, next);', 'слайдер и пресеты обновляют масштаб сразу');

  contains(app, 'function supportsSheetSettings(sheet: CharacterSheet): boolean {', 'общий признак систем с окном настроек');
  contains(app, "return sheet.systemId === 'coc-7th' || sheet.systemId === 'nechronica';", 'Nechronica получает кнопку настроек');
  contains(app, 'sheetSettingsToggle.hidden = !supportsSheetSettings(sheet);', 'кнопка настроек не скрывается для Nechronica');
  contains(app, 'if (!sheet || !supportsSheetSettings(sheet)) return;', 'окно настроек открывается для Nechronica');
  contains(index, 'id="sheet-settings-panel"', 'окно настроек есть в разметке');
  contains(index, 'id="sheet-settings-content"', 'слот содержимого настроек есть в разметке');

  // The scale applies to card text only, including compact cards, and leaves
  // the header, stats and Info tab untouched.
  assert.match(cssBlock('.nechronica-abilities .nechronica-table,\n.nechronica-body .nechronica-table,\n.nechronica-fetters .nechronica-table'), /font-size:\s*calc\(12px \* var\(--nechronica-card-font-scale, 1\)\)/);
  assert.match(cssBlock('.nechronica-abilities .nechronica-reference-link,\n.nechronica-body .nechronica-reference-link,\n.nechronica-fetters .nechronica-reference-link'), /font-size:\s*calc\(14px \* var\(--nechronica-card-font-scale, 1\)\)/);
  assert.match(cssBlock('.nechronica-memory-name,\n.nechronica-memory-heading h4'), /calc\(15px \* var\(--nechronica-card-font-scale, 1\)\)/);
  assert.match(cssBlock('.nechronica-memory .nechronica-longtext'), /calc\(15px \* var\(--nechronica-card-font-scale, 1\)\)/);
  assert.match(cssBlock('.floating-sheet-panel.is-compact-sheet .nechronica-table tbody td'), /calc\(11px \* var\(--nechronica-card-font-scale, 1\)\)/);
  assert.match(cssBlock('.floating-sheet-panel.is-compact-sheet .nechronica-memory .nechronica-effect-text.nechronica-longtext'), /calc\(12px \* var\(--nechronica-card-font-scale, 1\)\)/);
  assert.doesNotMatch(css, /\.nechronica-info-list[^{]*\{[^}]*--nechronica-card-font-scale/);
  assert.doesNotMatch(css, /\.nechronica-stats[^{]*\{[^}]*--nechronica-card-font-scale/);
});

test('Nechronica sheet commands use the optimistic overlay and stay atomic on rejection', () => {
  contains(client, "import { NechronicaOptimisticSheets } from './optimistic-sheet.js';", 'клиент использует optimistic overlay');
  contains(client, 'function sendOptimistic(', 'общий помощник оптимистичных команд');
  contains(client, 'optimisticSheets.syncServer(sheet.id, sheet.systemData);', 'оптимистичный слой синхронизируется с серверным кадром');
  contains(client, 'optimisticSheets.display(sheet.id) ?? parseNechronicaSheetData(sheet.systemData)', 'рендер использует оптимистичный черновик');
  contains(client, 'optimisticSheets.clear();', 'слой очищается при выгрузке модуля');
  for (const type of [
    'sheet:nechronica:used',
    'sheet:nechronica:destroyed',
    'sheet:nechronica:madness',
    'sheet:nechronica:reset-used',
    'sheet:nechronica:ap',
    'sheet:nechronica:profile',
    'sheet:nechronica:info',
    'sheet:nechronica:update',
    'sheet:nechronica:delete',
    'sheet:nechronica:reorder',
  ]) {
    contains(client, `sendOptimistic('${type}'`, `оптимистичная команда ${type}`);
  }
  contains(client, 'optimisticSheets.reject(sheet.id, mutationId);', 'ошибка откатывает только свою мутацию');
  contains(client, 'optimisticSheets.confirm(sheet.id, mutationId);', 'успех подтверждает мутацию');
  contains(app, "return type.startsWith('sheet:bleach:') || type.startsWith('sheet:nechronica:');", 'отказ Nechronica-команды не запускает полную перезагрузку доски');
});

test('catalog card descriptions scroll inside their bounded area without growing the card', () => {
  const effect = cssBlock('.nechronica-catalog-effect');
  assert.match(effect, /display:\s*block/);
  assert.match(effect, /min-width:\s*0/);
  assert.match(effect, /max-height:\s*calc\(4\.35em \+ 7px\)/);
  assert.match(effect, /overflow-y:\s*auto/);
  assert.match(effect, /overflow-x:\s*hidden/);
  assert.match(effect, /overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(effect, /-webkit-line-clamp/);
  assert.doesNotMatch(effect, /-webkit-box/);

  assert.match(cssBlock('.nechronica-catalog-card'), /display:\s*flex;[\s\S]*min-width:\s*0/);
  assert.match(css, /\.nechronica-catalog-content \{[^}]*overflow-y:\s*auto/);
  assert.match(css, /@media \(max-width: 640px\) \{[\s\S]*?\.nechronica-catalog-grid \{ grid-template-columns: 1fr; \}/);
});

test('roll-history images open a centered lightbox without changing the history list', () => {
  contains(index, '<dialog id="image-lightbox-dialog" class="image-lightbox-dialog"', 'разметка lightbox-диалога');
  contains(index, 'id="image-lightbox-close"', 'кнопка закрытия lightbox');
  contains(index, 'id="image-lightbox-image"', 'изображение lightbox');

  contains(app, 'function attachImageZoom(image: HTMLImageElement): void {', 'общий помощник увеличения изображений истории');
  contains(app, 'function openImageLightbox(src: string, alt: string): void {', 'открытие модального просмотра');
  contains(app, 'imageLightboxDialog.showModal();', 'lightbox открывается как модальный dialog');
  contains(app, 'event.stopPropagation();', 'клик по миниатюре не переходит к листу');
  contains(app, 'if (event.target === imageLightboxDialog) imageLightboxDialog.close();', 'клик по затемнённому фону закрывает просмотр');
  contains(app, "imageLightboxImage.removeAttribute('src');", 'закрытие освобождает изображение');
  const zoomCalls = app.match(/attachImageZoom\(image\);/g) ?? [];
  assert.ok(zoomCalls.length >= 3, 'увеличение подключено к способностям и карточкам-ссылкам истории');

  // Inline thumbnails keep their existing dimensions.
  assert.match(cssBlock('.dice-ability-image'), /width:\s*38px;\s*height:\s*38px/);
  assert.match(cssBlock('.dice-reference-image'), /width:\s*38px;\s*height:\s*38px/);

  const dialog = cssBlock('.image-lightbox-dialog');
  assert.match(dialog, /position:\s*fixed/);
  assert.match(dialog, /width:\s*100vw/);
  assert.match(dialog, /height:\s*100vh/);
  assert.match(dialog, /background:\s*transparent/);
  assert.match(cssBlock('.image-lightbox-dialog::backdrop'), /background:\s*var\(--overlay\)/);
  assert.match(cssBlock('.image-lightbox-dialog[open]'), /display:\s*grid;\s*place-items:\s*center/);
  const image = cssBlock('.image-lightbox-image');
  assert.match(image, /max-width:\s*min\(92vw, 1400px\)/);
  assert.match(image, /max-height:\s*calc\(100vh - 96px\)/);
  assert.match(image, /object-fit:\s*contain/);
  assert.match(css, /@media \(max-width: 640px\) \{[\s\S]*?\.image-lightbox-image \{[\s\S]*?max-width:\s*calc\(100vw - 24px\);[\s\S]*?max-height:\s*calc\(100vh - 88px\);/);
});

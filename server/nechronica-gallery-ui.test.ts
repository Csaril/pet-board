import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const client = readFileSync('src/modules/system/nechronica/client-1.3.0.ts', 'utf8');
const app = readFileSync('src/client/app.ts', 'utf8');
const sheetDom = readFileSync('src/client/sheet-dom.ts', 'utf8');
const css = readFileSync('src/styles/global.css', 'utf8');
const server = readFileSync('server/modules/nechronica/server-1.3.0.ts', 'utf8');
const serverIndex = readFileSync('server/index.ts', 'utf8');

function contains(source: string, needle: string, label: string): void {
  assert.ok(source.includes(needle), `${label}: не найден фрагмент ${needle}`);
}

function cssBlock(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`);
  const match = pattern.exec(css);
  assert.ok(match, `В CSS нет правила ${selector}`);
  return match[1]!;
}

test('Nechronica gallery reuses the shared openSheetGallery flow for characters and NPC tokens', () => {
  contains(client, "import type {\n  SheetGalleryRequest,\n  SheetGalleryView,", 'клиент использует общий контракт галереи');
  contains(client, 'context.services.openSheetGallery(request);', 'открытие общей галереи');
  contains(client, "context.services.commandResult('sheet:nechronica:images:set'", 'сохранение галереи');
  contains(client, "context?.services.commandResult('sheet:nechronica:image:crop'", 'сохранение кадрирования');
  assert.match(client, /services\.commandResult\('sheet:nechronica:image:crop'/);
  contains(client, 'effectiveNechronicaGallery(data, sheet.portraitAssetId, sheet.tokenAssetId)', 'эффективная галерея включает legacy портрет и токен');
  contains(client, 'selectedAssetId: nechronicaSelectedAssetId(sheet)', 'активное изображение из общего селектора');
  contains(client, 'openTokenImagePicker(sheetId: string, onSelected?: (assetId: string) => void): boolean', 'выбор изображения токена через галерею');
  contains(client, "if (!sheet || sheet.systemId !== 'nechronica' || !canManage(sheet)) return false;", 'права на галерею токена');
  contains(client, 'if (!galleryFor(sheet, data).length) return false;', 'без изображений пикер не открывается');
  contains(client, "headerGalleryButton = el('button', 'secondary nechronica-header-gallery');", 'кнопка галереи в заголовке листа');
  contains(client, 'const host = context?.elements.sheetHeaderActions;', 'кнопка добавляется в общий слот заголовка');
  contains(client, 'headerGalleryButton.onclick = () => openGallery(sheet);', 'кнопка открывает общую галерею');
  contains(client, 'renderHeaderGallery(sheet, data);', 'кнопка перерисовывается вместе с листом');
  contains(client, 'const canManage = (sheet: CharacterSheet): boolean => {', 'единые права GM/назначенный игрок');
  contains(client, 'identity.role === \'gm\' || sheet.assignedPlayerId === identity.participantId', 'GM и назначенный игрок управляют галереей');
  // Frame wrappers contain scale() crops inside every Nechronica view.
  contains(client, 'frame.append(makeSheetPortrait(assetId, name, className, services().assetUrl, cropFor(assetId)));', 'кроп применён к миниатюрам и редактору');
  contains(client, "'nechronica-editor-thumb', 'nechronica-editor-thumb-frame'", 'рамка миниатюры редактора');
  contains(client, "'nechronica-row-thumb', 'nechronica-row-thumb-frame'", 'рамка миниатюры строки');
  contains(client, "makeSheetPortrait(memory.imageAssetId, memory.name || 'Воспоминание', 'nechronica-memory-thumb', services().assetUrl, cropFor(memory.imageAssetId))", 'кроп миниатюры воспоминания');

  contains(server, "case 'sheet:nechronica:images:set': {", 'серверная команда галереи');
  contains(server, "case 'sheet:nechronica:image:crop': {", 'серверная команда кадрирования');
  contains(server, 'effectiveNechronicaGallery(data, sheet.portraitAssetId, sheet.tokenAssetId)', 'сервер использует эффективную галерею');
  contains(server, 'if (sheet.kind === \'token\' && !selectedAssetId)', 'токен не может остаться без активного изображения');
  contains(serverIndex, "'sheet:nechronica:images:set'", 'команда участвует в инкрементальной синхронизации');
  contains(serverIndex, "'sheet:nechronica:image:crop'", 'кадрирование участвует в инкрементальной синхронизации');
});

test('shared client applies stored crops and contains scaled portraits in every presentation', () => {
  contains(app, "return sheet?.systemId === 'bleach-wtm' || sheet?.systemId === 'nechronica';", 'общий признак gallery-системы');
  contains(app, 'function sheetGalleryCropSignature(', 'подпись кропа для перерисовки');
  contains(app, 'function openSheetGallery(request: SheetGalleryRequest): void {', 'общая галерея');
  contains(app, 'if (sheetGalleryDialog.open) renderSheetGallery();', 'открытая галерея обновляется по sheet:updated');

  // Sheet catalog card.
  const catalog = app.slice(app.indexOf('function renderSheetCatalogCard('), app.indexOf('\nfunction sheetsCatalogStateSignature'));
  contains(catalog, 'const portraitCrop = gallerySheet ? sheetAssetCrop(sheet, sheet.portraitAssetId) : undefined;', 'кроп портрета в панели «Листы»');
  contains(catalog, "frame.className = 'sheet-catalog-portrait-frame'", 'обрезка кропа в панели «Листы»');

  // Token library thumbnails.
  const library = app.slice(app.indexOf('function renderTokensLibrary('), app.indexOf('\nfunction renderTokensLibrary') + 12000);
  contains(library, 'applyImageCropStyle(thumb, sheetAssetCrop(linkedSheet, token.assetId));', 'кроп в библиотеке токенов');
  contains(library, "frame.className = 'token-library-thumb-frame'", 'обрезка кропа в библиотеке токенов');

  // Floating sheet header portrait.
  contains(app, 'sheetUsesGallery(sheet) ? sheetAssetCrop(sheet, sheet.portraitAssetId) : undefined,', 'кроп портрета в заголовке листа');
  contains(app, 'applyImageCropStyle(image, gallerySheet ? sheetAssetCrop(gallerySheet, selectedTokenAssetId) : undefined);', 'кроп в предпросмотре токена');

  // Token selection and dialog route gallery systems to the shared picker.
  contains(app, "if (!systemHost.openTokenImagePicker(token.sheetId)) {", 'кнопка смены изображения токена');
  contains(app, 'if (gallerySheet && systemHost.openTokenImagePicker(gallerySheet.id, (assetId) => {', 'диалог токена открывает общую галерею');
  contains(app, 'const changes = gallerySheet ? { name } : { name, assetId: selectedTokenAssetId };', 'активное изображение галерейного токена меняется через галерею');

  // Crop editor stage and 1:1 preview are bounded and use the shared style helper.
  contains(app, "stage.className = 'sheet-gallery-crop-stage';", 'редактор кропа');
  contains(app, "previewWrap.className = 'sheet-gallery-crop-preview';", 'мини-портрет 1:1 в редакторе кропа');
  contains(app, 'applyImageCropStyle(stageImg, cropTarget.crop);', 'кроп в области перетаскивания');
  contains(app, 'applyImageCropStyle(previewImg, cropTarget.crop);', 'кроп в мини-портрете');
  contains(app, 'request.crop?.(id, saved);', 'сохранение кропа из редактора');
  contains(app, 'request.crop?.(id, null);', 'сброс кропа из редактора');
  contains(app, 'if (request.crop) {', 'кнопка кадрирования только для gallery-систем');

  contains(sheetDom, 'export function sheetAssetCrop(', 'общий расчёт кропа');
  contains(sheetDom, 'export function applyImageCropStyle(', 'общее применение кропа');
  contains(sheetDom, 'image.style.transform = zoom > 1 ? `scale(${zoom.toFixed(3)})` : \'\';', 'кроп через scale()');
});

test('Nechronica portrait CSS keeps square cover thumbnails, clipped crops and no dead crop styles', () => {
  // Sheet catalog and token library frames clip the scaled image.
  const catalogFrame = cssBlock('.sheet-catalog-portrait-frame');
  assert.match(catalogFrame, /overflow:\s*hidden/);
  const catalogImage = cssBlock('.sheet-catalog-portrait-frame .sheet-catalog-portrait');
  assert.match(catalogImage, /width:\s*100%/);
  assert.match(catalogImage, /height:\s*100%/);
  assert.match(catalogImage, /object-fit:\s*cover/);
  assert.match(css, /\.nechronica-theme \.sheet-catalog-portrait-frame,\s*\.bleach-wtm-theme \.sheet-catalog-portrait-frame\s*\{\s*width:\s*44px;\s*height:\s*44px;/);

  const tokenFrame = cssBlock('.token-library-thumb-frame');
  assert.match(tokenFrame, /overflow:\s*hidden/);
  assert.match(tokenFrame, /width:\s*40px;\s*height:\s*40px/);
  assert.match(cssBlock('.token-library-thumb'), /width:\s*40px;\s*height:\s*40px;[\s\S]*object-fit:\s*cover/);
  assert.match(cssBlock('.token-library-thumb-frame .token-library-thumb'), /width:\s*100%;\s*height:\s*100%/);
  assert.match(css, /\.bleach-wtm-theme \.token-library-thumb,\s*\.bleach-wtm-theme \.token-library-thumb-frame,/);

  // Nechronica rows, editor and memories are square with clipped frames.
  assert.match(cssBlock('.nechronica-row-thumb-frame'), /overflow:\s*hidden/);
  assert.match(cssBlock('.nechronica-row-thumb-frame'), /width:\s*30px;\s*height:\s*30px/);
  assert.match(cssBlock('.nechronica-row-thumb'), /width:\s*30px;\s*height:\s*30px;[\s\S]*object-fit:\s*cover/);
  assert.match(cssBlock('.nechronica-row-thumb-frame .nechronica-row-thumb'), /width:\s*100%;\s*height:\s*100%/);
  assert.match(css, /\.floating-sheet-panel\.is-compact-sheet \.nechronica-row-thumb-frame \{ width: 40px; height: 40px; \}/);
  assert.match(css, /\.floating-sheet-panel\.is-compact-sheet \.nechronica-row-thumb \{ width: 40px; height: 40px; \}/);

  assert.match(cssBlock('.nechronica-editor-thumb-frame'), /overflow:\s*hidden/);
  assert.match(cssBlock('.nechronica-editor-thumb-frame'), /width:\s*40px;\s*height:\s*40px/);
  assert.match(cssBlock('.nechronica-editor-thumb'), /width:\s*40px;\s*height:\s*40px;[\s\S]*object-fit:\s*cover/);
  assert.match(cssBlock('.nechronica-editor-thumb-frame .nechronica-editor-thumb'), /width:\s*100%;\s*height:\s*100%/);

  assert.match(cssBlock('.nechronica-memory-image'), /width:\s*72px;\s*height:\s*72px;[\s\S]*overflow:\s*hidden/);
  assert.match(cssBlock('.nechronica-memory-thumb'), /width:\s*72px;\s*height:\s*72px;[\s\S]*object-fit:\s*cover/);
  assert.match(css, /\.floating-sheet-panel\.is-compact-sheet \.nechronica-memory-image,\s*\.floating-sheet-panel\.is-compact-sheet \.nechronica-memory-thumb \{\s*width: 56px;\s*height: 56px;\s*\}/);

  // Older Nechronica sheet view still gets a square cover portrait.
  assert.match(cssBlock('.nechronica-portrait'), /width:\s*76px;\s*height:\s*76px;[\s\S]*object-fit:\s*cover/);
  assert.match(css, /\.floating-sheet-panel\.is-compact-sheet \.nechronica-portrait \{ width: 58px; height: 58px; \}/);

  // Main sheet header portrait for Nechronica is square and clipped.
  assert.match(cssBlock('.sheet-portrait-wrap'), /overflow:\s*hidden/);
  assert.match(css, /\.floating-sheet-panel\.nechronica-theme \.sheet-portrait-wrap,\s*\.floating-sheet-panel\.nechronica-theme \.sheet-dialog-portrait \{\s*width: 44px;\s*height: 44px;\s*flex-basis: 44px;\s*\}/);
  assert.match(css, /\.floating-sheet-panel\.nechronica-theme \.sheet-dialog-portrait \{ object-fit: cover; \}/);
  assert.match(css, /\.floating-sheet-panel\.is-compact-sheet\.nechronica-theme \.sheet-portrait-wrap,\s*\.floating-sheet-panel\.is-compact-sheet\.nechronica-theme \.sheet-dialog-portrait \{\s*width: 42px;\s*height: 42px;\s*flex-basis: 42px;\s*\}/);

  // Crop editor stage and preview clip scaled images.
  assert.match(cssBlock('.sheet-gallery-crop-stage'), /width:\s*176px;\s*height:\s*176px;[\s\S]*overflow:\s*hidden/);
  assert.match(cssBlock('.sheet-gallery-crop-stage img'), /object-fit:\s*cover/);
  assert.match(cssBlock('.sheet-gallery-crop-preview'), /width:\s*44px;\s*height:\s*44px;[\s\S]*overflow:\s*hidden/);
  assert.match(cssBlock('.sheet-gallery-crop-preview img'), /object-fit:\s*cover/);

  // Shared header gallery button style.
  assert.match(cssBlock('.nechronica-header-gallery'), /display:\s*inline-flex/);
  assert.match(cssBlock('.nechronica-header-gallery-icon'), /width:\s*15px;\s*height:\s*15px/);

  // Dead per-system crop styles must not come back.
  assert.doesNotMatch(css, /\.nechronica-crop-/);
  assert.doesNotMatch(client, /nechronica-crop-/);
});

import type { CharacterSheet } from '../../../shared/board.js';
import type {
  SheetGalleryRequest,
  SheetGalleryView,
  SystemClientContext,
  SystemClientModule,
  SystemSheetRenderOptions,
} from '../../client-contract.js';
import { makeSheetPortrait, sheetSection } from '../../../client/sheet-dom.js';
import {
  bleachWtmGallery,
  bleachWtmSelectedAssetId,
  parseBleachWtmSheetData,
  type BleachWtmImage,
  type BleachWtmSheetData,
} from './schema.js';

const IMAGES_COMMAND = 'sheet:bleach:images:set';

/**
 * Bleach-WTM client implementation.
 *
 * The sheet header shows one active image and a compact "Изображения · N"
 * button. The gallery dialog owns adding, selecting and removing variants. The
 * same active image is used for the sheet, its token card and every placement.
 */
export function createClientModule(): SystemClientModule {
  let context: SystemClientContext | undefined;
  let ownedNodes: HTMLElement[] = [];

  const removeSheetNodes = (): void => {
    for (const node of ownedNodes) node.remove();
    ownedNodes = [];
  };

  const appendSheetNode = (node: HTMLElement): void => {
    ownedNodes.push(node);
    context!.elements.sheet.append(node);
  };

  const readData = (sheet: CharacterSheet): BleachWtmSheetData | undefined => {
    try {
      return parseBleachWtmSheetData(sheet.systemData);
    } catch {
      return undefined;
    }
  };

  const imageLabel = (assetId: string): string =>
    context?.services.getState().assets?.find((entry) => entry.id === assetId)?.originalName || 'Изображение';

  const findSheet = (sheetId: string): CharacterSheet | undefined =>
    context?.services.getState().sheets?.find((entry) => entry.id === sheetId);

  /**
   * Effective gallery includes a legacy portrait or token image even for
   * sheets created before the gallery existed. The migration merges them into
   * stored data, but reads stay compatible before that runs.
   */
  const galleryFor = (sheet: CharacterSheet): BleachWtmImage[] => {
    const data = readData(sheet);
    return data ? bleachWtmGallery(data, sheet.portraitAssetId, sheet.tokenAssetId) : [];
  };

  const canManage = (sheet: CharacterSheet): boolean => {
    const identity = context?.services.getIdentity();
    if (!identity) return false;
    return identity.role === 'gm' || sheet.assignedPlayerId === identity.participantId;
  };

  const saveGallery = async (
    sheet: CharacterSheet,
    assetIds: readonly string[],
    selectedAssetId: string | null,
    successMessage: string,
  ): Promise<boolean> => {
    if (!context) return false;
    const unique = [...new Set(assetIds)];
    if (sheet.kind === 'token' && (!unique.length || !selectedAssetId)) {
      context.services.message('У токена должно оставаться активное изображение.', true);
      return false;
    }
    if (selectedAssetId && !unique.includes(selectedAssetId)) {
      context.services.message('Активное изображение должно входить в галерею листа.', true);
      return false;
    }
    const result = await context.services.commandResult(IMAGES_COMMAND, {
      sheetId: sheet.id,
      assetIds: unique,
      selectedAssetId,
    });
    if (result === undefined) return false;
    context.services.message(successMessage);
    return true;
  };

  const openGallery = (initialSheet: CharacterSheet, onSelected?: (assetId: string) => void): void => {
    if (!context) return;
    const view = (): SheetGalleryView => {
      const sheet = findSheet(initialSheet.id) ?? initialSheet;
      return {
        images: galleryFor(sheet).map((image) => ({ assetId: image.assetId, label: imageLabel(image.assetId) })),
        selectedAssetId: bleachWtmSelectedAssetId(sheet),
        canEdit: canManage(sheet),
      };
    };

    const request: SheetGalleryRequest = {
      getView: view,
      add() {
        const sheet = findSheet(initialSheet.id) ?? initialSheet;
        const currentIds = galleryFor(sheet).map((image) => image.assetId);
        context?.services.openSheetGalleryPicker({
          selectedAssetIds: currentIds,
          select(assetIds) {
            const current = findSheet(initialSheet.id) ?? initialSheet;
            const unique = [...new Set(assetIds)];
            const selected = bleachWtmSelectedAssetId(current);
            const nextSelected = selected && unique.includes(selected) ? selected : unique[0] ?? null;
            void saveGallery(current, unique, nextSelected, 'Галерея листа обновлена.');
          },
        });
      },
      select(assetId) {
        const sheet = findSheet(initialSheet.id) ?? initialSheet;
        const ids = galleryFor(sheet).map((image) => image.assetId);
        if (!ids.includes(assetId)) return;
        void (async () => {
          const ok = await saveGallery(sheet, ids, assetId, 'Активное изображение обновлено.');
          if (ok) onSelected?.(assetId);
        })();
      },
      remove(assetId) {
        const sheet = findSheet(initialSheet.id) ?? initialSheet;
        const images = galleryFor(sheet);
        if (!images.some((image) => image.assetId === assetId)) return;
        const remaining = images.filter((image) => image.assetId !== assetId).map((image) => image.assetId);
        const selected = bleachWtmSelectedAssetId(sheet);
        if (assetId === selected) {
          if (remaining.length) {
            context?.services.message('Сначала выберите другое изображение активным.', true);
            return;
          }
          if (sheet.kind === 'token') {
            context?.services.message('У токена должно оставаться активное изображение.', true);
            return;
          }
        }
        const nextSelected = assetId === selected ? null : selected;
        void saveGallery(sheet, remaining, nextSelected, 'Изображение откреплено от листа.');
      },
    };

    context.services.openSheetGallery(request);
  };

  const renderProfile = (
    sheet: CharacterSheet,
    options: SystemSheetRenderOptions,
    services: SystemClientContext['services'],
  ): HTMLElement => {
    const header = document.createElement('div');
    header.className = 'bleach-wtm-header';

    const portrait = makeSheetPortrait(
      bleachWtmSelectedAssetId(sheet),
      sheet.characterName || 'Без имени',
      'bleach-wtm-portrait',
      services.assetUrl,
    );
    header.append(portrait);

    const identity = document.createElement('div');
    identity.className = 'bleach-wtm-identity';

    if (options.editing) {
      const label = document.createElement('label');
      label.className = 'bleach-wtm-name-label';
      label.textContent = 'Имя персонажа';
      const input = document.createElement('input');
      input.className = 'bleach-wtm-name-input';
      input.maxLength = 80;
      input.value = sheet.characterName;
      input.placeholder = 'Без имени';
      input.addEventListener('change', () => {
        void services.command('sheet:update', { id: sheet.id, changes: { characterName: input.value } });
      });
      label.append(input);
      identity.append(label);
    } else {
      const name = document.createElement('h2');
      name.className = 'bleach-wtm-name';
      name.textContent = sheet.characterName || 'Без имени';
      services.applyFont(name, sheet.fontFamily);
      const caption = document.createElement('p');
      caption.className = 'bleach-wtm-caption';
      caption.textContent = 'Персонаж Bleach-WTM';
      identity.append(name, caption);
    }

    const controls = document.createElement('div');
    controls.className = 'bleach-wtm-image-controls';
    const galleryButton = document.createElement('button');
    galleryButton.type = 'button';
    galleryButton.className = 'bleach-wtm-images-button secondary';
    const count = galleryFor(sheet).length;
    galleryButton.textContent = count ? `Изображения · ${count}` : 'Изображения';
    galleryButton.title = 'Открыть галерею изображений персонажа';
    galleryButton.addEventListener('click', () => openGallery(sheet));
    controls.append(galleryButton);
    identity.append(controls);

    header.append(identity);
    return header;
  };

  const renderSheet = (sheet: CharacterSheet, options: SystemSheetRenderOptions): void => {
    if (!context) return;
    removeSheetNodes();
    const services = context.services;

    const root = sheetSection('Bleach-WTM', 'bleach-wtm-sheet');
    root.classList.add('bleach-wtm-sheet');
    root.append(renderProfile(sheet, options, services));

    const data = readData(sheet);
    if (!data) {
      const warning = document.createElement('p');
      warning.className = 'panel-note error-text';
      warning.textContent = 'Данные листа Bleach-WTM повреждены.';
      root.append(warning);
    }

    const placeholder = document.createElement('div');
    placeholder.className = 'bleach-wtm-placeholder';
    const note = document.createElement('p');
    note.textContent = 'Структура листа Bleach-WTM будет добавлена на следующем этапе';
    placeholder.append(note);
    root.append(placeholder);

    appendSheetNode(root);
  };

  return {
    ownsProfile: true,

    mount(nextContext) {
      context = nextContext;
    },

    dispose() {
      removeSheetNodes();
      context = undefined;
    },

    renderSheet,

    openTokenImagePicker(sheetId: string, onSelected?: (assetId: string) => void): boolean {
      if (!context) return false;
      const sheet = findSheet(sheetId);
      if (!sheet || sheet.systemId !== 'bleach-wtm' || !galleryFor(sheet).length || !canManage(sheet)) return false;
      openGallery(sheet, onSelected);
      return true;
    },
  };
}

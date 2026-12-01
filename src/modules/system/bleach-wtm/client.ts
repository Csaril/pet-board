import type { CharacterSheet } from '../../../shared/board.js';
import type { SystemClientContext, SystemClientModule, SystemSheetRenderOptions } from '../../client-contract.js';
import { makeSheetPortrait, sheetSection } from '../../../client/sheet-dom.js';
import { parseBleachWtmSheetData } from './schema.js';

/**
 * Bleach-WTM client implementation.
 *
 * The sheet is intentionally minimal: a neutral name/portrait header and an
 * empty area reserved for the future agreed structure. No rolls, abilities or
 * resources are declared until they are designed as separate tasks.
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

  const renderProfile = (
    sheet: CharacterSheet,
    options: SystemSheetRenderOptions,
    services: SystemClientContext['services'],
  ): HTMLElement => {
    const header = document.createElement('div');
    header.className = 'bleach-wtm-header';

    const portrait = makeSheetPortrait(
      sheet.portraitAssetId,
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

      const tools = document.createElement('div');
      tools.className = 'bleach-wtm-portrait-actions';
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'secondary';
      pick.textContent = 'Выбрать портрет';
      pick.addEventListener('click', () => {
        services.openSheetAssetPicker({
          currentAssetId: sheet.portraitAssetId,
          select(assetId) {
            void services.command('sheet:update', { id: sheet.id, changes: { portraitAssetId: assetId } });
          },
        });
      });
      tools.append(pick);
      if (sheet.portraitAssetId) {
        const clear = document.createElement('button');
        clear.type = 'button';
        clear.className = 'secondary danger-text';
        clear.textContent = 'Убрать портрет';
        clear.addEventListener('click', () => {
          void services.command('sheet:update', { id: sheet.id, changes: { portraitAssetId: null } });
        });
        tools.append(clear);
      }
      identity.append(tools);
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

    header.append(identity);
    return header;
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

    renderSheet(sheet, options) {
      if (!context) return;
      removeSheetNodes();
      const services = context.services;

      const root = sheetSection('Bleach-WTM', 'bleach-wtm-sheet');
      root.classList.add('bleach-wtm-sheet');
      root.append(renderProfile(sheet, options, services));

      try {
        parseBleachWtmSheetData(sheet.systemData);
      } catch (error) {
        const warning = document.createElement('p');
        warning.className = 'panel-note error-text';
        warning.textContent = error instanceof Error ? error.message : 'Данные листа Bleach-WTM повреждены.';
        root.append(warning);
      }

      const placeholder = document.createElement('div');
      placeholder.className = 'bleach-wtm-placeholder';
      const note = document.createElement('p');
      note.textContent = 'Структура листа Bleach-WTM будет добавлена на следующем этапе';
      placeholder.append(note);
      root.append(placeholder);

      appendSheetNode(root);
    },
  };
}

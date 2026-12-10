import type { CharacterSheet } from '../../../shared/board.js';
import type { SystemClientContext, SystemClientModule } from '../../client-contract.js';
import { sheetSection } from '../../../client/sheet-dom.js';

/**
 * CoC-7th placeholder client.
 *
 * The module owns its own lazy chunk and mounts only in CoC-7th rooms. It keeps
 * no rules, characteristics, rolls or commands yet: the shared panel shell and
 * identity fields stay in core, and the sheet body is a themed placeholder.
 */
export function createClientModule(): SystemClientModule {
  let context: SystemClientContext | undefined;
  let placeholder: HTMLElement | undefined;

  const removePlaceholder = (): void => {
    placeholder?.remove();
    placeholder = undefined;
  };

  return {
    mount(nextContext) {
      context = nextContext;
    },

    dispose() {
      removePlaceholder();
      context = undefined;
    },

    renderSheet(_sheet: CharacterSheet) {
      if (!context) return;
      removePlaceholder();
      const section = sheetSection('Лист персонажа CoC-7th', 'coc7th-sheet-section');
      const frame = document.createElement('div');
      frame.className = 'coc7th-placeholder';
      const glyph = document.createElement('span');
      glyph.className = 'coc7th-placeholder-glyph';
      glyph.setAttribute('aria-hidden', 'true');
      glyph.textContent = '✶';
      const note = document.createElement('p');
      note.className = 'panel-note coc7th-placeholder-note';
      note.textContent = 'Лист персонажа находится в разработке.';
      frame.append(glyph, note);
      section.append(frame);
      placeholder = section;
      context.elements.sheet.append(section);
    },
  };
}

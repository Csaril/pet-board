import type { SystemClientServices } from '../../client-contract.js';

export interface NechronicaApplicationEntry {
  used: boolean;
  timing: string;
  cost: string;
}

let openMenu: HTMLElement | undefined;
let closeDocumentHandler: ((event: PointerEvent) => void) | undefined;

function closeApplicationMenu(): void {
  openMenu?.remove();
  openMenu = undefined;
  if (closeDocumentHandler) {
    document.removeEventListener('pointerdown', closeDocumentHandler, true);
    closeDocumentHandler = undefined;
  }
}

export function attachNechronicaApplicationMenu(options: {
  button: HTMLButtonElement;
  entry: NechronicaApplicationEntry;
  sheetId: string;
  collection: 'abilities' | 'body';
  itemId: string;
  zone?: string;
  services: SystemClientServices;
  openRoll: () => void;
  link: () => void;
}): void {
  const { button, entry, sheetId, collection, itemId, zone, services, openRoll, link } = options;
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (entry.used) {
      link();
      return;
    }

    closeApplicationMenu();
    const menu = document.createElement('div');
    menu.className = 'nechronica-application-menu';
    menu.setAttribute('role', 'menu');

    const addAction = (label: string, action: () => void): void => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'nechronica-application-menu-item';
      item.setAttribute('role', 'menuitem');
      item.textContent = label;
      item.addEventListener('click', (actionEvent) => {
        actionEvent.preventDefault();
        actionEvent.stopPropagation();
        closeApplicationMenu();
        action();
      });
      menu.append(item);
    };

    addAction('Линк', link);
    addAction('Применить', () => {
      link();
      void services.commandResult('sheet:nechronica:apply', {
        sheetId,
        collection,
        ...(zone ? { zone } : {}),
        id: itemId,
      }).then((result) => {
        if (!result || typeof result !== 'object') return;
        const applied = (result as { applied?: unknown }).applied;
        if (applied !== true) return;
        const timing = entry.timing.trim();
        if (/^Action$/i.test(timing)) openRoll();
      }).catch((error) => {
        services.message(error instanceof Error ? error.message : 'Не удалось применить запись.', true);
      });
    });

    document.body.append(menu);
    openMenu = menu;
    const rect = button.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - menuRect.width - 8, rect.left));
    const below = rect.bottom + 4;
    const top = below + menuRect.height <= window.innerHeight - 8
      ? below
      : Math.max(8, rect.top - menuRect.height - 4);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    closeDocumentHandler = (pointerEvent) => {
      if (!menu.contains(pointerEvent.target as Node) && !button.contains(pointerEvent.target as Node)) {
        closeApplicationMenu();
      }
    };
    document.addEventListener('pointerdown', closeDocumentHandler, true);
  });
}


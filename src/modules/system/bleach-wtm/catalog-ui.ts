import type { CharacterSheet } from '../../../shared/board.js';
import type { SystemClientServices } from '../../client-contract.js';
import { makeSheetPortrait } from '../../../client/sheet-dom.js';
import {
  BLEACH_CATALOG_SCOPE_LABELS,
  BLEACH_CATALOG_TAB_LABELS,
  BLEACH_CATALOG_TIER_LABELS,
  bleachCatalogSectionsFor,
  type BleachCatalog,
  type BleachCatalogEntry,
  type BleachCatalogScope,
  type BleachCatalogSectionId,
  type BleachCatalogTab,
  type BleachCatalogTier,
} from '../../../shared/bleach-catalog.js';

type CatalogOpenKind = 'sheet' | 'list';

interface EntryForm {
  id?: string;
  section: BleachCatalogSectionId;
  tier: BleachCatalogTier | null;
  name: string;
  description: string;
  imageAssetId: string | null;
}

interface PendingDelete {
  id: string;
  name: string;
}

export interface BleachCatalogUiHost {
  services(): SystemClientServices;
  sheet(): CharacterSheet | undefined;
}

export interface BleachCatalogUi {
  /** Fresh button for the sheet editing header. */
  button(): HTMLButtonElement;
  /** Opens the catalog without a target sheet (GM sheet list). */
  openList(): void;
  /** Re-renders an open modal after a room-state update. */
  refresh(): void;
  dispose(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function actionButton(text: string, className = 'secondary'): HTMLButtonElement {
  const button = el('button', className, text);
  button.type = 'button';
  return button;
}

function field(labelText: string, control: HTMLElement): HTMLElement {
  const label = el('label', 'bleach-catalog-field');
  label.append(el('span', 'bleach-catalog-field-label', labelText), control);
  return label;
}

function textField(name: string, value: string, maxLength: number): HTMLInputElement {
  const input = el('input');
  input.type = 'text';
  input.maxLength = maxLength;
  input.value = value;
  input.dataset.catalogField = name;
  return input;
}

function areaField(name: string, value: string, maxLength: number): HTMLTextAreaElement {
  const area = el('textarea');
  area.maxLength = maxLength;
  area.rows = 4;
  area.value = value;
  area.dataset.catalogField = name;
  return area;
}

function selectField(
  name: string,
  options: readonly { value: string; label: string }[],
  selected: string,
): HTMLSelectElement {
  const select = el('select');
  for (const option of options) {
    const item = el('option', '', option.label);
    item.value = option.value;
    select.append(item);
  }
  select.value = selected;
  select.dataset.catalogField = name;
  return select;
}

function readField(root: HTMLElement, name: string): string {
  const control = root.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[data-catalog-field="${name}"]`);
  return control?.value ?? '';
}

function tabsForScope(scope: BleachCatalogScope): BleachCatalogTab[] {
  return scope === 'player' ? ['personal', 'general'] : ['races', 'npc_general'];
}

/**
 * Room catalog dialog for Bleach-WTM.
 *
 * The sheet remains the only place that stores abilities; this dialog only
 * requests server-validated copies. Catalog management is GM-only, and the
 * player snapshot never contains NPC rows in the first place.
 */
export function createBleachCatalogUi(host: BleachCatalogUiHost): BleachCatalogUi {
  let overlay: HTMLDialogElement | undefined;
  let contentHost: HTMLElement | undefined;
  let noticeHost: HTMLElement | undefined;
  let openKind: CatalogOpenKind | undefined;
  let openSheetId: string | undefined;
  let scope: BleachCatalogScope = 'player';
  let activeTab: BleachCatalogTab = 'personal';
  let form: EntryForm | undefined;
  let pendingDelete: PendingDelete | undefined;
  let notice = '';
  let busy = false;

  const services = (): SystemClientServices => host.services();
  const identity = () => services().getIdentity();
  const isGm = () => identity().role === 'gm';

  function catalog(): BleachCatalog | undefined {
    return services().getState().bleachCatalog;
  }

  function targetSheet(): CharacterSheet | undefined {
    if (!openSheetId) return undefined;
    return services().getState().sheets?.find((sheet) => sheet.id === openSheetId) ?? host.sheet();
  }

  function entries(): BleachCatalogEntry[] {
    return catalog()?.entries ?? [];
  }

  function scopeEntries(): BleachCatalogEntry[] {
    return entries().filter((entry) => entry.scope === scope);
  }

  function canAdd(entry: BleachCatalogEntry): boolean {
    if (openKind !== 'sheet') return false;
    const sheet = targetSheet();
    if (!sheet) return false;
    if (isGm()) return entry.scope === 'player' || sheet.kind === 'token';
    return entry.scope === 'player'
      && sheet.kind === 'character'
      && sheet.assignedPlayerId === identity().participantId;
  }

  async function run(type: string, data: Record<string, unknown>, success: string): Promise<void> {
    busy = true;
    notice = '';
    render();
    try {
      const result = await services().commandResult(type, data);
      if (result === undefined) {
        notice = 'Команда не подтверждена сервером.';
      } else {
        notice = success;
      }
    } catch (error) {
      notice = error instanceof Error ? error.message : 'Не удалось выполнить команду каталога.';
    } finally {
      busy = false;
      services().renderSheet();
      render();
    }
  }

  function addEntry(entry: BleachCatalogEntry): void {
    const sheet = targetSheet();
    if (!sheet) return;
    void run(
      'sheet:bleach:catalog:add',
      { sheetId: sheet.id, entries: [{ presetId: entry.id }] },
      `«${entry.name}» добавлена в лист.`,
    );
  }

  function open(nextKind: CatalogOpenKind): void {
    const sheet = host.sheet();
    openKind = nextKind;
    openSheetId = nextKind === 'sheet' ? sheet?.id : undefined;
    form = undefined;
    pendingDelete = undefined;
    notice = '';
    if (isGm() && nextKind === 'sheet' && sheet?.kind === 'token') {
      scope = 'npc';
      activeTab = 'races';
    } else {
      scope = 'player';
      activeTab = 'personal';
    }
    render();
  }

  function close(): void {
    const node = overlay;
    overlay = undefined;
    contentHost = undefined;
    noticeHost = undefined;
    openKind = undefined;
    openSheetId = undefined;
    form = undefined;
    pendingDelete = undefined;
    notice = '';
    if (node) {
      if (node.open) node.close();
      node.remove();
    }
  }

  function setScope(next: BleachCatalogScope): void {
    scope = next;
    activeTab = tabsForScope(next)[0]!;
    form = undefined;
    pendingDelete = undefined;
    notice = '';
    render();
  }

  function setTab(next: BleachCatalogTab): void {
    activeTab = next;
    form = undefined;
    pendingDelete = undefined;
    notice = '';
    render();
  }

  function renderEntry(entry: BleachCatalogEntry): HTMLElement {
    const card = el('article', 'bleach-catalog-entry');
    card.dataset.entryId = entry.id;
    if (form?.id === entry.id) card.classList.add('is-editing');
    const head = el('div', 'bleach-catalog-entry-head');
    head.append(makeSheetPortrait(entry.imageAssetId, entry.name, 'bleach-catalog-thumb', services().assetUrl));
    const titleBlock = el('div', 'bleach-catalog-entry-title');
    const titleRow = el('div', 'bleach-catalog-entry-title-row');
    titleRow.append(el('strong', 'bleach-catalog-entry-name', entry.name));
    if (entry.tier) titleRow.append(el('span', 'bleach-catalog-tier', BLEACH_CATALOG_TIER_LABELS[entry.tier]));
    if (entry.mechanicId) titleRow.append(el('span', 'bleach-catalog-mechanic-badge', 'Игромех'));
    titleBlock.append(titleRow);
    head.append(titleBlock);

    const actions = el('div', 'bleach-catalog-entry-actions');
    if (canAdd(entry)) {
      const add = actionButton('Добавить в лист', '');
      add.addEventListener('click', () => addEntry(entry));
      add.disabled = busy;
      actions.append(add);
    }
    if (isGm() && !entry.mechanicId) {
      const edit = actionButton('Изм.');
      edit.addEventListener('click', () => {
        form = {
          id: entry.id,
          section: entry.section,
          tier: entry.tier,
          name: entry.name,
          description: entry.description,
          imageAssetId: entry.imageAssetId,
        };
        pendingDelete = undefined;
        render();
      });
      const up = actionButton('↑');
      up.title = 'Выше';
      up.addEventListener('click', () => void run('catalog:entry:move', { id: entry.id, direction: 'up' }, 'Порядок обновлён.'));
      const down = actionButton('↓');
      down.title = 'Ниже';
      down.addEventListener('click', () => void run('catalog:entry:move', { id: entry.id, direction: 'down' }, 'Порядок обновлён.'));
      const del = actionButton('×', 'secondary danger-text');
      del.title = 'Удалить запись каталога';
      del.addEventListener('click', () => {
        pendingDelete = { id: entry.id, name: entry.name };
        form = undefined;
        render();
      });
      actions.append(edit, up, down, del);
      card.draggable = true;
      card.addEventListener('dragstart', (event) => {
        event.dataTransfer?.setData('text/plain', entry.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      });
      card.addEventListener('dragover', (event) => {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        card.classList.add('is-drop-target');
      });
      card.addEventListener('dragleave', () => card.classList.remove('is-drop-target'));
      card.addEventListener('drop', (event) => {
        event.preventDefault();
        card.classList.remove('is-drop-target');
        const draggedId = event.dataTransfer?.getData('text/plain');
        if (!draggedId || draggedId === entry.id) return;
        void run('catalog:entry:move', { id: draggedId, beforeId: entry.id }, 'Порядок обновлён.');
      });
    }
    head.append(actions);
    card.append(head);
    card.append(el('p', 'bleach-catalog-entry-desc', entry.description || 'Описание отсутствует.'));

    if (pendingDelete?.id === entry.id) {
      const confirm = el('div', 'bleach-catalog-confirm');
      confirm.append(el('span', '', `Удалить «${entry.name}»?`));
      const yes = actionButton('Удалить', 'danger-text');
      yes.addEventListener('click', () => {
        pendingDelete = undefined;
        void run('catalog:entry:delete', { id: entry.id }, 'Запись удалена.');
      });
      const no = actionButton('Отмена');
      no.addEventListener('click', () => {
        pendingDelete = undefined;
        render();
      });
      confirm.append(yes, no);
      card.append(confirm);
    }
    return card;
  }

  function renderForm(): HTMLElement {
    const current = form!;
    const box = el('section', 'bleach-catalog-form');
    box.append(el('h3', '', current.id ? 'Редактировать запись' : 'Новая запись каталога'));
    const sections = bleachCatalogSectionsFor(scope, activeTab);
    const sectionSelect = selectField(
      'section',
      (sections.length ? sections : bleachCatalogSectionsFor(scope, tabsForScope(scope)[0]!))
        .map((section) => ({ value: section.id, label: section.label })),
      current.section,
    );
    const tierSelect = selectField(
      'tier',
      [
        { value: '', label: 'Без Tier' },
        ...([1, 2, 3, 4, 5] as const).map((tier) => ({ value: String(tier), label: BLEACH_CATALOG_TIER_LABELS[tier] })),
      ],
      current.tier === null ? '' : String(current.tier),
    );
    const nameInput = textField('name', current.name, 120);
    const descriptionInput = areaField('description', current.description, 4000);
    const imageRow = el('div', 'bleach-catalog-image-control');
    imageRow.append(makeSheetPortrait(current.imageAssetId, current.name || 'Запись', 'bleach-catalog-form-thumb', services().assetUrl));
    const choose = actionButton(current.imageAssetId ? 'Сменить изображение' : 'Выбрать изображение');
    choose.addEventListener('click', () => {
      services().openSheetAssetPicker({
        currentAssetId: current.imageAssetId,
        select(assetId) {
          current.imageAssetId = assetId;
          render();
        },
      });
    });
    imageRow.append(choose);
    if (current.imageAssetId) {
      const clear = actionButton('Убрать', 'secondary danger-text');
      clear.addEventListener('click', () => {
        current.imageAssetId = null;
        render();
      });
      imageRow.append(clear);
    }

    const syncSection = (): void => {
      current.section = readField(box, 'section') as BleachCatalogSectionId;
      const personal = (bleachCatalogSectionsFor(scope, activeTab).find((entry) => entry.id === current.section)?.personal
        ?? (scope === 'player' && sectionSelect.value.startsWith('personal_')));
      tierSelect.disabled = !personal;
      if (!personal) tierSelect.value = '';
    };
    sectionSelect.addEventListener('change', syncSection);

    const actions = el('div', 'bleach-catalog-form-actions');
    const save = actionButton(current.id ? 'Сохранить' : 'Добавить', '');
    save.disabled = busy;
    save.addEventListener('click', () => {
      const section = readField(box, 'section') as BleachCatalogSectionId;
      const sectionDef = bleachCatalogSectionsFor(scope, activeTab).find((entry) => entry.id === section)
        ?? bleachCatalogSectionsFor(scope, tabsForScope(scope)[0]!).find((entry) => entry.id === section);
      const rawTier = readField(box, 'tier');
      const tier = sectionDef?.personal && rawTier ? Number.parseInt(rawTier, 10) as BleachCatalogTier : null;
      const item = {
        section,
        tier,
        imageAssetId: current.imageAssetId,
        name: readField(box, 'name').trim(),
        description: readField(box, 'description'),
      };
      if (!item.name) {
        notice = 'Введите название записи каталога.';
        render();
        return;
      }
      if (sectionDef?.personal && !tier) {
        notice = 'Выберите Tier личной способности.';
        render();
        return;
      }
      if (current.id) {
        void run('catalog:entry:update', { id: current.id, changes: item }, 'Запись обновлена.');
      } else {
        void run('catalog:entry:create', { section, tier, item }, 'Запись создана.');
      }
      form = undefined;
    });
    const cancel = actionButton('Отмена');
    cancel.addEventListener('click', () => {
      form = undefined;
      render();
    });
    actions.append(save, cancel);
    box.append(
      field('Раздел', sectionSelect),
      field('Tier', tierSelect),
      field('Название', nameInput),
      imageRow,
      field('Описание', descriptionInput),
      actions,
    );
    syncSection();
    return box;
  }

  function renderSection(sectionId: BleachCatalogSectionId, list: BleachCatalogEntry[]): HTMLElement {
    const sectionDef = bleachCatalogSectionsFor(scope, activeTab).find((entry) => entry.id === sectionId);
    const wrap = el('section', 'bleach-catalog-section');
    const head = el('div', 'bleach-catalog-section-head');
    head.append(el('h3', '', sectionDef?.label ?? sectionId));
    if (isGm()) {
      const add = actionButton('＋ Запись');
      add.addEventListener('click', () => {
        const personal = sectionDef?.personal === true;
        form = {
          section: sectionId,
          tier: personal ? 1 : null,
          name: '',
          description: '',
          imageAssetId: null,
        };
        pendingDelete = undefined;
        render();
      });
      head.append(add);
    }
    wrap.append(head);

    if (!list.length) {
      wrap.append(el('p', 'panel-note', 'В этом разделе пока нет записей.'));
      return wrap;
    }

    if (sectionDef?.personal) {
      const tiers: Array<BleachCatalogTier | null> = [1, 2, 3, 4, 5, null];
      for (const tier of tiers) {
        const tierEntries = list.filter((entry) => entry.tier === tier);
        if (!tierEntries.length) continue;
        const group = el('div', 'bleach-catalog-tier-group');
        group.append(el('h4', '', tier === null ? 'Без Tier' : BLEACH_CATALOG_TIER_LABELS[tier]));
        for (const entry of tierEntries) group.append(renderEntry(entry));
        wrap.append(group);
      }
    } else {
      for (const entry of list) wrap.append(renderEntry(entry));
    }
    return wrap;
  }

  function render(): void {
    if (!overlay) {
      // A native modal dialog lives in the browser top layer, so the catalog
      // always appears above the floating sheet and every other app panel.
      // Keeping the sheet untouched underneath preserves its state on close.
      const node = el('dialog', 'bleach-catalog-dialog');
      node.setAttribute('aria-modal', 'true');
      node.setAttribute('aria-label', 'Каталог Bleach-WTM');
      overlay = node;
      node.addEventListener('click', (event) => {
        if (event.target === node) close();
      });
      node.addEventListener('close', () => {
        if (overlay === node) close();
      });
      const head = el('div', 'bleach-catalog-head');
      const title = el('div', 'bleach-catalog-title');
      title.append(
        el('strong', '', 'Каталог Bleach-WTM'),
        el('span', 'bleach-catalog-subtitle', openKind === 'sheet'
          ? 'Добавление создаёт независимую копию в открытом листе.'
          : 'Управление пресетами комнаты.'),
      );
      const closeButton = el('button', 'icon-button', '×');
      closeButton.type = 'button';
      closeButton.title = 'Закрыть каталог';
      closeButton.addEventListener('click', close);
      head.append(title, closeButton);
      contentHost = el('div', 'bleach-catalog-content');
      noticeHost = el('div', 'bleach-catalog-notice');
      node.append(head, contentHost, noticeHost);
      document.body.append(node);
      node.showModal();
    }
    if (!contentHost || !noticeHost) return;
    contentHost.replaceChildren();
    noticeHost.replaceChildren();
    noticeHost.textContent = notice;
    noticeHost.classList.toggle('is-error', Boolean(notice && !notice.endsWith('.')));

    const data = catalog();
    if (!data) {
      contentHost.append(el('p', 'panel-note', 'Каталог Bleach-WTM доступен только в комнате версии 1.3.0.'));
      return;
    }

    const scopeBar = el('div', 'bleach-catalog-scope-bar');
    if (isGm()) {
      for (const option of ['player', 'npc'] as const) {
        const button = actionButton(BLEACH_CATALOG_SCOPE_LABELS[option], option === scope ? 'is-active' : 'secondary');
        button.addEventListener('click', () => setScope(option));
        scopeBar.append(button);
      }
    } else {
      scopeBar.append(el('span', 'bleach-catalog-scope-label', 'Способности игроков'));
    }
    contentHost.append(scopeBar);

    const tabBar = el('div', 'bleach-catalog-tab-bar');
    for (const tab of tabsForScope(scope)) {
      const button = actionButton(BLEACH_CATALOG_TAB_LABELS[tab], tab === activeTab ? 'is-active' : 'secondary');
      button.addEventListener('click', () => setTab(tab));
      tabBar.append(button);
    }
    contentHost.append(tabBar);

    if (form) contentHost.append(renderForm());

    const sections = bleachCatalogSectionsFor(scope, activeTab);
    const current = scopeEntries();
    let lastGroup: string | null = null;
    for (const section of sections) {
      if (section.group && section.group !== lastGroup) {
        contentHost.append(el('h3', 'bleach-catalog-group-title', 'Кидо'));
      }
      lastGroup = section.group;
      const list = current
        .filter((entry) => entry.section === section.id)
        .sort((left, right) => left.orderIndex - right.orderIndex || left.id.localeCompare(right.id));
      contentHost.append(renderSection(section.id, list));
    }
    noticeHost.classList.toggle('is-error', Boolean(notice && !notice.endsWith('.')));
  }

  return {
    button(): HTMLButtonElement {
      const button = actionButton('Каталог');
      button.addEventListener('click', () => open('sheet'));
      return button;
    },
    openList(): void {
      open('list');
    },
    refresh(): void {
      if (overlay) render();
    },
    dispose(): void {
      close();
    },
  };
}

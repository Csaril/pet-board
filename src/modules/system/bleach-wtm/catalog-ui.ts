import type { CharacterSheet } from '../../../shared/board.js';
import type { SystemClientServices } from '../../client-contract.js';
import { makeSheetPortrait } from '../../../client/sheet-dom.js';
import {
  BLEACH_ABILITY_REIATSU_NOTE_LENGTH,
  BLEACH_ABILITY_TAG_LENGTH,
  BLEACH_CATALOG_SCOPE_LABELS,
  BLEACH_CATALOG_SECTION_DEFINITIONS,
  BLEACH_CATALOG_TAB_LABELS,
  BLEACH_CATALOG_TIER_LABELS,
  bleachCatalogSectionsFor,
  bleachCatalogTierAllowed,
  type BleachCatalog,
  type BleachCatalogCategory,
  type BleachCatalogEntry,
  type BleachCatalogScope,
  type BleachCatalogSectionId,
  type BleachCatalogSettings,
  type BleachCatalogTab,
  type BleachCatalogTier,
} from '../../../shared/bleach-catalog.js';

type CatalogOpenKind = 'sheet' | 'list';
type CatalogView = 'catalog' | 'settings';

/** Purely decorative nav glyphs; labels and order stay data-driven. */
const BLEACH_CATALOG_TAB_ICONS: Record<BleachCatalogTab, string> = {
  personal: '◈',
  general: '✶',
  races: '◆',
  npc_general: '◉',
};

/** One independent room switch per restricted personal rank. */
const BLEACH_CATALOG_TIER_SWITCHES: ReadonlyArray<{
  key: keyof BleachCatalogSettings;
  label: string;
}> = [
  { key: 'allowTier2', label: 'Доступ к способностям 2-го ранга' },
  { key: 'allowTier3', label: 'Доступ к способностям 3-го ранга' },
  { key: 'allowTier4', label: 'Доступ к способностям 4-го ранга' },
  { key: 'allowTier5', label: 'Доступ к способностям 5-го ранга' },
];

interface EntryForm {
  id?: string;
  section: BleachCatalogSectionId;
  categoryId?: string;
  tier: BleachCatalogTier | null;
  name: string;
  description: string;
  imageAssetId: string | null;
  tags: string;
  reiatsuCostNote: string;
}

interface PendingDelete {
  id: string;
  name: string;
}

interface CategoryForm {
  id?: string;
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
  let headHost: HTMLElement | undefined;
  let contentHost: HTMLElement | undefined;
  let hierarchyHost: HTMLElement | undefined;
  let navHost: HTMLElement | undefined;
  let noticeHost: HTMLElement | undefined;
  let activeView: CatalogView = 'catalog';
  let openKind: CatalogOpenKind | undefined;
  let openSheetId: string | undefined;
  let scope: BleachCatalogScope = 'player';
  let activeTab: BleachCatalogTab = 'personal';
  let selectedCategoryId: string | undefined;
  let categoryForm: CategoryForm | undefined;
  let form: EntryForm | undefined;
  let pendingDelete: PendingDelete | undefined;
  let notice = '';
  let busy = false;
  let savedScroll = { content: 0, hierarchy: 0, navTop: 0, navLeft: 0 };

  function resetScroll(): void {
    savedScroll = { content: 0, hierarchy: 0, navTop: 0, navLeft: 0 };
  }

  function captureScroll(): void {
    if (!contentHost) return;
    savedScroll = {
      content: contentHost.scrollTop,
      hierarchy: hierarchyHost?.scrollTop ?? 0,
      navTop: navHost?.scrollTop ?? 0,
      navLeft: navHost?.scrollLeft ?? 0,
    };
  }

  function restoreScroll(): void {
    if (!contentHost) return;
    contentHost.scrollTop = savedScroll.content;
    if (hierarchyHost) hierarchyHost.scrollTop = savedScroll.hierarchy;
    if (navHost) {
      navHost.scrollTop = savedScroll.navTop;
      navHost.scrollLeft = savedScroll.navLeft;
    }
  }

  function syncNoticeAndBusy(): void {
    if (noticeHost) {
      noticeHost.textContent = notice;
      noticeHost.classList.toggle('is-error', Boolean(notice && !notice.endsWith('.')));
    }
    if (contentHost) {
      for (const button of contentHost.querySelectorAll<HTMLButtonElement>(
        '.bleach-catalog-entry-actions button, .bleach-catalog-form-actions button',
      )) {
        button.disabled = busy;
      }
    }
  }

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

  function inheritedSectionId(category: BleachCatalogCategory | undefined, data: BleachCatalog): BleachCatalogSectionId | undefined {
    let current = category;
    while (current) {
      if (current.sectionId) return current.sectionId;
      current = data.categories.find((candidate) => candidate.id === current?.parentId);
    }
    return undefined;
  }

  function canAdd(entry: BleachCatalogEntry): boolean {
    if (openKind !== 'sheet') return false;
    const sheet = targetSheet();
    if (!sheet) return false;
    if (isGm()) return entry.scope === 'player' || sheet.kind === 'token';
    const settings = catalog()?.settings;
    return entry.scope === 'player'
      && (!settings || bleachCatalogTierAllowed(settings, entry.tier))
      && sheet.kind === 'character'
      && sheet.assignedPlayerId === identity().participantId;
  }

  async function run(
    type: string,
    data: Record<string, unknown>,
    success: string,
    options: { preserveDom?: boolean } = {},
  ): Promise<void> {
    busy = true;
    notice = '';
    if (options.preserveDom && overlay && contentHost) {
      syncNoticeAndBusy();
    } else {
      render();
    }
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
      if (options.preserveDom && overlay && contentHost) {
        syncNoticeAndBusy();
      } else {
        render();
      }
    }
  }

  function addEntry(entry: BleachCatalogEntry): void {
    const sheet = targetSheet();
    if (!sheet) return;
    void run(
      'sheet:bleach:catalog:add',
      { sheetId: sheet.id, entries: [{ presetId: entry.id }] },
      `«${entry.name}» добавлена в лист.`,
      { preserveDom: true },
    );
  }

  function open(nextKind: CatalogOpenKind): void {
    const sheet = host.sheet();
    openKind = nextKind;
    openSheetId = nextKind === 'sheet' ? sheet?.id : undefined;
    activeView = 'catalog';
    form = undefined;
    categoryForm = undefined;
    selectedCategoryId = undefined;
    pendingDelete = undefined;
    notice = '';
    resetScroll();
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
    headHost = undefined;
    contentHost = undefined;
    hierarchyHost = undefined;
    navHost = undefined;
    noticeHost = undefined;
    openKind = undefined;
    openSheetId = undefined;
    activeView = 'catalog';
    form = undefined;
    categoryForm = undefined;
    selectedCategoryId = undefined;
    pendingDelete = undefined;
    notice = '';
    resetScroll();
    if (node) {
      if (node.open) node.close();
      node.remove();
    }
  }

  function setScope(next: BleachCatalogScope): void {
    scope = next;
    activeTab = tabsForScope(next)[0]!;
    form = undefined;
    categoryForm = undefined;
    selectedCategoryId = undefined;
    pendingDelete = undefined;
    notice = '';
    resetScroll();
    render();
  }

  function setTab(next: BleachCatalogTab): void {
    activeTab = next;
    form = undefined;
    categoryForm = undefined;
    selectedCategoryId = undefined;
    pendingDelete = undefined;
    notice = '';
    resetScroll();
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
    if (entry.tier !== null) titleRow.append(el('span', 'bleach-catalog-tier', BLEACH_CATALOG_TIER_LABELS[entry.tier]));
    if (entry.mechanicId) {
      titleRow.append(el('span', 'bleach-catalog-mechanic-badge', 'Игромех'));
    }
    if (entry.reiatsuCostNote) {
      titleRow.append(el('span', 'bleach-catalog-reiatsu-note', `Реяцу: ${entry.reiatsuCostNote}`));
    }
    for (const tag of entry.tags ?? []) {
      titleRow.append(el('span', 'bleach-catalog-tag', tag));
    }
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
          categoryId: entry.categoryId ?? undefined,
          tier: entry.tier,
          name: entry.name,
          description: entry.description,
          imageAssetId: entry.imageAssetId,
          tags: (entry.tags ?? []).join(', '),
          reiatsuCostNote: entry.reiatsuCostNote ?? '',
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
        ...([0, 1, 2, 3, 4, 5] as const).map((tier) => ({ value: String(tier), label: BLEACH_CATALOG_TIER_LABELS[tier] })),
      ],
      current.tier === null ? '' : String(current.tier),
    );
    const tagsInput = textField('tags', current.tags, (BLEACH_ABILITY_TAG_LENGTH + 2) * 12);
    const reiatsuNoteInput = textField('reiatsuCostNote', current.reiatsuCostNote, BLEACH_ABILITY_REIATSU_NOTE_LENGTH);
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
      const tags = readField(box, 'tags')
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean)
        .filter((tag) => tag.length <= BLEACH_ABILITY_TAG_LENGTH)
        .filter((tag) => tag.toLocaleLowerCase() !== 'игромехан')
        .filter((tag, index, list) => list.findIndex((entry) => entry.toLowerCase() === tag.toLowerCase()) === index)
        .slice(0, 12);
      const item = {
        section,
        categoryId: current.categoryId ?? null,
        tier,
        imageAssetId: current.imageAssetId,
        name: readField(box, 'name').trim(),
        description: readField(box, 'description'),
        tags,
        reiatsuCostNote: readField(box, 'reiatsuCostNote').trim() || null,
      };
      if (!item.name) {
        notice = 'Введите название записи каталога.';
        render();
        return;
      }
      if (sectionDef?.personal && tier === null) {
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
      field('Теги (через запятую)', tagsInput),
      field('Стоимость Реяцу', reiatsuNoteInput),
      field('Название', nameInput),
      imageRow,
      field('Описание', descriptionInput),
      actions,
    );
    syncSection();
    return box;
  }

  function renderHeader(): void {
    if (!headHost) return;
    headHost.replaceChildren();
    const title = el('div', 'bleach-catalog-title');
    title.append(
      el('strong', '', 'Каталог Bleach-WTM'),
      el('span', 'bleach-catalog-subtitle', openKind === 'sheet'
        ? 'Добавление создаёт независимую копию в открытом листе.'
        : 'Управление пресетами комнаты.'),
    );
    headHost.append(title);

    const tools = el('div', 'bleach-catalog-head-tools');
    if (isGm()) {
      const settings = actionButton('', 'secondary bleach-catalog-settings-button');
      settings.setAttribute('aria-pressed', String(activeView === 'settings'));
      settings.title = activeView === 'settings' ? 'Вернуться к каталогу' : 'Настройки доступа игроков';
      const gear = el('span', 'bleach-catalog-settings-icon', '⚙');
      gear.setAttribute('aria-hidden', 'true');
      settings.append(gear, el('span', '', 'Настройки'));
      settings.addEventListener('click', () => {
        activeView = activeView === 'settings' ? 'catalog' : 'settings';
        form = undefined;
        categoryForm = undefined;
        pendingDelete = undefined;
        notice = '';
        resetScroll();
        render();
      });
      tools.append(settings);
    }
    const closeButton = actionButton('Закрыть', 'secondary bleach-catalog-close');
    closeButton.addEventListener('click', close);
    tools.append(closeButton);
    headHost.append(tools);
  }

  function renderSettingsView(data: BleachCatalog): HTMLElement {
    const wrap = el('div', 'bleach-catalog-settings-view');
    const head = el('div', 'bleach-catalog-settings-head');
    const copy = el('div');
    copy.append(
      el('h3', '', 'Настройки доступа игроков'),
      el('p', 'panel-note', 'Изменения сразу применяются к каталогу игроков. Ведущий всегда видит и может добавлять все способности.'),
    );
    head.append(copy);
    const back = actionButton('← К каталогу');
    back.addEventListener('click', () => {
      activeView = 'catalog';
      notice = '';
      resetScroll();
      render();
    });
    head.append(back);
    wrap.append(head);

    const section = el('section', 'bleach-catalog-settings-group');
    section.append(el('h3', '', 'Ранги способностей'));
    section.append(el(
      'p',
      'panel-note',
      'Способности 1-го ранга доступны игрокам всегда. Каждый ранг с 2-го по 5-й настраивается отдельно. Закрытие доступа не удаляет и не меняет способности, уже добавленные на листы персонажей.',
    ));
    const switches = el('div', 'bleach-catalog-switch-list');
    for (const field of BLEACH_CATALOG_TIER_SWITCHES) {
      switches.append(renderTierAccessSwitch(field.key, field.label, data.settings[field.key]));
    }
    section.append(switches);
    wrap.append(section);
    wrap.append(el(
      'p',
      'bleach-catalog-settings-note',
      'Настройки хранятся в комнате и синхронизируются со всеми участниками. NPC-каталог остаётся доступен только ведущему.',
    ));
    return wrap;
  }

  function renderTierAccessSwitch(
    field: keyof BleachCatalogSettings,
    labelText: string,
    checked: boolean,
  ): HTMLElement {
    const label = el('label', 'bleach-catalog-switch');
    const input = el('input');
    input.type = 'checkbox';
    input.role = 'switch';
    input.checked = checked;
    input.setAttribute('aria-label', labelText);
    input.addEventListener('change', () => {
      const next = input.checked;
      input.disabled = true;
      notice = '';
      const changes: Partial<BleachCatalogSettings> = {};
      changes[field] = next;
      void services().commandResult('catalog:settings:update', { changes }).then((result) => {
        input.disabled = false;
        // A rejected update returns undefined; a successful one is followed by
        // a fresh room broadcast that refresh() renders from.
        if (result === undefined) {
          input.checked = !next;
          notice = 'Не удалось изменить настройку каталога.';
          render();
        }
      });
    });
    label.append(
      el('span', 'bleach-catalog-switch-label', labelText),
      input,
    );
    return label;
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
      headHost = el('header', 'bleach-catalog-head');
      renderHeader();
      contentHost = el('div', 'bleach-catalog-content');
      noticeHost = el('div', 'bleach-catalog-notice');
      node.append(headHost, contentHost, noticeHost);
      document.body.append(node);
      node.showModal();
    }
    if (!contentHost || !noticeHost) return;
    renderHeader();
    captureScroll();
    contentHost.replaceChildren();
    noticeHost.replaceChildren();
    noticeHost.textContent = notice;
    noticeHost.classList.toggle('is-error', Boolean(notice && !notice.endsWith('.')));

    const data = catalog();
    if (!data) {
      hierarchyHost = undefined;
      navHost = undefined;
      contentHost.append(el('p', 'panel-note', 'Каталог Bleach-WTM доступен только в комнате версии 1.3.0.'));
      return;
    }

    if (activeView === 'settings') {
      hierarchyHost = undefined;
      navHost = undefined;
      contentHost.classList.add('is-settings');
      contentHost.append(renderSettingsView(data));
      return;
    }
    contentHost.classList.remove('is-settings');

    const layout = el('div', 'bleach-catalog-layout');
    const nav = el('nav', 'bleach-catalog-nav');
    navHost = nav;
    nav.setAttribute('aria-label', 'Разделы каталога Bleach-WTM');

    if (isGm()) {
      const switcher = el('div', 'bleach-catalog-scope-switch');
      switcher.setAttribute('role', 'group');
      switcher.setAttribute('aria-label', 'Раздел каталога');
      for (const option of ['player', 'npc'] as const) {
        const button = el('button', 'bleach-catalog-scope-option');
        button.type = 'button';
        button.textContent = BLEACH_CATALOG_SCOPE_LABELS[option];
        button.setAttribute('aria-pressed', String(option === scope));
        if (option === scope) button.classList.add('is-active');
        button.addEventListener('click', () => setScope(option));
        switcher.append(button);
      }
      nav.append(switcher);
    } else {
      nav.append(el('span', 'bleach-catalog-scope-label', 'Способности игроков'));
    }

    nav.append(el('span', 'bleach-catalog-nav-divider'));

    for (const tab of tabsForScope(scope)) {
      const button = el('button', 'bleach-catalog-nav-item');
      button.type = 'button';
      const active = tab === activeTab;
      if (active) button.classList.add('active');
      button.setAttribute('aria-pressed', String(active));
      const icon = el('span', 'bleach-catalog-nav-icon', BLEACH_CATALOG_TAB_ICONS[tab]);
      icon.setAttribute('aria-hidden', 'true');
      button.append(icon, el('span', 'bleach-catalog-nav-label', BLEACH_CATALOG_TAB_LABELS[tab]));
      button.addEventListener('click', () => setTab(tab));
      nav.append(button);
    }
    layout.append(nav);

    const view = el('div', 'bleach-catalog-hierarchy');
    hierarchyHost = view;
    if (!isGm()) {
      const closedTiers = ([2, 3, 4, 5] as const)
        .filter((tier) => !bleachCatalogTierAllowed(data.settings, tier));
      if (closedTiers.length > 0) {
        view.append(el(
          'p',
          'bleach-catalog-lock-hint',
          `Ведущий закрыл доступ к способностям рангов: ${closedTiers.join(', ')}. Способности 1-го ранга доступны как обычно.`,
        ));
      }
    }
    const branchId: Record<BleachCatalogTab, string> = {
      personal: 'bleach-cat-personal',
      general: 'bleach-cat-general',
      races: 'bleach-cat-races',
      npc_general: 'bleach-cat-npc-general',
    };
    if (!selectedCategoryId) selectedCategoryId = branchId[activeTab];

    let selected = data.categories.find((category) => category.id === selectedCategoryId);
    if (!selected) {
      selectedCategoryId = branchId[activeTab];
      selected = data.categories.find((category) => category.id === selectedCategoryId);
    }

    if (categoryForm) {
      const box = el('section', 'bleach-catalog-form');
      box.append(el('h3', '', categoryForm.id ? 'Переименовать категорию' : 'Новая подкатегория'));
      const nameInput = textField('categoryName', categoryForm.name, 120);
      const actions = el('div', 'bleach-catalog-form-actions');
      const save = actionButton(categoryForm.id ? 'Сохранить' : 'Создать');
      save.addEventListener('click', () => {
        const name = readField(box, 'categoryName').trim();
        if (!name) {
          notice = 'Введите название категории.';
          render();
          return;
        }
        const type = categoryForm?.id ? 'catalog:category:rename' : 'catalog:category:create';
        const payload = categoryForm?.id
          ? { id: categoryForm.id, name }
          : { scope, parentId: selectedCategoryId, name };
        categoryForm = undefined;
        void run(type, payload, 'Категория сохранена.');
      });
      const cancel = actionButton('Отмена', 'secondary');
      cancel.addEventListener('click', () => {
        categoryForm = undefined;
        render();
      });
      actions.append(save, cancel);
      box.append(field('Название', nameInput), actions);
      view.append(box);
    }

    if (form) view.append(renderForm());

    if (selected) {
      const toolbar = el('div', 'bleach-catalog-section-head');
      const parent = data.categories.find((category) => category.id === selected?.parentId);
      if (parent) {
        const back = actionButton('← Назад');
        back.addEventListener('click', () => {
          selectedCategoryId = parent.id;
          form = undefined;
          categoryForm = undefined;
          resetScroll();
          render();
        });
        toolbar.append(back);
      }
      toolbar.append(el('h3', '', selected.name));
      if (isGm()) {
        const createCategory = actionButton('＋ Подкатегория');
        createCategory.addEventListener('click', () => {
          categoryForm = { name: '' };
          form = undefined;
          render();
        });
        toolbar.append(createCategory);
        if (parent) {
          const renameCategory = actionButton('Переименовать', 'secondary');
          renameCategory.addEventListener('click', () => {
            categoryForm = { id: selected?.id, name: selected?.name ?? '' };
            form = undefined;
            render();
          });
          toolbar.append(renameCategory);
          if (!selected?.sectionId) {
            const deleteCategory = actionButton('Удалить', 'secondary danger-text');
            deleteCategory.addEventListener('click', () => {
              void run('catalog:category:delete', { id: selected?.id }, 'Категория удалена.');
              if (parent) selectedCategoryId = parent.id;
            });
            toolbar.append(deleteCategory);
          }
        }
      }
      view.append(toolbar);

      const children = data.categories
        .filter((category) => category.parentId === selected?.id)
        .sort((left, right) => left.orderIndex - right.orderIndex || left.name.localeCompare(right.name));

      if (children.length) {
        const list = el('div', 'bleach-catalog-group-list');
        for (const child of children) {
          const card = el('div', 'bleach-catalog-group-card');
          const open = actionButton(child.name, 'bleach-catalog-group-open');
          open.addEventListener('click', () => {
            selectedCategoryId = child.id;
            form = undefined;
            categoryForm = undefined;
            resetScroll();
            render();
          });
          const count = entries().filter((entry) =>
            entry.categoryId === child.id ||
            (!entry.categoryId && entry.section === child.sectionId),
          ).length;
          card.append(open, el('span', 'bleach-catalog-group-meta', `${count} записей`));
          list.append(card);
        }
        view.append(list);
      }

      const isLeaf = children.length === 0;
      if (isLeaf) {
        if (isGm()) {
          const add = actionButton('＋ Запись');
          add.addEventListener('click', () => {
            const section = inheritedSectionId(selected, data);
            if (!section) {
              notice = 'Выберите встроенный раздел каталога для записи.';
              render();
              return;
            }
            const personal = BLEACH_CATALOG_SECTION_DEFINITIONS.find((definition) => definition.id === section)?.personal === true;
            form = {
              section,
              categoryId: selected?.id,
              tier: personal ? 1 : null,
              name: '',
              description: '',
              imageAssetId: null,
              tags: '',
              reiatsuCostNote: '',
            };
            render();
          });
          view.append(add);
        }

        const list = entries()
          .filter((entry) => entry.categoryId === selected?.id ||
            (!entry.categoryId && entry.section === selected?.sectionId))
          .sort((left, right) => left.orderIndex - right.orderIndex || left.id.localeCompare(right.id));
        if (selected?.sectionId && selected.sectionId === 'personal_ichigo') {
          // Personal entries keep tier grouping inside the selected character.
        }
        if (!list.length) {
          view.append(el('p', 'panel-note', 'В этом разделе пока нет записей.'));
        } else if (selected?.sectionId && bleachCatalogSectionsFor(scope, activeTab).find((section) => section.id === selected.sectionId)?.personal) {
          for (const tier of [0, 1, 2, 3, 4, 5, null] as const) {
            const tierEntries = list.filter((entry) => entry.tier === tier);
            if (!tierEntries.length) continue;
            const group = el('div', 'bleach-catalog-tier-group');
            group.append(el('h4', '', tier === null ? 'Без Tier' : BLEACH_CATALOG_TIER_LABELS[tier]));
            for (const entry of tierEntries) group.append(renderEntry(entry));
            view.append(group);
          }
        } else {
          for (const entry of list) view.append(renderEntry(entry));
        }
      }
    }

    layout.append(view);
    contentHost.append(layout);
    noticeHost.classList.toggle('is-error', Boolean(notice && !notice.endsWith('.')));
    restoreScroll();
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

import type { CharacterSheet } from '../../../shared/board.js';
import type { SystemClientServices } from '../../client-contract.js';
import { makeSheetPortrait } from '../../../client/sheet-dom.js';
import {
  NECHRONICA_CATALOG_ABILITY_TYPE_LABELS,
  NECHRONICA_CATALOG_BODY_CATEGORY_LABELS,
  NECHRONICA_CATALOG_BODY_TYPE_LABELS,
  NECHRONICA_CATALOG_GROUP_KIND_LABELS,
  NECHRONICA_CATALOG_PLACEMENT_LABELS,
  NECHRONICA_CATALOG_SCOPE_LABELS,
  NECHRONICA_CATALOG_TIER_LABELS,
  NECHRONICA_CATALOG_ZONE_LABELS,
  isNechronicaCatalogZone,
  type NechronicaCatalog,
  type NechronicaCatalogAbilityPreset,
  type NechronicaCatalogAbilityType,
  type NechronicaCatalogAddEntry,
  type NechronicaCatalogAddResult,
  type NechronicaCatalogBodyCategory,
  type NechronicaCatalogBodyPreset,
  type NechronicaCatalogBodyType,
  type NechronicaCatalogGroupKind,
  type NechronicaCatalogPlacement,
  type NechronicaCatalogScope,
  type NechronicaCatalogSettings,
  type NechronicaCatalogTier,
  type NechronicaCatalogZone,
} from '../../../shared/nechronica-catalog.js';

const ZONES: readonly NechronicaCatalogZone[] = ['head', 'arms', 'torso', 'legs'];
const TIERS: readonly NechronicaCatalogTier[] = [1, 2, 3];

function abilityCountLabel(count: number): string {
  const category = new Intl.PluralRules('ru').select(count);
  const noun = category === 'one' ? 'способность' : category === 'few' ? 'способности' : 'способностей';
  return `${count} ${noun}`;
}

type CatalogTab = 'position' | 'class' | 'armaments' | 'mutations' | 'enhancements' | 'basic';
type AbilityTab = 'position' | 'class';

const TAB_ORDER: readonly { id: CatalogTab; label: string; icon: string }[] = [
  { id: 'position', label: NECHRONICA_CATALOG_GROUP_KIND_LABELS.position, icon: '◈' },
  { id: 'class', label: NECHRONICA_CATALOG_GROUP_KIND_LABELS.class, icon: '◆' },
  { id: 'armaments', label: NECHRONICA_CATALOG_BODY_CATEGORY_LABELS.armaments, icon: '⚔' },
  { id: 'mutations', label: NECHRONICA_CATALOG_BODY_CATEGORY_LABELS.mutations, icon: '✶' },
  { id: 'enhancements', label: NECHRONICA_CATALOG_BODY_CATEGORY_LABELS.enhancements, icon: '✚' },
  { id: 'basic', label: NECHRONICA_CATALOG_BODY_CATEGORY_LABELS.basic, icon: '◉' },
];

const ABILITY_TYPES: readonly NechronicaCatalogAbilityType[] = ['ordinary', 'special', 'dod', 'hidden'];
const BODY_TYPES: readonly NechronicaCatalogBodyType[] = ['ordinary', 'dod', 'hidden'];
const BODY_PLACEMENTS: readonly NechronicaCatalogPlacement[] = ['head', 'arms', 'torso', 'legs', 'any'];

const SETTINGS_LABELS: Record<keyof NechronicaCatalogSettings, string> = {
  allowSpecialAbilities: 'Разрешить игрокам особые способности',
  allowDodAbilities: 'Разрешить игрокам способности DoD',
  allowDodArmaments: 'Разрешить игрокам DoD Armaments',
  allowDodMutations: 'Разрешить игрокам DoD Mutations',
  allowDodEnhancements: 'Разрешить игрокам DoD Enhancements',
};

const SETTINGS_GROUPS: readonly {
  title: string;
  hint: string;
  keys: readonly (keyof NechronicaCatalogSettings)[];
}[] = [
  {
    title: 'Способности',
    hint: 'Разрешения действуют на пресеты способностей игроков. Обычные способности доступны всегда.',
    keys: ['allowSpecialAbilities', 'allowDodAbilities'],
  },
  {
    title: 'Части тела',
    hint: 'Разрешения действуют отдельно на Armaments, Mutations и Enhancements игроков. Обычные части доступны всегда.',
    keys: ['allowDodArmaments', 'allowDodMutations', 'allowDodEnhancements'],
  },
];

const LIST_ADD_HINT = 'Чтобы добавить способности или части тела в персонажа, откройте его лист и перейдите в каталог из режима редактирования.';

type CatalogOpenKind = 'sheet' | 'list';
type CatalogView = 'catalog' | 'settings';

interface AbilityInitial {
  catalogType: NechronicaCatalogAbilityType;
  name: string;
  source: string;
  abilityType: string;
  timing: string;
  cost: string;
  range: string;
  effect: string;
}

interface BodyInitial {
  bodyType: NechronicaCatalogBodyType;
  tier: NechronicaCatalogTier | null;
  placement: NechronicaCatalogPlacement;
  name: string;
  timing: string;
  cost: string;
  range: string;
  effect: string;
}

type CatalogForm =
  | { kind: 'group'; mode: 'create' | 'rename'; groupId?: string; initialName: string }
  | {
      kind: 'ability';
      mode: 'create' | 'edit';
      presetId?: string;
      groupId: string;
      groupKind: NechronicaCatalogGroupKind;
      imageAssetId: string | null;
      initial: AbilityInitial;
    }
  | {
      kind: 'body';
      mode: 'create' | 'edit';
      presetId?: string;
      category: NechronicaCatalogBodyCategory;
      imageAssetId: string | null;
      initial: BodyInitial;
    };

type PendingDelete = { kind: 'group' | 'ability' | 'body'; id: string; name: string };

export interface NechronicaCatalogUiHost {
  services(): SystemClientServices;
  sheet(): CharacterSheet | undefined;
}

export interface NechronicaCatalogUi {
  /** Fresh button for the editing header. */
  button(): HTMLButtonElement;
  /** Opens the same catalog without a target sheet (GM sheet list). */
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
  const label = el('label', 'nechronica-catalog-field');
  label.append(el('span', 'nechronica-catalog-field-label', labelText), control);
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

function isAbilityTab(tab: CatalogTab): tab is AbilityTab {
  return tab === 'position' || tab === 'class';
}

function initialAbility(preset?: NechronicaCatalogAbilityPreset): AbilityInitial {
  return {
    catalogType: preset?.type ?? 'ordinary',
    name: preset?.name ?? '',
    source: preset?.source ?? '',
    abilityType: preset?.abilityType ?? '',
    timing: preset?.timing ?? '',
    cost: preset?.cost ?? '',
    range: preset?.range ?? '',
    effect: preset?.effect ?? '',
  };
}

function initialBody(preset?: NechronicaCatalogBodyPreset, category?: NechronicaCatalogBodyCategory): BodyInitial {
  return {
    bodyType: preset?.type ?? 'ordinary',
    tier: preset?.tier ?? (category && category !== 'basic' ? 1 : null),
    placement: preset?.placement ?? (category === 'basic' ? 'head' : 'any'),
    name: preset?.name ?? '',
    timing: preset?.timing ?? '',
    cost: preset?.cost ?? '',
    range: preset?.range ?? '',
    effect: preset?.effect ?? '',
  };
}

/**
 * Shared catalog dialog used by every Nechronica client version.
 *
 * The modal lives outside the sheet DOM, so adding a preset never closes it or
 * forces the sheet to re-open. All writes go through the server, and the server
 * remains responsible for scope, hidden-type and permission checks.
 */
export function createNechronicaCatalogUi(host: NechronicaCatalogUiHost): NechronicaCatalogUi {
  let overlay: HTMLElement | undefined;
  let dialog: HTMLElement | undefined;
  let contentHost: HTMLElement | undefined;
  let noticeHost: HTMLElement | undefined;
  let openKind: CatalogOpenKind | undefined;
  let openSheetId: string | undefined;
  let view: CatalogView = 'catalog';
  let scope: NechronicaCatalogScope = 'player';
  let scopeContextKey: string | undefined;
  let activeTab: CatalogTab = 'position';
  let selectedGroupId: string | undefined;
  let form: CatalogForm | undefined;
  let pendingDelete: PendingDelete | undefined;
  let anyPickerPresetId: string | undefined;
  let anyPickerZone: NechronicaCatalogZone = 'head';
  let notice = '';
  let busy = false;

  const services = (): SystemClientServices => host.services();

  function currentSheet(): CharacterSheet | undefined {
    return host.sheet();
  }

  function catalog(): NechronicaCatalog | undefined {
    return services().getState().catalog;
  }

  function isListMode(): boolean {
    return openKind === 'list';
  }

  function canAddToSheet(): boolean {
    return openKind === 'sheet' && Boolean(currentSheet());
  }

  function canSwitchScope(): boolean {
    if (services().getIdentity().role !== 'gm') return false;
    if (isListMode()) return true;
    return currentSheet()?.kind === 'token';
  }

  /**
   * Scope is remembered per open context. A sheet-bound catalog only offers
   * Player/NPC on token sheets; the GM sheet-list catalog always offers both.
   */
  function syncScopeContext(): void {
    const key = isListMode() ? 'list' : currentSheet()?.id ?? '';
    if (scopeContextKey === key) return;
    scopeContextKey = key;
    scope = isListMode() ? 'player' : (currentSheet()?.kind === 'token' ? 'npc' : 'player');
  }

  function close(): void {
    document.removeEventListener('keydown', onKeyDown);
    overlay?.remove();
    overlay = undefined;
    dialog = undefined;
    contentHost = undefined;
    noticeHost = undefined;
    openKind = undefined;
    openSheetId = undefined;
    view = 'catalog';
    form = undefined;
    pendingDelete = undefined;
    anyPickerPresetId = undefined;
    notice = '';
    anyPickerZone = 'head';
  }

 function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    if (anyPickerPresetId) {
      anyPickerPresetId = undefined;
      render();
      return;
    }
    close();
  }

  function renderMetaLine(timing: string, cost: string, range: string): HTMLElement | undefined {
    const items: Array<[string, string]> = [];
    if (timing) items.push(['Тайминг', timing]);
    if (cost) items.push(['Цена', cost]);
    if (range) items.push(['Дистанция', range]);
    if (!items.length) return undefined;

    const row = el('div', 'nechronica-catalog-card-meta');
    for (const [label, value] of items) {
      const chip = el('span', 'nechronica-catalog-meta-item');
      chip.append(
        el('span', 'nechronica-catalog-meta-label', label),
        el('strong', 'nechronica-catalog-meta-value', value),
      );
      row.append(chip);
    }
    return row;
  }

  function mountOverlay(): void {
    overlay = el('div', 'nechronica-catalog-overlay');
    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) close();
    });
    dialog = el('section', 'nechronica-catalog-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', 'Каталог Nechronica');
    overlay.append(dialog);
    document.body.append(overlay);
    document.addEventListener('keydown', onKeyDown);
    render();
  }

  function openFromSheet(): void {
    const sheet = currentSheet();
    if (!sheet || !catalog()) {
      services().message('Каталог Nechronica недоступен.', true);
      return;
    }
    if (overlay && openKind === 'sheet' && openSheetId === sheet.id) {
      render();
      return;
    }
    if (overlay) close();
    openKind = 'sheet';
    openSheetId = sheet.id;
    view = 'catalog';
    syncScopeContext();
    mountOverlay();
  }

  function openList(): void {
    if (!catalog()) {
      services().message('Каталог Nechronica недоступен.', true);
      return;
    }
    if (overlay && openKind === 'list') {
      render();
      return;
    }
    if (overlay) close();
    openKind = 'list';
    openSheetId = undefined;
    view = 'catalog';
    syncScopeContext();
    mountOverlay();
  }

  function render(): void {
    if (!dialog || !openKind) return;
    if (openKind === 'sheet') {
      const sheet = currentSheet();
      if (!sheet || sheet.id !== openSheetId) {
        close();
        return;
      }
    }
    syncScopeContext();
    const data = catalog();
    dialog.replaceChildren();
    dialog.append(renderHeader(data));
    if (!data) {
      const empty = el('p', 'panel-note', 'Каталог Nechronica недоступен.');
      dialog.append(empty);
      return;
    }
    if (view === 'settings') {
      dialog.append(renderSettingsView(data.settings));
      return;
    }
    const layout = el('div', 'nechronica-catalog-layout');
    layout.append(renderNav());
    contentHost = el('div', 'nechronica-catalog-content');
    layout.append(contentHost);
    dialog.append(layout);
    noticeHost = el('p', 'nechronica-catalog-notice');
    noticeHost.textContent = notice;
    dialog.append(noticeHost);
    renderContent(data);
    const zoneModal = renderZonePickerModal(data);
    if (zoneModal && overlay) {
      // Убираем предыдущий оверлей, если был, и монтируем актуальный поверх каталога
      overlay.querySelector('.nechronica-catalog-zone-overlay')?.remove();
      overlay.append(zoneModal);
    } else {
      overlay?.querySelector('.nechronica-catalog-zone-overlay')?.remove();
    }
  }

  function renderHeader(data: NechronicaCatalog | undefined): HTMLElement {
    const header = el('header', 'nechronica-catalog-header');
    const title = el('div', 'nechronica-catalog-title');
    title.append(el('h2', '', 'Каталог Nechronica'));
    title.append(el('p', 'panel-note', isListMode()
      ? 'Управление каталогом. Добавление записей доступно из листа персонажа.'
      : 'Добавленные записи становятся независимыми копиями листа.'));
    header.append(title);

    const tools = el('div', 'nechronica-catalog-header-tools');
    if (data && canSwitchScope()) {
      const switcher = el('div', 'nechronica-catalog-scope-switch');
      switcher.setAttribute('role', 'group');
      switcher.setAttribute('aria-label', 'Раздел каталога');
      for (const value of ['player', 'npc'] as const) {
        const button = actionButton(NECHRONICA_CATALOG_SCOPE_LABELS[value], scope === value ? '' : 'secondary');
        button.setAttribute('aria-pressed', String(scope === value));
        button.addEventListener('click', () => {
          if (scope === value) return;
          scope = value;
          selectedGroupId = undefined;
          form = undefined;
          pendingDelete = undefined;
          anyPickerPresetId = undefined;
          notice = '';
          render();
        });
        switcher.append(button);
      }
      tools.append(switcher);
    }
    if (services().getIdentity().role === 'gm') {
      const settingsButton = actionButton('', 'secondary nechronica-catalog-settings-button');
      settingsButton.setAttribute('aria-pressed', String(view === 'settings'));
      settingsButton.title = view === 'settings' ? 'Вернуться к каталогу' : 'Настройки доступа игроков';
      const gear = el('span', 'nechronica-catalog-settings-icon', '⚙');
      gear.setAttribute('aria-hidden', 'true');
      settingsButton.append(gear, el('span', '', 'Настройки'));
      settingsButton.addEventListener('click', () => {
        view = view === 'settings' ? 'catalog' : 'settings';
        form = undefined;
        pendingDelete = undefined;
        anyPickerPresetId = undefined;
        render();
      });
      tools.append(settingsButton);
    }
    const closeButton = actionButton('Закрыть', 'secondary');
    closeButton.addEventListener('click', close);
    tools.append(closeButton);
    header.append(tools);
    return header;
  }

  function renderNav(): HTMLElement {
    const nav = el('nav', 'nechronica-catalog-nav');
    nav.setAttribute('aria-label', 'Разделы каталога Nechronica');
    for (const tab of TAB_ORDER) {
      const button = el('button', 'nechronica-catalog-nav-item');
      button.type = 'button';
      const active = tab.id === activeTab;
      if (active) button.classList.add('active');
      button.setAttribute('aria-pressed', String(active));
      const icon = el('span', 'nechronica-catalog-nav-icon', tab.icon);
      icon.setAttribute('aria-hidden', 'true');
      button.append(icon, el('span', 'nechronica-catalog-nav-label', tab.label));
      button.addEventListener('click', () => {
        activeTab = tab.id;
        selectedGroupId = undefined;
        form = undefined;
        pendingDelete = undefined;
        anyPickerPresetId = undefined;
        notice = '';
        render();
      });
      nav.append(button);
    }
    return nav;
  }

  function renderSettingsView(settings: NechronicaCatalogSettings | undefined): HTMLElement {
    const wrap = el('div', 'nechronica-catalog-settings-view');
    const head = el('div', 'nechronica-catalog-settings-head');
    const copy = el('div');
    copy.append(el('h3', '', 'Настройки доступа игроков'));
    copy.append(el('p', 'panel-note', 'Все разрешения собраны здесь. Изменения сразу применяются к каталогу игроков.'));
    head.append(copy);
    const back = actionButton('← К каталогу', 'secondary');
    back.addEventListener('click', () => {
      view = 'catalog';
      render();
    });
    head.append(back);
    wrap.append(head);

    if (!settings) {
      wrap.append(el('p', 'panel-note', 'Настройки недоступны.'));
      return wrap;
    }

    for (const group of SETTINGS_GROUPS) {
      const section = el('section', 'nechronica-catalog-settings-group');
      section.append(el('h3', '', group.title));
      section.append(el('p', 'panel-note', group.hint));
      for (const key of group.keys) section.append(renderSettingSwitch(key, settings[key]));
      wrap.append(section);
    }

    wrap.append(el('p', 'nechronica-catalog-settings-note',
      'Обычные элементы всегда доступны игрокам. Скрытые элементы и весь NPC-каталог остаются доступны только ведущему.'));
    return wrap;
  }

  function renderSettingSwitch(key: keyof NechronicaCatalogSettings, checked: boolean): HTMLElement {
    const label = el('label', 'nechronica-catalog-switch');
    const input = el('input');
    input.type = 'checkbox';
    input.role = 'switch';
    input.checked = checked;
    input.setAttribute('aria-label', SETTINGS_LABELS[key]);
    input.addEventListener('change', () => {
      const next = input.checked;
      void (async () => {
        const result = await sendCatalog('catalog:settings:update', { changes: { [key]: next } });
        // A rejected update must not leave the switch out of sync with the server.
        if (!result) render();
      })();
    });
    label.append(el('span', 'nechronica-catalog-switch-label', SETTINGS_LABELS[key]), input);
    return label;
  }

  function renderContent(data: NechronicaCatalog): void {
    if (!contentHost) return;
    contentHost.replaceChildren();
    if (form) {
      contentHost.append(renderForm(data));
      return;
    }
    if (isListMode()) contentHost.append(el('p', 'nechronica-catalog-add-hint', LIST_ADD_HINT));
    if (isAbilityTab(activeTab)) renderGroupTab(data);
    else renderBodyTab(data);
  }

  function renderForm(data: NechronicaCatalog): HTMLElement {
    const current = form;
    if (!current) return el('div');
    const formNode = el('form', 'nechronica-catalog-form');
    formNode.addEventListener('submit', (event) => {
      event.preventDefault();
      void submitForm(formNode);
    });
    const heading = el('div', 'nechronica-catalog-form-heading');
    const titles: Record<CatalogForm['kind'], string> = {
      group: current.kind === 'group' && current.mode === 'rename' ? 'Переименовать группу' : 'Новая группа',
      ability: current.kind === 'ability' && current.mode === 'edit' ? 'Изменить способность' : 'Новая способность',
      body: current.kind === 'body' && current.mode === 'edit' ? 'Изменить запись' : 'Новая запись',
    };
    heading.append(el('h3', '', titles[current.kind]));
    formNode.append(heading);

    if (current.kind === 'group') {
      formNode.append(field('Название группы', textField('name', current.initialName, 120)));
    } else if (current.kind === 'ability') {
      const groups = data.groups.filter((group) => group.scope === scope && group.kind === current.groupKind);
      formNode.append(field('Группа', selectField(
        'groupId',
        groups.map((group) => ({ value: group.id, label: group.name })),
        current.groupId,
      )));
      formNode.append(field('Тип каталога', selectField(
        'catalogType',
        ABILITY_TYPES.map((type) => ({ value: type, label: NECHRONICA_CATALOG_ABILITY_TYPE_LABELS[type] })),
        current.initial.catalogType,
      )));
      formNode.append(field('Название', textField('name', current.initial.name, 120)));
      formNode.append(field('Источник', textField('source', current.initial.source, 120)));
      formNode.append(field('Тип способности', textField('abilityType', current.initial.abilityType, 80)));
      formNode.append(field('Тайминг', textField('timing', current.initial.timing, 80)));
      formNode.append(field('Цена', textField('cost', current.initial.cost, 80)));
      formNode.append(field('Дистанция', textField('range', current.initial.range, 80)));
      formNode.append(field('Эффект', areaField('effect', current.initial.effect, 4000)));
      formNode.append(renderImageControl(current.imageAssetId));
    } else {
      const basic = current.category === 'basic';
      if (!basic) {
        formNode.append(field('Tier', selectField(
          'tier',
          TIERS.map((tier) => ({ value: String(tier), label: NECHRONICA_CATALOG_TIER_LABELS[tier] })),
          String(current.initial.tier ?? 1),
        )));
        formNode.append(field('Тип каталога', selectField(
          'bodyType',
          BODY_TYPES.map((type) => ({ value: type, label: NECHRONICA_CATALOG_BODY_TYPE_LABELS[type] })),
          current.initial.bodyType,
        )));
        formNode.append(field('Размещение', selectField(
          'placement',
          BODY_PLACEMENTS.map((placement) => ({ value: placement, label: NECHRONICA_CATALOG_PLACEMENT_LABELS[placement] })),
          current.initial.placement,
        )));
      } else {
        formNode.append(field('Размещение', selectField(
          'placement',
          ZONES.map((zone) => ({ value: zone, label: NECHRONICA_CATALOG_ZONE_LABELS[zone] })),
          current.initial.placement === 'any' ? 'head' : current.initial.placement,
        )));
      }
      formNode.append(field('Название', textField('name', current.initial.name, 120)));
      formNode.append(field('Тайминг', textField('timing', current.initial.timing, 80)));
      formNode.append(field('Цена', textField('cost', current.initial.cost, 80)));
      formNode.append(field('Дистанция', textField('range', current.initial.range, 80)));
      formNode.append(field('Эффект', areaField('effect', current.initial.effect, 4000)));
      formNode.append(renderImageControl(current.imageAssetId));
    }

    const actions = el('div', 'nechronica-catalog-form-actions');
    const save = actionButton('Сохранить');
    save.type = 'submit';
    save.disabled = busy;
    const cancel = actionButton('Отмена');
    cancel.addEventListener('click', () => {
      form = undefined;
      notice = '';
      render();
    });
    actions.append(save, cancel);
    formNode.append(actions);
    return formNode;
  }

  function renderImageControl(assetId: string | null): HTMLElement {
    const wrap = el('div', 'nechronica-catalog-image-control');
    wrap.append(makeSheetPortrait(assetId, 'Пресет', 'nechronica-catalog-form-thumb', (id) => services().assetUrl(id)));
    const choose = actionButton(assetId ? 'Сменить изображение' : 'Выбрать изображение');
    choose.addEventListener('click', () => {
      services().openSheetAssetPicker({
        currentAssetId: assetId,
        select(next) {
          if (form && (form.kind === 'ability' || form.kind === 'body')) {
            form.imageAssetId = next;
            render();
          }
        },
      });
    });
    wrap.append(choose);
    if (assetId) {
      const clear = actionButton('Убрать', 'secondary danger-text');
      clear.addEventListener('click', () => {
        if (form && (form.kind === 'ability' || form.kind === 'body')) {
          form.imageAssetId = null;
          render();
        }
      });
      wrap.append(clear);
    }
    return wrap;
  }

  async function submitForm(formNode: HTMLFormElement): Promise<void> {
    if (!form || busy) return;
    const current = form;
    const name = readField(formNode, 'name').trim();
    if (!name) {
      services().message('Укажите название.', true);
      return;
    }
    busy = true;
    try {
      if (current.kind === 'group') {
        const type = current.mode === 'rename' ? 'catalog:group:rename' : 'catalog:group:create';
        const data = current.mode === 'rename'
          ? { id: current.groupId, name }
          : { scope, kind: activeTab as NechronicaCatalogGroupKind, name };
        const result = await sendCatalog(type, data);
        if (result) form = undefined;
      } else if (current.kind === 'ability') {
        const item = {
          imageAssetId: current.imageAssetId,
          name,
          source: readField(formNode, 'source').trim(),
          abilityType: readField(formNode, 'abilityType').trim(),
          timing: readField(formNode, 'timing').trim(),
          cost: readField(formNode, 'cost').trim(),
          range: readField(formNode, 'range').trim(),
          effect: readField(formNode, 'effect').trim(),
        };
        const groupId = readField(formNode, 'groupId');
        const catalogType = readField(formNode, 'catalogType') as NechronicaCatalogAbilityType;
        const result = current.mode === 'edit'
          ? await sendCatalog('catalog:ability:update', { id: current.presetId, changes: { groupId, catalogType, ...item } })
          : await sendCatalog('catalog:ability:create', { groupId, catalogType, item });
        if (result) {
          form = undefined;
          if (current.mode === 'create') selectedGroupId = groupId;
        }
      } else {
        const basic = current.category === 'basic';
        const item = {
          imageAssetId: current.imageAssetId,
          name,
          timing: readField(formNode, 'timing').trim(),
          cost: readField(formNode, 'cost').trim(),
          range: readField(formNode, 'range').trim(),
          effect: readField(formNode, 'effect').trim(),
        };
        const placement = readField(formNode, 'placement') as NechronicaCatalogPlacement;
        const tier = basic ? null : Number(readField(formNode, 'tier')) as NechronicaCatalogTier;
        const bodyType = basic ? 'ordinary' : readField(formNode, 'bodyType') as NechronicaCatalogBodyType;
        const bodyScope = basic ? 'shared' : scope;
        const result = current.mode === 'edit'
          ? await sendCatalog('catalog:body:update', {
              id: current.presetId,
              changes: { scope: bodyScope, category: current.category, tier, bodyType, placement, ...item },
            })
          : await sendCatalog('catalog:body:create', {
              scope: bodyScope,
              category: current.category,
              tier,
              bodyType,
              placement,
              item,
            });
        if (result) form = undefined;
      }
      if (!form) {
        pendingDelete = undefined;
        anyPickerPresetId = undefined;
        notice = 'Сохранено.';
        render();
      }
    } finally {
      busy = false;
    }
  }

  async function sendCatalog(type: string, data: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    const result = await services().commandResult(type, data);
    if (result === undefined) return undefined;
    return result && typeof result === 'object' ? result as Record<string, unknown> : {};
  }

  function renderGroupTab(data: NechronicaCatalog): void {
    if (!contentHost) return;
    const kind = activeTab as NechronicaCatalogGroupKind;
    const groups = data.groups
      .filter((group) => group.scope === scope && group.kind === kind)
      .sort((left, right) => left.orderIndex - right.orderIndex);
    const selected = groups.find((group) => group.id === selectedGroupId);

    if (selected) {
      const back = actionButton('← Назад к группам');
      back.addEventListener('click', () => {
        selectedGroupId = undefined;
        form = undefined;
        pendingDelete = undefined;
        render();
      });
      const toolbar = el('div', 'nechronica-catalog-toolbar');
      toolbar.append(back);
      if (services().getIdentity().role === 'gm') {
        const create = actionButton('Новая способность');
        create.addEventListener('click', () => {
          form = {
            kind: 'ability', mode: 'create', groupId: selected.id, groupKind: kind,
            imageAssetId: null, initial: initialAbility(),
          };
          pendingDelete = undefined;
          render();
        });
        toolbar.append(create);
        const rename = actionButton('Переименовать', 'secondary');
        rename.addEventListener('click', () => {
          form = { kind: 'group', mode: 'rename', groupId: selected.id, initialName: selected.name };
          render();
        });
        const remove = actionButton('Удалить группу', 'secondary danger-text');
        remove.addEventListener('click', () => {
          pendingDelete = { kind: 'group', id: selected.id, name: selected.name };
          render();
        });
        toolbar.append(rename, remove);
      }
      contentHost.append(toolbar);
      const heading = el('h3', 'nechronica-catalog-group-heading', selected.name);
      contentHost.append(heading);
      if (pendingDelete?.kind === 'group' && pendingDelete.id === selected.id) {
        contentHost.append(renderDeleteConfirm());
      }
      const abilities = data.abilities.filter((ability) => ability.groupId === selected.id);
      if (abilities.length === 0) {
        contentHost.append(el('p', 'panel-note', 'В этой группе пока нет способностей.'));
        return;
      }
      const grid = el('div', 'nechronica-catalog-grid');
      for (const ability of abilities) grid.append(renderAbilityCard(ability));
      contentHost.append(grid);
      return;
    }

    const toolbar = el('div', 'nechronica-catalog-toolbar');
    if (services().getIdentity().role === 'gm') {
      const create = actionButton('Новая группа');
      create.addEventListener('click', () => {
        form = { kind: 'group', mode: 'create', initialName: '' };
        pendingDelete = undefined;
        render();
      });
      toolbar.append(create);
    }
    if (toolbar.childElementCount > 0) contentHost.append(toolbar);

    if (groups.length === 0) {
      contentHost.append(el('p', 'panel-note', `В разделе «${NECHRONICA_CATALOG_GROUP_KIND_LABELS[kind]}» пока нет групп.`));
      return;
    }
    const list = el('div', 'nechronica-catalog-group-list');
    for (const group of groups) {
      const card = el('div', 'nechronica-catalog-group-card');
      const open = actionButton(group.name, 'nechronica-catalog-group-open');
      open.addEventListener('click', () => {
        selectedGroupId = group.id;
        pendingDelete = undefined;
        render();
      });
      const count = data.abilities.filter((ability) => ability.groupId === group.id).length;
      const meta = el('span', 'nechronica-catalog-group-meta', abilityCountLabel(count));
      card.append(open, meta);
      if (pendingDelete?.kind === 'group' && pendingDelete.id === group.id) {
        card.append(renderDeleteConfirm());
      }
      list.append(card);
    }
    contentHost.append(list);
  }

  function renderBodyTab(data: NechronicaCatalog): void {
    if (!contentHost) return;
    const category = activeTab as NechronicaCatalogBodyCategory;
    const basic = category === 'basic';
    const presets = data.bodyPresets.filter((preset) => preset.category === category && (basic || preset.scope === scope));

    const toolbar = el('div', 'nechronica-catalog-toolbar');
    if (basic && canAddToSheet()) {
      const addSet = actionButton('Добавить весь набор');
      addSet.addEventListener('click', () => void addEntries([{ kind: 'basic-set' }]));
      toolbar.append(addSet);
    }
    if (services().getIdentity().role === 'gm') {
      const create = actionButton('Новая запись');
      create.addEventListener('click', () => {
        form = {
          kind: 'body', mode: 'create', category, imageAssetId: null,
          initial: initialBody(undefined, category),
        };
        pendingDelete = undefined;
        render();
      });
      toolbar.append(create);
    }
    if (toolbar.childElementCount > 0) contentHost.append(toolbar);

    if (presets.length === 0) {
      contentHost.append(el('p', 'panel-note', 'В этом разделе пока нет записей.'));
      return;
    }

    if (basic) {
      const grid = el('div', 'nechronica-catalog-grid');
      for (const preset of presets) grid.append(renderBodyCard(preset));
      contentHost.append(grid);
      return;
    }

    for (const tier of TIERS) {
      const list = presets.filter((preset) => preset.tier === tier);
      if (list.length === 0 && services().getIdentity().role !== 'gm') continue;
      const section = el('section', 'nechronica-catalog-tier');
      section.append(el('h3', 'nechronica-catalog-tier-heading', NECHRONICA_CATALOG_TIER_LABELS[tier]));
      if (list.length === 0) {
        section.append(el('p', 'panel-note', 'Записей этого Tier пока нет.'));
      } else {
        const grid = el('div', 'nechronica-catalog-grid');
        for (const preset of list) grid.append(renderBodyCard(preset));
        section.append(grid);
      }
      contentHost.append(section);
    }
  }

  function renderAbilityCard(ability: NechronicaCatalogAbilityPreset): HTMLElement {
    const card = el('article', 'nechronica-catalog-card');
    const head = el('div', 'nechronica-catalog-card-head');
    head.append(makeSheetPortrait(ability.imageAssetId, ability.name, 'nechronica-catalog-thumb', (id) => services().assetUrl(id)));
    const title = el('div', 'nechronica-catalog-card-title');
    title.append(el('h4', '', ability.name || 'Без названия'));
    const badges = el('div', 'nechronica-catalog-badges');
    badges.append(badge(NECHRONICA_CATALOG_ABILITY_TYPE_LABELS[ability.type], `type-${ability.type}`));
    badges.append(badge(NECHRONICA_CATALOG_SCOPE_LABELS[ability.scope], `scope-${ability.scope}`));
    title.append(badges);
    head.append(title);
    card.append(head);
    const meta = renderMetaLine(ability.timing, ability.cost, ability.range);
    if (meta) card.append(meta);
    if (ability.effect) card.append(el('p', 'nechronica-catalog-effect', ability.effect));
    const actions = el('div', 'nechronica-catalog-card-actions');
    if (canAddToSheet()) {
      const add = actionButton('Добавить на лист', 'nechronica-catalog-btn-add');
      add.addEventListener('click', () => void addEntries([{ kind: 'ability', presetId: ability.id }]));
      actions.append(add);
    }
    if (services().getIdentity().role === 'gm') {
      const edit = actionButton('Изменить', 'secondary nechronica-catalog-btn-edit');
      edit.addEventListener('click', () => {
        form = {
          kind: 'ability', mode: 'edit', presetId: ability.id,
          groupId: ability.groupId, groupKind: ability.groupKind,
          imageAssetId: ability.imageAssetId, initial: initialAbility(ability),
        };
        pendingDelete = undefined;
        render();
      });
      const remove = actionButton('Удалить', 'secondary danger-text nechronica-catalog-btn-delete');
      remove.addEventListener('click', () => {
        pendingDelete = { kind: 'ability', id: ability.id, name: ability.name };
        render();
      });
      actions.append(edit, remove);
    }
    card.append(actions);
    if (pendingDelete?.kind === 'ability' && pendingDelete.id === ability.id) card.append(renderDeleteConfirm());
    return card;
  }

  function renderBodyCard(preset: NechronicaCatalogBodyPreset): HTMLElement {
    const card = el('article', 'nechronica-catalog-card');
    const head = el('div', 'nechronica-catalog-card-head');
    head.append(makeSheetPortrait(preset.imageAssetId, preset.name, 'nechronica-catalog-thumb', (id) => services().assetUrl(id)));
    const title = el('div', 'nechronica-catalog-card-title');
    title.append(el('h4', '', preset.name || 'Без названия'));
    const badges = el('div', 'nechronica-catalog-badges');
    badges.append(badge(NECHRONICA_CATALOG_BODY_TYPE_LABELS[preset.type], `type-${preset.type}`));
    badges.append(badge(NECHRONICA_CATALOG_PLACEMENT_LABELS[preset.placement], 'placement'));
    if (preset.scope !== 'shared') badges.append(badge(NECHRONICA_CATALOG_SCOPE_LABELS[preset.scope], `scope-${preset.scope}`));
    title.append(badges);
    head.append(title);
    card.append(head);
    const meta = renderMetaLine(preset.timing, preset.cost, preset.range);
    if (meta) card.append(meta);
    if (preset.effect) card.append(el('p', 'nechronica-catalog-effect', preset.effect));

    const actions = el('div', 'nechronica-catalog-card-actions');
    if (canAddToSheet()) {
      if (preset.placement === 'any' && preset.category !== 'basic') {
        const choose = actionButton('Добавить…', 'nechronica-catalog-btn-add');
        choose.addEventListener('click', () => {
          anyPickerPresetId = preset.id;
          anyPickerZone = 'head';
          render();
        });
        actions.append(choose);
      } else {
        const add = actionButton('Добавить на лист', 'nechronica-catalog-btn-add');
        add.addEventListener('click', () => void addEntries([{ kind: 'body', presetId: preset.id }]));
        actions.append(add);
      }
    }
    if (services().getIdentity().role === 'gm') {
      const edit = actionButton('Изменить', 'secondary nechronica-catalog-btn-edit');
      edit.addEventListener('click', () => {
        form = {
          kind: 'body', mode: 'edit', presetId: preset.id, category: preset.category,
          imageAssetId: preset.imageAssetId, initial: initialBody(preset, preset.category),
        };
        pendingDelete = undefined;
        render();
      });
      const remove = actionButton('Удалить', 'secondary danger-text nechronica-catalog-btn-delete');
      remove.addEventListener('click', () => {
        pendingDelete = { kind: 'body', id: preset.id, name: preset.name };
        render();
      });
      actions.append(edit, remove);
    }
    card.append(actions);
    if (pendingDelete?.kind === 'body' && pendingDelete.id === preset.id) card.append(renderDeleteConfirm());
    return card;
  }

  function renderZonePickerModal(data: NechronicaCatalog): HTMLElement | undefined {
    if (!anyPickerPresetId) return undefined;
    const preset = data.bodyPresets.find((entry) => entry.id === anyPickerPresetId && entry.placement === 'any' && entry.category !== 'basic');
    if (!preset) {
      anyPickerPresetId = undefined;
      return undefined;
    }

    const backdrop = el('div', 'nechronica-catalog-zone-overlay');
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) {
        anyPickerPresetId = undefined;
        render();
      }
    });

    const modal = el('div', 'nechronica-catalog-zone-dialog');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', `Выбор области тела для «${preset.name}»`);

    modal.append(el('h3', '', 'Выберите область тела'));
    modal.append(el('p', 'panel-note', `«${preset.name}» можно установить в любую из подходящих областей:`));

    const options = el('div', 'nechronica-catalog-zone-options');
    options.setAttribute('role', 'radiogroup');
    options.setAttribute('aria-label', 'Область тела');
    for (const zone of ZONES) {
      const option = actionButton(NECHRONICA_CATALOG_ZONE_LABELS[zone], zone === anyPickerZone ? '' : 'secondary');
      option.setAttribute('role', 'radio');
      option.setAttribute('aria-checked', String(zone === anyPickerZone));
      option.addEventListener('click', () => {
        anyPickerZone = zone;
        render();
      });
      options.append(option);
    }
    modal.append(options);

    const footer = el('div', 'nechronica-catalog-zone-actions');
    const cancel = actionButton('Отмена', 'secondary');
    cancel.addEventListener('click', () => {
      anyPickerPresetId = undefined;
      render();
    });
    const confirm = actionButton('Добавить');
    confirm.addEventListener('click', () => {
      void addEntries([{ kind: 'body', presetId: preset.id, zone: anyPickerZone }]);
    });
    footer.append(cancel, confirm);
    modal.append(footer);

    backdrop.append(modal);
    return backdrop;
  }

  function renderDeleteConfirm(): HTMLElement {
    const row = el('div', 'nechronica-catalog-delete-confirm');
    row.append(el('span', '', `Удалить «${pendingDelete?.name ?? 'запись'}»?`));
    const confirm = actionButton('Удалить', 'danger');
    confirm.addEventListener('click', () => void confirmDelete());
    const cancel = actionButton('Отмена', 'secondary');
    cancel.addEventListener('click', () => {
      pendingDelete = undefined;
      render();
    });
    row.append(confirm, cancel);
    return row;
  }

  async function confirmDelete(): Promise<void> {
    if (!pendingDelete) return;
    const target = pendingDelete;
    const type = target.kind === 'group' ? 'catalog:group:delete'
      : target.kind === 'ability' ? 'catalog:ability:delete'
        : 'catalog:body:delete';
    const result = await sendCatalog(type, { id: target.id });
    if (!result) return;
    pendingDelete = undefined;
    if (target.kind === 'group' && selectedGroupId === target.id) selectedGroupId = undefined;
    notice = 'Удалено.';
    render();
  }

  async function addEntries(entries: NechronicaCatalogAddEntry[]): Promise<void> {
    const sheet = currentSheet();
    if (!sheet) return;
    if (busy) return;
    busy = true;
    try {
      const result = await services().commandResult('sheet:nechronica:catalog:add', { sheetId: sheet.id, entries }) as NechronicaCatalogAddResult | undefined;
      if (!result) return;
      anyPickerPresetId = undefined;
      notice = `Добавлено: ${result.added}${result.skipped > 0 ? ` · пропущено: ${result.skipped}` : ''}.`;
      render();
    } finally {
      busy = false;
    }
  }

  function badge(text: string, kind: string): HTMLElement {
    return el('span', `nechronica-catalog-badge ${kind}`, text);
  }

  function refresh(): void {
    if (!overlay) return;
    if (isListMode()) {
      if (!form) render();
      return;
    }
    const sheet = currentSheet();
    if (!sheet || sheet.id !== openSheetId) {
      close();
      return;
    }
    // A management form keeps its unsaved input while the room broadcasts.
    if (form) return;
    render();
  }

  return {
    button() {
      const button = actionButton('Каталог', 'secondary nechronica-catalog-button');
      button.addEventListener('click', openFromSheet);
      return button;
    },
    openList,
    refresh,
    dispose() {
      close();
    },
  };
}

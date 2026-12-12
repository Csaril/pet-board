import type { CharacterSheet, CocCheckKind, DiceRollEntry } from '../../../shared/board.js';
import type {
  SystemClientContext,
  SystemClientModule,
  SystemSettingsRenderOptions,
  SystemSheetRenderOptions,
} from '../../client-contract.js';
import { makeSheetPortrait } from '../../../client/sheet-dom.js';
import {
  COC_CHARACTERISTIC_LABELS,
  COC_CONDITION_KEYS,
  COC_CUSTOM_SKILL_NAME_MAX,
  COC_SKILL_COLUMNS,
  type Coc7thSheetData,
  type CocCharacteristicKey,
  type CocConditionKey,
  type CocConditions,
  type CocCustomSkill,
  type CocPair,
  parseCoc7thSheetData,
} from './schema.js';
import { cocBaseSanity, cocInsanityThreshold } from './derived.js';
import { resolveCocCheck } from './checks.js';
import {
  COC_CHECK_DIFFICULTY_MAX,
  COC_DEFAULT_DIFFICULTY,
  COC_DEGREE_LABELS,
  COC_DIFFICULTY_MAX,
  COC_DIFFICULTY_MIN,
  COC_MODIFIERS,
  cocModifierCaption,
  cocModifierLabel,
  type CocModifier,
} from './roll.js';

/**
 * CoC-7th client.
 *
 * The sheet reproduces the requested sketch: a fixed top block with
 * characteristics, portrait, name and core trackers, a fixed four-tab bar and
 * an independently scrollable tab body. Only the «Навыки» tab is implemented;
 * the other three show an explicit work-in-progress note.
 *
 * No game formula lives here. Values are the numbers and text entered by the
 * user and are persisted through the existing `systemData` command path.
 */

const FIELD_COMMAND = 'sheet:coc:field';
const MAX_VALUE = 9999;
const TAB_STORAGE_PREFIX = 'coc7th-tab';

type CocTab = 'skills' | 'combat' | 'gear' | 'notes';

const COC_TABS: ReadonlyArray<{ id: CocTab; label: string }> = [
  { id: 'skills', label: 'Навыки' },
  { id: 'combat', label: 'Бой' },
  { id: 'gear', label: 'Имущество' },
  { id: 'notes', label: 'Заметки' },
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function displayValue(value: number | null): string {
  return value === null ? '—' : String(value);
}

export function createClientModule(): SystemClientModule {
  let context: SystemClientContext | undefined;
  let controls: HTMLElement | undefined;
  let difficultyInput: HTMLInputElement | undefined;
  let hint: HTMLElement | undefined;
  let caption: HTMLElement | undefined;
  let modifierButtons: HTMLButtonElement[] = [];
  let selectedModifier: CocModifier = 0;
  let pendingCheckActive = false;
  let pendingCheckKey: string | undefined;

  /**
   * Immediate local state of the four manual condition switches. It bridges
   * the gap between a click and the authoritative `systemData` frame, so rapid
   * toggles never overwrite each other with a stale snapshot.
   */
  let optimisticConditions: { sheetId: string; values: CocConditions } | undefined;
  let settingsOptions: SystemSettingsRenderOptions = { canEdit: false };

  let sheetRoot: HTMLElement | undefined;
  let currentSheet: CharacterSheet | undefined;
  let activeTab: CocTab = 'skills';
  let tabBody: HTMLElement | undefined;
  let tabButtons = new Map<CocTab, HTMLButtonElement>();
  let tabPanels = new Map<CocTab, HTMLElement>();
  /** Scroll offsets keyed by `${sheetId}:${tab}`; survives server re-renders. */
  const scrollPositions = new Map<string, number>();

  const removeRoot = (): void => {
    sheetRoot?.remove();
    sheetRoot = undefined;
    tabBody = undefined;
    tabButtons = new Map();
    tabPanels = new Map();
  };

  const scrollKey = (sheetId: string, tab: CocTab): string => `${TAB_STORAGE_PREFIX}:${sheetId}:${tab}`;

  /** Always parse the last snapshot so a check never uses a stale value. */
  function currentData(): Coc7thSheetData | undefined {
    if (!currentSheet) return undefined;
    try {
      return parseCoc7thSheetData(currentSheet.systemData);
    } catch {
      return undefined;
    }
  }

  /**
   * Marks one view-mode row as a check. Clicking it resolves the latest value
   * and opens the shared roll window; inputs inside the row keep editing and
   * are excluded from the trigger.
   */
  function attachCheckTrigger(element: HTMLElement, kind: CocCheckKind, key: string, canRoll: boolean): void {
    if (!canRoll) {
      element.classList.add('is-check-disabled');
      return;
    }
    const initial = currentData();
    const resolved = initial ? resolveCocCheck(initial, { kind, key }) : null;
    element.classList.add('coc7th-rollable');
    if (!resolved) {
      element.classList.add('is-roll-disabled');
      element.title = 'Значение не заполнено — бросок недоступен';
    } else {
      element.title = `Проверка: ${resolved.name}`;
    }
    element.tabIndex = 0;
    element.setAttribute('role', 'button');

    const activate = (event?: Event): void => {
      if (event?.target instanceof HTMLElement && event.target.closest('input, textarea, button, select')) return;
      const data = currentData();
      const latest = data ? resolveCocCheck(data, { kind, key }) : null;
      if (!latest || !currentSheet) {
        context?.services.message('Значение проверки не заполнено или удалено — бросок недоступен.', true);
        return;
      }
      context?.services.openCheck(currentSheet, {
        kind: latest.kind,
        key: latest.key,
        name: latest.name,
        difficulty: latest.value,
      });
    };

    element.addEventListener('click', activate);
    element.addEventListener('keydown', (event) => {
      if (event.target !== element) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        activate();
      }
    });
  }

  /** Difficulty shown in the roll window follows the latest sheet snapshot. */
  function pendingCheckValue(): number | undefined {
    const pending = context?.services.getPendingRoll()?.check;
    if (!pending) return undefined;
    const data = currentData();
    const resolved = data ? resolveCocCheck(data, { kind: pending.kind as CocCheckKind, key: pending.key }) : null;
    return resolved?.value ?? pending.difficulty;
  }

  function syncRollControls(): void {
    if (!difficultyInput) return;
    const pending = context?.services.getPendingRoll()?.check;
    if (pending) {
      // A new check always starts from the neutral modifier. Keeping the
      // previous choice leaks +2/-2 into an unrelated skill or characteristic.
      const checkKey = `${pending.kind}:${pending.key}`;
      if (!pendingCheckActive || checkKey !== pendingCheckKey) {
        selectedModifier = 0;
        syncModifier();
      }
      pendingCheckKey = checkKey;
      pendingCheckActive = true;
      difficultyInput.value = String(pendingCheckValue() ?? pending.difficulty);
      difficultyInput.max = String(COC_CHECK_DIFFICULTY_MAX);
      difficultyInput.readOnly = true;
      difficultyInput.classList.add('is-locked');
      difficultyInput.setAttribute('aria-readonly', 'true');
      difficultyInput.title = 'Сложность берётся из выбранного показателя листа.';
      if (hint) hint.textContent = 'Сложность берётся из выбранного показателя листа.';
    } else {
      if (pendingCheckActive) difficultyInput.value = String(COC_DEFAULT_DIFFICULTY);
      pendingCheckActive = false;
      pendingCheckKey = undefined;
      difficultyInput.readOnly = false;
      difficultyInput.max = String(COC_DIFFICULTY_MAX);
      difficultyInput.classList.remove('is-locked');
      difficultyInput.removeAttribute('aria-readonly');
      difficultyInput.title = '';
      if (hint) hint.textContent = 'Необходимо выбросить значение, равное сложности или меньше неё.';
    }
  }

  function syncModifier(): void {
    for (const button of modifierButtons) {
      const value = Number(button.dataset.modifier) as CocModifier;
      const active = value === selectedModifier;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    if (caption) caption.textContent = `${cocModifierLabel(selectedModifier)} — ${cocModifierCaption(selectedModifier)}`;
  }

  function submitRoll(): void {
    if (!context || !difficultyInput) return;
    const pending = context.services.getPendingRoll()?.check;
    if (pending) {
      const value = pendingCheckValue();
      if (value === undefined || !currentSheet) {
        context.services.message('Значение проверки не заполнено или удалено — бросок недоступен.', true);
        return;
      }
      void context.services.command('dice:coc', {
        sheetId: currentSheet.id,
        checkKind: pending.kind,
        checkKey: pending.key,
        checkName: pending.name,
        difficulty: value,
        modifier: selectedModifier,
      });
      return;
    }

    const raw = difficultyInput.value.trim();
    if (!/^\d{1,3}$/.test(raw)) {
      context.services.message(`Сложность должна быть целым числом от ${COC_DIFFICULTY_MIN} до ${COC_DIFFICULTY_MAX}.`, true);
      return;
    }
    const difficulty = Number(raw);
    if (difficulty < COC_DIFFICULTY_MIN || difficulty > COC_DIFFICULTY_MAX) {
      context.services.message(`Сложность должна быть целым числом от ${COC_DIFFICULTY_MIN} до ${COC_DIFFICULTY_MAX}.`, true);
      return;
    }
    void context.services.command('dice:coc', { difficulty, modifier: selectedModifier });
  }

  function buildRollControls(): HTMLElement {
    const section = el('section', 'dice-roll-controls coc-roll-controls');
    section.setAttribute('aria-label', 'Игровые броски d100');
    section.append(el('h3', '', 'Игровые броски'));
    section.append(el('p', 'eyebrow coc-roll-eyebrow', 'Проверка d100'));

    const difficultyLabel = el('label', 'coc-roll-field');
    difficultyLabel.append(el('span', '', 'Сложность'));
    difficultyInput = el('input', 'coc-roll-difficulty');
    difficultyInput.type = 'number';
    difficultyInput.min = String(COC_DIFFICULTY_MIN);
    difficultyInput.max = String(COC_DIFFICULTY_MAX);
    difficultyInput.step = '1';
    difficultyInput.value = String(COC_DEFAULT_DIFFICULTY);
    difficultyInput.inputMode = 'numeric';
    difficultyLabel.append(difficultyInput);
    section.append(difficultyLabel);
    hint = el('p', 'panel-note coc-roll-hint', 'Необходимо выбросить значение, равное сложности или меньше неё.');
    section.append(hint);

    const modifierGroup = el('div', 'coc-roll-modifier');
    modifierGroup.setAttribute('role', 'group');
    modifierGroup.setAttribute('aria-label', 'Бонус или штраф');
    modifierButtons = COC_MODIFIERS.map((value) => {
      const button = el('button', `coc-roll-modifier-button${value === 0 ? ' is-neutral' : value > 0 ? ' is-bonus' : ' is-penalty'}`);
      button.type = 'button';
      button.textContent = cocModifierLabel(value);
      button.dataset.modifier = String(value);
      button.title = cocModifierCaption(value);
      button.addEventListener('click', () => {
        selectedModifier = value;
        syncModifier();
      });
      return button;
    });
    modifierGroup.append(...modifierButtons);
    section.append(modifierGroup);

    caption = el('p', 'coc-roll-caption');
    section.append(caption);
    syncModifier();

    const submit = el('button', 'coc-roll-submit', 'Бросить d100');
    submit.type = 'button';
    submit.addEventListener('click', submitRoll);
    section.append(submit);
    syncRollControls();
    return section;
  }

  function renderRollCard(roll: DiceRollEntry): HTMLElement | undefined {
    const details = roll.cocRoll;
    if (roll.kind !== 'coc' || !details) return undefined;
    const card = el('div', `coc-roll-card is-${details.degree}`) as HTMLDivElement;

    const head = el('div', 'coc-roll-card-head');
    head.append(el('span', 'coc-roll-badge', 'd100'));
    head.append(el('span', 'coc-roll-degree', COC_DEGREE_LABELS[details.degree]));
    card.append(head);

    const meta = el('dl', 'coc-roll-meta');
    const metaRow = (label: string, value: string): HTMLElement => {
      const row = el('div');
      row.append(el('dt', '', label), el('dd', '', value));
      return row;
    };
    if (details.check) meta.append(metaRow('Проверка', details.check.name));
    meta.append(metaRow('Сложность', String(details.difficulty)));
    meta.append(metaRow(
      details.modifier > 0 ? 'Бонус' : details.modifier < 0 ? 'Штраф' : 'Модификатор',
      cocModifierLabel(details.modifier),
    ));
    card.append(meta);

    if (details.rolls.length > 1) {
      card.append(el('div', 'coc-roll-values', `Результаты: ${details.rolls.join(', ')}`));
      const selected = el('div', 'coc-roll-selected');
      selected.append(document.createTextNode('Выбрано: '));
      selected.append(el('strong', '', String(details.selected)));
      card.append(selected);
    } else {
      card.append(el('div', 'coc-roll-values', `d100: ${details.selected}`));
    }
    return card;
  }

  /* ----------------------------- sheet fields ----------------------------- */

  async function commit(field: string, value: unknown): Promise<boolean> {
    if (!context || !currentSheet) return false;
    const sheetId = currentSheet.id;
    const ok = await context.services.command(FIELD_COMMAND, { sheetId, field, value });
    // A failed command leaves the previous value in the DOM. Re-render from the
    // last authoritative snapshot instead of showing an unsaved edit.
    if (!ok && currentSheet?.id === sheetId) context.services.renderSheet();
    return ok;
  }

  function numericInput(label: string, value: number | null, field: string, extraClass = ''): HTMLInputElement {
    const input = el('input', `coc7th-input${extraClass ? ` ${extraClass}` : ''}`);
    input.type = 'number';
    input.inputMode = 'numeric';
    input.min = '0';
    input.max = String(MAX_VALUE);
    input.step = '1';
    input.value = value === null ? '' : String(value);
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => {
      const raw = input.value.trim();
      if (!raw) {
        void commit(field, null);
        return;
      }
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_VALUE) {
        context?.services.message(`Значение должно быть целым числом от 0 до ${MAX_VALUE}.`, true);
        input.value = value === null ? '' : String(value);
        return;
      }
      void commit(field, parsed);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        input.blur();
      } else if (event.key === 'Escape') {
        input.value = value === null ? '' : String(value);
        input.blur();
      }
    });
    return input;
  }

  function numericRow(label: string, value: number | null, field: string, editing: boolean): HTMLElement {
    const row = el('div', 'coc7th-field');
    row.append(el('span', 'coc7th-field-label', label));
    if (editing) row.append(numericInput(label, value, field));
    else row.append(el('span', `coc7th-field-value${value === null ? ' is-empty' : ''}`, displayValue(value)));
    return row;
  }

  function panel(title: string, className = ''): HTMLElement {
    const section = el('section', `coc7th-panel${className ? ` ${className}` : ''}`);
    section.append(el('h4', 'coc7th-section-title', title));
    return section;
  }

  /**
   * The vitals stay editable outside the general edit mode. The field is a
   * compact input at rest with an internal placeholder and gains a clear frame
   * on hover/focus, so the player can correct values in one click.
   */
  function quickNumberInput(
    label: string,
    value: number | null,
    field: string,
    canEdit: boolean,
    placeholder = '',
    extraClass = '',
  ): HTMLElement {
    if (!canEdit) {
      return el('span', `coc7th-quick-value${value === null ? ' is-empty' : ''}`, displayValue(value));
    }
    const input = numericInput(label, value, field, `coc7th-quick-input${extraClass ? ` ${extraClass}` : ''}`);
    input.placeholder = placeholder;
    input.title = 'Изменить значение';
    return input;
  }

  function parameterPair(title: string, pair: CocPair, base: string, canEdit: boolean, vital = false): HTMLElement {
    const row = el('div', `coc7th-parameter-row${vital ? ' coc7th-parameter-vital' : ''}`);
    row.append(el('span', 'coc7th-parameter-name', title));
    const grid = el('div', 'coc7th-parameter-pair');
    grid.append(
      quickNumberInput(`${title}: текущее`, pair.current, `${base}.current`, canEdit, 'Текущее', 'coc7th-vital-input'),
      quickNumberInput(`${title}: максимум`, pair.max, `${base}.max`, canEdit, 'Максимум', 'coc7th-vital-input'),
    );
    row.append(grid);
    return row;
  }

  function parametersPanel(data: Coc7thSheetData, canEdit: boolean, canRoll: boolean): HTMLElement {
    const section = panel('Параметры', 'coc7th-parameters-panel');
    const list = el('div', 'coc7th-parameters');
    list.append(parameterPair('Очки Здоровья', data.health, 'health', canEdit, true));
    list.append(parameterPair('Очки Магии', data.magic, 'magic', canEdit));
    const luck = el('div', 'coc7th-parameter-row coc7th-parameter-luck');
    luck.append(el('span', 'coc7th-parameter-name', 'Удача'));
    luck.append(quickNumberInput('Удача', data.luck, 'luck', canEdit, 'Удача', 'coc7th-vital-input coc7th-luck-input'));
    attachCheckTrigger(luck, 'luck', 'luck', canRoll);
    list.append(luck);
    section.append(list);
    return section;
  }

  function staticMetric(label: string, value: string, hint: string): HTMLElement {
    const cell = el('div', 'coc7th-metric');
    cell.append(el('span', 'coc7th-metric-label', label));
    const metric = el('span', 'coc7th-metric-value is-placeholder', value);
    metric.title = hint;
    cell.append(metric);
    return cell;
  }

  function quickMetric(label: string, value: number | null, field: string, canEdit: boolean): HTMLElement {
    const cell = el('div', 'coc7th-metric');
    cell.append(el('span', 'coc7th-metric-label', label));
    cell.append(quickNumberInput(label, value, field, canEdit));
    return cell;
  }

  /** A derived metric such as the one-fifth threshold; never user-editable. */
  function derivedMetric(label: string, value: number | null, hint: string): HTMLElement {
    const cell = el('div', 'coc7th-metric');
    cell.append(el('span', 'coc7th-metric-label', label));
    const metric = el('span', `coc7th-metric-value${value === null ? ' is-placeholder' : ''}`, value === null ? '—' : String(value));
    metric.title = hint;
    cell.append(metric);
    return cell;
  }

  function stateField(value: string, canEdit: boolean): HTMLElement {
    if (!canEdit) {
      return el('p', `coc7th-state-text${value ? '' : ' is-empty'}`, value || '—');
    }
    const textarea = el('textarea', 'coc7th-state-input');
    textarea.rows = 2;
    textarea.maxLength = 240;
    textarea.value = value;
    textarea.placeholder = '—';
    textarea.setAttribute('aria-label', 'Состояние персонажа');
    textarea.addEventListener('change', () => void commit('state', textarea.value));
    textarea.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        textarea.value = value;
        textarea.blur();
      } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        textarea.blur();
      }
    });
    return textarea;
  }

  /**
   * «Рассудок» keeps its three core metrics in a dedicated highlighted group.
   * Madness and state stay attached to the same panel but outside the accent
   * surface, so the highlight marks only the sanity numbers themselves.
   */
  function sanityPanel(data: Coc7thSheetData, canEdit: boolean, canRoll: boolean): HTMLElement {
    const section = el('section', 'coc7th-panel coc7th-sanity-panel');
    const highlight = el('div', 'coc7th-sanity-highlight');
    highlight.append(el('h4', 'coc7th-section-title', 'Рассудок'));
    const baseSanity = cocBaseSanity(data);
    const insanityThreshold = cocInsanityThreshold(data);
    const metrics = el('div', 'coc7th-sanity-metrics');
    metrics.append(
      derivedMetric(
        '1/5',
        insanityThreshold,
        baseSanity === null
          ? 'Порог безумия: одна пятая Базового рассудка из окна настроек.'
          : `Одна пятая Базового рассудка (${baseSanity}), округление вниз.`,
      ),
      quickMetric('Текущее', data.sanity.current, 'sanity.current', canEdit),
      staticMetric('Максимум', '—', 'Максимальный рассудок будет рассчитываться автоматически.'),
    );
    highlight.append(metrics);
    // The whole highlighted block, including its title and derived values, is
    // the check trigger. The current-Sanity input is excluded by the shared
    // input guard inside attachCheckTrigger.
    attachCheckTrigger(highlight, 'sanity', 'sanity', canRoll);
    section.append(highlight);

    const madness = el('div', 'coc7th-subsection coc7th-madness');
    madness.append(el('span', 'coc7th-subsection-title', 'Безумие'));
    const madnessActions = el('div', 'coc7th-madness-actions');
    for (const label of ['Текущее', 'Сводка']) {
      const button = el('button', 'coc7th-madness-button', label);
      button.type = 'button';
      button.disabled = true;
      button.title = 'Будет доступно позже';
      madnessActions.append(button);
    }
    madness.append(madnessActions);
    section.append(madness);

    const state = el('div', 'coc7th-subsection coc7th-state');
    state.append(el('span', 'coc7th-subsection-title', 'Состояние'));
    state.append(stateField(data.state, canEdit));
    section.append(state);
    return section;
  }

  function conditionsEqual(left: CocConditions, right: CocConditions): boolean {
    return COC_CONDITION_KEYS.every((key) => left[key] === right[key]);
  }

  function settingsGroup(title: string, tone: 'physical' | 'mental'): HTMLElement {
    const group = el('section', `coc-settings-group coc-settings-group-${tone}`);
    group.append(el('h4', 'coc-settings-group-title', title));
    return group;
  }

  function conditionButton(
    sheetId: string,
    key: CocConditionKey,
    label: string,
    active: boolean,
    tone: 'physical' | 'mental',
    canEdit: boolean,
  ): HTMLButtonElement {
    const button = el('button', `coc-settings-state-btn coc-settings-state-${tone}`, label);
    button.type = 'button';
    button.dataset.condition = key;
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('is-active', active);
    button.disabled = !canEdit;
    button.title = canEdit ? `Переключить состояние «${label}»` : 'Нет прав на изменение этого листа';
    button.addEventListener('click', () => void toggleCondition(sheetId, key));
    return button;
  }

  function settingsValueBlock(
    label: string,
    value: string,
    hint: string,
  ): HTMLElement {
    const block = el('div', 'coc-settings-derived-block');
    block.append(el('span', 'coc-settings-derived-label', label));
    const valueNode = el('span', `coc-settings-derived-value${value === '—' ? ' is-placeholder' : ''}`, value);
    valueNode.title = hint;
    block.append(valueNode);
    return block;
  }

  /**
   * Editable numeric block for the settings window. It reuses the sheet's
   * existing field command, so Base Sanity is saved in `systemData` and
   * synchronized exactly like every other numeric value.
   */
  function settingsEditableBlock(
    label: string,
    value: number | null,
    field: string,
    canEdit: boolean,
    hint: string,
  ): HTMLElement {
    const block = el('div', 'coc-settings-derived-block');
    block.append(el('span', 'coc-settings-derived-label', label));
    if (!canEdit) {
      const valueNode = el('span', `coc-settings-derived-value${value === null ? ' is-placeholder' : ''}`, value === null ? '—' : String(value));
      valueNode.title = hint;
      block.append(valueNode);
      return block;
    }
    const input = numericInput(label, value, field, 'coc-settings-base-input');
    input.placeholder = '—';
    input.title = hint;
    block.append(input);
    return block;
  }

  /**
   * The settings window is rendered from the latest sheet snapshot. Manual
   * switches are optimistic for one round-trip. Base Sanity is a stored value
   * edited through the normal field command; only its one-fifth threshold is
   * derived, and that calculation happens on the main sheet.
   */
  function renderSettingsNow(sheet: CharacterSheet): void {
    if (!context) return;
    const host = context.elements.sheetSettings;
    host.replaceChildren();
    currentSheet = sheet;

    let data: Coc7thSheetData;
    try {
      data = parseCoc7thSheetData(sheet.systemData);
    } catch {
      host.append(el('p', 'panel-note error-text', 'Не удалось прочитать данные листа.'));
      return;
    }

    if (optimisticConditions?.sheetId === sheet.id
      && conditionsEqual(optimisticConditions.values, data.conditions)) {
      optimisticConditions = undefined;
    }
    const conditions = optimisticConditions?.sheetId === sheet.id
      ? optimisticConditions.values
      : data.conditions;
    const canEdit = settingsOptions.canEdit;

    const layout = el('div', 'coc-settings-layout');

    const states = el('div', 'coc-settings-states');
    const physical = settingsGroup('Физ. Состояние', 'physical');
    const physicalButtons = el('div', 'coc-settings-state-buttons');
    physicalButtons.append(
      conditionButton(sheet.id, 'wounded', 'Рана', conditions.wounded, 'physical', canEdit),
      conditionButton(sheet.id, 'dying', 'Умирает', conditions.dying, 'physical', canEdit),
    );
    physical.append(physicalButtons);

    const mental = settingsGroup('Ментал. Состояние', 'mental');
    const mentalButtons = el('div', 'coc-settings-state-buttons');
    mentalButtons.append(
      conditionButton(sheet.id, 'temporaryInsanity', 'Врем. Безумие', conditions.temporaryInsanity, 'mental', canEdit),
      conditionButton(sheet.id, 'indefiniteInsanity', 'Безумие', conditions.indefiniteInsanity, 'mental', canEdit),
    );
    mental.append(mentalButtons);
    states.append(physical, mental);

    const derived = el('div', 'coc-settings-derived');
    const derivedRow = el('div', 'coc-settings-derived-row');
    derivedRow.append(
      settingsValueBlock('Бонус к Урону', '—', 'Будет рассчитываться автоматически по характеристикам персонажа.'),
      settingsValueBlock('Комплекция', '—', 'Будет рассчитываться автоматически по характеристикам персонажа.'),
    );

    const bottom = el('div', 'coc-settings-bottom');
    const special = el('section', 'coc-settings-special');
    special.append(el('span', 'coc-settings-special-title', 'Особое'));
    special.append(el('div', 'coc-settings-special-body'));

    const side = el('div', 'coc-settings-side');
    side.append(
      settingsValueBlock('Скорость', '—', 'Будет рассчитываться автоматически по характеристикам персонажа.'),
    );
    const baseSanity = cocBaseSanity(data);
    side.append(settingsEditableBlock(
      'Баз. Рассудок',
      baseSanity,
      'baseSanity',
      canEdit,
      'Начальное значение рассудка на игровой день. Хранится отдельно и не зависит от Мощи разума; 1/5 рассчитывается на основном листе.',
    ));
    bottom.append(special, side);

    derived.append(derivedRow, bottom);
    layout.append(states, derived);
    host.append(layout);
  }

  async function toggleCondition(sheetId: string, key: CocConditionKey): Promise<void> {
    if (!context || !currentSheet || currentSheet.id !== sheetId || !settingsOptions.canEdit) return;
    let data: Coc7thSheetData;
    try {
      data = parseCoc7thSheetData(currentSheet.systemData);
    } catch {
      return;
    }
    const base = optimisticConditions?.sheetId === sheetId
      ? optimisticConditions.values
      : data.conditions;
    const next = { ...base, [key]: !base[key] };
    optimisticConditions = { sheetId, values: next };
    renderSettingsNow(currentSheet);

    const ok = await commit(`conditions.${key}`, next[key]);
    if (!ok && optimisticConditions?.sheetId === sheetId) {
      optimisticConditions = undefined;
      if (currentSheet?.id === sheetId) renderSettingsNow(currentSheet);
    }
  }

  function characteristicGroup(keys: readonly CocCharacteristicKey[], data: Coc7thSheetData, editing: boolean, canRoll: boolean): HTMLElement {
    const group = el('div', 'coc7th-characteristics');
    for (const key of keys) {
      const row = numericRow(COC_CHARACTERISTIC_LABELS[key], data.characteristics[key], `characteristics.${key}`, editing);
      if (!editing) attachCheckTrigger(row, 'characteristic', key, canRoll);
      group.append(row);
    }
    return group;
  }

  function portraitBlock(sheet: CharacterSheet, editing: boolean): HTMLElement {
    const block = el('div', 'coc7th-portrait-block');
    const frame = el('div', 'coc7th-portrait-frame');
    frame.append(makeSheetPortrait(
      sheet.portraitAssetId,
      sheet.characterName || 'Персонаж',
      'coc7th-portrait',
      (assetId) => context!.services.assetUrl(assetId),
    ));
    block.append(frame);

    if (editing) {
      const nameInput = el('input', 'coc7th-name-input');
      nameInput.type = 'text';
      nameInput.maxLength = 80;
      nameInput.value = sheet.characterName;
      nameInput.placeholder = 'Имя персонажа';
      nameInput.setAttribute('aria-label', 'Имя персонажа');
      nameInput.addEventListener('change', () => {
        void context!.services.command('sheet:update', { id: sheet.id, changes: { characterName: nameInput.value } });
      });
      block.append(nameInput);

      const actions = el('div', 'coc7th-portrait-actions');
      const pick = el('button', 'secondary coc7th-portrait-button', 'Портрет');
      pick.type = 'button';
      pick.title = 'Выбрать портрет персонажа';
      pick.addEventListener('click', () => {
        context!.services.openSheetAssetPicker({
          currentAssetId: sheet.portraitAssetId,
          select: (assetId) => {
            void context!.services.command('sheet:update', { id: sheet.id, changes: { portraitAssetId: assetId } });
          },
        });
      });
      actions.append(pick);
      if (sheet.portraitAssetId) {
        const clear = el('button', 'secondary danger-text coc7th-portrait-button', 'Убрать');
        clear.type = 'button';
        clear.setAttribute('aria-label', 'Убрать портрет');
        clear.addEventListener('click', () => {
          void context!.services.command('sheet:update', { id: sheet.id, changes: { portraitAssetId: null } });
        });
        actions.append(clear);
      }
      block.append(actions);
    } else {
      block.append(el('div', 'coc7th-nameplate', sheet.characterName || 'Без имени'));
    }
    return block;
  }

  function buildTop(sheet: CharacterSheet, data: Coc7thSheetData, options: SystemSheetRenderOptions): HTMLElement {
    const editing = options.editing;
    const canQuickEdit = options.canEdit;
    const canRoll = options.canRoll && !editing;
    const top = el('section', 'coc7th-top');
    const heading = el('div', 'coc7th-top-heading');
    heading.append(el('h3', 'coc7th-top-title', 'Характеристики'));
    top.append(heading);

    const grid = el('div', 'coc7th-top-grid');

    const left = el('div', 'coc7th-top-col coc7th-top-col-left');
    left.append(characteristicGroup(['str', 'con', 'siz'], data, editing, canRoll));
    left.append(parametersPanel(data, canQuickEdit, canRoll));

    const center = el('div', 'coc7th-top-col coc7th-top-col-center');
    center.append(characteristicGroup(['int', 'pow'], data, editing, canRoll));
    center.append(portraitBlock(sheet, editing));

    const right = el('div', 'coc7th-top-col coc7th-top-col-right');
    right.append(characteristicGroup(['dex', 'app', 'edu'], data, editing, canRoll));
    right.append(sanityPanel(data, canQuickEdit, canRoll));

    grid.append(left, center, right);
    top.append(grid);
    return top;
  }

  /**
   * Opens the add/update/remove flow for rows stored in `customSkills`. The
   * standard CoC columns stay immutable; only the third column gains these
   * additional rows and the add button.
   */
  function customSkillRow(skill: CocCustomSkill, editing: boolean, canRoll: boolean): HTMLElement {
    const row = el('li', `coc7th-skill-row coc7th-custom-skill-row${editing ? ' is-editing' : ''}`);
    const label = skill.name.trim() || 'Без названия';
    if (!editing) {
      const name = el('span', `coc7th-skill-name${skill.name.trim() ? '' : ' is-empty'}`, label);
      name.title = label;
      row.append(name);
      row.append(el('span', `coc7th-skill-value${skill.value === null ? ' is-empty' : ''}`, displayValue(skill.value)));
      attachCheckTrigger(row, 'custom-skill', skill.id, canRoll);
      return row;
    }

    const name = el('input', 'coc7th-input coc7th-skill-name-input');
    name.type = 'text';
    name.maxLength = COC_CUSTOM_SKILL_NAME_MAX;
    name.value = skill.name;
    name.placeholder = 'Название';
    name.title = 'Название навыка';
    name.setAttribute('aria-label', `Название навыка «${label}»`);
    name.addEventListener('change', () => void commit(`customSkills.${skill.id}.name`, name.value));
    name.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        name.blur();
      } else if (event.key === 'Escape') {
        name.value = skill.name;
        name.blur();
      }
    });

    const value = numericInput(`Значение навыка «${label}»`, skill.value, `customSkills.${skill.id}.value`);

    const remove = el('button', 'coc7th-skill-remove', '×');
    remove.type = 'button';
    remove.title = 'Удалить навык';
    remove.setAttribute('aria-label', `Удалить навык «${label}»`);
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      const ok = await commit(`customSkills.${skill.id}.remove`, true);
      if (!ok) remove.disabled = false;
    });

    row.append(name, value, remove);
    return row;
  }

  function customSkillAddButton(): HTMLButtonElement {
    const button = el('button', 'coc7th-add-skill', '+ Добавить навык');
    button.type = 'button';
    button.addEventListener('click', async () => {
      button.disabled = true;
      const ok = await commit('customSkills.add', { name: '', value: null });
      if (!ok) button.disabled = false;
    });
    return button;
  }

  function buildSkills(data: Coc7thSheetData, editing: boolean, canRoll: boolean): HTMLElement {
    const section = el('section', 'coc7th-skills');
    const grid = el('div', 'coc7th-skills-grid');
    COC_SKILL_COLUMNS.forEach((column, index) => {
      const list = el('ol', 'coc7th-skill-column');
      for (const skill of column) {
        const row = el('li', 'coc7th-skill-row');
        const name = el('span', 'coc7th-skill-name', skill.label);
        name.title = skill.label;
        row.append(name);
        const value = data.skills[skill.key];
        if (editing) row.append(numericInput(skill.label, value, `skills.${skill.key}`));
        else {
          row.append(el('span', `coc7th-skill-value${value === null ? ' is-empty' : ''}`, displayValue(value)));
          attachCheckTrigger(row, 'skill', skill.key, canRoll);
        }
        list.append(row);
      }

      if (index === COC_SKILL_COLUMNS.length - 1) {
        const group = el('div', 'coc7th-skill-column-group');
        for (const skill of data.customSkills) list.append(customSkillRow(skill, editing, canRoll));
        group.append(list);
        if (editing) group.append(customSkillAddButton());
        grid.append(group);
      } else {
        grid.append(list);
      }
    });
    section.append(grid);
    return section;
  }

  function tabPanel(tab: CocTab, content: HTMLElement): HTMLElement {
    const panelRoot = el('div', 'coc7th-tab-panel');
    panelRoot.dataset.tab = tab;
    panelRoot.append(content);
    return panelRoot;
  }

  function placeholderTab(): HTMLElement {
    const note = el('div', 'coc7th-placeholder');
    note.append(el('span', 'coc7th-placeholder-glyph', '✶'));
    note.append(el('p', 'coc7th-placeholder-text', 'Раздел находится в разработке'));
    return note;
  }

  function applyTab(next: CocTab, restoreScroll: boolean): void {
    activeTab = next;
    for (const [id, button] of tabButtons) {
      const active = id === next;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    }
    for (const [id, panelRoot] of tabPanels) panelRoot.hidden = id !== next;
    if (restoreScroll && tabBody && currentSheet) {
      tabBody.scrollTop = scrollPositions.get(scrollKey(currentSheet.id, next)) ?? 0;
    }
  }

  function selectTab(next: CocTab): void {
    if (next === activeTab) return;
    if (tabBody && currentSheet) {
      scrollPositions.set(scrollKey(currentSheet.id, activeTab), tabBody.scrollTop);
    }
    applyTab(next, true);
  }

  function buildTabs(): HTMLElement {
    const bar = el('div', 'coc7th-tabs');
    bar.setAttribute('role', 'tablist');
    bar.setAttribute('aria-label', 'Разделы листа персонажа');
    for (const tabInfo of COC_TABS) {
      const button = el('button', 'coc7th-tab');
      button.type = 'button';
      button.textContent = tabInfo.label;
      button.dataset.tab = tabInfo.id;
      button.setAttribute('role', 'tab');
      button.addEventListener('click', () => selectTab(tabInfo.id));
      bar.append(button);
      tabButtons.set(tabInfo.id, button);
    }
    return bar;
  }

  function buildTabBody(data: Coc7thSheetData, options: SystemSheetRenderOptions): HTMLElement {
    const body = el('div', 'coc7th-tab-body');
    body.addEventListener('scroll', () => {
      if (currentSheet) scrollPositions.set(scrollKey(currentSheet.id, activeTab), body.scrollTop);
    });

    const skills = tabPanel('skills', buildSkills(data, options.editing, options.canRoll && !options.editing));
    const combat = tabPanel('combat', placeholderTab());
    const gear = tabPanel('gear', placeholderTab());
    const notes = tabPanel('notes', placeholderTab());
    for (const entry of [skills, combat, gear, notes]) {
      body.append(entry);
      tabPanels.set(entry.dataset.tab as CocTab, entry);
    }
    return body;
  }

  function renderError(message: string): void {
    const box = el('div', 'coc7th-sheet coc7th-sheet-error');
    box.append(el('p', 'panel-note error-text', message));
    context!.elements.sheet.append(box);
    sheetRoot = box;
  }

  /* -------------------------------- render -------------------------------- */

  function renderSheet(sheet: CharacterSheet, options: SystemSheetRenderOptions): void {
    if (!context) return;
    if (currentSheet && tabBody) {
      scrollPositions.set(scrollKey(currentSheet.id, activeTab), tabBody.scrollTop);
    }
    if (currentSheet?.id !== sheet.id) {
      activeTab = 'skills';
    }
    currentSheet = sheet;
    removeRoot();

    let data: Coc7thSheetData;
    try {
      data = parseCoc7thSheetData(sheet.systemData);
    } catch (error) {
      renderError(error instanceof Error ? error.message : 'Не удалось открыть лист CoC-7th.');
      return;
    }

    const container = el('div', 'coc7th-sheet');
    container.classList.toggle('is-editing', options.editing);
    container.append(buildTop(sheet, data, options));
    container.append(buildTabs());
    const body = buildTabBody(data, options);
    tabBody = body;
    container.append(body);
    context.elements.sheet.append(container);
    sheetRoot = container;
    applyTab(activeTab, true);
    // A quick edit or a WebSocket update may change the pending check value
    // while the roll window is open.
    syncRollControls();
  }

  return {
    ownsProfile: true,

    mount(nextContext) {
      context = nextContext;
      controls = buildRollControls();
      nextContext.elements.rollControlsHome.append(controls);
    },

    dispose() {
      removeRoot();
      controls?.remove();
      controls = undefined;
      difficultyInput = undefined;
      hint = undefined;
      caption = undefined;
      modifierButtons = [];
      selectedModifier = 0;
      pendingCheckActive = false;
      pendingCheckKey = undefined;
      context?.elements.sheetSettings.replaceChildren();
      optimisticConditions = undefined;
      settingsOptions = { canEdit: false };
      scrollPositions.clear();
      currentSheet = undefined;
      activeTab = 'skills';
      context = undefined;
    },

    renderSheetSettings(sheet, options) {
      settingsOptions = options;
      renderSettingsNow(sheet);
    },

    renderRollControls() {
      // The sheet check payload is owned by the core; sync the difficulty and
      // the submit mode every time the shared window changes owner.
      syncRollControls();
    },

    renderSheet,

    renderRollEntry(roll: DiceRollEntry) {
      return renderRollCard(roll);
    },
  };
}

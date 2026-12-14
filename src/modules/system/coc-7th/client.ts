import type { CharacterSheet, CocAttackDetails, CocCheckKind, DiceRollEntry } from '../../../shared/board.js';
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
  COC_SKILL_LABELS,
  COC_SPELL_COST_MAX,
  COC_SPELL_NAME_MAX,
  COC_SPELL_SUMMARY_MAX,
  COC_SPELL_TEXT_MAX,
  COC_WEAPON_DAMAGE_MAX,
  COC_WEAPON_MALFUNCTION_MAX,
  COC_WEAPON_NAME_MAX,
  COC_WEAPON_RANGE_MAX,
  COC_WEAPON_RATE_MAX,
  COC_WEAPON_SPECIAL_MAX,
  COC_WEAPON_SUMMARY_MAX,
  COC_WEAPON_TEXT_MAX,
  type Coc7thSheetData,
  type CocCharacteristicKey,
  type CocConditionKey,
  type CocConditions,
  type CocCustomSkill,
  type CocPair,
  type CocSpell,
  type CocWeapon,
  parseCoc7thSheetData,
} from './schema.js';
import {
  cocBaseSanity,
  cocBuildLabel,
  cocDamageBonus,
  cocInsanityThreshold,
  cocSpeed,
} from './derived.js';
import { cocDamageGroupLabel } from './damage.js';
import { resolveCocCheck } from './checks.js';
import { sheetFocusHash } from '../../../shared/sheet-links.js';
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
  /** Local combat UI state; it survives re-renders but not a sheet switch. */
  let combatView: 'weapons' | 'spells' = 'weapons';
  let openCombatCard: { kind: 'weapon' | 'spell'; id: string } | undefined;
  let ageEditorOpen = false;
  let submitRollButton: HTMLButtonElement | undefined;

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
      const attack = pending.extras?.cocAttack === true;
      difficultyInput.title = attack
        ? 'Сложность берётся из навыка выбранного оружия.'
        : 'Сложность берётся из выбранного показателя листа.';
      if (hint) {
        hint.textContent = attack
          ? 'Сложность равна значению навыка владения оружием.'
          : 'Сложность берётся из выбранного показателя листа.';
      }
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
    if (submitRollButton) {
      submitRollButton.textContent = context?.services.getPendingRoll()?.check?.extras?.cocAttack === true
        ? 'Атаковать'
        : 'Бросить d100';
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
      if (pending.extras?.cocAttack === true) {
        const unarmed = pending.extras.cocUnarmed === true;
        const weaponId = pending.extras.cocWeaponId;
        if (!unarmed && typeof weaponId !== 'string') {
          context.services.message('Не удалось определить оружие — атака недоступна.', true);
          return;
        }
        void context.services.command('dice:coc:attack', {
          sheetId: currentSheet.id,
          modifier: selectedModifier,
          ...(unarmed ? { unarmed: true } : { weaponId }),
        });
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

    submitRollButton = el('button', 'coc-roll-submit', 'Бросить d100');
    submitRollButton.type = 'button';
    submitRollButton.addEventListener('click', submitRoll);
    section.append(submitRollButton);
    syncRollControls();
    return section;
  }

  function rollValuesBlock(details: NonNullable<DiceRollEntry['cocRoll']>): HTMLElement {
    const block = el('div', 'coc-roll-values-block');
    if (details.rolls.length > 1) {
      block.append(el('div', 'coc-roll-values', `Результаты: ${details.rolls.join(', ')}`));
      const selected = el('div', 'coc-roll-selected');
      selected.append(document.createTextNode('Выбрано: '));
      selected.append(el('strong', '', String(details.selected)));
      block.append(selected);
    } else {
      block.append(el('div', 'coc-roll-values', `d100: ${details.selected}`));
    }
    return block;
  }

  function damageGroupsLine(groups: readonly { count: number; sides: number; values: readonly number[] }[]): string {
    if (!groups.length) return '';
    return groups
      .map((group) => `${cocDamageGroupLabel(group)}: ${group.values.join(' + ')}`)
      .join('; ');
  }

  function renderAttackCard(attack: CocAttackDetails, details: NonNullable<DiceRollEntry['cocRoll']>, roll: DiceRollEntry): HTMLElement {
    const card = el('div', `coc-roll-card coc-attack-card is-${details.degree}`);
    const head = el('div', 'coc-roll-card-head');
    head.append(el('span', 'coc-roll-badge', 'Атака d100'));
    head.append(el('span', 'coc-roll-degree', COC_DEGREE_LABELS[details.degree]));
    card.append(head);

    const weaponRow = el('div', 'coc-attack-weapon-row');
    weaponRow.append(el('span', 'coc-attack-label', 'Оружие'));
    if (attack.weaponId && roll.characterId) {
      const link = el('a', 'coc-attack-weapon', attack.weaponName);
      link.href = `#${sheetFocusHash(roll.characterId, 'weapons', attack.weaponId)}`;
      link.title = 'Открыть карточку оружия';
      weaponRow.append(link);
    } else {
      weaponRow.append(el('strong', 'coc-attack-weapon', attack.weaponName));
    }
    card.append(weaponRow);

    const meta = el('dl', 'coc-roll-meta');
    const metaRow = (label: string, value: string): HTMLElement => {
      const row = el('div');
      row.append(el('dt', '', label), el('dd', '', value));
      return row;
    };
    meta.append(metaRow('Навык', attack.skill.name));
    meta.append(metaRow('Сложность', String(details.difficulty)));
    meta.append(metaRow(
      details.modifier > 0 ? 'Бонус' : details.modifier < 0 ? 'Штраф' : 'Модификатор',
      cocModifierLabel(details.modifier),
    ));
    card.append(meta);
    card.append(rollValuesBlock(details));

    const damage = attack.damage;
    const box = el('div', 'coc-attack-damage');
    const damageHead = el('div', 'coc-attack-damage-head');
    damageHead.append(el('span', 'coc-attack-label', 'Урон'));
    damageHead.append(el('strong', 'coc-attack-total', `${damage.total}`));
    box.append(damageHead);

    const baseGroups = damageGroupsLine(damage.groups);
    const baseLine = el('div', 'coc-attack-damage-line');
    baseLine.append(el('span', '', `Формула: ${damage.formula || '—'}`));
    box.append(baseLine);
    if (baseGroups) {
      const line = el('div', 'coc-attack-damage-line');
      line.append(el('span', '', baseGroups));
      if (damage.flat !== 0) line.append(el('span', 'coc-attack-flat', damage.flat > 0 ? `+${damage.flat}` : `−${Math.abs(damage.flat)}`));
      box.append(line);
    } else if (damage.flat !== 0) {
      box.append(el('div', 'coc-attack-damage-line', damage.flat > 0 ? `+${damage.flat}` : `−${Math.abs(damage.flat)}`));
    }

    const dbModeLabel = damage.bonus.mode === 'full' ? 'полный' : damage.bonus.mode === 'half' ? 'половинчатый' : 'не применяется';
    const bonusLine = el('div', 'coc-attack-damage-line');
    bonusLine.append(el('span', '', `Бонус к урону (${dbModeLabel}): ${damage.bonus.label}`));
    const bonusGroups = damageGroupsLine(damage.bonus.groups);
    if (bonusGroups) bonusLine.append(el('span', 'coc-attack-flat', bonusGroups));
    box.append(bonusLine);
    if (damage.bonus.flat !== 0) {
      box.append(el('div', 'coc-attack-damage-line', `Плоское слагаемое бонуса: ${damage.bonus.flat > 0 ? `+${damage.bonus.flat}` : `−${Math.abs(damage.bonus.flat)}`}`));
    }
    card.append(box);
    return card;
  }

  function renderRollCard(roll: DiceRollEntry): HTMLElement | undefined {
    const details = roll.cocRoll;
    if (roll.kind !== 'coc' || !details) return undefined;
    if (details.attack) return renderAttackCard(details.attack, details, roll);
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
    card.append(rollValuesBlock(details));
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
    const physical = settingsGroup('Физическое состояние', 'physical');
    const physicalButtons = el('div', 'coc-settings-state-buttons');
    physicalButtons.append(
      conditionButton(sheet.id, 'wounded', 'Рана', conditions.wounded, 'physical', canEdit),
      conditionButton(sheet.id, 'dying', 'Умирает', conditions.dying, 'physical', canEdit),
    );
    physical.append(physicalButtons);

    const mental = settingsGroup('Ментальное состояние', 'mental');
    const mentalButtons = el('div', 'coc-settings-state-buttons');
    mentalButtons.append(
      conditionButton(sheet.id, 'temporaryInsanity', 'Временное безумие', conditions.temporaryInsanity, 'mental', canEdit),
      conditionButton(sheet.id, 'indefiniteInsanity', 'Безумие', conditions.indefiniteInsanity, 'mental', canEdit),
    );
    mental.append(mentalButtons);
    states.append(physical, mental);

    const derived = el('div', 'coc-settings-derived');
    const derivedRow = el('div', 'coc-settings-derived-row');
    const bonus = cocDamageBonus(data);
    const bonusValue = bonus.kind === 'ok' ? bonus.bonus.label : bonus.kind === 'invalid' ? 'Недопустимо' : '—';
    const bonusHint = bonus.kind === 'ok'
      ? `Сила + Телосложение = ${bonus.bonus.sum}; значение рассчитывается автоматически.`
      : bonus.kind === 'invalid'
        ? 'Сумма Силы и Телосложения должна быть не меньше 2.'
        : 'Заполните Силу и Телосложение на листе.';
    const buildValue = bonus.kind === 'ok' ? cocBuildLabel(bonus.bonus.build) : '—';
    derivedRow.append(
      settingsValueBlock('Бонус к Урону', bonusValue, bonusHint),
      settingsValueBlock('Комплекция', buildValue, bonusHint),
    );

    const bottom = el('div', 'coc-settings-bottom');
    const special = el('section', 'coc-settings-special');
    special.append(el('span', 'coc-settings-special-title', 'Особое'));
    special.append(el('div', 'coc-settings-special-body'));

    const side = el('div', 'coc-settings-side');
    const speed = cocSpeed(data);
    side.append(
      settingsValueBlock(
        'Скорость',
        speed === null ? '—' : String(speed.total),
        speed === null
          ? 'Заполните Ловкость, Силу и Телосложение на листе.'
          : `Базовая скорость ${speed.base}, штраф за возраст −${speed.penalty}.`,
      ),
    );
    side.append(settingsEditableBlock(
      'Возраст',
      data.age,
      'age',
      canEdit,
      'Возраст влияет только на Скорость: с 40 лет по −1 за каждое десятилетие, максимум −5.',
    ));
    const baseSanity = cocBaseSanity(data);
    side.append(settingsEditableBlock(
      'Базовый Рассудок',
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

  /* ------------------------------- combat -------------------------------- */

  function weaponSkillName(data: Coc7thSheetData, weapon: CocWeapon): string {
    if (!weapon.skillKey) return '—';
    if (weapon.skillKind === 'custom-skill') {
      const skill = data.customSkills.find((entry) => entry.id === weapon.skillKey);
      return skill ? (skill.name.trim() || 'Пользовательский навык') : '—';
    }
    return (COC_SKILL_LABELS as Record<string, string>)[weapon.skillKey] ?? '—';
  }

  /** Opening the shared d100 window is the only attack path; the server re-resolves it. */
  function openAttack(weapon?: CocWeapon): void {
    if (!context || !currentSheet) return;
    const data = currentData();
    if (!data) return;
    const ref = weapon
      ? (weapon.skillKey ? { kind: weapon.skillKind, key: weapon.skillKey } : null)
      : { kind: 'skill' as const, key: 'fighting_brawl' };
    if (!ref) {
      context.services.message('У оружия не выбран навык — атака недоступна.', true);
      return;
    }
    const resolved = resolveCocCheck(data, ref);
    if (!resolved) {
      context.services.message(
        weapon
          ? 'У выбранного навыка нет корректного значения — атака недоступна.'
          : 'У навыка «Ближний бой(драка)» нет значения — атака недоступна.',
        true,
      );
      return;
    }
    context.services.openCheck(currentSheet, {
      kind: resolved.kind,
      key: resolved.key,
      name: resolved.name,
      difficulty: resolved.value,
      extras: weapon
        ? { cocAttack: true, cocWeaponId: weapon.id }
        : { cocAttack: true, cocUnarmed: true },
    });
  }

  function postSpellReference(spell: CocSpell): void {
    if (!context || !currentSheet) return;
    void context.services.command('sheet:coc:reference', {
      sheetId: currentSheet.id,
      kind: 'spell',
      id: spell.id,
    });
  }

  function selectCombatView(view: 'weapons' | 'spells'): void {
    combatView = view;
    context?.services.renderSheet();
  }

  function showCombatCard(kind: 'weapon' | 'spell', id: string): void {
    openCombatCard = { kind, id };
    context?.services.renderSheet();
  }

  function closeCombatCard(): void {
    openCombatCard = undefined;
    context?.services.renderSheet();
  }

  function openAgeEditor(): void {
    ageEditorOpen = true;
    context?.services.renderSheet();
  }

  function closeAgeEditor(): void {
    ageEditorOpen = false;
    context?.services.renderSheet();
  }

  function quickAccessItems(data: Coc7thSheetData): Array<{
    kind: 'unarmed' | 'weapon' | 'spell';
    id: string;
    name: string;
    tag: string;
  }> {
    const items: Array<{ kind: 'unarmed' | 'weapon' | 'spell'; id: string; name: string; tag: string }> = [
      { kind: 'unarmed', id: 'unarmed', name: 'Безоружен', tag: 'Ближний бой(драка)' },
    ];
    for (const entry of data.quickAccess) {
      if (entry.kind === 'weapon') {
        const weapon = data.weapons.find((item) => item.id === entry.id);
        if (!weapon) continue;
        items.push({ kind: 'weapon', id: weapon.id, name: weapon.name.trim() || 'Оружие без названия', tag: weapon.kind === 'ranged' ? 'Стрелковое' : 'Рукопашное' });
      } else {
        const spell = data.spells.find((item) => item.id === entry.id);
        if (!spell) continue;
        items.push({ kind: 'spell', id: spell.id, name: spell.name.trim() || 'Без названия', tag: 'Заклинание' });
      }
    }
    return items;
  }

  function combatSwitch(active: 'weapons' | 'spells'): HTMLElement {
    const bar = el('div', 'coc7th-combat-switch');
    bar.setAttribute('role', 'tablist');
    bar.setAttribute('aria-label', 'Оружие и магия');
    const makeButton = (view: 'weapons' | 'spells', label: string): HTMLButtonElement => {
      const button = el('button', 'coc7th-combat-switch-button', label);
      button.type = 'button';
      button.dataset.view = view;
      button.classList.toggle('is-active', view === active);
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(view === active));
      button.addEventListener('click', () => selectCombatView(view));
      return button;
    };
    bar.append(makeButton('weapons', 'Оружие'), makeButton('spells', 'Магия'));
    return bar;
  }

  function quickAccessPanel(data: Coc7thSheetData, editing: boolean, canEdit: boolean): HTMLElement {
    const section = el('section', 'coc7th-quick-access');
    const head = el('div', 'coc7th-quick-access-head');
    head.append(el('h4', 'coc7th-section-title', 'Быстрый доступ'));

    const speed = cocSpeed(data);
    const speedNode = el(canEdit ? 'button' : 'div', 'coc7th-speed');
    if (speedNode instanceof HTMLButtonElement) {
      speedNode.type = 'button';
      speedNode.title = 'Изменить возраст персонажа';
      speedNode.addEventListener('click', () => openAgeEditor());
    } else {
      speedNode.title = 'Рассчитывается по Ловкости, Силе, Телосложению и возрасту.';
    }
    speedNode.append(el('span', 'coc7th-speed-label', 'Скорость'));
    speedNode.append(el('strong', `coc7th-speed-value${speed === null ? ' is-empty' : ''}`, speed === null ? '—' : String(speed.total)));
    if (speed) speedNode.append(el('span', 'coc7th-speed-detail', `база ${speed.base} · возраст ${speed.penalty > 0 ? `−${speed.penalty}` : '0'}`));
    head.append(speedNode);
    section.append(head);

    const list = el('div', 'coc7th-quick-list');
    for (const item of quickAccessItems(data)) {
      const row = el('div', `coc7th-quick-item is-${item.kind}`);
      const name = el('button', 'coc7th-quick-name', item.name);
      name.type = 'button';
      const label = item.name;
      if (editing) {
        name.title = item.kind === 'unarmed' ? 'Безоружная атака доступна вне режима редактирования' : 'Открыть карточку';
        name.addEventListener('click', () => {
          if (item.kind === 'unarmed') return;
          showCombatCard(item.kind === 'weapon' ? 'weapon' : 'spell', item.id);
        });
      } else if (item.kind === 'unarmed') {
        name.title = 'Атаковать без оружия';
        name.addEventListener('click', () => openAttack());
      } else if (item.kind === 'weapon') {
        name.title = 'Атаковать оружием';
        name.addEventListener('click', () => {
          const weapon = currentData()?.weapons.find((entry) => entry.id === item.id);
          if (weapon) openAttack(weapon);
        });
      } else {
        name.title = 'Показать карточку заклинания в истории';
        name.addEventListener('click', () => {
          const spell = currentData()?.spells.find((entry) => entry.id === item.id);
          if (spell) postSpellReference(spell);
        });
      }
      name.setAttribute('aria-label', `${label}: ${item.kind === 'spell' ? 'карточка' : 'атака'}`);
      const tag = el('span', 'coc7th-quick-tag', item.tag);
      row.append(name, tag);
      if (editing && item.kind !== 'unarmed') {
        const remove = el('button', 'coc7th-quick-remove', '×');
        remove.type = 'button';
        remove.title = 'Убрать из быстрого доступа';
        remove.setAttribute('aria-label', `Убрать «${label}» из быстрого доступа`);
        remove.addEventListener('click', () => {
          void commit('quickAccess.remove', { kind: item.kind, id: item.id });
        });
        row.append(remove);
      }
      list.append(row);
    }
    section.append(list);
    section.append(el('p', 'coc7th-quick-note', editing
      ? 'Добавляйте и убирайте элементы из карточек. «Безоружен» присутствует всегда.'
      : 'Нажмите на название, чтобы атаковать или показать карточку заклинания.'));
    return section;
  }

  function combatTable(headers: readonly string[]): { table: HTMLTableElement; body: HTMLTableSectionElement } {
    const table = el('table', 'coc7th-combat-table');
    const head = el('thead');
    const headRow = el('tr');
    for (const header of headers) headRow.append(el('th', '', header));
    head.append(headRow);
    const body = el('tbody');
    table.append(head, body);
    return { table, body };
  }

  function nameCell(name: string, editing: boolean, field: string, canRoll: boolean, attack: () => void, maxLength: number): HTMLTableCellElement {
    const cell = el('td', 'coc7th-combat-name-cell');
    const label = name.trim() || 'Без названия';
    if (editing) {
      const input = el('input', 'coc7th-input coc7th-combat-name-input');
      input.type = 'text';
      input.maxLength = maxLength;
      input.value = name;
      input.placeholder = 'Название';
      input.setAttribute('aria-label', 'Название');
      input.addEventListener('change', () => void commit(field, input.value));
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
        else if (event.key === 'Escape') { input.value = name; input.blur(); }
      });
      cell.append(input);
      return cell;
    }
    if (!canRoll) {
      cell.append(el('span', 'coc7th-combat-name', label));
      return cell;
    }
    const button = el('button', 'coc7th-combat-name coc7th-rollable', label);
    button.type = 'button';
    button.title = 'Атаковать';
    button.addEventListener('click', attack);
    cell.append(button);
    return cell;
  }

  function descriptionCell(summary: string, open: () => void): HTMLTableCellElement {
    const cell = el('td', 'coc7th-combat-description-cell');
    const button = el('button', 'coc7th-combat-description', summary.trim() || 'Открыть карточку');
    button.type = 'button';
    button.title = 'Открыть карточку';
    button.addEventListener('click', open);
    cell.append(button);
    return cell;
  }

  function buildWeapons(data: Coc7thSheetData, editing: boolean, canRoll: boolean): HTMLElement {
    const wrapper = el('section', 'coc7th-combat-section');
    const { table, body } = combatTable(['Название', 'Тип', 'Навык', 'Урон', 'Описание']);
    table.classList.add('coc7th-weapons-table');
    for (const weapon of data.weapons) {
      const row = el('tr', 'coc7th-combat-row');
      row.append(
        nameCell(weapon.name, editing, `weapons.${weapon.id}.name`, canRoll, () => openAttack(weapon), COC_WEAPON_NAME_MAX),
        el('td', 'coc7th-combat-type', weapon.kind === 'ranged' ? 'Стрелковое' : 'Рукопашное'),
        el('td', 'coc7th-combat-skill', weaponSkillName(data, weapon)),
        el('td', 'coc7th-combat-damage', weapon.damage.trim() || '—'),
        descriptionCell(weapon.summary, () => showCombatCard('weapon', weapon.id)),
      );
      body.append(row);
    }
    if (!data.weapons.length) {
      const row = el('tr', 'coc7th-combat-empty');
      const cell = el('td', '', 'Оружие ещё не добавлено.');
      cell.colSpan = 5;
      row.append(cell);
      body.append(row);
    }
    wrapper.append(table);
    if (editing) {
      const add = el('button', 'coc7th-combat-add', '+ Добавить оружие');
      add.type = 'button';
      add.addEventListener('click', async () => {
        add.disabled = true;
        const ok = await commit('weapons.add', {});
        if (!ok) add.disabled = false;
      });
      wrapper.append(add);
    }
    return wrapper;
  }

  function buildSpells(data: Coc7thSheetData, editing: boolean, canEdit: boolean): HTMLElement {
    const wrapper = el('section', 'coc7th-combat-section');
    const { table, body } = combatTable(['Название', 'Цена', 'Краткое описание']);
    table.classList.add('coc7th-spells-table');
    for (const spell of data.spells) {
      const row = el('tr', 'coc7th-combat-row');
      const nameCellNode = el('td', 'coc7th-combat-name-cell');
      if (editing) {
        const input = el('input', 'coc7th-input coc7th-combat-name-input');
        input.type = 'text';
        input.maxLength = COC_SPELL_NAME_MAX;
        input.value = spell.name;
        input.placeholder = 'Название';
        input.setAttribute('aria-label', 'Название заклинания');
        input.addEventListener('change', () => void commit(`spells.${spell.id}.name`, input.value));
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
          else if (event.key === 'Escape') { input.value = spell.name; input.blur(); }
        });
        nameCellNode.append(input);
      } else if (canEdit) {
        const button = el('button', 'coc7th-combat-name coc7th-rollable', spell.name.trim() || 'Без названия');
        button.type = 'button';
        button.title = 'Показать карточку заклинания в истории';
        button.addEventListener('click', () => postSpellReference(spell));
        nameCellNode.append(button);
      } else {
        nameCellNode.append(el('span', 'coc7th-combat-name', spell.name.trim() || 'Без названия'));
      }
      row.append(
        nameCellNode,
        el('td', 'coc7th-combat-cost', spell.cost.trim() || '—'),
        descriptionCell(spell.summary, () => showCombatCard('spell', spell.id)),
      );
      body.append(row);
    }
    if (!data.spells.length) {
      const row = el('tr', 'coc7th-combat-empty');
      const cell = el('td', '', 'Заклинания ещё не добавлены.');
      cell.colSpan = 3;
      row.append(cell);
      body.append(row);
    }
    wrapper.append(table);
    if (editing) {
      const add = el('button', 'coc7th-combat-add', '+ Добавить заклинание');
      add.type = 'button';
      add.addEventListener('click', async () => {
        add.disabled = true;
        const ok = await commit('spells.add', {});
        if (!ok) add.disabled = false;
      });
      wrapper.append(add);
    }
    return wrapper;
  }

  function buildCombat(data: Coc7thSheetData, options: SystemSheetRenderOptions): HTMLElement {
    const editing = options.editing && options.canEdit;
    const canRoll = options.canRoll && !options.editing;
    const section = el('section', 'coc7th-combat');
    section.append(quickAccessPanel(data, editing, options.canEdit));
    section.append(combatSwitch(combatView));
    section.append(combatView === 'weapons'
      ? buildWeapons(data, editing, canRoll)
      : buildSpells(data, editing, options.canEdit));
    return section;
  }

  /* ---------------------------- combat cards ------------------------------ */

  function cardTextField(
    label: string,
    value: string,
    field: string,
    editable: boolean,
    maxLength: number,
    multiline = false,
  ): HTMLElement {
    const block = el('label', 'coc7th-card-field');
    block.append(el('span', 'coc7th-card-label', label));
    if (!editable) {
      block.append(el('p', `coc7th-card-value${value ? '' : ' is-empty'}`, value || '—'));
      return block;
    }
    if (multiline) {
      const textarea = el('textarea', 'coc7th-card-textarea');
      textarea.rows = 3;
      textarea.maxLength = maxLength;
      textarea.value = value;
      textarea.placeholder = '—';
      textarea.addEventListener('change', () => void commit(field, textarea.value));
      block.append(textarea);
    } else {
      const input = el('input', 'coc7th-input');
      input.type = 'text';
      input.maxLength = maxLength;
      input.value = value;
      input.placeholder = '—';
      input.addEventListener('change', () => void commit(field, input.value));
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
        else if (event.key === 'Escape') { input.value = value; input.blur(); }
      });
      block.append(input);
    }
    return block;
  }

  function cardNumberField(label: string, value: number | null, field: string, editable: boolean): HTMLElement {
    const block = el('label', 'coc7th-card-field');
    block.append(el('span', 'coc7th-card-label', label));
    if (!editable) {
      block.append(el('p', `coc7th-card-value${value === null ? ' is-empty' : ''}`, displayValue(value)));
      return block;
    }
    const input = el('input', 'coc7th-input');
    input.type = 'number';
    input.inputMode = 'numeric';
    input.min = '0';
    input.max = String(MAX_VALUE);
    input.step = '1';
    input.value = value === null ? '' : String(value);
    input.placeholder = '—';
    input.addEventListener('change', () => {
      const raw = input.value.trim();
      if (!raw) {
        void commit(field, null);
        return;
      }
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_VALUE) {
        context?.services.message(`Значение должно быть целым числом от 0 до ${MAX_VALUE} или пустым.`, true);
        input.value = value === null ? '' : String(value);
        return;
      }
      void commit(field, parsed);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
      else if (event.key === 'Escape') { input.value = value === null ? '' : String(value); input.blur(); }
    });
    block.append(input);
    return block;
  }

  function cardSelect(label: string, value: string, options: ReadonlyArray<{ value: string; label: string }>, field: string, editable: boolean): HTMLElement {
    const block = el('label', 'coc7th-card-field');
    block.append(el('span', 'coc7th-card-label', label));
    if (!editable) {
      block.append(el('p', 'coc7th-card-value', options.find((option) => option.value === value)?.label ?? '—'));
      return block;
    }
    const select = el('select', 'coc7th-input');
    for (const option of options) {
      const node = el('option', '', option.label);
      node.value = option.value;
      select.append(node);
    }
    select.value = value;
    select.addEventListener('change', () => void commit(field, select.value));
    block.append(select);
    return block;
  }

  function cardImage(
    currentAssetId: string | null,
    editable: boolean,
    onSelect: (assetId: string | null) => void,
    alt: string,
  ): HTMLElement {
    const block = el('div', 'coc7th-card-image');
    if (currentAssetId) {
      const image = el('img', 'coc7th-card-image-preview');
      image.src = context!.services.assetUrl(currentAssetId);
      image.alt = alt;
      block.append(image);
    } else {
      block.append(el('div', 'coc7th-card-image-empty', 'Нет изображения'));
    }
    if (editable) {
      const actions = el('div', 'coc7th-card-image-actions');
      const pick = el('button', 'secondary', currentAssetId ? 'Заменить' : 'Изображение');
      pick.type = 'button';
      pick.addEventListener('click', () => context!.services.openSheetAssetPicker({
        currentAssetId,
        select: onSelect,
      }));
      actions.append(pick);
      if (currentAssetId) {
        const clear = el('button', 'secondary danger-text', 'Убрать');
        clear.type = 'button';
        clear.addEventListener('click', () => onSelect(null));
        actions.append(clear);
      }
      block.append(actions);
    }
    return block;
  }

  function quickAccessToggle(data: Coc7thSheetData, kind: 'weapon' | 'spell', id: string, editable: boolean): HTMLElement | undefined {
    if (!editable) return undefined;
    const active = data.quickAccess.some((entry) => entry.kind === kind && entry.id === id);
    const button = el('button', `secondary coc7th-card-quick${active ? ' is-active' : ''}`, active ? 'Убрать из быстрого доступа' : 'В быстрый доступ');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(active));
    button.addEventListener('click', () => {
      void commit(active ? 'quickAccess.remove' : 'quickAccess.add', { kind, id });
    });
    return button;
  }

  function weaponSkillField(weapon: CocWeapon, data: Coc7thSheetData, editable: boolean): HTMLElement {
    if (!editable) {
      const block = el('div', 'coc7th-card-field');
      block.append(el('span', 'coc7th-card-label', 'Навык'));
      block.append(el('p', 'coc7th-card-value', weaponSkillName(data, weapon)));
      return block;
    }
    const block = el('label', 'coc7th-card-field');
    block.append(el('span', 'coc7th-card-label', 'Навык'));
    const select = el('select', 'coc7th-input');
    const empty = el('option', '', '— не выбрано —');
    empty.value = '';
    select.append(empty);
    const standards = el('optgroup');
    standards.label = 'Стандартные навыки';
    for (const [key, label] of Object.entries(COC_SKILL_LABELS)) {
      const option = el('option', '', label);
      option.value = `skill:${key}`;
      standards.append(option);
    }
    select.append(standards);
    if (data.customSkills.length) {
      const custom = el('optgroup');
      custom.label = 'Пользовательские навыки';
      for (const skill of data.customSkills) {
        const option = el('option', '', skill.name.trim() || 'Пользовательский навык');
        option.value = `custom-skill:${skill.id}`;
        custom.append(option);
      }
      select.append(custom);
    }
    select.value = weapon.skillKey ? `${weapon.skillKind}:${weapon.skillKey}` : '';
    select.addEventListener('change', async () => {
      if (!select.value) {
        await commit(`weapons.${weapon.id}.skillKey`, '');
        return;
      }
      const [kind, key] = select.value.split(':', 2);
      await commit(`weapons.${weapon.id}.skillKind`, kind);
      await commit(`weapons.${weapon.id}.skillKey`, key);
    });
    block.append(select);
    return block;
  }

  function weaponCard(data: Coc7thSheetData, weapon: CocWeapon, editable: boolean): HTMLElement {
    const panel = el('div', 'coc7th-card coc7th-weapon-card');
    const header = el('div', 'coc7th-card-head');
    header.append(el('h3', 'coc7th-card-title', weapon.name.trim() || 'Оружие без названия'));
    const close = el('button', 'coc7th-card-close', '×');
    close.type = 'button';
    close.title = 'Закрыть карточку';
    close.setAttribute('aria-label', 'Закрыть карточку');
    close.addEventListener('click', closeCombatCard);
    header.append(close);
    panel.append(header);

    const top = el('div', 'coc7th-card-top');
    top.append(cardImage(
      weapon.imageAssetId,
      editable,
      (assetId) => void commit(`weapons.${weapon.id}.imageAssetId`, assetId),
      `Изображение: ${weapon.name || 'оружие'}`,
    ));
    const short = el('div', 'coc7th-card-short');
    short.append(cardTextField('Название', weapon.name, `weapons.${weapon.id}.name`, editable, COC_WEAPON_NAME_MAX));
    short.append(cardTextField('Краткое описание', weapon.summary, `weapons.${weapon.id}.summary`, editable, COC_WEAPON_SUMMARY_MAX, true));
    top.append(short);
    panel.append(top);

    const grid = el('div', 'coc7th-card-grid');
    grid.append(cardSelect('Тип', weapon.kind, [
      { value: 'melee', label: 'Рукопашное' },
      { value: 'ranged', label: 'Стрелковое' },
    ], `weapons.${weapon.id}.kind`, editable));
    grid.append(weaponSkillField(weapon, data, editable));
    grid.append(cardTextField('Формула урона', weapon.damage, `weapons.${weapon.id}.damage`, editable, COC_WEAPON_DAMAGE_MAX));
    if (weapon.kind === 'melee') {
      grid.append(cardSelect('Бонус к урону', weapon.dbMode, [
        { value: 'full', label: 'Полный' },
        { value: 'half', label: 'Половинчатый' },
        { value: 'none', label: 'Не применяется' },
      ], `weapons.${weapon.id}.dbMode`, editable));
    } else {
      grid.append(cardTextField('Радиус', weapon.range, `weapons.${weapon.id}.range`, editable, COC_WEAPON_RANGE_MAX));
      grid.append(cardTextField('Темп', weapon.rateOfFire, `weapons.${weapon.id}.rateOfFire`, editable, COC_WEAPON_RATE_MAX));
      grid.append(cardTextField('Осечка', weapon.malfunction, `weapons.${weapon.id}.malfunction`, editable, COC_WEAPON_MALFUNCTION_MAX));
      grid.append(cardNumberField('Амуниция (текущая)', weapon.ammoCurrent, `weapons.${weapon.id}.ammoCurrent`, editable));
      grid.append(cardNumberField('Амуниция (максимум)', weapon.ammoMax, `weapons.${weapon.id}.ammoMax`, editable));
    }
    panel.append(grid);

    panel.append(cardTextField('Полное описание', weapon.description, `weapons.${weapon.id}.description`, editable, COC_WEAPON_TEXT_MAX, true));
    panel.append(cardTextField('Особое', weapon.special, `weapons.${weapon.id}.special`, editable, COC_WEAPON_SPECIAL_MAX, true));

    const actions = el('div', 'coc7th-card-actions');
    const quick = quickAccessToggle(data, 'weapon', weapon.id, editable);
    if (quick) actions.append(quick);
    if (editable) {
      const remove = el('button', 'secondary danger-text', 'Удалить оружие');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        if (!window.confirm(`Удалить оружие «${weapon.name.trim() || 'Без названия'}»?`)) return;
        openCombatCard = undefined;
        context?.services.renderSheet();
        const ok = await commit(`weapons.${weapon.id}.remove`, true);
        if (!ok) context?.services.renderSheet();
      });
      actions.append(remove);
    }
    panel.append(actions);
    return panel;
  }

  function spellCard(data: Coc7thSheetData, spell: CocSpell, editable: boolean): HTMLElement {
    const panel = el('div', 'coc7th-card coc7th-spell-card');
    const header = el('div', 'coc7th-card-head');
    header.append(el('h3', 'coc7th-card-title', spell.name.trim() || 'Без названия'));
    const close = el('button', 'coc7th-card-close', '×');
    close.type = 'button';
    close.title = 'Закрыть карточку';
    close.setAttribute('aria-label', 'Закрыть карточку');
    close.addEventListener('click', closeCombatCard);
    header.append(close);
    panel.append(header);

    const top = el('div', 'coc7th-card-top');
    top.append(cardImage(
      spell.imageAssetId,
      editable,
      (assetId) => void commit(`spells.${spell.id}.imageAssetId`, assetId),
      `Изображение: ${spell.name || 'заклинание'}`,
    ));
    const short = el('div', 'coc7th-card-short');
    short.append(cardTextField('Название', spell.name, `spells.${spell.id}.name`, editable, COC_SPELL_NAME_MAX));
    short.append(cardTextField('Краткое описание', spell.summary, `spells.${spell.id}.summary`, editable, COC_SPELL_SUMMARY_MAX, true));
    short.append(cardTextField('Цена', spell.cost, `spells.${spell.id}.cost`, editable, COC_SPELL_COST_MAX));
    top.append(short);
    panel.append(top);

    panel.append(cardTextField('Полное описание', spell.description, `spells.${spell.id}.description`, editable, COC_SPELL_TEXT_MAX, true));

    const actions = el('div', 'coc7th-card-actions');
    const quick = quickAccessToggle(data, 'spell', spell.id, editable);
    if (quick) actions.append(quick);
    if (editable) {
      const remove = el('button', 'secondary danger-text', 'Удалить заклинание');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        if (!window.confirm(`Удалить заклинание «${spell.name.trim() || 'Без названия'}»?`)) return;
        openCombatCard = undefined;
        context?.services.renderSheet();
        const ok = await commit(`spells.${spell.id}.remove`, true);
        if (!ok) context?.services.renderSheet();
      });
      actions.append(remove);
    }
    panel.append(actions);
    return panel;
  }

  function buildCombatCardOverlay(data: Coc7thSheetData, options: SystemSheetRenderOptions): HTMLElement | undefined {
    if (!openCombatCard) return undefined;
    const editable = options.editing && options.canEdit;
    let panel: HTMLElement | undefined;
    if (openCombatCard.kind === 'weapon') {
      const weapon = data.weapons.find((item) => item.id === openCombatCard!.id);
      if (!weapon) {
        openCombatCard = undefined;
        return undefined;
      }
      panel = weaponCard(data, weapon, editable);
    } else {
      const spell = data.spells.find((item) => item.id === openCombatCard!.id);
      if (!spell) {
        openCombatCard = undefined;
        return undefined;
      }
      panel = spellCard(data, spell, editable);
    }
    const overlay = el('div', 'coc7th-card-overlay');
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closeCombatCard();
    });
    overlay.append(panel);
    return overlay;
  }

  function buildAgeOverlay(data: Coc7thSheetData, canEdit: boolean): HTMLElement | undefined {
    if (!ageEditorOpen || !canEdit) return undefined;
    const overlay = el('div', 'coc7th-card-overlay coc7th-age-overlay');
    const panel = el('div', 'coc7th-card coc7th-age-card');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', 'Возраст персонажа');
    const header = el('div', 'coc7th-card-head');
    header.append(el('h3', 'coc7th-card-title', 'Возраст'));
    const close = el('button', 'coc7th-card-close', '×');
    close.type = 'button';
    close.title = 'Закрыть';
    close.setAttribute('aria-label', 'Закрыть');
    close.addEventListener('click', closeAgeEditor);
    header.append(close);
    panel.append(header);
    panel.append(el('p', 'panel-note', 'Возраст влияет только на Скорость: с 40 лет по −1 за каждое десятилетие, максимум −5.'));

    const input = el('input', 'coc7th-input');
    input.type = 'number';
    input.min = '0';
    input.max = String(MAX_VALUE);
    input.step = '1';
    input.value = data.age === null ? '' : String(data.age);
    input.placeholder = 'Не указан';
    input.setAttribute('aria-label', 'Возраст');
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); save(); }
      else if (event.key === 'Escape') closeAgeEditor();
    });
    panel.append(input);

    const save = (): void => {
      const raw = input.value.trim();
      if (!raw) {
        closeAgeEditor();
        void commit('age', null);
        return;
      }
      const value = Number(raw);
      if (!Number.isSafeInteger(value) || value < 0 || value > MAX_VALUE) {
        context?.services.message(`Возраст должен быть целым числом от 0 до ${MAX_VALUE} или пустым.`, true);
        input.value = data.age === null ? '' : String(data.age);
        return;
      }
      closeAgeEditor();
      void commit('age', value);
    };
    const actions = el('div', 'coc7th-card-actions');
    const saveButton = el('button', 'primary', 'Сохранить');
    saveButton.type = 'button';
    saveButton.addEventListener('click', save);
    actions.append(saveButton);
    const clear = el('button', 'secondary', 'Очистить');
    clear.type = 'button';
    clear.addEventListener('click', () => {
      closeAgeEditor();
      void commit('age', null);
    });
    actions.append(clear);
    panel.append(actions);
    overlay.append(panel);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closeAgeEditor();
    });
    return overlay;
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
    const combat = tabPanel('combat', buildCombat(data, options));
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
      combatView = 'weapons';
      openCombatCard = undefined;
      ageEditorOpen = false;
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

    // A shared-history deep link reveals the concrete combat card. The focus
    // arrives only on the render caused by the link; later edits keep the card
    // open through the local `openCombatCard` state.
    if (options.focus?.collection === 'weapons' || options.focus?.collection === 'spells') {
      activeTab = 'combat';
      combatView = options.focus.collection === 'weapons' ? 'weapons' : 'spells';
      openCombatCard = {
        kind: options.focus.collection === 'weapons' ? 'weapon' : 'spell',
        id: options.focus.id,
      };
    }

    const container = el('div', 'coc7th-sheet');
    container.classList.toggle('is-editing', options.editing);
    container.append(buildTop(sheet, data, options));
    container.append(buildTabs());
    const body = buildTabBody(data, options);
    tabBody = body;
    container.append(body);
    const ageOverlay = buildAgeOverlay(data, options.canEdit);
    if (ageOverlay) container.append(ageOverlay);
    const cardOverlay = buildCombatCardOverlay(data, options);
    if (cardOverlay) container.append(cardOverlay);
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

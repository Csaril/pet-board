import type {
  CharacterSheet,
  CocAttackDetails,
  CocCheckKind,
  CocRollDetails,
  CocSanityDamageDetails,
  DiceRollEntry,
} from '../../../shared/board.js';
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
  COC_GEAR_SPENDING_LEVEL_MAX,
  COC_GEAR_TEXT_MAX,
  COC_IMPORTANT_ITEM_NAME_MAX,
  COC_IMPORTANT_ITEM_SUMMARY_MAX,
  COC_IMPORTANT_ITEM_TEXT_MAX,
  COC_CHANGE_NAME_MAX,
  COC_CHANGE_SUMMARY_MAX,
  COC_CHANGE_TEXT_MAX,
  COC_SKILL_COLUMNS,
  COC_SKILL_LABELS,
  COC_SPELL_COST_MAX,
  COC_SPELL_NAME_MAX,
  COC_SPELL_TEXT_MAX,
  COC_WEAPON_DAMAGE_MAX,
  COC_WEAPON_MALFUNCTION_MAX,
  COC_WEAPON_NAME_MAX,
  COC_WEAPON_RANGE_MAX,
  COC_WEAPON_RATE_MAX,
  COC_WEAPON_SPECIAL_MAX,
  COC_WEAPON_TEXT_MAX,
  type Coc7thSheetData,
  type CocChangeEntry,
  type CocCharacteristicKey,
  type CocConditionKey,
  type CocConditions,
  type CocCustomSkill,
  type CocImportantItem,
  type CocPair,
  type CocSpell,
  type CocWeapon,
  parseCoc7thSheetData,
} from './schema.js';
import {
  cocBaseSanity,
  cocBuildLabel,
  cocDamageBonus,
  cocHealthMax,
  cocInsanityThreshold,
  cocMagicMax,
  cocSanityMax,
  cocSpeed,
} from './derived.js';
import { resolveCocCheck } from './checks.js';
import {
  COC_SANITY_DAMAGE_BONUS_MAX,
  COC_SANITY_DAMAGE_COUNT_MAX,
  COC_SANITY_DAMAGE_SIDES,
  COC_SANITY_DAMAGE_VALUE_MAX,
  cocDamageGroupLabel,
  cocSanityDamageFormula,
} from './damage.js';
import { isCocMarkOnlyUpdate } from './ui-state.js';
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
 * an independently scrollable tab body. All four tabs — «Навыки», «Бой»,
 * «Имущество» and «Заметки» — are implemented.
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
  type CocCardKind = 'weapon' | 'spell' | 'item' | 'change';
  interface CocCombatCardState {
    kind: CocCardKind;
    id: string;
    sheetId: string;
    data: Coc7thSheetData;
    editable: boolean;
    canEdit: boolean;
    /** History cards stay read-only even when their sheet is open elsewhere. */
    readOnly: boolean;
  }
  let combatCard: CocCombatCardState | undefined;
  let combatCardLayerEl: HTMLElement | undefined;
  let lastSheetOptions: SystemSheetRenderOptions | undefined;
  /** Floating combat card UI state; it survives sheet re-renders. */
  let combatCardCollapsed = false;
  let combatCardPosition: { x: number; y: number } | undefined;
  let combatCardZ = 30;
  let submitRollButton: HTMLButtonElement | undefined;
  let lastRenderedData: Coc7thSheetData | undefined;
  const markCheckboxes = new Map<string, HTMLInputElement>();
  let sanityDamageLayerEl: HTMLElement | undefined;

  const removeRoot = (): void => {
    sheetRoot?.remove();
    sheetRoot = undefined;
    tabBody = undefined;
    tabButtons = new Map();
    tabPanels = new Map();
    markCheckboxes.clear();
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
    const multiple = details.rolls.length > 1;
    const headline = el('div', 'coc-roll-value-main');
    headline.append(el('span', 'coc-roll-value-label', multiple ? 'Выбрано' : 'd100'));
    headline.append(el('strong', 'coc-roll-value-die', String(details.selected)));
    block.append(headline);
    if (multiple) {
      block.append(el('div', 'coc-roll-values', `Результаты: ${details.rolls.join(', ')}`));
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
    card.append(rollValuesBlock(details));

    const weaponRow = el('div', 'coc-attack-weapon-row');
    weaponRow.append(el('span', 'coc-attack-label', 'Оружие'));
    if (attack.weaponId && roll.characterId) {
      const weaponId = attack.weaponId;
      const sheetId = roll.characterId;
      const link = el('a', 'coc-attack-weapon', attack.weaponName);
      link.href = `#${sheetFocusHash(sheetId, 'weapons', weaponId)}`;
      link.title = 'Открыть карточку оружия';
      link.addEventListener('click', (event) => {
        // A hash navigation would trigger the shared deep-link listener and
        // open the whole sheet. The card is independent floating UI.
        event.preventDefault();
        openCombatCardFromHistory(sheetId, 'weapons', weaponId);
      });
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

  function canApplySanityDamage(roll: DiceRollEntry): boolean {
    if (!context || !roll.characterId) return false;
    const details = roll.cocRoll;
    if (!details || details.sanityDamage || details.check?.kind !== 'sanity') return false;
    const identity = context.services.getIdentity();
    const sheet = context.services.getState().sheets?.find((entry) => entry.id === roll.characterId);
    if (!sheet || !sheet.assignedPlayerId) return false;
    return identity.role === 'gm' || sheet.assignedPlayerId === identity.participantId;
  }

  function closeSanityDamageDialog(): void {
    sanityDamageLayerEl?.remove();
    sanityDamageLayerEl = undefined;
  }

  function parseSanityInteger(raw: string, label: string, min: number, max: number, errorNode: HTMLElement): number | null {
    const trimmed = raw.trim();
    if (!/^[+-]?\d+$/.test(trimmed)) {
      errorNode.textContent = `${label}: укажите целое число.`;
      return null;
    }
    const value = Number(trimmed);
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      errorNode.textContent = `${label}: целое число от ${min} до ${max}.`;
      return null;
    }
    return value;
  }

  /**
   * «Урон по разуму» is available only on a frozen sanity check card. The
   * dialog never edits the sheet locally: it sends one server command on
   * confirmation and the authoritative room update refreshes the sheet and
   * history. Cancel simply closes the dialog without any state change.
   */
  function openSanityDamageDialog(roll: DiceRollEntry, details: CocRollDetails): void {
    if (!context || !roll.characterId) return;
    if (details.check?.kind !== 'sanity') return;
    closeSanityDamageDialog();

    const layer = el('div', 'coc7th-card-layer');
    const panel = el('div', 'coc7th-card coc7th-floating-card coc-sanity-damage-dialog');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Урон по разуму');
    panel.dataset.mode = 'fixed';

    const header = el('div', 'coc7th-card-head');
    header.append(el('h3', 'coc7th-card-title', 'Урон по разуму'));
    const closeButton = el('button', 'coc7th-card-close', '×');
    closeButton.type = 'button';
    closeButton.title = 'Закрыть окно';
    closeButton.setAttribute('aria-label', 'Закрыть окно');
    closeButton.addEventListener('click', closeSanityDamageDialog);
    header.append(closeButton);
    panel.append(header);

    const sheet = context.services.getState().sheets?.find((entry) => entry.id === roll.characterId);
    const sheetData = (() => {
      if (!sheet) return undefined;
      try { return parseCoc7thSheetData(sheet.systemData); } catch { return undefined; }
    })();
    const target = el('p', 'coc-sanity-damage-target');
    const targetName = sheet?.characterName || roll.abilityCharacterName || 'Персонаж';
    target.textContent = sheetData?.sanity.current !== null && sheetData?.sanity.current !== undefined
      ? `${targetName} · текущий рассудок: ${sheetData.sanity.current}`
      : targetName;
    panel.append(target);

    const modes = el('div', 'coc-sanity-damage-modes');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'Режим урона');
    let mode: 'fixed' | 'dice' = 'fixed';
    const fixedButton = el('button', 'coc-sanity-mode-button is-active', 'Фиксированное значение');
    fixedButton.type = 'button';
    fixedButton.dataset.mode = 'fixed';
    fixedButton.setAttribute('aria-pressed', 'true');
    const diceButton = el('button', 'coc-sanity-mode-button', 'Кубики');
    diceButton.type = 'button';
    diceButton.dataset.mode = 'dice';
    diceButton.setAttribute('aria-pressed', 'false');
    modes.append(fixedButton, diceButton);
    panel.append(modes);

    const fields = el('div', 'coc-sanity-damage-fields');

    const fixedBlock = el('label', 'coc-sanity-damage-field');
    fixedBlock.append(el('span', '', 'Фиксированное значение'));
    const fixedInput = el('input', 'coc7th-input coc-sanity-fixed-input');
    fixedInput.type = 'number';
    fixedInput.min = '0';
    fixedInput.max = String(COC_SANITY_DAMAGE_VALUE_MAX);
    fixedInput.step = '1';
    fixedInput.value = '1';
    fixedInput.inputMode = 'numeric';
    fixedInput.setAttribute('aria-label', 'Фиксированное значение урона по разуму');
    fixedBlock.append(fixedInput);
    fields.append(fixedBlock);

    const diceBlock = el('div', 'coc-sanity-damage-dice');
    const sidesLabel = el('label', 'coc-sanity-damage-field');
    sidesLabel.append(el('span', '', 'Кубик'));
    const sidesSelect = el('select', 'coc7th-input coc-sanity-sides-select');
    sidesSelect.setAttribute('aria-label', 'Грани кубика урона по разуму');
    for (const sides of COC_SANITY_DAMAGE_SIDES) {
      const option = el('option', '', `d${sides}`);
      option.value = String(sides);
      sidesSelect.append(option);
    }
    sidesSelect.value = '10';
    sidesLabel.append(sidesSelect);
    const countLabel = el('label', 'coc-sanity-damage-field');
    countLabel.append(el('span', '', 'Количество кубиков'));
    const countInput = el('input', 'coc7th-input coc-sanity-count-input');
    countInput.type = 'number';
    countInput.min = '1';
    countInput.max = String(COC_SANITY_DAMAGE_COUNT_MAX);
    countInput.step = '1';
    countInput.value = '1';
    countInput.inputMode = 'numeric';
    countInput.setAttribute('aria-label', 'Количество кубиков урона по разуму');
    countLabel.append(countInput);
    diceBlock.append(sidesLabel, countLabel);
    fields.append(diceBlock);

    const bonusLabel = el('label', 'coc-sanity-damage-field');
    bonusLabel.append(el('span', '', 'Бонус / штраф'));
    const bonusInput = el('input', 'coc7th-input coc-sanity-bonus-input');
    bonusInput.type = 'number';
    bonusInput.min = String(-COC_SANITY_DAMAGE_BONUS_MAX);
    bonusInput.max = String(COC_SANITY_DAMAGE_BONUS_MAX);
    bonusInput.step = '1';
    bonusInput.value = '0';
    bonusInput.inputMode = 'numeric';
    bonusInput.setAttribute('aria-label', 'Целый бонус или штраф к урону по разуму');
    bonusLabel.append(bonusInput);
    fields.append(bonusLabel);
    panel.append(fields);

    const formulaBox = el('div', 'coc-sanity-damage-formula');
    formulaBox.append(el('span', '', 'Формула'));
    const formulaValue = el('strong', '', '1');
    formulaBox.append(formulaValue);
    panel.append(formulaBox);

    const errorNode = el('p', 'coc-sanity-damage-error');
    errorNode.setAttribute('role', 'alert');
    panel.append(errorNode);

    const updateFormula = (): void => {
      const parsedFixed = Number(fixedInput.value.trim());
      const parsedCount = Number(countInput.value.trim());
      const parsedSides = Number(sidesSelect.value);
      const parsedBonus = Number(bonusInput.value.trim());
      formulaValue.textContent = cocSanityDamageFormula({
        mode,
        fixed: Number.isSafeInteger(parsedFixed) && fixedInput.value.trim() !== '' ? parsedFixed : 0,
        count: Number.isSafeInteger(parsedCount) && countInput.value.trim() !== '' ? parsedCount : 1,
        sides: Number.isSafeInteger(parsedSides) ? parsedSides : 1,
        bonus: Number.isSafeInteger(parsedBonus) && bonusInput.value.trim() !== '' ? parsedBonus : 0,
      });
    };
    const setMode = (next: 'fixed' | 'dice'): void => {
      mode = next;
      panel.dataset.mode = next;
      fixedBlock.hidden = next !== 'fixed';
      diceBlock.hidden = next !== 'dice';
      fixedButton.classList.toggle('is-active', next === 'fixed');
      diceButton.classList.toggle('is-active', next === 'dice');
      fixedButton.setAttribute('aria-pressed', String(next === 'fixed'));
      diceButton.setAttribute('aria-pressed', String(next === 'dice'));
      errorNode.textContent = '';
      updateFormula();
    };
    fixedButton.addEventListener('click', () => setMode('fixed'));
    diceButton.addEventListener('click', () => setMode('dice'));
    for (const input of [fixedInput, countInput, bonusInput]) {
      input.addEventListener('input', () => { errorNode.textContent = ''; updateFormula(); });
    }
    sidesSelect.addEventListener('change', () => { errorNode.textContent = ''; updateFormula(); });
    setMode('fixed');

    const actions = el('div', 'coc-sanity-damage-actions');
    const cancelButton = el('button', 'secondary coc-sanity-cancel', 'Отмена');
    cancelButton.type = 'button';
    cancelButton.addEventListener('click', closeSanityDamageDialog);
    const confirmButton = el('button', 'coc-sanity-confirm', 'Подтвердить');
    confirmButton.type = 'button';
    confirmButton.addEventListener('click', async () => {
      if (!context || sanityDamageLayerEl !== layer) return;
      errorNode.textContent = '';
      const bonus = parseSanityInteger(bonusInput.value, 'Бонус или штраф', -COC_SANITY_DAMAGE_BONUS_MAX, COC_SANITY_DAMAGE_BONUS_MAX, errorNode);
      if (bonus === null) return;
      let payload: Record<string, unknown>;
      if (mode === 'fixed') {
        const value = parseSanityInteger(fixedInput.value, 'Фиксированное значение', 0, COC_SANITY_DAMAGE_VALUE_MAX, errorNode);
        if (value === null) return;
        if (value + bonus < 0) {
          errorNode.textContent = 'Урон по разуму не может быть отрицательным.';
          return;
        }
        payload = { sheetId: roll.characterId, mode: 'fixed', value, bonus };
      } else {
        const sides = Number(sidesSelect.value);
        if (!(COC_SANITY_DAMAGE_SIDES as readonly number[]).includes(sides)) {
          errorNode.textContent = 'Допустимые кубики урона по разуму: d1, d2, d3, d4, d10, d100.';
          return;
        }
        const count = parseSanityInteger(countInput.value, 'Количество кубиков', 1, COC_SANITY_DAMAGE_COUNT_MAX, errorNode);
        if (count === null) return;
        if (count + bonus < 0) {
          errorNode.textContent = 'Урон по разуму не может быть отрицательным.';
          return;
        }
        payload = { sheetId: roll.characterId, mode: 'dice', sides, count, bonus };
      }
      confirmButton.disabled = true;
      cancelButton.disabled = true;
      const ok = await context.services.command('dice:coc:sanity-damage', payload);
      if (!context || sanityDamageLayerEl !== layer) return;
      if (ok) {
        closeSanityDamageDialog();
      } else {
        confirmButton.disabled = false;
        cancelButton.disabled = false;
      }
    });
    actions.append(cancelButton, confirmButton);
    panel.append(actions);
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSanityDamageDialog();
      }
    });

    layer.append(panel);
    context.elements.floatingLayer.append(layer);
    sanityDamageLayerEl = layer;
    makeFloatingCardDraggable(panel, header, { keepInViewport: true });
  }

  function renderSanityDamageCard(damage: CocSanityDamageDetails, roll: DiceRollEntry): HTMLElement {
    const card = el('div', 'coc-roll-card coc-sanity-damage-card');
    const head = el('div', 'coc-roll-card-head');
    head.append(el('span', 'coc-roll-badge coc-sanity-badge', 'Урон по разуму'));
    head.append(el('strong', 'coc-roll-degree', `−${damage.applied}`));
    card.append(head);

    const value = el('div', 'coc-roll-value-main');
    value.append(el('span', 'coc-roll-value-label', 'Списано'), el('strong', 'coc-roll-value-die', String(damage.applied)));
    card.append(value);

    const meta = el('dl', 'coc-roll-meta');
    const row = (label: string, text: string): void => {
      const item = el('div');
      item.append(el('dt', '', label), el('dd', '', text));
      meta.append(item);
    };
    row('Цель', damage.characterName || roll.abilityCharacterName || '—');
    row('Формула', damage.formula);
    if (damage.groups.length) {
      row('Кубики', damage.groups
        .map((group) => `${cocDamageGroupLabel(group)}: ${group.values.join(' + ')}`)
        .join('; '));
      row('Сумма кубиков', String(damage.diceTotal));
    } else {
      row('Фиксированный урон', String(damage.fixed ?? 0));
    }
    if (damage.bonus !== 0) row('Бонус / штраф', damage.bonus > 0 ? `+${damage.bonus}` : `−${Math.abs(damage.bonus)}`);
    row('Урон', String(damage.total));
    row('Рассудок', `${damage.sanityBefore} → ${damage.sanityAfter}`);
    row('Максимум', damage.sanityMax === null ? '—' : String(damage.sanityMax));
    card.append(meta);
    return card;
  }

  function renderRollCard(roll: DiceRollEntry): HTMLElement | undefined {
    const details = roll.cocRoll;
    if (roll.kind !== 'coc' || !details) return undefined;
    if (details.sanityDamage) return renderSanityDamageCard(details.sanityDamage, roll);
    if (details.attack) return renderAttackCard(details.attack, details, roll);
    const sanityCheck = details.check?.kind === 'sanity';
    const card = el('div', `coc-roll-card is-${details.degree}${sanityCheck ? ' is-sanity-check' : ''}`) as HTMLDivElement;

    const head = el('div', 'coc-roll-card-head');
    const badges = el('span', 'coc-roll-badges');
    if (sanityCheck) {
      badges.append(
        el('span', 'coc-roll-badge coc-sanity-badge', 'Проверка рассудка'),
        el('span', 'coc-roll-die-badge', 'd100'),
      );
    } else {
      badges.append(el('span', 'coc-roll-badge', 'd100'));
    }
    head.append(badges);
    head.append(el('span', 'coc-roll-degree', COC_DEGREE_LABELS[details.degree]));
    card.append(head);
    card.append(rollValuesBlock(details));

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

    // «Урон по разуму» belongs only to sanity checks. Ordinary checks and
    // attacks never render this action.
    if (sanityCheck && canApplySanityDamage(roll)) {
      const actions = el('div', 'coc-roll-actions');
      const damageButton = el('button', 'coc-sanity-damage-button', 'Урон по разуму');
      damageButton.type = 'button';
      damageButton.addEventListener('click', (event) => {
        event.stopPropagation();
        openSanityDamageDialog(roll, details);
      });
      actions.append(damageButton);
      card.append(actions);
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

  function derivedVitalValue(label: string, value: number | null, hint: string): HTMLElement {
    const node = el('span', `coc7th-vital-derived${value === null ? ' is-empty' : ''}`, displayValue(value));
    node.title = hint;
    node.setAttribute('aria-label', label);
    return node;
  }

  function parameterPair(
    title: string,
    pair: CocPair,
    base: string,
    canEdit: boolean,
    vital = false,
    derivedMax: number | null = null,
    maxHint = '',
  ): HTMLElement {
    const row = el('div', `coc7th-parameter-row${vital ? ' coc7th-parameter-vital' : ''}`);
    row.append(el('span', 'coc7th-parameter-name', title));
    const grid = el('div', 'coc7th-parameter-pair');
    grid.append(
      quickNumberInput(`${title}: текущее`, pair.current, `${base}.current`, canEdit, 'Текущее', 'coc7th-vital-input'),
      derivedVitalValue(`${title}: максимум`, derivedMax, maxHint),
    );
    row.append(grid);
    return row;
  }

  function parametersPanel(data: Coc7thSheetData, canEdit: boolean, canRoll: boolean): HTMLElement {
    const section = panel('Параметры', 'coc7th-parameters-panel');
    const list = el('div', 'coc7th-parameters');
    list.append(parameterPair(
      'Очки Здоровья',
      data.health,
      'health',
      canEdit,
      true,
      cocHealthMax(data),
      'Максимум: (Телосложение + Выносливость) / 10, округление вниз.',
    ));
    list.append(parameterPair(
      'Очки Магии',
      data.magic,
      'magic',
      canEdit,
      false,
      cocMagicMax(data),
      'Максимум: Мощь / 5, округление вниз.',
    ));
    const luck = el('div', 'coc7th-parameter-row coc7th-parameter-luck');
    luck.append(el('span', 'coc7th-parameter-name', 'Удача'));
    luck.append(quickNumberInput('Удача', data.luck, 'luck', canEdit, 'Удача', 'coc7th-vital-input coc7th-luck-input'));
    attachCheckTrigger(luck, 'luck', 'luck', canRoll);
    list.append(luck);
    section.append(list);
    return section;
  }

  function quickMetric(label: string, value: number | null, field: string, canEdit: boolean): HTMLElement {
    const cell = el('div', 'coc7th-metric');
    cell.append(el('span', 'coc7th-metric-label', label));
    cell.append(quickNumberInput(label, value, field, canEdit));
    return cell;
  }

  /** A derived metric such as the one-fifth threshold; never user-editable. */
  function derivedMetric(label: string, value: number | null, hint: string, extraClass = ''): HTMLElement {
    const cell = el('div', 'coc7th-metric');
    cell.append(el('span', 'coc7th-metric-label', label));
    const metric = el(
      'span',
      `coc7th-metric-value${value === null ? ' is-placeholder' : ''}${extraClass ? ` ${extraClass}` : ''}`,
      value === null ? '—' : String(value),
    );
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
      derivedMetric(
        'Максимум',
        cocSanityMax(data),
        'Максимум: 99 − значение навыка «Мифы Ктулху». Рассчитывается автоматически.',
        'coc7th-derived-max',
      ),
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
      conditionButton(sheet.id, 'wounded', 'Серьёзная рана', conditions.wounded, 'physical', canEdit),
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
  function skillMarkCheckbox(
    label: string,
    checked: boolean,
    field: string,
    canEdit: boolean,
  ): HTMLInputElement {
    const box = el('input', 'coc7th-skill-mark');
    box.type = 'checkbox';
    box.checked = checked;
    box.disabled = !canEdit;
    box.title = canEdit
      ? `Отметка прокачки: ${label}`
      : 'Нет прав на изменение этого листа';
    box.setAttribute('aria-label', `Отметка прокачки: ${label}`);
    box.dataset.field = field;
    markCheckboxes.set(field, box);
    box.addEventListener('click', (event) => event.stopPropagation());
    box.addEventListener('change', () => void commit(field, box.checked));
    return box;
  }

  function customSkillRow(skill: CocCustomSkill, editing: boolean, canRoll: boolean, canEdit: boolean): HTMLElement {
    const row = el('li', `coc7th-skill-row coc7th-custom-skill-row${editing ? ' is-editing' : ''}`);
    const label = skill.name.trim() || 'Без названия';
    const mark = skillMarkCheckbox(label, skill.marked, `customSkills.${skill.id}.marked`, canEdit);
    if (!editing) {
      const name = el('span', `coc7th-skill-name${skill.name.trim() ? '' : ' is-empty'}`, label);
      name.title = label;
      row.append(mark, name, el('span', `coc7th-skill-value${skill.value === null ? ' is-empty' : ''}`, displayValue(skill.value)));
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

    row.append(mark, name, value, remove);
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

  function buildSkills(data: Coc7thSheetData, editing: boolean, canRoll: boolean, canEdit: boolean): HTMLElement {
    const section = el('section', 'coc7th-skills');
    const grid = el('div', 'coc7th-skills-grid');
    COC_SKILL_COLUMNS.forEach((column, index) => {
      const list = el('ol', 'coc7th-skill-column');
      for (const skill of column) {
        const row = el('li', 'coc7th-skill-row');
        const mark = skillMarkCheckbox(skill.label, data.skillMarks[skill.key], `skillMarks.${skill.key}`, canEdit);
        const name = el('span', 'coc7th-skill-name', skill.label);
        name.title = skill.label;
        row.append(mark, name);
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
        for (const skill of data.customSkills) list.append(customSkillRow(skill, editing, canRoll, canEdit));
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

  function showCombatCard(kind: CocCardKind, id: string): void {
    if (!context || !currentSheet) return;
    const data = currentData();
    if (!data) return;
    const changed = combatCard?.kind !== kind
      || combatCard?.id !== id
      || combatCard?.sheetId !== currentSheet.id;
    if (changed) {
      combatCardCollapsed = false;
      combatCardPosition = undefined;
    }
    combatCard = {
      kind,
      id,
      sheetId: currentSheet.id,
      data,
      editable: lastSheetOptions?.editing === true && lastSheetOptions.canEdit === true,
      canEdit: lastSheetOptions?.canEdit === true,
      readOnly: false,
    };
    renderCombatCard();
  }

  function closeCombatCard(): void {
    combatCard = undefined;
    combatCardCollapsed = false;
    combatCardPosition = undefined;
    renderCombatCard();
  }

  /**
   * Opens a card from shared history without opening or moving the sheet.
   * The snapshot comes from the room view, so the card is independent of the
   * sheet that happens to be open on screen.
   */
  function openCombatCardFromHistory(
    sheetId: string,
    collection: 'weapons' | 'spells',
    id: string,
  ): boolean {
    if (!context) return false;
    const sheet = context.services.getState().sheets?.find((entry) => entry.id === sheetId);
    if (!sheet || sheet.systemId !== 'coc-7th') {
      context.services.message('Карточка недоступна: лист не найден или нет прав на просмотр.', true);
      return true;
    }
    let data: Coc7thSheetData;
    try {
      data = parseCoc7thSheetData(sheet.systemData);
    } catch {
      context.services.message('Не удалось открыть карточку CoC-7th.', true);
      return true;
    }
    const kind = collection === 'weapons' ? 'weapon' : 'spell';
    const exists = kind === 'weapon'
      ? data.weapons.some((item) => item.id === id)
      : data.spells.some((item) => item.id === id);
    if (!exists) {
      context.services.message('Карточка недоступна: запись удалена.', true);
      return true;
    }
    const changed = combatCard?.kind !== kind
      || combatCard?.id !== id
      || combatCard?.sheetId !== sheetId;
    if (changed) {
      combatCardCollapsed = false;
      combatCardPosition = undefined;
    }
    combatCard = {
      kind,
      id,
      sheetId,
      data,
      editable: false,
      canEdit: false,
      readOnly: true,
    };
    renderCombatCard();
    return true;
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

  function quickAccessPanel(data: Coc7thSheetData, editing: boolean): HTMLElement {
    const section = el('section', 'coc7th-quick-access');
    const head = el('div', 'coc7th-quick-access-head');
    head.append(el('h4', 'coc7th-section-title', 'Быстрый доступ'));

    const speed = cocSpeed(data);
    const speedNode = el('div', 'coc7th-speed');
    speedNode.title = 'Рассчитывается по Ловкости, Силе, Телосложению и возрасту.';
    speedNode.append(el('span', 'coc7th-speed-label', 'Скорость'));
    speedNode.append(el('strong', `coc7th-speed-value${speed === null ? ' is-empty' : ''}`, speed === null ? '—' : String(speed.total)));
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

  function descriptionCell(summary: string, open: () => void, cardLabel = 'Открыть карточку'): HTMLTableCellElement {
    const cell = el('td', 'coc7th-combat-description-cell');
    const button = el('button', 'coc7th-combat-description', summary.trim() || 'Карточка');
    button.type = 'button';
    button.title = cardLabel;
    button.setAttribute('aria-label', cardLabel);
    button.addEventListener('click', open);
    cell.append(button);
    return cell;
  }

  function clampAmmo(value: number, max: number | null): number {
    const upper = max === null ? MAX_VALUE : Math.max(0, max);
    return Math.min(Math.max(0, value), upper);
  }

  function ammoCurrentControl(weapon: CocWeapon, canEdit: boolean, extraClass = ''): HTMLElement {
    const suffix = extraClass ? ` ${extraClass}` : '';
    if (!canEdit) {
      return el('span', `coc7th-ammo-value coc7th-ammo-current${suffix}`, displayValue(weapon.ammoCurrent));
    }
    const input = el('input', `coc7th-ammo-input coc7th-ammo-current${suffix}`);
    input.type = 'number';
    input.inputMode = 'numeric';
    input.min = '0';
    input.step = '1';
    if (weapon.ammoMax !== null) input.max = String(weapon.ammoMax);
    input.value = weapon.ammoCurrent === null ? '' : String(weapon.ammoCurrent);
    input.setAttribute('aria-label', 'Текущее количество патронов');
    const revert = () => { input.value = weapon.ammoCurrent === null ? '' : String(weapon.ammoCurrent); };
    input.addEventListener('change', () => {
      const raw = input.value.trim();
      if (!raw) {
        void commit(`weapons.${weapon.id}.ammoCurrent`, null);
        return;
      }
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_VALUE) {
        context?.services.message(`Количество патронов должно быть целым числом от 0 до ${MAX_VALUE}.`, true);
        revert();
        return;
      }
      if (weapon.ammoMax !== null && parsed > weapon.ammoMax) {
        const clamped = clampAmmo(parsed, weapon.ammoMax);
        context?.services.message('Количество патронов не может превышать вместимость магазина.', true);
        input.value = String(clamped);
        void commit(`weapons.${weapon.id}.ammoCurrent`, clamped);
        return;
      }
      void commit(`weapons.${weapon.id}.ammoCurrent`, parsed);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
      else if (event.key === 'Escape') { revert(); input.blur(); }
    });
    return input;
  }

  function ammoMaxControl(weapon: CocWeapon, editable: boolean, extraClass = ''): HTMLElement {
    const suffix = extraClass ? ` ${extraClass}` : '';
    if (!editable) {
      return el('span', `coc7th-ammo-value coc7th-ammo-max${suffix}`, displayValue(weapon.ammoMax));
    }
    const input = el('input', `coc7th-ammo-input coc7th-ammo-max${suffix}`);
    input.type = 'number';
    input.inputMode = 'numeric';
    input.min = '0';
    input.step = '1';
    input.value = weapon.ammoMax === null ? '' : String(weapon.ammoMax);
    input.setAttribute('aria-label', 'Вместимость магазина');
    const revert = () => { input.value = weapon.ammoMax === null ? '' : String(weapon.ammoMax); };
    input.addEventListener('change', () => {
      const raw = input.value.trim();
      if (!raw) {
        void commit(`weapons.${weapon.id}.ammoMax`, null);
        return;
      }
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_VALUE) {
        context?.services.message(`Вместимость магазина должна быть целым числом от 0 до ${MAX_VALUE}.`, true);
        revert();
        return;
      }
      void commit(`weapons.${weapon.id}.ammoMax`, parsed);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
      else if (event.key === 'Escape') { revert(); input.blur(); }
    });
    return input;
  }

  function ammoRow(weapon: CocWeapon, canEdit: boolean, editableMax: boolean): HTMLElement {
    const row = el('div', 'coc7th-ammo');
    row.append(ammoCurrentControl(weapon, canEdit));
    row.append(el('span', 'coc7th-ammo-sep', '|'));
    row.append(ammoMaxControl(weapon, editableMax));
    return row;
  }

  function ammoCell(weapon: CocWeapon, canEdit: boolean): HTMLTableCellElement {
    const cell = el('td', 'coc7th-ammo-cell');
    if (weapon.kind !== 'ranged') {
      cell.append(el('span', 'coc7th-ammo-empty', '—'));
      return cell;
    }
    cell.append(ammoRow(weapon, canEdit, false));
    return cell;
  }

  function buildWeapons(data: Coc7thSheetData, editing: boolean, canRoll: boolean, canEdit: boolean): HTMLElement {
    const wrapper = el('section', 'coc7th-combat-section');
    const { table, body } = combatTable(['Название', 'Тип', 'Навык', 'Урон', 'Патроны', 'Описание']);
    table.classList.add('coc7th-weapons-table');
    for (const weapon of data.weapons) {
      const row = el('tr', 'coc7th-combat-row');
      row.append(
        nameCell(weapon.name, editing, `weapons.${weapon.id}.name`, canRoll, () => openAttack(weapon), COC_WEAPON_NAME_MAX),
        el('td', 'coc7th-combat-type', weapon.kind === 'ranged' ? 'Стрелковое' : 'Рукопашное'),
        el('td', 'coc7th-combat-skill', weaponSkillName(data, weapon)),
        el('td', 'coc7th-combat-damage', weapon.damage.trim() || '—'),
        ammoCell(weapon, canEdit),
        descriptionCell(weapon.summary, () => showCombatCard('weapon', weapon.id), 'Открыть карточку оружия'),
      );
      body.append(row);
    }
    if (!data.weapons.length) {
      const row = el('tr', 'coc7th-combat-empty');
      const cell = el('td', '', 'Оружие ещё не добавлено.');
      cell.colSpan = 6;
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
    const { table, body } = combatTable(['Название', 'Цена', 'Описание']);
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
        descriptionCell(spell.summary, () => showCombatCard('spell', spell.id), 'Открыть карточку магии'),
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

  /* ------------------------------- gear tab ------------------------------- */

  function gearTextArea(label: string, value: string, field: string, editable: boolean, placeholder: string, showLabel = true): HTMLElement {
    const block = el('div', 'coc7th-gear-field');
    if (showLabel) block.append(el('span', 'coc7th-field-label', label));
    if (editable) {
      const textarea = el('textarea', 'coc7th-gear-textarea');
      textarea.rows = 5;
      textarea.maxLength = COC_GEAR_TEXT_MAX;
      textarea.value = value;
      textarea.placeholder = placeholder;
      textarea.setAttribute('aria-label', label);
      textarea.addEventListener('change', () => void commit(field, textarea.value));
      block.append(textarea);
    } else {
      block.append(el('div', `coc7th-gear-text${value ? '' : ' is-empty'}`, value || placeholder));
    }
    return block;
  }

  function gearSpendingLevel(value: string, editing: boolean): HTMLElement {
    const row = el('div', 'coc7th-gear-row');
    row.append(el('span', 'coc7th-field-label', 'Уровень затрат'));
    if (editing) {
      const input = el('input', 'coc7th-input coc7th-input-text');
      input.type = 'text';
      input.maxLength = COC_GEAR_SPENDING_LEVEL_MAX;
      input.value = value;
      input.placeholder = '—';
      input.setAttribute('aria-label', 'Уровень затрат');
      input.addEventListener('change', () => void commit('spendingLevel', input.value));
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
        else if (event.key === 'Escape') { input.value = value; input.blur(); }
      });
      row.append(input);
    } else {
      row.append(el('span', `coc7th-gear-value${value ? '' : ' is-empty'}`, value || '—'));
    }
    return row;
  }

  function gearCash(value: number | null, editing: boolean): HTMLElement {
    const row = el('div', 'coc7th-gear-row');
    row.append(el('span', 'coc7th-field-label', 'Наличные'));
    if (editing) {
      row.append(numericInput('Наличные', value, 'cash'));
    } else {
      row.append(el('span', `coc7th-gear-value${value === null ? ' is-empty' : ''}`, displayValue(value)));
    }
    return row;
  }

  /**
   * Credit rating is not duplicated: the block only renders the existing
   * `skills.credit_rating` value and reuses the standard CoC check trigger.
   */
  function gearCreditRating(data: Coc7thSheetData, canRoll: boolean): HTMLElement {
    const value = data.skills.credit_rating;
    const row = el('div', 'coc7th-gear-row coc7th-gear-credit');
    row.append(el('span', 'coc7th-field-label', 'Кредитоспособность'));
    row.append(el('span', `coc7th-gear-value${value === null ? ' is-empty' : ''}`, displayValue(value)));
    attachCheckTrigger(row, 'skill', 'credit_rating', canRoll);
    return row;
  }

  function gearInlineInput(value: string, label: string, maxLength: number, field: string): HTMLInputElement {
    const input = el('input', 'coc7th-input coc7th-combat-name-input');
    input.type = 'text';
    input.maxLength = maxLength;
    input.value = value;
    input.placeholder = label;
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => void commit(field, input.value));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
      else if (event.key === 'Escape') { input.value = value; input.blur(); }
    });
    return input;
  }

  function buildImportantItems(data: Coc7thSheetData, editing: boolean): HTMLElement {
    const wrapper = el('section', 'coc7th-combat-section coc7th-gear-items');
    const { table, body } = combatTable(['Название', 'Краткое описание', 'Карточка']);
    table.classList.add('coc7th-gear-items-table');
    for (const item of data.importantItems) {
      const row = el('tr', 'coc7th-combat-row');
      const nameCellNode = el('td', 'coc7th-combat-name-cell');
      if (editing) {
        nameCellNode.append(gearInlineInput(item.name, 'Название предмета', COC_IMPORTANT_ITEM_NAME_MAX, `importantItems.${item.id}.name`));
      } else {
        nameCellNode.append(el('span', 'coc7th-combat-name', item.name.trim() || 'Без названия'));
      }
      const summaryCell = el('td', 'coc7th-combat-description-cell');
      if (editing) {
        summaryCell.append(gearInlineInput(item.summary, 'Краткое описание', COC_IMPORTANT_ITEM_SUMMARY_MAX, `importantItems.${item.id}.summary`));
      } else {
        summaryCell.append(el('span', 'coc7th-combat-description', item.summary.trim() || '—'));
      }
      row.append(
        nameCellNode,
        summaryCell,
        descriptionCell('', () => showCombatCard('item', item.id), 'Открыть карточку предмета'),
      );
      body.append(row);
    }
    if (!data.importantItems.length) {
      const row = el('tr', 'coc7th-combat-empty');
      const cell = el('td', '', 'Важные предметы ещё не добавлены.');
      cell.colSpan = 3;
      row.append(cell);
      body.append(row);
    }
    const scroll = el('div', 'coc7th-gear-items-scroll');
    scroll.append(table);
    wrapper.append(scroll);
    if (editing) {
      const add = el('button', 'coc7th-combat-add', '+ Добавить предмет');
      add.type = 'button';
      add.addEventListener('click', async () => {
        add.disabled = true;
        const ok = await commit('importantItems.add', {});
        if (!ok) add.disabled = false;
      });
      wrapper.append(add);
    }
    return wrapper;
  }

  function buildGear(data: Coc7thSheetData, options: SystemSheetRenderOptions): HTMLElement {
    const editing = options.editing && options.canEdit;
    // The two multiline gear blocks save directly on change, without the
    // sheet-wide edit mode. The server command still enforces sheet rights.
    const textEditable = options.canEdit;
    const canRoll = options.canRoll && !options.editing;
    const section = el('section', 'coc7th-gear');

    const money = el('section', 'coc7th-panel coc7th-gear-panel');
    money.append(el('h4', 'coc7th-section-title', 'Деньги и Активы'));
    const moneyGrid = el('div', 'coc7th-gear-money-grid');
    moneyGrid.append(
      gearSpendingLevel(data.spendingLevel, editing),
      gearCash(data.cash, editing),
      gearCreditRating(data, canRoll),
    );
    money.append(moneyGrid);
    const assets = gearTextArea('Активы', data.assets, 'assets', textEditable, 'Активы и ценности');
    assets.classList.add('coc7th-gear-assets');
    money.append(assets);
    section.append(money);

    const kit = el('section', 'coc7th-panel coc7th-gear-panel coc7th-gear-kit');
    kit.append(el('h4', 'coc7th-section-title', 'Снаряжение и имущество'));
    const kitGrid = el('div', 'coc7th-gear-two');
    kitGrid.append(
      gearTextArea('Снаряжение', data.equipment, 'equipment', textEditable, 'Снаряжение'),
      gearTextArea('Имущество', data.property, 'property', textEditable, 'Имущество'),
    );
    kit.append(kitGrid);
    section.append(kit);

    const items = el('section', 'coc7th-panel coc7th-gear-panel');
    items.append(el('h4', 'coc7th-section-title', 'Важные предметы'));
    items.append(buildImportantItems(data, editing));
    section.append(items);

    return section;
  }

  function buildChanges(data: Coc7thSheetData, editing: boolean): HTMLElement {
    const wrapper = el('section', 'coc7th-combat-section coc7th-gear-items coc7th-notes-changes');
    const { table, body } = combatTable(['Название', 'Краткое описание', 'Карточка']);
    table.classList.add('coc7th-gear-items-table');
    for (const entry of data.changes) {
      const row = el('tr', 'coc7th-combat-row');
      const nameCellNode = el('td', 'coc7th-combat-name-cell');
      if (editing) {
        nameCellNode.append(gearInlineInput(entry.name, 'Название изменения', COC_CHANGE_NAME_MAX, `changes.${entry.id}.name`));
      } else {
        nameCellNode.append(el('span', 'coc7th-combat-name', entry.name.trim() || 'Без названия'));
      }
      const summaryCell = el('td', 'coc7th-combat-description-cell');
      if (editing) {
        summaryCell.append(gearInlineInput(entry.summary, 'Краткое описание', COC_CHANGE_SUMMARY_MAX, `changes.${entry.id}.summary`));
      } else {
        summaryCell.append(el('span', 'coc7th-combat-description', entry.summary.trim() || '—'));
      }
      row.append(
        nameCellNode,
        summaryCell,
        descriptionCell('', () => showCombatCard('change', entry.id), 'Открыть карточку изменения'),
      );
      body.append(row);
    }
    if (!data.changes.length) {
      const row = el('tr', 'coc7th-combat-empty');
      const cell = el('td', '', 'Изменения ещё не добавлены.');
      cell.colSpan = 3;
      row.append(cell);
      body.append(row);
    }
    const scroll = el('div', 'coc7th-gear-items-scroll');
    scroll.append(table);
    wrapper.append(scroll);
    if (editing) {
      const add = el('button', 'coc7th-combat-add', '+ Добавить изменение');
      add.type = 'button';
      add.addEventListener('click', async () => {
        add.disabled = true;
        const ok = await commit('changes.add', {});
        if (!ok) add.disabled = false;
      });
      wrapper.append(add);
    }
    return wrapper;
  }

  function buildNotes(data: Coc7thSheetData, options: SystemSheetRenderOptions): HTMLElement {
    const editing = options.editing && options.canEdit;
    const textEditable = options.canEdit;
    const section = el('section', 'coc7th-notes');

    const notes = el('section', 'coc7th-panel coc7th-gear-panel coc7th-notes-panel');
    notes.append(el('h4', 'coc7th-section-title', 'Заметки'));
    const grid = el('div', 'coc7th-gear-two coc7th-notes-grid');
    grid.append(
      gearTextArea('Заметка 1', data.notesLeft, 'notesLeft', textEditable, 'Заметка 1', false),
      gearTextArea('Заметка 2', data.notesRight, 'notesRight', textEditable, 'Заметка 2', false),
    );
    notes.append(grid);
    section.append(notes);

    const changes = el('section', 'coc7th-panel coc7th-gear-panel coc7th-notes-changes-panel');
    changes.append(el('h4', 'coc7th-section-title', 'Изменения'));
    changes.append(buildChanges(data, editing));
    section.append(changes);

    return section;
  }

  function buildCombat(data: Coc7thSheetData, options: SystemSheetRenderOptions): HTMLElement {
    const editing = options.editing && options.canEdit;
    const canRoll = options.canRoll && !options.editing;
    const section = el('section', 'coc7th-combat');
    section.append(quickAccessPanel(data, editing));
    section.append(combatSwitch(combatView));
    section.append(combatView === 'weapons'
      ? buildWeapons(data, editing, canRoll, options.canEdit)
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

  function weaponCard(data: Coc7thSheetData, weapon: CocWeapon, editable: boolean, canEdit: boolean): HTMLElement {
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
      const ammoBlock = el('div', 'coc7th-card-field coc7th-card-ammo');
      ammoBlock.append(el('span', 'coc7th-card-label', 'Боеприпасы'));
      ammoBlock.append(ammoRow(weapon, canEdit, editable));
      grid.append(ammoBlock);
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
        closeCombatCard();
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
        closeCombatCard();
        const ok = await commit(`spells.${spell.id}.remove`, true);
        if (!ok) context?.services.renderSheet();
      });
      actions.append(remove);
    }
    panel.append(actions);
    return panel;
  }

  function importantItemCard(item: CocImportantItem, editable: boolean): HTMLElement {
    const panel = el('div', 'coc7th-card coc7th-item-card');
    const header = el('div', 'coc7th-card-head');
    header.append(el('h3', 'coc7th-card-title', item.name.trim() || 'Предмет без названия'));
    const close = el('button', 'coc7th-card-close', '×');
    close.type = 'button';
    close.title = 'Закрыть карточку';
    close.setAttribute('aria-label', 'Закрыть карточку');
    close.addEventListener('click', closeCombatCard);
    header.append(close);
    panel.append(header);

    const top = el('div', 'coc7th-card-top');
    top.append(cardImage(
      item.imageAssetId,
      editable,
      (assetId) => void commit(`importantItems.${item.id}.imageAssetId`, assetId),
      `Изображение: ${item.name || 'предмет'}`,
    ));
    const short = el('div', 'coc7th-card-short');
    short.append(cardTextField('Название', item.name, `importantItems.${item.id}.name`, editable, COC_IMPORTANT_ITEM_NAME_MAX));
    short.append(cardTextField('Краткое описание', item.summary, `importantItems.${item.id}.summary`, editable, COC_IMPORTANT_ITEM_SUMMARY_MAX));
    top.append(short);
    panel.append(top);

    const description = cardTextField('Полное описание', item.description, `importantItems.${item.id}.description`, editable, COC_IMPORTANT_ITEM_TEXT_MAX, true);
    description.classList.add('coc7th-item-card-description');
    panel.append(description);

    if (editable) {
      const actions = el('div', 'coc7th-card-actions');
      const remove = el('button', 'secondary danger-text', 'Удалить предмет');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        if (!window.confirm(`Удалить предмет «${item.name.trim() || 'Без названия'}»?`)) return;
        closeCombatCard();
        const ok = await commit(`importantItems.${item.id}.remove`, true);
        if (!ok) context?.services.renderSheet();
      });
      actions.append(remove);
      panel.append(actions);
    }
    return panel;
  }

  function changeCard(entry: CocChangeEntry, editable: boolean): HTMLElement {
    const panel = el('div', 'coc7th-card coc7th-item-card coc7th-change-card');
    const header = el('div', 'coc7th-card-head');
    header.append(el('h3', 'coc7th-card-title', entry.name.trim() || 'Изменение без названия'));
    const close = el('button', 'coc7th-card-close', '×');
    close.type = 'button';
    close.title = 'Закрыть карточку';
    close.setAttribute('aria-label', 'Закрыть карточку');
    close.addEventListener('click', closeCombatCard);
    header.append(close);
    panel.append(header);

    const top = el('div', 'coc7th-card-top');
    top.append(cardImage(
      entry.imageAssetId,
      editable,
      (assetId) => void commit(`changes.${entry.id}.imageAssetId`, assetId),
      `Изображение: ${entry.name || 'изменение'}`,
    ));
    const short = el('div', 'coc7th-card-short');
    short.append(cardTextField('Название', entry.name, `changes.${entry.id}.name`, editable, COC_CHANGE_NAME_MAX));
    short.append(cardTextField('Краткое описание', entry.summary, `changes.${entry.id}.summary`, editable, COC_CHANGE_SUMMARY_MAX));
    top.append(short);
    panel.append(top);

    const description = cardTextField('Полное описание', entry.description, `changes.${entry.id}.description`, editable, COC_CHANGE_TEXT_MAX, true);
    description.classList.add('coc7th-item-card-description');
    panel.append(description);

    if (editable) {
      const actions = el('div', 'coc7th-card-actions');
      const remove = el('button', 'secondary danger-text', 'Удалить изменение');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        if (!window.confirm(`Удалить изменение «${entry.name.trim() || 'Без названия'}»?`)) return;
        closeCombatCard();
        const ok = await commit(`changes.${entry.id}.remove`, true);
        if (!ok) context?.services.renderSheet();
      });
      actions.append(remove);
      panel.append(actions);
    }
    return panel;
  }

  function defaultCombatCardPosition(): { x: number; y: number } {
    const width = Math.min(420, window.innerWidth - 24);
    const sheetRect = context?.elements.sheet.getBoundingClientRect();
    let x = Math.min(24, Math.max(12, window.innerWidth - width - 12));
    let y = 88;
    if (sheetRect && sheetRect.width > 0) {
      const leftOfSheet = sheetRect.left - width - 12;
      const rightOfSheet = sheetRect.right + 12;
      if (leftOfSheet >= 12) x = leftOfSheet;
      else if (rightOfSheet + width <= window.innerWidth - 12) x = rightOfSheet;
      else x = 12;
      y = Math.max(72, Math.round(sheetRect.top + 12));
    }
    const maxX = Math.max(12, window.innerWidth - width - 12);
    const maxY = Math.max(12, window.innerHeight - 120);
    return { x: Math.min(Math.max(12, x), maxX), y: Math.min(Math.max(12, y), maxY) };
  }

  interface FloatingCardDragOptions {
    /** Clamp the whole card, not just its header, inside the viewport. */
    keepInViewport?: boolean;
    onMove?(position: { x: number; y: number }): void;
  }

  /**
   * Shared pointer-based dragging for the floating CoC cards. A CSS-centered
   * card (the sanity damage dialog) is pinned to its visual pixel position on
   * the first drag so the pointer delta is not offset by its transform.
   */
  function makeFloatingCardDraggable(
    panel: HTMLElement,
    header: HTMLElement,
    options: FloatingCardDragOptions = {},
  ): void {
    header.classList.add('coc7th-card-drag-handle');
    header.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      if (event.target instanceof Element && event.target.closest('button, input, select, textarea, a, [role="button"]')) return;
      event.preventDefault();
      const initial = panel.getBoundingClientRect();
      if (getComputedStyle(panel).transform !== 'none') {
        panel.style.transform = 'none';
        panel.style.left = `${initial.left}px`;
        panel.style.top = `${initial.top}px`;
      }
      const pointerX = event.clientX;
      const pointerY = event.clientY;
      header.setPointerCapture(event.pointerId);
      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== event.pointerId) return;
        const maxX = Math.max(8, window.innerWidth - panel.offsetWidth - 8);
        const maxY = options.keepInViewport
          ? Math.max(8, window.innerHeight - panel.offsetHeight - 8)
          : Math.max(8, window.innerHeight - 48);
        const x = Math.min(Math.max(8, initial.left + moveEvent.clientX - pointerX), maxX);
        const y = Math.min(Math.max(8, initial.top + moveEvent.clientY - pointerY), maxY);
        panel.style.left = `${x}px`;
        panel.style.top = `${y}px`;
        options.onMove?.({ x, y });
      };
      const finish = (finishEvent: PointerEvent) => {
        if (finishEvent.pointerId !== event.pointerId) return;
        header.removeEventListener('pointermove', move);
        header.removeEventListener('pointerup', finish);
        header.removeEventListener('pointercancel', finish);
        if (header.hasPointerCapture(event.pointerId)) header.releasePointerCapture(event.pointerId);
      };
      header.addEventListener('pointermove', move);
      header.addEventListener('pointerup', finish);
      header.addEventListener('pointercancel', finish);
    });
  }

  function makeCombatCardDraggable(panel: HTMLElement, header: HTMLElement): void {
    makeFloatingCardDraggable(panel, header, {
      onMove: (position) => { combatCardPosition = position; },
    });
  }

  function buildCombatCardOverlay(): HTMLElement | undefined {
    const card = combatCard;
    if (!card) return undefined;
    let panel: HTMLElement | undefined;
    if (card.kind === 'weapon') {
      const weapon = card.data.weapons.find((item) => item.id === card.id);
      if (!weapon) {
        combatCard = undefined;
        return undefined;
      }
      panel = weaponCard(card.data, weapon, card.editable, card.canEdit);
    } else if (card.kind === 'spell') {
      const spell = card.data.spells.find((item) => item.id === card.id);
      if (!spell) {
        combatCard = undefined;
        return undefined;
      }
      panel = spellCard(card.data, spell, card.editable);
    } else if (card.kind === 'item') {
      const item = card.data.importantItems.find((entry) => entry.id === card.id);
      if (!item) {
        combatCard = undefined;
        return undefined;
      }
      panel = importantItemCard(item, card.editable);
    } else {
      const entry = card.data.changes.find((item) => item.id === card.id);
      if (!entry) {
        combatCard = undefined;
        return undefined;
      }
      panel = changeCard(entry, card.editable);
    }

    panel.classList.add('coc7th-floating-card');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', panel.querySelector('.coc7th-card-title')?.textContent || 'Карточка');
    panel.classList.toggle('is-collapsed', combatCardCollapsed);
    const position = combatCardPosition ?? defaultCombatCardPosition();
    combatCardPosition = position;
    panel.style.left = `${position.x}px`;
    panel.style.top = `${position.y}px`;
    panel.addEventListener('pointerdown', () => {
      panel!.style.zIndex = String(++combatCardZ);
    });

    const header = panel.querySelector<HTMLElement>('.coc7th-card-head');
    if (header) {
      const collapse = el('button', 'coc7th-card-collapse', combatCardCollapsed ? '+' : '−');
      collapse.type = 'button';
      collapse.title = combatCardCollapsed ? 'Развернуть карточку' : 'Свернуть карточку';
      collapse.setAttribute('aria-label', collapse.title);
      collapse.setAttribute('aria-expanded', String(!combatCardCollapsed));
      collapse.addEventListener('click', () => {
        combatCardCollapsed = !combatCardCollapsed;
        panel!.classList.toggle('is-collapsed', combatCardCollapsed);
        collapse.textContent = combatCardCollapsed ? '+' : '−';
        collapse.title = combatCardCollapsed ? 'Развернуть карточку' : 'Свернуть карточку';
        collapse.setAttribute('aria-label', collapse.title);
        collapse.setAttribute('aria-expanded', String(!combatCardCollapsed));
      });
      header.insertBefore(collapse, header.querySelector('.coc7th-card-close'));
      makeCombatCardDraggable(panel, header);
    }

    const layer = el('div', 'coc7th-card-layer');
    layer.append(panel);
    return layer;
  }

  function clearCombatCardLayer(): void {
    combatCardLayerEl?.remove();
    combatCardLayerEl = undefined;
  }

  function renderCombatCard(): void {
    clearCombatCardLayer();
    if (!context) return;
    const layer = buildCombatCardOverlay();
    if (!layer) return;
    context.elements.floatingLayer.append(layer);
    combatCardLayerEl = layer;
  }

  function tabPanel(tab: CocTab, content: HTMLElement): HTMLElement {
    const panelRoot = el('div', 'coc7th-tab-panel');
    panelRoot.dataset.tab = tab;
    panelRoot.append(content);
    return panelRoot;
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
      if (body !== tabBody || !body.isConnected) return;
      if (currentSheet) scrollPositions.set(scrollKey(currentSheet.id, activeTab), body.scrollTop);
    });

    const skills = tabPanel('skills', buildSkills(data, options.editing, options.canRoll && !options.editing, options.canEdit));
    const combat = tabPanel('combat', buildCombat(data, options));
    const gear = tabPanel('gear', buildGear(data, options));
    const notes = tabPanel('notes', buildNotes(data, options));
    for (const entry of [skills, combat, gear, notes]) {
      body.append(entry);
      tabPanels.set(entry.dataset.tab as CocTab, entry);
    }
    return body;
  }

  function renderError(message: string): void {
    if (combatCard && combatCard.sheetId === currentSheet?.id) {
      combatCard = undefined;
      combatCardCollapsed = false;
      combatCardPosition = undefined;
    }
    if (!combatCard) clearCombatCardLayer();
    const box = el('div', 'coc7th-sheet coc7th-sheet-error');
    box.append(el('p', 'panel-note error-text', message));
    context!.elements.sheet.append(box);
    sheetRoot = box;
  }

  /* -------------------------------- render -------------------------------- */

  function tryMarkOnlyUpdate(
    sheet: CharacterSheet,
    options: SystemSheetRenderOptions,
    data: Coc7thSheetData,
  ): boolean {
    if (!lastRenderedData || !lastSheetOptions || !currentSheet) return false;
    if (currentSheet.id !== sheet.id || options.focus) return false;
    if (!sheetRoot?.isConnected || !tabBody?.isConnected) return false;
    if (options.editing !== lastSheetOptions.editing
      || options.canEdit !== lastSheetOptions.canEdit
      || options.canRoll !== lastSheetOptions.canRoll) return false;
    if (!isCocMarkOnlyUpdate(lastRenderedData, data)) return false;
    for (const [field, box] of markCheckboxes) {
      if (field.startsWith('skillMarks.')) {
        const key = field.slice('skillMarks.'.length) as keyof Coc7thSheetData['skillMarks'];
        box.checked = data.skillMarks[key] === true;
      } else if (field.startsWith('customSkills.') && field.endsWith('.marked')) {
        const id = field.slice('customSkills.'.length, -'.marked'.length);
        const skill = data.customSkills.find((entry) => entry.id === id);
        if (!skill) return false;
        box.checked = skill.marked;
      } else {
        return false;
      }
    }
    currentSheet = sheet;
    lastSheetOptions = options;
    lastRenderedData = data;
    if (combatCard && combatCard.sheetId === sheet.id) combatCard.data = data;
    return true;
  }

  function renderSheet(sheet: CharacterSheet, options: SystemSheetRenderOptions): void {
    if (!context) return;
    let data: Coc7thSheetData | undefined;
    let parseError: unknown;
    try {
      data = parseCoc7thSheetData(sheet.systemData);
    } catch (error) {
      parseError = error;
    }
    if (data && tryMarkOnlyUpdate(sheet, options, data)) return;
    if (currentSheet && tabBody && tabBody.isConnected) {
      scrollPositions.set(scrollKey(currentSheet.id, activeTab), tabBody.scrollTop);
    }
    if (currentSheet?.id !== sheet.id) {
      activeTab = 'skills';
      combatView = 'weapons';
      // A card that belonged to the sheet being left goes with it. A history
      // card for another sheet stays open, because it is independent UI.
      if (combatCard && combatCard.sheetId === currentSheet?.id) {
        combatCard = undefined;
        combatCardCollapsed = false;
        combatCardPosition = undefined;
      }
    }
    currentSheet = sheet;
    lastSheetOptions = options;
    removeRoot();

    if (!data) {
      lastRenderedData = undefined;
      renderError(parseError instanceof Error ? parseError.message : 'Не удалось открыть лист CoC-7th.');
      return;
    }
    lastRenderedData = data;

    if (combatCard && combatCard.sheetId === sheet.id) {
      combatCard.data = data;
      if (!combatCard.readOnly) {
        combatCard.editable = options.editing && options.canEdit;
        combatCard.canEdit = options.canEdit;
      }
    }

    // A shared-history deep link reveals the concrete combat card. The focus
    // arrives only on the render caused by the link; later edits keep the card
    // open through the local combat-card state.
    if (options.focus?.collection === 'weapons' || options.focus?.collection === 'spells') {
      activeTab = 'combat';
      combatView = options.focus.collection === 'weapons' ? 'weapons' : 'spells';
      combatCard = {
        kind: options.focus.collection === 'weapons' ? 'weapon' : 'spell',
        id: options.focus.id,
        sheetId: sheet.id,
        data,
        editable: options.editing && options.canEdit,
        canEdit: options.canEdit,
        readOnly: false,
      };
      combatCardCollapsed = false;
      combatCardPosition = undefined;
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
    if (!combatCard) clearCombatCardLayer();
    else if (combatCard.sheetId === sheet.id) renderCombatCard();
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
      lastRenderedData = undefined;
      activeTab = 'skills';
      combatCard = undefined;
      lastSheetOptions = undefined;
      combatCardCollapsed = false;
      combatCardPosition = undefined;
      markCheckboxes.clear();
      clearCombatCardLayer();
      closeSanityDamageDialog();
      context = undefined;
    },

    closeTransientUi() {
      combatCard = undefined;
      lastSheetOptions = undefined;
      combatCardCollapsed = false;
      combatCardPosition = undefined;
      clearCombatCardLayer();
      closeSanityDamageDialog();
    },

    openSheetCard(sheetId, collection, id) {
      if (collection !== 'weapons' && collection !== 'spells') return false;
      return openCombatCardFromHistory(sheetId, collection, id);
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

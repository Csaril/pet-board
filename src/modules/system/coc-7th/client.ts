import type {
  CharacterSheet,
  CocAttackDetails,
  CocCheckKind,
  CocMadnessDetails,
  CocMadnessPsychosomaticManifestation,
  CocMadnessSummaryDetails,
  CocMadnessSummaryPlacement,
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
import {
  COC_MADNESS_MANIAS_COUNT,
  COC_MADNESS_PHOBIAS_COUNT,
  cocMania,
  cocPhobia,
  filterCocManias,
  filterCocPhobias,
} from './madness.js';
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
  let madnessDialogLayerEl: HTMLElement | undefined;
  let madnessSummaryDialogLayerEl: HTMLElement | undefined;
  let madnessPending = false;
  let madnessSummaryPending = false;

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

  function cocRoundsWord(count: number): string {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return 'раунд';
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'раунда';
    return 'раундов';
  }

  function madnessManifestationLabel(manifestation: CocMadnessPsychosomaticManifestation, limb: string | null): string {
    if (manifestation === 'blindness') return 'Временная слепота';
    if (manifestation === 'deafness') return 'Временная глухота';
    return limb ? `Паралич конечности: ${limb}` : 'Паралич конечности';
  }

  function madnessNeedsClarification(madness: CocMadnessDetails): boolean {
    if (madness.effectKey === 'psychosomatic') return !madness.psychosomatic;
    if (madness.effectKey === 'significant-person') return !madness.significantPerson;
    if (madness.effectKey === 'phobia') return !madness.phobia;
    if (madness.effectKey === 'mania') return !madness.mania;
    return false;
  }

  function madnessActionLabel(effectKey: CocMadnessDetails['effectKey']): string {
    if (effectKey === 'psychosomatic') return 'Указать проявление';
    if (effectKey === 'significant-person') return 'Указать значимого человека';
    if (effectKey === 'phobia') return 'Выбрать фобию';
    if (effectKey === 'mania') return 'Выбрать манию';
    return 'Уточнить';
  }

  function madnessSummaryNeedsClarification(summary: CocMadnessSummaryDetails): boolean {
    if (summary.resolutionRequestId) return false;
    if (summary.effectKey === 'robbed') return summary.hasValuableProperty && !summary.luck;
    if (summary.effectKey === 'beaten') {
      return Boolean(summary.health && !summary.health.applied
        && summary.health.before !== null && summary.health.after !== null);
    }
    if (summary.effectKey === 'ideals') return !summary.ideal;
    if (summary.effectKey === 'significant-people') return !summary.significantPerson;
    if (summary.effectKey === 'incarceration') return !summary.placement;
    if (summary.effectKey === 'panic-flight') return !summary.flightLocation;
    if (summary.effectKey === 'phobia') return !summary.phobia;
    if (summary.effectKey === 'mania') return !summary.mania;
    return false;
  }

  function madnessSummaryActionLabel(summary: CocMadnessSummaryDetails): string {
    if (summary.effectKey === 'robbed') return 'Провести проверку Удачи';
    if (summary.effectKey === 'beaten') return 'Подтвердить снижение ОЗ';
    if (summary.effectKey === 'ideals') return 'Указать черту';
    if (summary.effectKey === 'significant-people') return 'Указать значимого человека';
    if (summary.effectKey === 'incarceration') return 'Указать место заключения';
    if (summary.effectKey === 'panic-flight') return 'Указать место';
    if (summary.effectKey === 'phobia') return 'Выбрать фобию';
    if (summary.effectKey === 'mania') return 'Выбрать манию';
    return 'Уточнить';
  }

  function summaryPlacementLabel(placement: CocMadnessSummaryPlacement): string {
    return placement === 'hospital' ? 'Психиатрическая больница' : 'Полицейский участок';
  }

  function summaryDetailBlock(label: string, value: string): HTMLElement {
    const block = el('div', 'coc-madness-detail');
    block.append(
      el('span', 'coc-madness-detail-label', label),
      el('strong', 'coc-madness-detail-value', value),
    );
    return block;
  }

  function summaryHealthGrid(health: CocMadnessSummaryDetails['health']): HTMLElement | null {
    if (!health || health.before === null || health.after === null || health.loss === null) return null;
    const grid = el('div', 'coc-madness-summary-grid');
    grid.append(
      summaryDetailBlock('ОЗ до безумия', String(health.before)),
      summaryDetailBlock('Новые ОЗ', String(health.after)),
      summaryDetailBlock('Потеря ОЗ', String(health.loss)),
    );
    return grid;
  }

  function canResolveMadness(roll: DiceRollEntry): boolean {
    if (!context) return false;
    const identity = context.services.getIdentity();
    return identity.role === 'gm' || roll.characterOwnerId === identity.participantId;
  }

  function closeMadnessDialog(): void {
    madnessDialogLayerEl?.remove();
    madnessDialogLayerEl = undefined;
  }

  function closeMadnessSummaryDialog(): void {
    madnessSummaryDialogLayerEl?.remove();
    madnessSummaryDialogLayerEl = undefined;
  }

  function cocHoursWord(count: number): string {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return 'час';
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'часа';
    return 'часов';
  }

  interface EntryPickerConfig {
    roll: DiceRollEntry;
    kind: 'phobia' | 'mania';
    title: string;
    ariaLabel: string;
    targetText: string;
    commandType: 'dice:coc:madness-resolve' | 'dice:coc:madness-summary-resolve';
    close: () => void;
    isActive: (layer: HTMLElement) => boolean;
    activate: (layer: HTMLElement) => void;
  }

  /**
   * Shared manual/d100 picker for both «Текущее безумие» and «Сводка
   * безумия». It reuses the same 100-entry phobia/mania tables and search; only
   * the command that persists the chosen row differs.
   */
  function openEntryPickerDialog(config: EntryPickerConfig): void {
    if (!context) return;
    config.close();
    const isMania = config.kind === 'mania';
    const entryKind = isMania ? 'mania' : 'phobia';
    const entryNoun = isMania ? 'манию' : 'фобию';
    const lookup = (number: number) => (isMania ? cocMania(number) : cocPhobia(number));
    const filter = (query: string) => (isMania ? filterCocManias(query) : filterCocPhobias(query));
    const totalCount = isMania ? COC_MADNESS_MANIAS_COUNT : COC_MADNESS_PHOBIAS_COUNT;

    const layer = el('div', 'coc7th-card-layer');
    const panel = el('div', 'coc7th-card coc7th-floating-card coc-madness-dialog');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', config.ariaLabel);
    panel.dataset.effect = config.kind;

    const header = el('div', 'coc7th-card-head');
    header.append(el('h3', 'coc7th-card-title', config.title));
    const closeButton = el('button', 'coc7th-card-close', '×');
    closeButton.type = 'button';
    closeButton.title = 'Закрыть окно';
    closeButton.setAttribute('aria-label', 'Закрыть окно');
    closeButton.addEventListener('click', config.close);
    header.append(closeButton);
    panel.append(header);
    panel.append(el('p', 'coc-madness-target', config.targetText));

    const errorNode = el('p', 'coc-madness-error');
    errorNode.setAttribute('role', 'alert');
    const footer = el('div', 'coc-madness-actions');
    let busy = false;
    const setControlsDisabled = (disabled: boolean): void => {
      for (const node of panel.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')) {
        node.disabled = disabled;
      }
    };
    const submit = async (payload: Record<string, unknown>): Promise<void> => {
      if (!context || busy || !config.isActive(layer)) return;
      errorNode.textContent = '';
      busy = true;
      setControlsDisabled(true);
      let ok = false;
      try {
        const result = await context.services.commandResult(config.commandType, {
          rollId: config.roll.id,
          ...payload,
        });
        ok = Boolean(result && typeof result === 'object');
      } catch {
        ok = false;
      }
      if (!context || !config.isActive(layer)) return;
      if (ok) {
        config.close();
        return;
      }
      busy = false;
      setControlsDisabled(false);
      if (!errorNode.textContent) errorNode.textContent = 'Не удалось сохранить уточнение.';
    };
    const cancelButton = (): HTMLButtonElement => {
      const button = el('button', 'secondary coc-madness-cancel', 'Отмена');
      button.type = 'button';
      button.addEventListener('click', config.close);
      return button;
    };

    panel.append(el(
      'p',
      'coc-madness-note',
      `Выберите ${entryNoun} вручную или бросьте d100 — значение 1–100 однозначно определяет запись таблицы.`,
    ));
    const searchField = el('label', 'coc-madness-field');
    searchField.append(el('span', '', 'Поиск по названию или описанию'));
    const searchInput = el('input', 'coc7th-input coc-madness-phobia-search');
    searchInput.type = 'search';
    searchInput.placeholder = isMania ? 'Например, клептомания или поджог' : 'Например, вода или пауки';
    searchInput.setAttribute('aria-label', isMania ? 'Поиск мании' : 'Поиск фобии');
    searchField.append(searchInput);
    const countNode = el('p', 'coc-madness-phobia-count');
    const list = el('div', 'coc-madness-phobia-list');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', isMania ? 'Список маний' : 'Список фобий');
    const preview = el('p', 'coc-madness-phobia-preview', isMania ? 'Мания не выбрана.' : 'Фобия не выбрана.');
    let selectedNumber: number | null = null;
    const updatePreview = (): void => {
      if (selectedNumber === null) {
        preview.textContent = isMania ? 'Мания не выбрана.' : 'Фобия не выбрана.';
        return;
      }
      const entry = lookup(selectedNumber);
      preview.textContent = `Выбрано: №${entry.number} ${entry.name} — ${entry.description}`;
    };
    const renderEntryList = (): void => {
      const entries = filter(searchInput.value);
      countNode.textContent = `Показано: ${entries.length} из ${totalCount}`;
      list.replaceChildren();
      if (!entries.length) {
        list.append(el('p', 'coc-madness-empty', 'Ничего не найдено.'));
        return;
      }
      for (const entry of entries) {
        const button = el('button', 'coc-madness-phobia-item');
        button.type = 'button';
        button.dataset.number = String(entry.number);
        button.setAttribute('role', 'option');
        const active = selectedNumber === entry.number;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-selected', String(active));
        const itemHead = el('span', 'coc-madness-phobia-item-head');
        itemHead.append(
          el('span', 'coc-madness-phobia-number', `№${entry.number}`),
          el('strong', 'coc-madness-phobia-name', entry.name),
        );
        button.append(itemHead, el('span', 'coc-madness-phobia-desc', entry.description));
        button.addEventListener('click', () => {
          selectedNumber = entry.number;
          for (const item of list.querySelectorAll<HTMLButtonElement>('.coc-madness-phobia-item')) {
            const isSelected = Number(item.dataset.number) === selectedNumber;
            item.classList.toggle('is-active', isSelected);
            item.setAttribute('aria-selected', String(isSelected));
          }
          errorNode.textContent = '';
          updatePreview();
        });
        list.append(button);
      }
    };
    searchInput.addEventListener('input', () => {
      errorNode.textContent = '';
      renderEntryList();
    });
    renderEntryList();
    panel.append(searchField, countNode, list, preview);
    const rollButton = el('button', 'secondary coc-madness-roll-phobia', 'Бросить d100');
    rollButton.type = 'button';
    rollButton.title = isMania
      ? 'Автоматически определить манию по таблице 1–100'
      : 'Автоматически определить фобию по таблице 1–100';
    rollButton.addEventListener('click', () => void submit({ [entryKind]: { method: 'roll' } }));
    const confirmButton = el('button', 'coc-madness-confirm', isMania ? 'Добавить манию' : 'Добавить фобию');
    confirmButton.type = 'button';
    confirmButton.addEventListener('click', () => {
      if (selectedNumber === null) {
        errorNode.textContent = `Выберите ${entryNoun} из списка или бросьте d100.`;
        return;
      }
      void submit({ [entryKind]: { method: 'manual', number: selectedNumber } });
    });
    footer.append(cancelButton(), rollButton, confirmButton);
    panel.append(errorNode, footer);
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        config.close();
      }
    });
    layer.append(panel);
    context.elements.floatingLayer.append(layer);
    config.activate(layer);
    makeFloatingCardDraggable(panel, header, { keepInViewport: true });
  }

  /**
   * Compact clarification window for the current-madness results that need a
   * choice. It never edits the sheet locally: confirmation sends one resolve
   * command to the server, which updates the same history entry and broadcasts
   * the authoritative room state.
   */
  function openMadnessDialog(roll: DiceRollEntry, madness: CocMadnessDetails): void {
    if (!context || !madnessNeedsClarification(madness)) return;
    closeMadnessSummaryDialog();
    if (madness.effectKey === 'phobia' || madness.effectKey === 'mania') {
      const isMania = madness.effectKey === 'mania';
      const character = madness.characterName || roll.abilityCharacterName || 'Персонаж';
      openEntryPickerDialog({
        roll,
        kind: isMania ? 'mania' : 'phobia',
        title: isMania ? 'Выбор мании' : `Текущее безумие · ${madness.effectName}`,
        ariaLabel: isMania ? 'Текущее безумие: выбор мании' : 'Текущее безумие: выбор фобии',
        targetText: `${character} · d10 эффекта: ${madness.roll} · длительность: ${madness.durationRounds} ${cocRoundsWord(madness.durationRounds)}`,
        commandType: 'dice:coc:madness-resolve',
        close: closeMadnessDialog,
        isActive: (candidate) => madnessDialogLayerEl === candidate,
        activate: (candidate) => { madnessDialogLayerEl = candidate; },
      });
      return;
    }
    closeMadnessDialog();
    const layer = el('div', 'coc7th-card-layer');
    const panel = el('div', 'coc7th-card coc7th-floating-card coc-madness-dialog');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Текущее безумие: уточнение');
    panel.dataset.effect = madness.effectKey;

    const header = el('div', 'coc7th-card-head');
    header.append(el('h3', 'coc7th-card-title', `Текущее безумие · ${madness.effectName}`));
    const closeButton = el('button', 'coc7th-card-close', '×');
    closeButton.type = 'button';
    closeButton.title = 'Закрыть окно';
    closeButton.setAttribute('aria-label', 'Закрыть окно');
    closeButton.addEventListener('click', closeMadnessDialog);
    header.append(closeButton);
    panel.append(header);

    const target = el('p', 'coc-madness-target');
    const character = madness.characterName || roll.abilityCharacterName || 'Персонаж';
    target.textContent = `${character} · d10 эффекта: ${madness.roll} · длительность: ${madness.durationRounds} ${cocRoundsWord(madness.durationRounds)}`;
    panel.append(target);

    const errorNode = el('p', 'coc-madness-error');
    errorNode.setAttribute('role', 'alert');
    const footer = el('div', 'coc-madness-actions');
    let busy = false;

    const setControlsDisabled = (disabled: boolean): void => {
      for (const node of panel.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')) {
        node.disabled = disabled;
      }
    };
    const submit = async (payload: Record<string, unknown>): Promise<void> => {
      if (!context || busy || madnessDialogLayerEl !== layer) return;
      errorNode.textContent = '';
      busy = true;
      setControlsDisabled(true);
      let ok = false;
      try {
        const result = await context.services.commandResult('dice:coc:madness-resolve', {
          rollId: roll.id,
          ...payload,
        });
        ok = Boolean(result && typeof result === 'object');
      } catch {
        ok = false;
      }
      if (!context || madnessDialogLayerEl !== layer) return;
      if (ok) {
        closeMadnessDialog();
        return;
      }
      busy = false;
      setControlsDisabled(false);
      if (!errorNode.textContent) errorNode.textContent = 'Не удалось сохранить уточнение.';
    };
    const cancelButton = (): HTMLButtonElement => {
      const button = el('button', 'secondary coc-madness-cancel', 'Отмена');
      button.type = 'button';
      button.addEventListener('click', closeMadnessDialog);
      return button;
    };

    if (madness.effectKey === 'psychosomatic') {
      panel.append(el('p', 'coc-madness-note', 'Выберите проявление. Продолжительность не изменится.'));
      let selected: CocMadnessPsychosomaticManifestation | undefined;
      const choices = el('div', 'coc-madness-choices');
      choices.setAttribute('role', 'group');
      choices.setAttribute('aria-label', 'Проявление психосоматического расстройства');
      const limbField = el('label', 'coc-madness-field');
      limbField.hidden = true;
      limbField.append(el('span', '', 'Конкретная конечность'));
      const limbInput = el('input', 'coc7th-input coc-madness-limb-input');
      limbInput.type = 'text';
      limbInput.maxLength = 60;
      limbInput.placeholder = 'Например, правая рука';
      limbInput.setAttribute('aria-label', 'Конкретная конечность');
      limbInput.addEventListener('input', () => { errorNode.textContent = ''; });
      limbField.append(limbInput);

      const options: ReadonlyArray<{ id: CocMadnessPsychosomaticManifestation; label: string }> = [
        { id: 'blindness', label: 'Временная слепота' },
        { id: 'deafness', label: 'Временная глухота' },
        { id: 'limb-paralysis', label: 'Паралич конечности' },
      ];
      const choiceButtons: HTMLButtonElement[] = [];
      for (const option of options) {
        const button = el('button', 'coc-madness-choice', option.label);
        button.type = 'button';
        button.dataset.manifestation = option.id;
        button.setAttribute('aria-pressed', 'false');
        button.addEventListener('click', () => {
          selected = option.id;
          for (const candidate of choiceButtons) {
            const active = candidate === button;
            candidate.classList.toggle('is-active', active);
            candidate.setAttribute('aria-pressed', String(active));
          }
          limbField.hidden = option.id !== 'limb-paralysis';
          errorNode.textContent = '';
          if (option.id === 'limb-paralysis') limbInput.focus();
        });
        choiceButtons.push(button);
        choices.append(button);
      }
      panel.append(choices, limbField);
      const confirmButton = el('button', 'coc-madness-confirm', 'Подтвердить');
      confirmButton.type = 'button';
      confirmButton.addEventListener('click', () => {
        if (!selected) {
          errorNode.textContent = 'Выберите проявление.';
          return;
        }
        if (selected === 'limb-paralysis') {
          const limb = limbInput.value.trim();
          if (!limb) {
            errorNode.textContent = 'Укажите конкретную конечность.';
            limbInput.focus();
            return;
          }
          if (limb.length > 60) {
            errorNode.textContent = 'Название конечности должно быть не длиннее 60 символов.';
            return;
          }
          void submit({ psychosomatic: { manifestation: selected, limb } });
          return;
        }
        void submit({ psychosomatic: { manifestation: selected } });
      });
      footer.append(cancelButton(), confirmButton);
    } else if (madness.effectKey === 'significant-person') {
      panel.append(el('p', 'coc-madness-note', 'Укажите, кого персонаж принимает за значимого для себя человека.'));
      const field = el('label', 'coc-madness-field');
      field.append(el('span', '', 'Значимый человек'));
      const personInput = el('input', 'coc7th-input coc-madness-person-input');
      personInput.type = 'text';
      personInput.maxLength = 120;
      personInput.placeholder = 'Имя или описание человека';
      personInput.setAttribute('aria-label', 'Значимый человек');
      personInput.addEventListener('input', () => { errorNode.textContent = ''; });
      field.append(personInput);
      panel.append(
        field,
        el('p', 'coc-madness-note', 'В листе нет раздела «Значимые люди» — имя сохранится только в этом результате истории.'),
      );
      const confirmButton = el('button', 'coc-madness-confirm', 'Подтвердить');
      confirmButton.type = 'button';
      const confirm = (): void => {
        const person = personInput.value.trim();
        if (!person) {
          errorNode.textContent = 'Укажите значимого человека.';
          personInput.focus();
          return;
        }
        if (person.length > 120) {
          errorNode.textContent = 'Имя значимого человека должно быть не длиннее 120 символов.';
          return;
        }
        void submit({ significantPerson: person });
      };
      confirmButton.addEventListener('click', confirm);
      personInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          confirm();
        }
      });
      footer.append(cancelButton(), confirmButton);
    } else {
      return;
    }

    panel.append(errorNode, footer);
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMadnessDialog();
      }
    });
    layer.append(panel);
    context.elements.floatingLayer.append(layer);
    madnessDialogLayerEl = layer;
    makeFloatingCardDraggable(panel, header, { keepInViewport: true });
  }

  function renderMadnessCard(madness: CocMadnessDetails, roll: DiceRollEntry): HTMLElement {
    const card = el('div', 'coc-roll-card coc-madness-card');
    const head = el('div', 'coc-roll-card-head');
    const badges = el('span', 'coc-roll-badges');
    badges.append(
      el('span', 'coc-roll-badge coc-madness-badge', 'Текущее безумие'),
      el('span', 'coc-roll-die-badge', 'd10'),
    );
    head.append(badges);
    card.append(head);

    const headline = el('div', 'coc-madness-headline');
    headline.append(
      el('strong', 'coc-madness-roll', String(madness.roll)),
      el('strong', 'coc-madness-effect', madness.effectName),
    );
    card.append(headline);
    card.append(el('p', 'coc-madness-description', madness.description));

    const meta = el('dl', 'coc-roll-meta');
    const metaRow = (label: string, value: string): void => {
      const row = el('div');
      row.append(el('dt', '', label), el('dd', '', value));
      meta.append(row);
    };
    metaRow('Персонаж', madness.characterName || roll.abilityCharacterName || '—');
    metaRow('Бросок эффекта', `d10 = ${madness.roll}`);
    metaRow('Бросок длительности', `d10 = ${madness.durationRoll}`);
    metaRow('Продолжительность', `${madness.durationRounds} ${cocRoundsWord(madness.durationRounds)}`);
    card.append(meta);

    if (madness.effectKey === 'psychosomatic') {
      if (madness.psychosomatic) {
        const block = el('div', 'coc-madness-detail');
        block.append(el('span', 'coc-madness-detail-label', 'Проявление'));
        block.append(el('strong', 'coc-madness-detail-value', madnessManifestationLabel(
          madness.psychosomatic.manifestation,
          madness.psychosomatic.limb,
        )));
        card.append(block);
      } else {
        card.append(el('div', 'coc-madness-pending', 'Проявление не указано.'));
      }
    } else if (madness.effectKey === 'significant-person') {
      if (madness.significantPerson) {
        const block = el('div', 'coc-madness-detail');
        block.append(el('span', 'coc-madness-detail-label', 'Значимый человек'));
        block.append(el('strong', 'coc-madness-detail-value', madness.significantPerson));
        card.append(block);
      } else {
        card.append(el('div', 'coc-madness-pending', 'Значимый человек не указан.'));
      }
    } else if (madness.effectKey === 'phobia') {
      if (madness.phobia) {
        const block = el('div', 'coc-madness-phobia');
        const headRow = el('div', 'coc-madness-phobia-head');
        headRow.append(
          el('span', 'coc-madness-detail-label', 'Приобретённая фобия'),
          el('strong', 'coc-madness-phobia-name', madness.phobia.name),
          el('span', 'coc-madness-phobia-number', `№${madness.phobia.number}`),
        );
        block.append(headRow);
        block.append(el(
          'div',
          'coc-madness-phobia-meta',
          madness.phobia.method === 'roll'
            ? `Бросок d100: ${madness.phobia.number}`
            : 'Выбрано вручную из таблицы',
        ));
        block.append(el('p', 'coc-madness-phobia-description', madness.phobia.description));
        block.append(el(
          'p',
          'coc-madness-phobia-duration',
          `Проявляется в течение ${madness.durationRounds} ${cocRoundsWord(madness.durationRounds)}.`,
        ));
        card.append(block);
      } else {
        card.append(el('div', 'coc-madness-pending', 'Фобия не выбрана.'));
      }
    } else if (madness.effectKey === 'mania') {
      if (madness.mania) {
        const block = el('div', 'coc-madness-mania');
        const headRow = el('div', 'coc-madness-phobia-head');
        headRow.append(
          el('span', 'coc-madness-detail-label', 'Мания'),
          el('strong', 'coc-madness-phobia-name', madness.mania.name),
          el('span', 'coc-madness-phobia-number', `№${madness.mania.number}`),
        );
        block.append(headRow);
        block.append(el(
          'div',
          'coc-madness-phobia-meta',
          madness.mania.method === 'roll'
            ? `Бросок d100: ${madness.mania.number}`
            : 'Выбрано вручную из таблицы',
        ));
        block.append(el('p', 'coc-madness-phobia-description', madness.mania.description));
        block.append(el(
          'p',
          'coc-madness-phobia-duration',
          `Длится ${madness.durationRounds} ${cocRoundsWord(madness.durationRounds)}.`,
        ));
        card.append(block);
      } else {
        card.append(el('div', 'coc-madness-pending', 'Мания не выбрана.'));
      }
    }

    if (madnessNeedsClarification(madness) && canResolveMadness(roll)) {
      const actions = el('div', 'coc-roll-actions');
      const button = el('button', 'coc-madness-action', madnessActionLabel(madness.effectKey));
      button.type = 'button';
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        openMadnessDialog(roll, madness);
      });
      actions.append(button);
      card.append(actions);
    }
    return card;
  }

  /**
   * Clarification window for «Сводка безумия». Results 9 and 10 jump straight
   * to the shared manual/d100 phobia/mania picker; the rest ask only for the
   * detail or confirmation required by their rule row.
   */
  function openMadnessSummaryDialog(roll: DiceRollEntry, summary: CocMadnessSummaryDetails): void {
    if (!context || !madnessSummaryNeedsClarification(summary)) return;
    closeMadnessDialog();
    if (summary.effectKey === 'phobia' || summary.effectKey === 'mania') {
      const isMania = summary.effectKey === 'mania';
      const character = summary.characterName || roll.abilityCharacterName || 'Персонаж';
      const duration = summary.durationHours === null
        ? ''
        : ` · длительность: ${summary.durationHours} ${cocHoursWord(summary.durationHours)}`;
      openEntryPickerDialog({
        roll,
        kind: isMania ? 'mania' : 'phobia',
        title: isMania ? 'Выбор мании' : 'Выбор фобии',
        ariaLabel: isMania ? 'Сводка безумия: выбор мании' : 'Сводка безумия: выбор фобии',
        targetText: `${character} · d10: ${summary.roll}${duration}`,
        commandType: 'dice:coc:madness-summary-resolve',
        close: closeMadnessSummaryDialog,
        isActive: (candidate) => madnessSummaryDialogLayerEl === candidate,
        activate: (candidate) => { madnessSummaryDialogLayerEl = candidate; },
      });
      return;
    }

    closeMadnessSummaryDialog();
    const layer = el('div', 'coc7th-card-layer');
    const panel = el('div', 'coc7th-card coc7th-floating-card coc-madness-dialog');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', `Сводка безумия: ${summary.effectName}`);
    panel.dataset.effect = summary.effectKey;

    const header = el('div', 'coc7th-card-head');
    header.append(el('h3', 'coc7th-card-title', `Сводка безумия · ${summary.effectName}`));
    const closeButton = el('button', 'coc7th-card-close', '×');
    closeButton.type = 'button';
    closeButton.title = 'Закрыть окно';
    closeButton.setAttribute('aria-label', 'Закрыть окно');
    closeButton.addEventListener('click', closeMadnessSummaryDialog);
    header.append(closeButton);
    panel.append(header);

    const character = summary.characterName || roll.abilityCharacterName || 'Персонаж';
    const targetParts = [character, `d10: ${summary.roll}`];
    if (summary.durationHours !== null) {
      targetParts.push(summary.isMinimumDuration
        ? `минимум ${summary.durationHours} ${cocHoursWord(summary.durationHours)}`
        : `длительность: ${summary.durationHours} ${cocHoursWord(summary.durationHours)}`);
    }
    panel.append(el('p', 'coc-madness-target', targetParts.join(' · ')));

    const errorNode = el('p', 'coc-madness-error');
    errorNode.setAttribute('role', 'alert');
    const footer = el('div', 'coc-madness-actions');
    let busy = false;
    const setControlsDisabled = (disabled: boolean): void => {
      for (const node of panel.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')) {
        node.disabled = disabled;
      }
    };
    const submit = async (payload: Record<string, unknown>): Promise<void> => {
      if (!context || busy || madnessSummaryDialogLayerEl !== layer) return;
      errorNode.textContent = '';
      busy = true;
      setControlsDisabled(true);
      let ok = false;
      try {
        const result = await context.services.commandResult('dice:coc:madness-summary-resolve', {
          rollId: roll.id,
          ...payload,
        });
        ok = Boolean(result && typeof result === 'object');
      } catch {
        ok = false;
      }
      if (!context || madnessSummaryDialogLayerEl !== layer) return;
      if (ok) {
        closeMadnessSummaryDialog();
        return;
      }
      busy = false;
      setControlsDisabled(false);
      if (!errorNode.textContent) errorNode.textContent = 'Не удалось сохранить уточнение.';
    };
    const cancelButton = (): HTMLButtonElement => {
      const button = el('button', 'secondary coc-madness-cancel', 'Отмена');
      button.type = 'button';
      button.addEventListener('click', closeMadnessSummaryDialog);
      return button;
    };

    if (summary.effectKey === 'robbed') {
      panel.append(el(
        'p',
        'coc-madness-note',
        'Проверка Удачи существующим броском навыка определит, не украдено ли ценное имущество из биографии сыщика. Нужно заполненное значение Удачи в листе.',
      ));
      panel.append(el(
        'p',
        'coc-madness-note',
        'Остальные ценности считаются похищенными автоматически. Предметы и имущество в листе не удаляются без подтверждения Хранителя.',
      ));
      const confirmButton = el('button', 'coc-madness-confirm', 'Провести проверку Удачи');
      confirmButton.type = 'button';
      confirmButton.addEventListener('click', () => void submit({ luckCheck: true }));
      footer.append(cancelButton(), confirmButton);
    } else if (summary.effectKey === 'beaten') {
      const grid = summaryHealthGrid(summary.health);
      if (grid) panel.append(grid);
      panel.append(el(
        'p',
        'coc-madness-note',
        'Серьёзных ран нет; причина травм определяется Хранителем. Текущие ОЗ в листе изменятся только после подтверждения и только один раз.',
      ));
      const confirmButton = el('button', 'coc-madness-confirm', 'Подтвердить изменение ОЗ');
      confirmButton.type = 'button';
      confirmButton.addEventListener('click', () => void submit({ applyHealth: true }));
      footer.append(cancelButton(), confirmButton);
    } else if (summary.effectKey === 'ideals') {
      panel.append(el(
        'p',
        'coc-madness-note',
        'В текущем листе нет раздела «Идеалы и принципы» — Хранитель может указать подходящую черту вручную.',
      ));
      const field = el('label', 'coc-madness-field');
      field.append(el('span', '', 'Черта из «Идеалов и принципов»'));
      const traitInput = el('input', 'coc7th-input coc-madness-ideal-input');
      traitInput.type = 'text';
      traitInput.maxLength = 240;
      traitInput.placeholder = 'Например, религиозные убеждения';
      traitInput.setAttribute('aria-label', 'Черта из идеалов и принципов');
      traitInput.addEventListener('input', () => { errorNode.textContent = ''; });
      field.append(traitInput);
      panel.append(field);
      const confirmButton = el('button', 'coc-madness-confirm', 'Сохранить черту');
      confirmButton.type = 'button';
      const confirm = (): void => {
        const ideal = traitInput.value.trim();
        if (!ideal) {
          errorNode.textContent = 'Укажите черту из «Идеалов и принципов».';
          traitInput.focus();
          return;
        }
        if (ideal.length > 240) {
          errorNode.textContent = 'Черта должна быть не длиннее 240 символов.';
          return;
        }
        void submit({ ideal });
      };
      confirmButton.addEventListener('click', confirm);
      traitInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          confirm();
        }
      });
      footer.append(cancelButton(), confirmButton);
    } else if (summary.effectKey === 'significant-people') {
      panel.append(el(
        'p',
        'coc-madness-note',
        'В текущем листе нет раздела «Значимые люди» — укажите самого значимого человека вручную.',
      ));
      const personField = el('label', 'coc-madness-field');
      personField.append(el('span', '', 'Значимый человек'));
      const personInput = el('input', 'coc7th-input coc-madness-person-input');
      personInput.type = 'text';
      personInput.maxLength = 120;
      personInput.placeholder = 'Имя или описание человека';
      personInput.setAttribute('aria-label', 'Значимый человек');
      personInput.addEventListener('input', () => { errorNode.textContent = ''; });
      personField.append(personInput);
      const minDuration = summary.durationRoll ?? 1;
      const durationField = el('label', 'coc-madness-field');
      durationField.append(el('span', '', `Продолжительность, ч (минимум ${minDuration})`));
      const durationInput = el('input', 'coc7th-input coc-madness-duration-input');
      durationInput.type = 'number';
      durationInput.min = String(minDuration);
      durationInput.max = '9999';
      durationInput.step = '1';
      durationInput.placeholder = `Минимум ${minDuration}`;
      durationInput.setAttribute('aria-label', 'Продолжительность в часах');
      durationInput.addEventListener('input', () => { errorNode.textContent = ''; });
      durationField.append(durationInput);
      panel.append(personField, durationField);
      const confirmButton = el('button', 'coc-madness-confirm', 'Сохранить');
      confirmButton.type = 'button';
      const confirm = (): void => {
        const person = personInput.value.trim();
        if (!person) {
          errorNode.textContent = 'Укажите значимого человека.';
          personInput.focus();
          return;
        }
        if (person.length > 120) {
          errorNode.textContent = 'Имя значимого человека должно быть не длиннее 120 символов.';
          return;
        }
        const rawDuration = durationInput.value.trim();
        let durationHours: number | undefined;
        if (rawDuration) {
          const parsed = Number(rawDuration);
          if (!Number.isInteger(parsed) || parsed < minDuration || parsed > 9999) {
            errorNode.textContent = `Продолжительность должна быть целым числом от ${minDuration} до 9999 часов.`;
            durationInput.focus();
            return;
          }
          durationHours = parsed;
        }
        void submit(durationHours === undefined ? { significantPerson: person } : { significantPerson: person, durationHours });
      };
      confirmButton.addEventListener('click', confirm);
      personInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          confirm();
        }
      });
      durationInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          confirm();
        }
      });
      footer.append(cancelButton(), confirmButton);
    } else if (summary.effectKey === 'incarceration') {
      panel.append(el(
        'p',
        'coc-madness-note',
        'Выберите, где сыщик пришёл в себя. Дополнительная продолжительность правилом не предусмотрена.',
      ));
      let selected: CocMadnessSummaryPlacement | undefined;
      const choices = el('div', 'coc-madness-choices is-two');
      choices.setAttribute('role', 'group');
      choices.setAttribute('aria-label', 'Место заключения');
      const options: ReadonlyArray<{ id: CocMadnessSummaryPlacement; label: string }> = [
        { id: 'hospital', label: 'Психиатрическая больница' },
        { id: 'police', label: 'Полицейский участок' },
      ];
      const choiceButtons: HTMLButtonElement[] = [];
      for (const option of options) {
        const button = el('button', 'coc-madness-choice', option.label);
        button.type = 'button';
        button.dataset.placement = option.id;
        button.setAttribute('aria-pressed', 'false');
        button.addEventListener('click', () => {
          selected = option.id;
          for (const candidate of choiceButtons) {
            const active = candidate === button;
            candidate.classList.toggle('is-active', active);
            candidate.setAttribute('aria-pressed', String(active));
          }
          errorNode.textContent = '';
        });
        choiceButtons.push(button);
        choices.append(button);
      }
      panel.append(choices);
      const confirmButton = el('button', 'coc-madness-confirm', 'Сохранить место');
      confirmButton.type = 'button';
      confirmButton.addEventListener('click', () => {
        if (!selected) {
          errorNode.textContent = 'Выберите место заключения.';
          return;
        }
        void submit({ placement: selected });
      });
      footer.append(cancelButton(), confirmButton);
    } else if (summary.effectKey === 'panic-flight') {
      panel.append(el(
        'p',
        'coc-madness-note',
        'Укажите место, где сыщик пришёл в себя. Дополнительные броски продолжительности не выполняются.',
      ));
      const field = el('label', 'coc-madness-field');
      field.append(el('span', '', 'Место, где сыщик пришёл в себя'));
      const placeInput = el('input', 'coc7th-input coc-madness-location-input');
      placeInput.type = 'text';
      placeInput.maxLength = 120;
      placeInput.placeholder = 'Например, лес или поезд дальнего следования';
      placeInput.setAttribute('aria-label', 'Место, где сыщик пришёл в себя');
      placeInput.addEventListener('input', () => { errorNode.textContent = ''; });
      field.append(placeInput);
      panel.append(field);
      const confirmButton = el('button', 'coc-madness-confirm', 'Сохранить место');
      confirmButton.type = 'button';
      const confirm = (): void => {
        const place = placeInput.value.trim();
        if (!place) {
          errorNode.textContent = 'Укажите место, где сыщик пришёл в себя.';
          placeInput.focus();
          return;
        }
        if (place.length > 120) {
          errorNode.textContent = 'Название места должно быть не длиннее 120 символов.';
          return;
        }
        void submit({ flightLocation: place });
      };
      confirmButton.addEventListener('click', confirm);
      placeInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          confirm();
        }
      });
      footer.append(cancelButton(), confirmButton);
    } else {
      return;
    }

    panel.append(errorNode, footer);
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMadnessSummaryDialog();
      }
    });
    layer.append(panel);
    context.elements.floatingLayer.append(layer);
    madnessSummaryDialogLayerEl = layer;
    makeFloatingCardDraggable(panel, header, { keepInViewport: true });
  }

  function renderMadnessSummaryCard(summary: CocMadnessSummaryDetails, roll: DiceRollEntry): HTMLElement {
    const card = el('div', 'coc-roll-card coc-madness-card coc-madness-summary-card');
    card.dataset.effect = summary.effectKey;
    const head = el('div', 'coc-roll-card-head');
    const badges = el('span', 'coc-roll-badges');
    badges.append(
      el('span', 'coc-roll-badge coc-madness-badge', 'Сводка безумия'),
      el('span', 'coc-roll-die-badge', 'd10'),
    );
    head.append(badges);
    card.append(head);

    const headline = el('div', 'coc-madness-headline');
    headline.append(
      el('strong', 'coc-madness-roll', String(summary.roll)),
      el('strong', 'coc-madness-effect', summary.effectName),
    );
    card.append(headline);
    card.append(el('p', 'coc-madness-description', summary.description));

    const meta = el('dl', 'coc-roll-meta');
    const metaRow = (label: string, value: string): void => {
      const row = el('div');
      row.append(el('dt', '', label), el('dd', '', value));
      meta.append(row);
    };
    metaRow('Персонаж', summary.characterName || roll.abilityCharacterName || '—');
    metaRow('Бросок эффекта', `d10 = ${summary.roll}`);
    if (summary.durationRoll !== null) metaRow('Бросок длительности', `d10 = ${summary.durationRoll}`);
    if (summary.durationHours !== null) {
      if (summary.isMinimumDuration && summary.durationRoll !== null) {
        metaRow('Минимальная продолжительность', `${summary.durationRoll} ${cocHoursWord(summary.durationRoll)}`);
        if (summary.durationHours !== summary.durationRoll) {
          metaRow('Продолжительность по решению Хранителя', `${summary.durationHours} ${cocHoursWord(summary.durationHours)}`);
        }
      } else {
        metaRow('Продолжительность', `${summary.durationHours} ${cocHoursWord(summary.durationHours)}`);
      }
    }
    card.append(meta);

    if (summary.effectKey === 'robbed') {
      card.append(summaryDetailBlock('Итог', 'Ограблен, но невредим'));
      if (summary.luck) {
        const luckBlock = el('div', 'coc-madness-detail coc-madness-luck');
        luckBlock.append(el('span', 'coc-madness-detail-label', `Проверка Удачи · ${summary.luck.check.name}`));
        luckBlock.append(el(
          'strong',
          'coc-madness-detail-value',
          `Удача ${summary.luck.target} · d100 = ${summary.luck.selected} · ${COC_DEGREE_LABELS[summary.luck.degree]}`,
        ));
        luckBlock.append(el(
          'p',
          'coc-madness-note',
          summary.luck.success
            ? 'Успех: ценное имущество из биографии сыщика не украдено.'
            : 'Провал: ценное имущество из биографии сыщика украдено.',
        ));
        card.append(luckBlock);
      } else if (summary.hasValuableProperty) {
        card.append(el('div', 'coc-madness-pending', 'Проверка Удачи ещё не проводилась.'));
      } else {
        card.append(summaryDetailBlock('Ценное имущество из биографии', 'В листе не отмечено — проверка Удачи не требуется.'));
      }
      card.append(el(
        'p',
        'coc-madness-note',
        'Все остальные ценности считаются похищенными автоматически. Предметы и имущество в листе автоматически не удаляются — последствия подтверждает Хранитель.',
      ));
    } else if (summary.effectKey === 'beaten') {
      const grid = summaryHealthGrid(summary.health);
      if (grid) card.append(grid);
      if (summary.health?.applied) {
        card.append(summaryDetailBlock('Применение', 'ОЗ уменьшены в листе персонажа.'));
      } else if (summary.health && summary.health.before !== null) {
        card.append(el('div', 'coc-madness-pending', 'Изменение ОЗ ожидает подтверждения.'));
      } else {
        card.append(el('div', 'coc-madness-pending', 'Текущие ОЗ не были заполнены при броске — изменение ОЗ не рассчитано.'));
      }
      card.append(el('p', 'coc-madness-note', 'Серьёзных ран нет; причина травм определяется Хранителем.'));
    } else if (summary.effectKey === 'riot') {
      card.append(el(
        'p',
        'coc-madness-note',
        'Масштаб повреждений, пострадавших и погибших определяет Хранитель. Здоровье персонажей и NPC, а также состояние объектов автоматически не изменяются.',
      ));
    } else if (summary.effectKey === 'ideals') {
      if (summary.ideal) card.append(summaryDetailBlock('Черта из «Идеалов и принципов»', summary.ideal));
      else card.append(el('div', 'coc-madness-pending', 'Черта не указана.'));
    } else if (summary.effectKey === 'significant-people') {
      if (summary.significantPerson) card.append(summaryDetailBlock('Значимый человек', summary.significantPerson));
      else card.append(el('div', 'coc-madness-pending', 'Значимый человек не указан.'));
      if (summary.isMinimumDuration && summary.durationRoll !== null) {
        if (summary.durationHours !== null && summary.durationHours > summary.durationRoll) {
          card.append(summaryDetailBlock(
            'Продолжительность по решению Хранителя',
            `${summary.durationHours} ${cocHoursWord(summary.durationHours)} (минимум ${summary.durationRoll} ${cocHoursWord(summary.durationRoll)})`,
          ));
        } else {
          card.append(summaryDetailBlock(
            'Минимальная продолжительность',
            `${summary.durationRoll} ${cocHoursWord(summary.durationRoll)}`,
          ));
        }
      }
    } else if (summary.effectKey === 'incarceration') {
      if (summary.placement) card.append(summaryDetailBlock('Место заключения', summaryPlacementLabel(summary.placement)));
      else card.append(el('div', 'coc-madness-pending', 'Место заключения не указано.'));
    } else if (summary.effectKey === 'panic-flight') {
      if (summary.flightLocation) card.append(summaryDetailBlock('Место, где сыщик пришёл в себя', summary.flightLocation));
      else card.append(el('div', 'coc-madness-pending', 'Место не указано.'));
    } else if (summary.effectKey === 'phobia') {
      if (summary.phobia) {
        const block = el('div', 'coc-madness-phobia');
        const headRow = el('div', 'coc-madness-phobia-head');
        headRow.append(
          el('span', 'coc-madness-detail-label', 'Приобретённая фобия'),
          el('strong', 'coc-madness-phobia-name', summary.phobia.name),
          el('span', 'coc-madness-phobia-number', `№${summary.phobia.number}`),
        );
        block.append(headRow);
        block.append(el(
          'div',
          'coc-madness-phobia-meta',
          summary.phobia.method === 'roll'
            ? `Бросок d100: ${summary.phobia.number}`
            : 'Выбрано вручную из таблицы',
        ));
        block.append(el('p', 'coc-madness-phobia-description', summary.phobia.description));
        if (summary.durationHours !== null) {
          block.append(el(
            'p',
            'coc-madness-phobia-duration',
            `Сыщик приходит в себя через ${summary.durationHours} ${cocHoursWord(summary.durationHours)}.`,
          ));
        }
        card.append(block);
      } else {
        card.append(el('div', 'coc-madness-pending', 'Фобия не выбрана.'));
      }
    } else if (summary.effectKey === 'mania') {
      if (summary.mania) {
        const block = el('div', 'coc-madness-mania');
        const headRow = el('div', 'coc-madness-phobia-head');
        headRow.append(
          el('span', 'coc-madness-detail-label', 'Мания'),
          el('strong', 'coc-madness-phobia-name', summary.mania.name),
          el('span', 'coc-madness-phobia-number', `№${summary.mania.number}`),
        );
        block.append(headRow);
        block.append(el(
          'div',
          'coc-madness-phobia-meta',
          summary.mania.method === 'roll'
            ? `Бросок d100: ${summary.mania.number}`
            : 'Выбрано вручную из таблицы',
        ));
        block.append(el('p', 'coc-madness-phobia-description', summary.mania.description));
        if (summary.durationHours !== null) {
          block.append(el(
            'p',
            'coc-madness-phobia-duration',
            `Длительность: ${summary.durationHours} ${cocHoursWord(summary.durationHours)}.`,
          ));
        }
        card.append(block);
      } else {
        card.append(el('div', 'coc-madness-pending', 'Мания не выбрана.'));
      }
    }

    if (madnessSummaryNeedsClarification(summary) && canResolveMadness(roll)) {
      const actions = el('div', 'coc-roll-actions');
      const button = el('button', 'coc-madness-action', madnessSummaryActionLabel(summary));
      button.type = 'button';
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        openMadnessSummaryDialog(roll, summary);
      });
      actions.append(button);
      card.append(actions);
    }
    return card;
  }

  async function startCurrentMadness(): Promise<void> {
    if (!context || !currentSheet || madnessPending) return;
    if (lastSheetOptions && (!lastSheetOptions.canRoll || lastSheetOptions.editing)) return;
    madnessPending = true;
    try {
      const result = await context.services.commandResult('dice:coc:madness', { sheetId: currentSheet.id });
      if (!context || !result || typeof result !== 'object') return;
      const entry = result as DiceRollEntry;
      const madness = entry.cocRoll?.madness;
      if (!madness) return;
      if (madnessNeedsClarification(madness)) openMadnessDialog(entry, madness);
    } finally {
      madnessPending = false;
    }
  }

  async function startMadnessSummary(): Promise<void> {
    if (!context || !currentSheet || madnessSummaryPending) return;
    if (lastSheetOptions && (!lastSheetOptions.canRoll || lastSheetOptions.editing)) return;
    madnessSummaryPending = true;
    try {
      const result = await context.services.commandResult('dice:coc:madness-summary', { sheetId: currentSheet.id });
      if (!context || !result || typeof result !== 'object') return;
      const entry = result as DiceRollEntry;
      const summary = entry.cocRoll?.madnessSummary;
      if (!summary) return;
      if (madnessSummaryNeedsClarification(summary)) openMadnessSummaryDialog(entry, summary);
    } finally {
      madnessSummaryPending = false;
    }
  }

  function renderRollCard(roll: DiceRollEntry): HTMLElement | undefined {
    const details = roll.cocRoll;
    if (roll.kind !== 'coc' || !details) return undefined;
    if (details.madness) return renderMadnessCard(details.madness, roll);
    if (details.madnessSummary) return renderMadnessSummaryCard(details.madnessSummary, roll);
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
    const currentButton = el('button', 'coc7th-madness-button coc7th-madness-current', 'Текущее');
    currentButton.type = 'button';
    currentButton.disabled = !canRoll;
    currentButton.title = canRoll
      ? 'Бросок d10 для определения текущего безумия'
      : 'Бросок недоступен';
    currentButton.addEventListener('click', (event) => {
      event.stopPropagation();
      void startCurrentMadness();
    });
    const summaryButton = el('button', 'coc7th-madness-button coc7th-madness-summary', 'Сводка');
    summaryButton.type = 'button';
    summaryButton.disabled = !canRoll;
    summaryButton.title = canRoll
      ? 'Бросок d10 по отдельной таблице «Сводка безумия»'
      : 'Бросок недоступен';
    summaryButton.addEventListener('click', (event) => {
      event.stopPropagation();
      void startMadnessSummary();
    });
    madnessActions.append(currentButton, summaryButton);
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

  function quickAccessPanel(data: Coc7thSheetData, editing: boolean, canEdit: boolean): HTMLElement {
    const section = el('section', 'coc7th-quick-access');
    const head = el('div', 'coc7th-quick-access-head');
    head.append(el('h4', 'coc7th-section-title', 'Быстрый доступ'));

    const meta = el('div', 'coc7th-quick-access-meta');
    const firearmReady = el('label', 'coc7th-firearm-ready');
    const firearmCheckbox = el('input', 'coc7th-firearm-ready-input');
    firearmCheckbox.type = 'checkbox';
    firearmCheckbox.checked = data.firearmReady === true;
    firearmCheckbox.disabled = !canEdit;
    firearmCheckbox.addEventListener('change', () => {
      void commit('firearmReady', firearmCheckbox.checked);
    });
    firearmReady.append(
      firearmCheckbox,
      el('span', 'coc7th-firearm-ready-label', 'Огнестрел на изготовке'),
    );

    const speed = cocSpeed(data);
    const speedNode = el('div', 'coc7th-speed');
    speedNode.title = 'Рассчитывается по Ловкости, Силе, Телосложению и возрасту.';
    speedNode.append(el('span', 'coc7th-speed-label', 'Скорость'));
    speedNode.append(el('strong', `coc7th-speed-value${speed === null ? ' is-empty' : ''}`, speed === null ? '—' : String(speed.total)));
    meta.append(firearmReady, speedNode);
    head.append(meta);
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
    section.append(quickAccessPanel(data, editing, options.canEdit));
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
      closeMadnessDialog();
      closeMadnessSummaryDialog();
      context = undefined;
    },

    closeTransientUi() {
      combatCard = undefined;
      lastSheetOptions = undefined;
      combatCardCollapsed = false;
      combatCardPosition = undefined;
      clearCombatCardLayer();
      closeSanityDamageDialog();
      closeMadnessDialog();
      closeMadnessSummaryDialog();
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

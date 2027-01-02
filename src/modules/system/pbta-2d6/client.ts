import type { CharacterSheet, CharacterSheetAbility } from '../../../shared/board.js';
import { BOARD_FONT_OPTIONS } from '../../../shared/fonts.js';
import { formatSigned, readCollapsedAbilities, setAbilityCollapsed } from '../../../shared/sheet-ui.js';
import type { SystemClientContext, SystemClientModule, SystemSheetRenderOptions } from '../../client-contract.js';
import { makeRowButton, makeSheetPortrait, makeStepper, moveIds, sheetSection } from '../../../client/sheet-dom.js';
import { getPbtAHackConfig, parsePbtASheetData, pbtaSheetSchema } from './schema.js';
import type { PbtACharacteristicKey } from '../../../shared/board.js';

/**
 * PbtA client implementation.
 *
 * The factory creates a per-room instance: all mutable UI state and DOM
 * references live in this closure, never at module scope. The dynamic chunk is
 * shared by all PbtA rooms, but the mounted interface is not.
 */
export function createClientModule(): SystemClientModule {
  let context: SystemClientContext | undefined;
  let controls: HTMLElement | undefined;
  let actorSelect: HTMLSelectElement | undefined;
  let actorRow: HTMLElement | undefined;
  let bonusInput: HTMLInputElement | undefined;
  const activePanelBySheet = new Map<string, 'abilities' | 'special'>();
  let ownedSheetNodes: HTMLElement[] = [];

  const removeSheetNodes = (): void => {
    for (const node of ownedSheetNodes) node.remove();
    ownedSheetNodes = [];
  };

  const appendSheetNode = (node: HTMLElement): void => {
    ownedSheetNodes.push(node);
    context!.elements.sheet.append(node);
  };

  const buildRollControls = (): HTMLElement => {
    const section = document.createElement('section');
    section.className = 'dice-roll-controls';
    section.setAttribute('aria-label', 'Проверка PbtA');
    const heading = document.createElement('h3');
    heading.textContent = 'Проверка PbtA';

    const bonusLabel = document.createElement('label');
    bonusLabel.textContent = 'Бонус характеристики';
    const bonus = document.createElement('input');
    bonus.type = 'number';
    bonus.min = '-1000';
    bonus.max = '1000';
    bonus.value = '0';
    bonus.className = 'pbta-bonus';
    bonusInput = bonus;

    const modifierLabel = document.createElement('label');
    modifierLabel.textContent = 'Ситуационный модификатор';
    const modifier = document.createElement('select');
    modifier.className = 'pbta-modifier';
    for (const [value, label] of [['0', 'Без модификатора'], ['1', 'Превосходство (+1)'], ['-1', 'Угнетение (-1)']] as const) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      modifier.append(option);
    }

    const disadvantageLabel = document.createElement('label');
    disadvantageLabel.className = 'dice-checkbox';
    const disadvantage = document.createElement('input');
    disadvantage.type = 'checkbox';
    disadvantage.className = 'pbta-disadvantage';
    disadvantageLabel.append(disadvantage, document.createTextNode(' Помеха'));

    actorRow = document.createElement('label');
    actorRow.className = 'pbta-actor-row';
    actorRow.textContent = 'Бросок за игрока';
    const actor = document.createElement('select');
    actor.className = 'pbta-actor';
    actorSelect = actor;
    actorRow.append(actor);

    const roll = document.createElement('button');
    roll.type = 'button';
    roll.textContent = 'Бросить 2d6';

    bonus.addEventListener('input', () => {
      const pending = context?.services.getPendingRoll();
      if (pending && Number(bonus.value) !== pending.characteristicBonus) context?.services.clearPendingRoll();
    });
    actor.addEventListener('change', () => {
      const pending = context?.services.getPendingRoll();
      const identity = context?.services.getIdentity();
      if (pending && identity?.role === 'gm' && actor.value !== pending.characterOwnerId) context?.services.clearPendingRoll();
    });
    roll.addEventListener('click', () => {
      if (!context) return;
      const identity = context.services.getIdentity();
      const characteristicBonus = Number(bonus.value);
      const situationalModifier = Number(modifier.value);
      const isDisadvantage = disadvantage.checked;
      const actorId = identity.role === 'gm' ? actor.value : undefined;
      let pending = context.services.getPendingRoll();
      if (pending && (characteristicBonus !== pending.characteristicBonus
        || (identity.role === 'gm' ? actorId !== pending.characterOwnerId : pending.characterOwnerId !== identity.participantId))) {
        context.services.clearPendingRoll();
        pending = undefined;
      }
      void context.services.command('dice:pbta', {
        characteristicBonus,
        situationalModifier,
        disadvantage: isDisadvantage,
        ...(actorId ? { actorId } : {}),
        ...(pending ? {
          characteristicName: pending.characteristicName,
          characterId: pending.characterId,
          characterOwnerId: pending.characterOwnerId,
        } : {}),
      });
    });

    section.append(
      heading, bonusLabel, bonus, modifierLabel, modifier, disadvantageLabel, actorRow, roll,
    );
    return section;
  };

  const refreshActorOptions = (): void => {
    if (!context || !actorSelect || !actorRow) return;
    const identity = context.services.getIdentity();
    const state = context.services.getState();
    const previous = actorSelect.value;
    actorSelect.replaceChildren(...state.participants
      .filter((participant) => participant.role === 'player')
      .map((participant) => {
        const option = document.createElement('option');
        option.value = participant.participantId;
        option.textContent = participant.name;
        return option;
      }));
    if (state.participants.some((participant) => participant.participantId === previous && participant.role === 'player')) {
      actorSelect.value = previous;
    }
    const gm = identity.role === 'gm';
    actorRow.hidden = !gm;
    actorSelect.hidden = !gm;
  };

  const renderAbility = (
    sheet: CharacterSheet,
    ability: CharacterSheetAbility,
    options: SystemSheetRenderOptions,
    collapsed: boolean,
  ): HTMLElement => {
    const services = context!.services;
    const card = document.createElement('article');
    card.className = 'sheet-ability';
    const header = document.createElement('div');
    header.className = 'sheet-ability-header';
    const expand = document.createElement('button');
    expand.type = 'button';
    expand.className = 'sheet-ability-expand';
    expand.textContent = collapsed ? '▸' : '▾';
    expand.setAttribute('aria-expanded', String(!collapsed));
    expand.setAttribute('aria-label', collapsed ? 'Развернуть способность' : 'Свернуть способность');
    expand.addEventListener('click', () => {
      const identity = services.getIdentity();
      setAbilityCollapsed(localStorage, services.storageScope(), identity.participantId, sheet.id, ability.id, !collapsed);
      services.renderSheet();
    });
    const image = makeSheetPortrait(ability.assetId, ability.name, 'sheet-ability-image', services.assetUrl);
    const title = document.createElement('strong');
    title.className = 'sheet-ability-name';
    title.textContent = ability.name || 'Без названия';
    services.applyFont(title, ability.fontFamily);
    header.append(expand, image, title);
    if (collapsed && ability.counterEnabled) {
      const summary = document.createElement('span');
      summary.className = 'sheet-ability-summary';
      summary.textContent = `${ability.counterName || 'Счётчик'}: ${ability.counterValue}`;
      header.append(summary);
    }
    if (collapsed && ability.checkboxEnabled && ability.checked) {
      const summary = document.createElement('span');
      summary.className = 'sheet-ability-summary';
      summary.textContent = ability.checkboxLabel || 'Отмечено';
      header.append(summary);
    }
    if (options.canEdit) {
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'secondary sheet-ability-apply';
      apply.textContent = 'Применить';
      apply.title = 'Добавить событие применения способности в историю';
      apply.addEventListener('click', () => {
        apply.disabled = true;
        void services.command('sheet:ability:apply', { sheetId: sheet.id, id: ability.id })
          .finally(() => { apply.disabled = false; });
      });
      header.append(apply);
    }
    card.append(header);
    if (collapsed) return card;

    const body = document.createElement('div');
    body.className = 'sheet-ability-body';
    const description = document.createElement('div');
    description.className = 'sheet-ability-description';
    description.textContent = ability.description || 'Описание не задано.';
    services.applyFont(description, ability.fontFamily);
    body.append(description);

    if (ability.counterEnabled) {
      const counter = document.createElement('div');
      counter.className = 'sheet-resource sheet-ability-resource';
      const label = document.createElement('strong');
      label.textContent = ability.counterName || 'Счётчик';
      counter.append(label);
      if (options.canEdit) {
        counter.append(makeStepper(ability.counterValue, -1_000_000_000, 1_000_000_000, ability.counterName || 'Счётчик способности', (value) => {
          if (options.editing) void services.command('sheet:ability:update', { sheetId: sheet.id, id: ability.id, changes: { counterValue: value } });
          else void services.command('sheet:ability:value', { sheetId: sheet.id, id: ability.id, counterValue: value });
        }));
      } else {
        const value = document.createElement('span');
        value.className = 'sheet-resource-value';
        value.textContent = String(ability.counterValue);
        counter.append(value);
      }
      body.append(counter);
    }

    if (ability.checkboxEnabled) {
      const checkLabel = document.createElement('label');
      checkLabel.className = 'sheet-ability-check';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = ability.checked;
      checkbox.disabled = !options.canEdit;
      checkbox.addEventListener('change', () => {
        if (options.editing) void services.command('sheet:ability:update', { sheetId: sheet.id, id: ability.id, changes: { checked: checkbox.checked } });
        else void services.command('sheet:ability:value', { sheetId: sheet.id, id: ability.id, checked: checkbox.checked });
      });
      checkLabel.append(checkbox, document.createTextNode(ability.checkboxLabel || 'Отметка'));
      body.append(checkLabel);
    }

    if (options.editing) {
      const editor = document.createElement('div');
      editor.className = 'sheet-ability-editor';
      const nameLabel = document.createElement('label');
      nameLabel.textContent = 'Название';
      const name = document.createElement('input');
      name.value = ability.name;
      name.maxLength = 80;
      name.addEventListener('change', () => void services.command('sheet:ability:update', { sheetId: sheet.id, id: ability.id, changes: { name: name.value } }));
      nameLabel.append(name);
      const descriptionLabel = document.createElement('label');
      descriptionLabel.textContent = 'Описание';
      const descriptionInput = document.createElement('textarea');
      descriptionInput.rows = 5;
      descriptionInput.maxLength = 8000;
      descriptionInput.value = ability.description;
      descriptionInput.addEventListener('change', () => void services.command('sheet:ability:update', { sheetId: sheet.id, id: ability.id, changes: { description: descriptionInput.value } }));
      descriptionLabel.append(descriptionInput);
      const fontLabel = document.createElement('label');
      fontLabel.textContent = 'Шрифт';
      const fontSelect = document.createElement('select');
      for (const font of BOARD_FONT_OPTIONS) {
        const option = document.createElement('option');
        option.value = font.value;
        option.textContent = font.label;
        fontSelect.append(option);
      }
      fontSelect.value = ability.fontFamily || 'default';
      fontSelect.addEventListener('change', () => void services.command('sheet:ability:update', { sheetId: sheet.id, id: ability.id, changes: { fontFamily: fontSelect.value } }));
      fontLabel.append(fontSelect);
      editor.append(nameLabel, descriptionLabel, fontLabel);

      const imageRow = document.createElement('div');
      imageRow.className = 'sheet-portrait-actions';
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'secondary';
      pick.textContent = 'Выбрать картинку';
      pick.addEventListener('click', () => services.openAbilityAssetPicker(ability.id, ability.assetId));
      imageRow.append(pick);
      if (ability.assetId) {
        const clear = document.createElement('button');
        clear.type = 'button';
        clear.className = 'secondary danger-text';
        clear.textContent = 'Убрать картинку';
        clear.addEventListener('click', () => void services.command('sheet:ability:update', { sheetId: sheet.id, id: ability.id, changes: { assetId: null } }));
        imageRow.append(clear);
      }
      editor.append(imageRow);

      const counterToggle = document.createElement('label');
      counterToggle.className = 'sheet-inline-check';
      const counterEnabled = document.createElement('input');
      counterEnabled.type = 'checkbox';
      counterEnabled.checked = ability.counterEnabled;
      counterEnabled.addEventListener('change', () => {
        const next = counterEnabled.checked;
        void services.command('sheet:ability:update', {
          sheetId: sheet.id,
          id: ability.id,
          changes: { counterEnabled: next, ...(next && !ability.counterName ? { counterName: 'Заряды' } : {}) },
        });
      });
      counterToggle.append(counterEnabled, document.createTextNode(' Числовой счётчик'));
      editor.append(counterToggle);
      if (ability.counterEnabled) {
        const counterNameLabel = document.createElement('label');
        counterNameLabel.textContent = 'Название счётчика';
        const counterName = document.createElement('input');
        counterName.value = ability.counterName;
        counterName.maxLength = 80;
        counterName.addEventListener('change', () => void services.command('sheet:ability:update', { sheetId: sheet.id, id: ability.id, changes: { counterName: counterName.value } }));
        counterNameLabel.append(counterName);
        editor.append(counterNameLabel);
      }

      const checkboxToggle = document.createElement('label');
      checkboxToggle.className = 'sheet-inline-check';
      const checkboxEnabled = document.createElement('input');
      checkboxEnabled.type = 'checkbox';
      checkboxEnabled.checked = ability.checkboxEnabled;
      checkboxEnabled.addEventListener('change', () => {
        const next = checkboxEnabled.checked;
        void services.command('sheet:ability:update', {
          sheetId: sheet.id,
          id: ability.id,
          changes: { checkboxEnabled: next, ...(next && !ability.checkboxLabel ? { checkboxLabel: 'Использовано' } : {}) },
        });
      });
      checkboxToggle.append(checkboxEnabled, document.createTextNode(' Чекбокс'));
      editor.append(checkboxToggle);
      if (ability.checkboxEnabled) {
        const checkboxLabel = document.createElement('label');
        checkboxLabel.textContent = 'Подпись чекбокса';
        const checkboxText = document.createElement('input');
        checkboxText.value = ability.checkboxLabel;
        checkboxText.maxLength = 80;
        checkboxText.addEventListener('change', () => void services.command('sheet:ability:update', { sheetId: sheet.id, id: ability.id, changes: { checkboxLabel: checkboxText.value } }));
        checkboxLabel.append(checkboxText);
        const checkedLabel = document.createElement('label');
        checkedLabel.className = 'sheet-inline-check';
        const checked = document.createElement('input');
        checked.type = 'checkbox';
        checked.checked = ability.checked;
        checked.addEventListener('change', () => void services.command('sheet:ability:update', { sheetId: sheet.id, id: ability.id, changes: { checked: checked.checked } }));
        checkedLabel.append(checked, document.createTextNode(' Отмечено'));
        editor.append(checkboxLabel, checkedLabel);
      }

      const tools = document.createElement('div');
      tools.className = 'sheet-row-tools';
      tools.append(
        makeRowButton('↑', 'Переместить выше', () => {
          const ids = moveIds(sheet.abilities, ability.id, -1);
          if (ids) void services.command('sheet:ability:reorder', { sheetId: sheet.id, ids });
        }),
        makeRowButton('↓', 'Переместить ниже', () => {
          const ids = moveIds(sheet.abilities, ability.id, 1);
          if (ids) void services.command('sheet:ability:reorder', { sheetId: sheet.id, ids });
        }),
        makeRowButton('×', 'Удалить способность', () => void services.command('sheet:ability:delete', { sheetId: sheet.id, id: ability.id }), true),
      );
      editor.append(tools);
      body.append(editor);
    }
    card.append(body);
    return card;
  };

  return {
    mount(nextContext) {
      context = nextContext;
      controls = buildRollControls();
      nextContext.elements.rollControlsHome.append(controls);
      refreshActorOptions();
    },

    dispose() {
      removeSheetNodes();
      controls?.remove();
      controls = undefined;
      actorSelect = undefined;
      actorRow = undefined;
      bonusInput = undefined;
      context = undefined;
    },

    renderRollControls() {
      refreshActorOptions();
    },

    renderSheet(sheet, options) {
      if (!context) return;
      removeSheetNodes();
      const services = context.services;
      context.elements.sheetHeaderActions.replaceChildren();
      if (sheet.portraitAssetId && options.canEdit) {
        const cropButton = document.createElement('button');
        cropButton.type = 'button';
        cropButton.className = 'secondary pbta-header-gallery';
        cropButton.title = 'Кадрировать портрет';
        cropButton.setAttribute('aria-label', 'Кадрировать портрет');
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('fill', 'none');
        icon.setAttribute('stroke', 'currentColor');
        icon.setAttribute('stroke-width', '1.8');
        icon.setAttribute('stroke-linecap', 'round');
        icon.setAttribute('stroke-linejoin', 'round');
        icon.classList.add('pbta-header-gallery-icon');
        icon.innerHTML = '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>';
        cropButton.append(icon);
        cropButton.addEventListener('click', () => {
          const data = parsePbtASheetData(sheet.systemData);
          const images = data.images.length
            ? data.images
            : [{ id: sheet.portraitAssetId!, assetId: sheet.portraitAssetId!, crop: null }];
          services.openSheetGallery({
            getView: () => ({
              images: images.map((entry) => ({
                assetId: entry.assetId,
                ...(entry.crop ? { crop: entry.crop } : {}),
                label: entry.assetId,
              })),
              selectedAssetId: sheet.portraitAssetId,
              canEdit: options.canEdit,
            }),
            add: () => services.openSheetGalleryPicker({
              selectedAssetIds: images.map((entry) => entry.assetId),
              select(assetIds) {
                void services.command('sheet:pbta:image:set', {
                  sheetId: sheet.id,
                  assetIds,
                  selectedAssetId: sheet.portraitAssetId && assetIds.includes(sheet.portraitAssetId)
                    ? sheet.portraitAssetId
                    : assetIds[0] ?? null,
                });
              },
            }),
            select: (assetId) => {
              void services.command('sheet:pbta:image:set', {
                sheetId: sheet.id,
                assetIds: images.map((entry) => entry.assetId),
                selectedAssetId: assetId,
              });
            },
            remove: () => {
              const remaining = images
                .map((entry) => entry.assetId)
                .filter((assetId) => assetId !== sheet.portraitAssetId);
              void services.command('sheet:pbta:image:set', {
                sheetId: sheet.id,
                assetIds: remaining,
                selectedAssetId: remaining[0] ?? null,
              });
            },
            crop: (assetId, crop) => {
              void services.commandResult('sheet:pbta:image:crop', {
                sheetId: sheet.id,
                assetId,
                crop,
              });
            },
          });
        });
        context.elements.sheetHeaderActions.append(cropButton);
      }

      const characteristics = sheetSection('Характеристики', 'sheet-characteristics-section');
      if (options.canRoll) {
        const hint = document.createElement('p');
        hint.className = 'panel-note';
        hint.textContent = 'Нажмите на название характеристики, чтобы открыть окно броска PbtA.';
        characteristics.append(hint);
      }
      const characteristicGrid = document.createElement('div');
      characteristicGrid.className = 'sheet-characteristics';
      const characteristicHack = getPbtAHackConfig(context!.services.getState().system.config?.hack);
      const definitions: readonly { key: PbtACharacteristicKey; name: string }[] = [
        ...pbtaSheetSchema.characteristics,
        ...(characteristicHack.id === 'potteriana'
          ? [{ key: 'magic' as const, name: 'Магия' }]
          : []),
      ];
      for (const definition of definitions) {
        const card = document.createElement('div');
        card.className = 'sheet-characteristic';
        const name = document.createElement('button');
        name.type = 'button';
        name.className = 'sheet-characteristic-name';
        name.textContent = characteristicHack.characteristicNames[definition.key] ?? definition.name;
        if (options.canRoll && definition.key !== 'magic') {
          name.title = 'Подготовить бросок по этой характеристике';
          name.addEventListener('click', () => {
            if (definition.key === 'magic') return;
            if (bonusInput) bonusInput.value = String(sheet.characteristics[definition.key]);
            services.openRoll(sheet, definition.key, characteristicHack.characteristicNames[definition.key] ?? definition.name);
            const pending = services.getPendingRoll();
            if (pending && actorSelect && services.getIdentity().role === 'gm') {
              actorSelect.value = pending.characterOwnerId;
            }
          });
        } else {
          name.disabled = true;
          name.title = 'Только просмотр';
        }
        card.append(name);
        if (options.editing) {
          card.append(makeStepper(sheet.characteristics[definition.key] ?? 0, -1000, 1000, characteristicHack.characteristicNames[definition.key] ?? definition.name, (value) => {
            void services.command('sheet:update', { id: sheet.id, changes: { characteristics: { [definition.key]: value } } });
          }));
        } else {
          const value = document.createElement('span');
          value.className = 'sheet-characteristic-value';
          value.textContent = formatSigned(sheet.characteristics[definition.key] ?? 0);
          card.append(value);
        }
        characteristicGrid.append(card);
      }
      characteristics.append(characteristicGrid);
      appendSheetNode(characteristics);

      const fate = sheetSection('Сила Судьбы', 'sheet-fate-section');
      const fateRow = document.createElement('div');
      fateRow.className = 'sheet-resource';
      const fateLabel = document.createElement('strong');
      fateLabel.textContent = 'Сила Судьбы';
      fateRow.append(fateLabel);
      if (options.canEdit) {
        fateRow.append(makeStepper(sheet.fate, -1_000_000_000, 1_000_000_000, 'Сила Судьбы', (value) => {
          void services.command('sheet:fate:update', { sheetId: sheet.id, value });
        }));
      } else {
        const value = document.createElement('span');
        value.className = 'sheet-resource-value';
        value.textContent = String(sheet.fate);
        fateRow.append(value);
      }
      const fateNote = document.createElement('p');
      fateNote.className = 'panel-note';
      fateNote.textContent = 'Не списывается автоматически при повторном броске — учитывайте расход вручную.';
      fate.append(fateRow, fateNote);
      appendSheetNode(fate);

      const counters = sheetSection('Дополнительные счётчики', 'sheet-counters-section');
      const sortedCounters = [...sheet.counters].sort((left, right) => left.orderIndex - right.orderIndex);
      if (!sortedCounters.length) {
        const empty = document.createElement('p');
        empty.className = 'panel-note';
        empty.textContent = 'Дополнительных счётчиков нет.';
        counters.append(empty);
      }
      for (const counter of sortedCounters) {
        const row = document.createElement('div');
        row.className = 'sheet-counter-row';
        if (options.editing) {
          const name = document.createElement('input');
          name.value = counter.name;
          name.maxLength = 80;
          name.setAttribute('aria-label', 'Название счётчика');
          name.addEventListener('change', () => void services.command('sheet:counter:update', { sheetId: sheet.id, id: counter.id, changes: { name: name.value } }));
          row.append(name, makeStepper(counter.value, -1_000_000_000, 1_000_000_000, counter.name, (value) => {
            void services.command('sheet:counter:update', { sheetId: sheet.id, id: counter.id, changes: { value } });
          }));
          const tools = document.createElement('div');
          tools.className = 'sheet-row-tools';
          tools.append(
            makeRowButton('↑', 'Переместить выше', () => {
              const ids = moveIds(sheet.counters, counter.id, -1);
              if (ids) void services.command('sheet:counter:reorder', { sheetId: sheet.id, ids });
            }),
            makeRowButton('↓', 'Переместить ниже', () => {
              const ids = moveIds(sheet.counters, counter.id, 1);
              if (ids) void services.command('sheet:counter:reorder', { sheetId: sheet.id, ids });
            }),
            makeRowButton('×', 'Удалить счётчик', () => void services.command('sheet:counter:delete', { sheetId: sheet.id, id: counter.id }), true),
          );
          row.append(tools);
        } else {
          const name = document.createElement('span');
          name.textContent = counter.name;
          if (options.canEdit) {
            row.append(name, makeStepper(counter.value, -1_000_000_000, 1_000_000_000, counter.name, (value) => {
              void services.command('sheet:counter:value', { sheetId: sheet.id, id: counter.id, value });
            }));
          } else {
            const value = document.createElement('strong');
            value.textContent = String(counter.value);
            row.append(name, value);
          }
        }
        counters.append(row);
      }
      if (options.editing) {
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'secondary sheet-add-button';
        add.textContent = '＋ Счётчик';
        add.addEventListener('click', () => {
          const name = window.prompt('Название счётчика', 'Ресурс');
          if (name?.trim()) void services.command('sheet:counter:create', { sheetId: sheet.id, name: name.trim(), value: 0 });
        });
        counters.append(add);
      }
      appendSheetNode(counters);

      const hack = getPbtAHackConfig(context!.services.getState().system.config?.hack);
      const tabs = document.createElement('div');
      tabs.className = 'pbta-sheet-tabs';
      const abilityTab = document.createElement('button');
      abilityTab.type = 'button';
      abilityTab.textContent = 'Способности';
      const specialTab = document.createElement('button');
      specialTab.type = 'button';
      specialTab.textContent = hack.specialLabel;
      tabs.append(abilityTab, specialTab);

      const abilityPanel = sheetSection(hack.abilityLabel, 'sheet-abilities-section');
      const identity = services.getIdentity();
      const collapsed = readCollapsedAbilities(localStorage, services.storageScope(), identity.participantId, sheet.id);
      const sortedAbilities = [...sheet.abilities].sort((left, right) => left.orderIndex - right.orderIndex);
      if (!sortedAbilities.length) {
        const empty = document.createElement('p');
        empty.className = 'panel-note';
        empty.textContent = 'Способностей нет.';
        abilityPanel.append(empty);
      }
      for (const ability of sortedAbilities) {
        abilityPanel.append(renderAbility(sheet, ability, options, collapsed.has(ability.id)));
      }
      if (options.editing) {
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'secondary sheet-add-button';
        add.textContent = '＋ Способность';
        add.addEventListener('click', () => {
          const name = window.prompt('Название способности', 'Новая способность');
          if (name?.trim()) void services.command('sheet:ability:create', { sheetId: sheet.id, name: name.trim() });
        });
        abilityPanel.append(add);
      }

      const specialPanel = sheetSection(hack.specialSectionLabel, 'pbta-special-section');
      const data = parsePbtASheetData(sheet.systemData);
      const sortedSpecial = [...data.specialEntries].sort((left, right) => left.orderIndex - right.orderIndex);
      if (!sortedSpecial.length) {
        const empty = document.createElement('p');
        empty.className = 'panel-note';
        empty.textContent = 'Записей пока нет.';
        specialPanel.append(empty);
      }
      for (const entry of sortedSpecial) {
        const card = document.createElement('article');
        card.className = 'sheet-ability pbta-special-card';
        const header = document.createElement('div');
        header.className = 'sheet-ability-header';
        header.append(makeSheetPortrait(entry.assetId, entry.name, 'sheet-ability-image', services.assetUrl));

        if (options.editing) {
          const nameInput = document.createElement('input');
          nameInput.className = 'pbta-special-name-input';
          nameInput.value = entry.name;
          nameInput.maxLength = 80;
          nameInput.setAttribute('aria-label', 'Название записи');
          nameInput.addEventListener('change', () => {
            if (!nameInput.value.trim()) return;
            void services.command('sheet:pbta:special:update', {
              sheetId: sheet.id,
              id: entry.id,
              changes: { name: nameInput.value.trim() },
            });
          });
          header.append(nameInput);
        } else {
          const name = document.createElement('strong');
          name.className = 'sheet-ability-name pbta-special-name';
          name.textContent = entry.name || 'Без названия';
          header.append(name);
        }

        if (options.canEdit) {
          const apply = document.createElement('button');
          apply.type = 'button';
          apply.className = 'secondary sheet-ability-apply';
          apply.textContent = 'Применить';
          apply.title = 'Отправить запись в общую историю';
          apply.addEventListener('click', () => {
            apply.disabled = true;
            void services.command('sheet:pbta:special:reference', { sheetId: sheet.id, id: entry.id })
              .finally(() => { apply.disabled = false; });
          });
          header.append(apply);
        }

        if (options.editing) {
          const tools = document.createElement('div');
          tools.className = 'sheet-row-tools';
          const imageButton = document.createElement('button');
          imageButton.type = 'button';
          imageButton.className = 'sheet-row-button pbta-special-image-button';
          imageButton.title = entry.assetId ? 'Изменить картинку' : 'Добавить картинку';
          imageButton.setAttribute('aria-label', imageButton.title);
          imageButton.textContent = '▧';
          imageButton.addEventListener('click', () => services.openSheetAssetPicker({
            currentAssetId: entry.assetId,
            select(assetId) {
              void services.command('sheet:pbta:special:update', {
                sheetId: sheet.id,
                id: entry.id,
                changes: { assetId },
              });
            },
          }));
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'sheet-row-button danger-text';
          remove.title = 'Удалить запись';
          remove.setAttribute('aria-label', 'Удалить запись');
          remove.textContent = '×';
          remove.addEventListener('click', () => void services.command('sheet:pbta:special:delete', { sheetId: sheet.id, id: entry.id }));
          tools.append(imageButton, remove);
          header.append(tools);
        }
        card.append(header);

        const body = document.createElement('div');
        body.className = 'sheet-ability-body';
        if (options.editing) {
          const description = document.createElement('textarea');
          description.className = 'pbta-special-description-input';
          description.rows = 4;
          description.maxLength = 8000;
          description.value = entry.description;
          description.setAttribute('aria-label', 'Описание записи');
          description.placeholder = 'Описание';
          description.addEventListener('change', () => void services.command('sheet:pbta:special:update', {
            sheetId: sheet.id,
            id: entry.id,
            changes: { description: description.value },
          }));
          body.append(description);
        } else if (entry.description) {
          const description = document.createElement('div');
          description.className = 'sheet-ability-description';
          description.textContent = entry.description;
          body.append(description);
        }
        card.append(body);
        specialPanel.append(card);
      }
      if (options.editing) {
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'secondary sheet-add-button';
        add.textContent = `＋ ${hack.specialSectionLabel}`;
        add.addEventListener('click', () => {
          const nameValue = window.prompt(hack.specialSectionLabel, 'Новая запись');
          if (!nameValue?.trim()) return;
          void services.command('sheet:pbta:special:create', {
            sheetId: sheet.id,
            name: nameValue.trim(),
            description: '',
          });
        });
        specialPanel.append(add);
      }

      let activePanel = activePanelBySheet.get(sheet.id) ?? 'abilities';
      if (!['abilities', 'special'].includes(activePanel)) activePanel = 'abilities';
      const syncTabs = (): void => {
        abilityTab.classList.toggle('active', activePanel === 'abilities');
        specialTab.classList.toggle('active', activePanel === 'special');
        abilityPanel.hidden = activePanel !== 'abilities';
        specialPanel.hidden = activePanel !== 'special';
      };
      abilityTab.addEventListener('click', () => {
        activePanel = 'abilities';
        activePanelBySheet.set(sheet.id, activePanel);
        syncTabs();
      });
      specialTab.addEventListener('click', () => {
        activePanel = 'special';
        activePanelBySheet.set(sheet.id, activePanel);
        syncTabs();
      });
      syncTabs();

      const wrapper = document.createElement('section');
      wrapper.className = 'pbta-sheet-tabs-section';
      wrapper.append(tabs, abilityPanel, specialPanel);
      appendSheetNode(wrapper);
    },
  };
}

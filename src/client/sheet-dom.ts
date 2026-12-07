import type { BleachRollDetails } from '../shared/board.js';

/** Generic sheet DOM building blocks shared by the core and system client modules. */
export function sheetSection(title: string, className: string): HTMLElement {
  const section = document.createElement('section');
  section.className = `sheet-section ${className}`;
  const heading = document.createElement('h3');
  heading.textContent = title;
  section.append(heading);
  return section;
}

export function makeRowButton(label: string, title: string, action: () => void, danger = false): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = danger ? 'sheet-row-button danger-text' : 'sheet-row-button';
  button.textContent = label;
  button.title = title;
  button.setAttribute('aria-label', title);
  button.addEventListener('click', action);
  return button;
}

export function makeStepper(
  value: number, min: number, max: number, label: string,
  onChange: (value: number) => void,
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-stepper';
  const minus = document.createElement('button');
  minus.type = 'button';
  minus.textContent = '−';
  minus.setAttribute('aria-label', `Уменьшить ${label}`);
  const input = document.createElement('input');
  input.type = 'number';
  input.min = String(min);
  input.max = String(max);
  input.value = String(value);
  input.setAttribute('aria-label', label);
  const plus = document.createElement('button');
  plus.type = 'button';
  plus.textContent = '+';
  plus.setAttribute('aria-label', `Увеличить ${label}`);
  const emit = (next: number) => {
    const bounded = Math.max(min, Math.min(max, Math.round(next)));
    input.value = String(bounded);
    onChange(bounded);
  };
  const numberFromInput = (inputElement: HTMLInputElement, fallback: number): number => {
    const parsed = Number(inputElement.value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  minus.addEventListener('click', () => emit(numberFromInput(input, value) - 1));
  plus.addEventListener('click', () => emit(numberFromInput(input, value) + 1));
  input.addEventListener('change', () => emit(numberFromInput(input, value)));
  wrap.append(minus, input, plus);
  return wrap;
}

export function moveIds<T extends { id: string; orderIndex: number }>(items: T[], id: string, direction: -1 | 1): string[] | undefined {
  const sorted = [...items].sort((left, right) => left.orderIndex - right.orderIndex);
  const index = sorted.findIndex((item) => item.id === id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= sorted.length) return undefined;
  const [moving] = sorted.splice(index, 1);
  sorted.splice(target, 0, moving!);
  return sorted.map((item) => item.id);
}

export function sheetInitial(name: string): string {
  return (name.trim()[0] || '?').toUpperCase();
}

export function makeSheetPortrait(assetId: string | null, name: string, className: string, resolveAssetUrl: (id: string) => string): HTMLElement {
  if (assetId) {
    const image = document.createElement('img');
    image.className = className;
    image.src = resolveAssetUrl(assetId);
    image.alt = `Портрет ${name}`;
    image.loading = 'lazy';
    return image;
  }
  const fallback = document.createElement('span');
  fallback.className = `${className} sheet-portrait-fallback`;
  fallback.textContent = sheetInitial(name);
  fallback.setAttribute('aria-hidden', 'true');
  return fallback;
}

function bleachDieOutcomeLabel(outcome: BleachRollDetails['dice'][number]['outcome']): string {
  if (outcome === 'critical-failure') return 'Крит. провал';
  if (outcome === 'critical-success') return 'Крит. успех';
  if (outcome === 'success') return 'Успех';
  return 'Провал';
}

export function renderBleachRollCard(details: BleachRollDetails): HTMLElement {
  const box = document.createElement('div');
  box.className = 'bleach-roll-result-card';

  const head = document.createElement('div');
  head.className = 'bleach-roll-result-head';
  const titleText = details.components.length
    ? `${details.components.map((entry) => `${entry.label} (${entry.value})`).join(' + ')}${details.diceModifier !== 0 ? ` ${details.diceModifier > 0 ? '+' : '−'} ${Math.abs(details.diceModifier)}` : ''} = ${details.diceCount}d10`
    : `${details.label} · ${details.baseDiceCount}${details.diceModifier !== 0 ? ` ${details.diceModifier > 0 ? '+' : '−'} ${Math.abs(details.diceModifier)}` : ''} = ${details.diceCount}d10`;
  const title = document.createElement('strong');
  title.className = 'bleach-roll-result-title';
  title.textContent = titleText;

  const successes = document.createElement('span');
  successes.className = `bleach-roll-success-badge ${details.successes > 0 ? 'is-success' : 'is-failure'}`;
  successes.textContent = `Успехов: ${details.successes}`;
  head.append(title, successes);
  box.append(head);

  if (details.presetName || details.linkedAbilities?.length) {
    const context = document.createElement('div');
    context.className = 'bleach-roll-context';
    if (details.presetName) {
      const preset = document.createElement('span');
      preset.className = 'bleach-roll-context-preset';
      preset.textContent = `Пресет: ${details.presetName}`;
      context.append(preset);
    }
    if (details.linkedAbilities?.length) {
      const linked = document.createElement('span');
      linked.className = 'bleach-roll-context-linked';
      linked.textContent = `Связанные способности: ${details.linkedAbilities.map((entry) => entry.name).join(' · ')}`;
      context.append(linked);
    }
    box.append(context);
  }

  const diceList = document.createElement('div');
  diceList.className = 'bleach-roll-dice-list';
  for (const die of details.dice) {
    const chip = document.createElement('span');
    chip.className = `bleach-roll-die is-${die.outcome}${die.bonus > 0 ? ' is-boosted' : ''}`;
    if (die.bonus > 0) {
      chip.textContent = `${die.natural} → ${die.final} (+${die.bonus})`;
      chip.title = `Натуральное ${die.natural}, Рейреку +${die.bonus}, итог ${die.final} (${bleachDieOutcomeLabel(die.outcome)})`;
    } else {
      chip.textContent = String(die.natural);
      chip.title = `${die.natural} — ${bleachDieOutcomeLabel(die.outcome)}`;
    }
    if (die.outcome === 'critical-failure' || die.outcome === 'critical-success') {
      const tag = document.createElement('em');
      tag.className = 'bleach-roll-die-tag';
      tag.textContent = die.outcome === 'critical-failure' ? ' крит. провал' : ' крит. успех';
      chip.append(tag);
    }
    diceList.append(chip);
  }
  box.append(diceList);

  const meta = document.createElement('div');
  meta.className = 'bleach-roll-result-meta';
  for (const text of [
    `Рейреку${details.manualReiryoku ? ' (вручную)' : ''}: ${details.reiryokuLevel}`,
    `Использовано: ${details.reiryokuUsed}`,
    `Осталось: ${details.reiryokuRemaining}`,
  ]) {
    const span = document.createElement('span');
    span.textContent = text;
    meta.append(span);
  }
  if (details.criticalSuccesses > 0) {
    const span = document.createElement('span');
    span.className = 'is-crit-success';
    span.textContent = `Крит. успехов: ${details.criticalSuccesses}`;
    meta.append(span);
  }
  if (details.criticalFailures > 0) {
    const span = document.createElement('span');
    span.className = 'is-crit-failure';
    span.textContent = `Крит. провалов: ${details.criticalFailures}`;
    meta.append(span);
  }
  box.append(meta);
  return box;
}

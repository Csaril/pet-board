import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const client = readFileSync('src/modules/system/nechronica/client-1.3.0.ts', 'utf8');
const app = readFileSync('src/client/app.ts', 'utf8');
const index = readFileSync('src/pages/index.astro', 'utf8');
const css = readFileSync('src/styles/global.css', 'utf8');
const contract = readFileSync('src/modules/client-contract.ts', 'utf8');
const host = readFileSync('src/modules/client-host.ts', 'utf8');
const server = readFileSync('server/modules/nechronica/server-1.3.0.ts', 'utf8');

function contains(source: string, needle: string, label: string): void {
  assert.ok(source.includes(needle), `${label}: не найден фрагмент ${needle}`);
}

test('Nechronica roll menu adds an attack type while keeping the ordinary payload unchanged', () => {
  contains(client, "['normal', 'Обычный бросок']", 'опция обычного броска');
  contains(client, "['attack', 'Атака']", 'опция атаки');
  contains(client, 'rollTypeSelect = type;', 'выбор типа сохраняется для чтения');
  contains(client, "const rollType = rollTypeSelect?.value === 'attack' ? 'attack' : 'normal';", 'тип attacks вычисляется из формы');
  contains(client, "...(rollType === 'attack' ? { rollType: 'attack' } : {}),", 'обычный payload не получает лишнего rollType');
  contains(client, "context.services.command('dice:nechronica'", 'используется существующая системная команда');
  contains(client, "section.append(labeled('Бонус / штраф', bonus));", 'бонус и формула остаются прежними');
  contains(contract, 'openRollTools(options?: { actorId?: string | null }): void;', 'сервис открытия меню в контракте');
  contains(contract, 'setRollActorContext?(actorId: string | null): void;', 'контекст открытия меню в контракте');
  contains(host, 'setRollActorContext(actorId: string | null): void', 'проброс контекста через SystemHost');
});

test('Nechronica opens the existing top-bar roll panel from sheets, mini-sheets and NPC views', () => {
  contains(index, 'id="sheets-roll-tools"', 'кнопка в шапке панели листов');
  contains(index, 'id="tokens-roll-tools"', 'кнопка в шапке панели токенов');
  contains(app, "setFloatingPanelOpen(diceToolsPanel, 'dice-tools', true);", 'открывается существующая панель #dice-tools-panel');
  contains(app, 'openRollTools: (options) => openSystemRollTools(options?.actorId),', 'сервис модуля открывает общее меню');
  contains(app, 'if (isNechronicaRollToolsAvailable()) headingActions.append(makeRollToolsButton());', 'кнопка в заголовках секций листов');
  contains(app, "systemHost.setRollActorContext(typeof actorId === 'string' && actorId ? actorId : null);", 'каждое открытие меню задаёт свой контекст');
  contains(app, 'actions.append(makeRollToolsButton(ownPlayerSheet ? sheet.id : undefined));', 'карточка своего листа игрока задаёт контекст оплаты AP');
  assert.doesNotMatch(app, /actions\.append\(makeRollToolsButton\(linkedSheet\.id\)\)/, 'карточка токена открывает лист, а не меню бросков');
  contains(app, 'heading.append(makeRollToolsButton());', 'папка без конкретного NPC открывает меню от ведущего');
  assert.doesNotMatch(app, /rollActorForTokens/, 'контекст NPC не выводится из содержимого папки');
  contains(client, "headerRollToolsButton = el('button', 'nechronica-header-roll-tools');", 'кнопка модуля в заголовке листа и мини-листа');
  contains(client, "const npcContext = identity.role === 'gm' && sheet.kind === 'token';", 'контекст NPC берётся только из листа NPC у ведущего');
  contains(client, 'if (npcContext || ownCharacterContext) services().openRollTools({ actorId: sheet.id });', 'контекст листа передаётся для NPC ведущего и собственного персонажа игрока');
  contains(client, 'else services().openRollTools(undefined);', 'общие листы открывают меню без актора');
  contains(client, "const allowed = identity.role === 'gm'\n      || Boolean(sheet.assignedPlayerId && sheet.assignedPlayerId === identity.participantId);", 'игрок видит кнопку только на своём листе');
  assert.doesNotMatch(app, /isNechronicaRollToolsAvailable\(\) && linkedSheet\?\.kind === 'token'/, 'в карточках токенов нет отдельной кнопки бросков');
  contains(app, "systemRollControlsHome.hidden = sheet.systemId === 'nechronica' && readOnlyTokenOverview && identity.role !== 'gm';", 'ведущий сохраняет меню бросков в обзоре NPC');
});

test('the roll menu has no manual actor picker and the server derives the author from context and role', () => {
  assert.doesNotMatch(client, /pbta-actor|actorSelect|actorRow|refreshActorOptions|Бросок за игрока/);
  assert.doesNotMatch(app, /selectRollActor|actorSelection/);
  assert.doesNotMatch(contract, /selectRollActor/);
  assert.doesNotMatch(host, /selectRollActor/);
  contains(client, 'let rollContextActorId: string | null = null;', 'контекст текущего открытия меню');
  contains(client, "const actorId = identity.role === 'gm' ? rollContextActorId : null;", 'игрок всегда бросает от себя, ведущий — из контекста');
  contains(client, '...(actorId ? { actorId } : {}),', 'актор передаётся только при наличии NPC-контекста');
  contains(client, 'setRollActorContext(actorId) {', 'модуль принимает контекст от ядра');
  contains(client, "rollContextActorId = typeof actorId === 'string' && actorId ? actorId : null;", 'пустое открытие сбрасывает NPC-контекст');
  contains(client, "const allowed = identity.role === 'gm'", 'проверка роли при отрисовке заголовка');
  contains(app, "roomState.system.version === '1.3.0';", 'новые точки входа доступны только Nechronica 1.3.0');
  contains(app, 'systemHost.renderRollControls();', 'контекст применяется до открытия панели');
  contains(app, 'system?.version ?? \'\',', 'подпись каталога листов учитывает версию системы');
  contains(server, 'if (command.actorId === undefined || command.actorId === null) {', 'общее меню ведущего не требует актора');
  contains(server, 'actor = identity;', 'по умолчанию автор броска — сам ведущий');
  contains(server, "const npc = store.getSheet(command.actorId);", 'конкретный NPC проверяется по id листа');
  contains(server, "if (!npc || npc.kind !== 'token'", 'разрешены только NPC-листы kind=token');
  contains(server, "actor = { participantId: npc.id, name: npc.characterName || 'NPC', role: 'player' };", 'NPC становится актором броска');
  contains(server, "throw new BoardCommandError('Выберите NPC-лист для броска.');", 'посторонний actorId отклоняется сервером');
  contains(server, "throw new BoardCommandError('Игрок может совершать бросок только за себя.');", 'игрок не может бросать за NPC или другого');
  contains(server, "if (command.rollType !== undefined && command.rollType !== 'normal' && command.rollType !== 'attack')", 'сервер проверяет тип броска');
});

test('attack history is compact and exposes the full table only through the accessible tooltip', () => {
  contains(index, 'id="nechronica-attack-tooltip" class="nechronica-attack-tooltip" role="tooltip" hidden', 'глобальный tooltip в разметке');
  contains(app, "result.textContent = `Итог ${roll.total} · ${attack.summary}`;", 'компактный итог и степень в истории');
  contains(app, "trigger.setAttribute('aria-describedby', 'nechronica-attack-tooltip');", 'связь триггера с tooltip');
  contains(app, "trigger.addEventListener('pointerenter', show);", 'tooltip по наведению');
  contains(app, "trigger.addEventListener('focus', show);", 'tooltip по фокусу');
  contains(app, "trigger.addEventListener('click', (event) => {", 'tooltip по клику/касанию');
  contains(app, "if (event.key === 'Escape') hideAttackTooltip();", 'закрытие по Escape');
  contains(app, "document.addEventListener('keydown', (event) => {\n  if (event.key === 'Escape') hideAttackTooltip();\n});", 'глобальное закрытие tooltip по Escape');
  contains(app, "document.addEventListener('pointerdown', (event) => {", 'закрытие по нажатию вне карточки');
  contains(app, 'for (const row of NECHRONICA_ATTACK_TABLE)', 'полная таблица строится из общего классификатора');
  contains(app, "item.classList.toggle('is-current', row.key === attack.rowKey);", 'текущая строка выделена');
  contains(app, 'const bonusApplied = attack ? natural !== 1 && natural !== 10 : roll.critical === null;', 'обычная карточка сохраняет прежнее отображение бонуса');
  contains(server, "const attack = classifyNechronicaAttack(result.total);", 'атака классифицируется по итоговому total');
  contains(server, "nechronicaRoll = { rollType: 'attack', attack };", 'детали атаки сохраняются в событии');
  contains(server, "rollType = original.nechronicaRoll?.rollType === 'attack' ? 'attack' : 'normal';", 'переброс сохраняет тип атаки');
  assert.match(css, /\.nechronica-attack-tooltip \{ position: fixed; z-index: 5000;/);
  assert.match(css, /\.nechronica-attack-tooltip \{[\s\S]*max-height: min\(70vh, 420px\);[\s\S]*pointer-events: none;/);
  assert.match(css, /\.nechronica-attack-result:focus-visible/);
  assert.doesNotMatch(server.slice(server.indexOf('function createRoll'), server.indexOf('const serverModule')), /damage|wounds|destroyed|sheet:nechronica:update/);
});

test('reroll tag aligns in the result header and the sheet roll button is a primary action next to identity', () => {
  contains(css, '.dice-entry-nechronica .dice-entry-top { align-items: baseline; }', 'заголовок карточки выравнивает тег по базовой линии');
  contains(css, '.dice-entry-nechronica .dice-entry-top > span:first-child { min-width: 0; overflow-wrap: anywhere; }', 'длинный заголовок переносится и не сдвигает тег');
  contains(css, '.dice-entry-nechronica .dice-entry-top .dice-entry-time { flex: 0 0 auto; white-space: nowrap; }', 'время не сжимается и остаётся на одной строке');
  contains(css, 'flex: 0 0 auto; padding: 1px 6px; border: 1px solid var(--accent-border); border-radius: 999px; background: var(--accent-soft); color: var(--accent-text); font-size: 9px; font-weight: 700; line-height: 1.35; white-space: nowrap;', 'оформление тега переброса сохранено');
  contains(index, '<div id="sheet-header-primary-actions" class="sheet-header-primary-actions"></div>', 'отдельный слот между именем и системными действиями');
  const identity = index.indexOf('<div class="sheet-panel-identity">');
  const primary = index.indexOf('id="sheet-header-primary-actions"');
  const actions = index.indexOf('<div class="sheet-panel-actions">');
  assert.ok(identity >= 0 && primary > identity && actions > primary, 'кнопка бросков расположена левее системной группы');
  contains(css, '.sheet-header-primary-actions { flex: 0 0 auto; display: flex; align-items: center; gap: 4px; margin-right: 2px; }', 'слот отделяет кнопку от кнопок окна');
  contains(contract, 'sheetHeaderPrimaryActions: HTMLElement;', 'слот объявлен в системном контракте');
  contains(client, 'const host = context?.elements.sheetHeaderPrimaryActions;', 'кнопка рисуется в слоте рядом с именем');
  contains(client, 'createDiceIcon(),', 'иконка игральных костей');
  contains(client, "el('span', 'nechronica-header-roll-tools-label', 'Броски')", 'подпись кнопки');
  contains(client, 'headerRollToolsButton.onclick = () => {', 'один обработчик открытия меню без дублей');
  contains(app, 'sheetHeaderPrimaryActions.replaceChildren();', 'слот очищается вместе с шапкой');
  assert.match(css, /\.nechronica-header-roll-tools \{[^}]*height: 32px;[^}]*background: var\(--accent\);[^}]*color: var\(--accent-contrast\);/);
  assert.match(css, /@media \(max-width: 440px\) \{\s*\.nechronica-header-roll-tools \{ width: 32px; padding: 0; \}[^}]*\.nechronica-header-roll-tools-label \{ display: none; \}/);
});

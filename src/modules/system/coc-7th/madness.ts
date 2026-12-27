import type { CocMadnessEffectKey } from '../../../shared/board.js';

/**
 * Pure rules for the CoC-7th «Текущее безумие» table.
 *
 * Every description and phobia/mania below is copied verbatim from the task tables.
 * The d10 and d100 values map one-to-one to their entry number; no range
 * extension or random table rewriting happens anywhere else.
 */

export const COC_MADNESS_SIDES = 10;
export const COC_MADNESS_PHOBIAS_COUNT = 100;
export const COC_MADNESS_MANIAS_COUNT = 100;

/** One row of the d10 current-madness table. */
export interface CocMadnessEffect {
  roll: number;
  key: CocMadnessEffectKey;
  name: string;
  description: string;
}

export const COC_MADNESS_EFFECTS: readonly CocMadnessEffect[] = [
  {
    roll: 1,
    key: 'amnesia',
    name: "Амнезия",
    description: "Сыщик не помнит ничего с тех пор, как он последний раз был в безопасном месте. Он уверен, что секунду назад завтракал, а теперь оказался лицом к лицу с чудовищем.",
  },
  {
    roll: 2,
    key: 'psychosomatic',
    name: "Психосоматическое расстройство",
    description: "От шока сыщик временно слепнет, глохнет или у него парализует конечность.",
  },
  {
    roll: 3,
    key: 'frenzy',
    name: "Буйство",
    description: "Сыщику застилает глаза алая пелена, и он приходит в необузданную ярость, круша всё вокруг и нападая как на врагов, так и на друзей.",
  },
  {
    roll: 4,
    key: 'paranoia',
    name: "Паранойя",
    description: "Сыщик страдает манией преследования: ему кажется, что все за ним охотятся и никому нельзя доверять. За ним следят, его предали, всё, что он видит, — обман или иллюзия.",
  },
  {
    roll: 5,
    key: 'significant-person',
    name: "Значимый человек",
    description: "Сыщик принимает одного из присутствующих за значимого для себя человека и ведёт себя с ним соответственно.",
  },
  {
    roll: 6,
    key: 'fainting',
    name: "Обморок",
    description: "Сыщик теряет сознание.",
  },
  {
    roll: 7,
    key: 'panic-flight',
    name: "Паническое бегство",
    description: "Сыщика обуревает стремление любой ценой убежать как можно дальше, даже если ради этого придётся забрать единственную машину и бросить товарищей.",
  },
  {
    roll: 8,
    key: 'hysterics',
    name: "Истерика или взрыв эмоций",
    description: "Сыщик способен только смеяться, рыдать, кричать и тому подобное.",
  },
  {
    roll: 9,
    key: 'phobia',
    name: "Фобия",
    description: "Сыщик приобретает новую фобию. Даже если причин для страха сейчас нет, она мерещится сыщику.",
  },
  {
    roll: 10,
    key: 'mania',
    name: "Мания",
    description: "Сыщик приобретает новую манию, которая овладевает им на время действия безумия.",
  },
];

/** One row of the d100 phobia table. */
export interface CocPhobiaEntry {
  number: number;
  name: string;
  description: string;
}

export const COC_PHOBIAS: readonly CocPhobiaEntry[] = [
  { number: 1, name: "Аблютофобия", description: "Боязнь мытья или стирки" },
  { number: 2, name: "Агорафобия", description: "Боязнь открытых и людных пространств" },
  { number: 3, name: "Акротомофобия", description: "Боязнь людей с ампутированными конечностями" },
  { number: 4, name: "Акрофобия", description: "Боязнь высоты" },
  { number: 5, name: "Алекторофобия", description: "Боязнь кур" },
  { number: 6, name: "Аллиумфобия", description: "Боязнь чеснока" },
  { number: 7, name: "Амаксофобия", description: "Боязнь езды на транспорте" },
  { number: 8, name: "Англофобия", description: "Боязнь Англии и всего английского" },
  { number: 9, name: "Андрофобия", description: "Боязнь мужчин" },
  { number: 10, name: "Анемофобия", description: "Боязнь сильного ветра" },
  { number: 11, name: "Антофобия", description: "Боязнь цветов" },
  { number: 12, name: "Арахнофобия", description: "Боязнь пауков" },
  { number: 13, name: "Астрафобия", description: "Боязнь молний" },
  { number: 14, name: "Атефобия", description: "Боязнь руин и развалин" },
  { number: 15, name: "Аулофобия", description: "Боязнь флейт" },
  { number: 16, name: "Аутофобия", description: "Боязнь одиночества" },
  { number: 17, name: "Аэрофобия", description: "Боязнь полётов или сквозняков" },
  { number: 18, name: "Базофобия", description: "Боязнь ходьбы" },
  { number: 19, name: "Бактериофобия", description: "Боязнь бактерий" },
  { number: 20, name: "Баллистофобия", description: "Боязнь снарядов и пуль" },
  { number: 21, name: "Библиофобия", description: "Боязнь книг" },
  { number: 22, name: "Блаттофобия", description: "Боязнь тараканов" },
  { number: 23, name: "Бленнофобия", description: "Боязнь слизи" },
  { number: 24, name: "Ботанофобия", description: "Боязнь растений" },
  { number: 25, name: "Бронтофобия", description: "Боязнь грома" },
  { number: 26, name: "Вестифобия", description: "Боязнь одежды" },
  { number: 27, name: "Виккафобия", description: "Боязнь ведьм и колдовства" },
  { number: 28, name: "Гамартофобия", description: "Боязнь совершить недостойный поступок" },
  { number: 29, name: "Гаптофобия", description: "Боязнь прикосновений" },
  { number: 30, name: "Гемофобия", description: "Боязнь крови" },
  { number: 31, name: "Геронтофобия", description: "Боязнь стариков и старения" },
  { number: 32, name: "Герпетофобия", description: "Боязнь рептилий" },
  { number: 33, name: "Гефирофобия", description: "Боязнь мостов" },
  { number: 34, name: "Гидрофобия", description: "Боязнь воды" },
  { number: 35, name: "Гинофобия", description: "Боязнь женщин" },
  { number: 36, name: "Гипнофобия", description: "Боязнь заснуть" },
  { number: 37, name: "Гомихлофобия", description: "Боязнь тумана" },
  { number: 38, name: "Демонофобия", description: "Боязнь злых духов и демонов" },
  { number: 39, name: "Демофобия", description: "Боязнь толпы" },
  { number: 40, name: "Дентофобия", description: "Боязнь зубных врачей" },
  { number: 41, name: "Диспозофобия", description: "Боязнь выбрасывать вещи" },
  { number: 42, name: "Дорафобия", description: "Боязнь меха" },
  { number: 43, name: "Дромофобия", description: "Боязнь переходить улицу" },
  { number: 44, name: "Зоофобия", description: "Боязнь животных" },
  { number: 45, name: "Ихтиофобия", description: "Боязнь рыб" },
  { number: 46, name: "Калигинефобия", description: "Боязнь красивых женщин" },
  { number: 47, name: "Кинофобия", description: "Боязнь собак" },
  { number: 48, name: "Клаустрофобия", description: "Боязнь замкнутых пространств" },
  { number: 49, name: "Коулрофобия", description: "Боязнь клоунов" },
  { number: 50, name: "Ксантофобия", description: "Боязнь жёлтого цвета или слова «жёлтый»" },
  { number: 51, name: "Ксеноглоссофобия", description: "Боязнь иностранных языков" },
  { number: 52, name: "Ксенофобия", description: "Боязнь незнакомцев или иностранцев" },
  { number: 53, name: "Лаканофобия", description: "Боязнь овощей" },
  { number: 54, name: "Лигирофобия", description: "Боязнь громких звуков" },
  { number: 55, name: "Лимнофобия", description: "Боязнь озёр и прудов" },
  { number: 56, name: "Мегалофобия", description: "Боязнь больших предметов" },
  { number: 57, name: "Меринтофобия", description: "Боязнь быть связанным" },
  { number: 58, name: "Метеорофобия", description: "Боязнь метеоров и метеоритов" },
  { number: 59, name: "Механофобия", description: "Боязнь машин и механизмов" },
  { number: 60, name: "Мизофобия", description: "Боязнь грязи и заражения" },
  { number: 61, name: "Некрофобия", description: "Боязнь мертвецов" },
  { number: 62, name: "Одонтофобия", description: "Боязнь зубов" },
  { number: 63, name: "Октофобия", description: "Боязнь числа 8" },
  { number: 64, name: "Онейрофобия", description: "Боязнь сновидений" },
  { number: 65, name: "Ономатофобия", description: "Боязнь определённого слова или слов" },
  { number: 66, name: "Орнитофобия", description: "Боязнь птиц" },
  { number: 67, name: "Офидиофобия", description: "Боязнь змей" },
  { number: 68, name: "Паразитофобия", description: "Боязнь паразитов" },
  { number: 69, name: "Педиофобия", description: "Боязнь кукол" },
  { number: 70, name: "Пирофобия", description: "Боязнь огня" },
  { number: 71, name: "Погонофобия", description: "Боязнь бород" },
  { number: 72, name: "Потамофобия", description: "Боязнь рек" },
  { number: 73, name: "Потофобия", description: "Боязнь алкоголя и спиртных напитков" },
  { number: 74, name: "Психрофобия", description: "Боязнь холода" },
  { number: 75, name: "Рабдофобия", description: "Боязнь наказания" },
  { number: 76, name: "Селенофобия", description: "Боязнь луны" },
  { number: 77, name: "Сидеродромофобия", description: "Боязнь езды на поезде" },
  { number: 78, name: "Сидерофобия", description: "Боязнь звёзд" },
  { number: 79, name: "Симметрофобия", description: "Боязнь симметрии" },
  { number: 80, name: "Скотофобия", description: "Боязнь темноты и ночи" },
  { number: 81, name: "Стенофобия", description: "Боязнь узких предметов и пространств" },
  { number: 82, name: "Талассофобия", description: "Боязнь моря" },
  { number: 83, name: "Таурофобия", description: "Боязнь быков" },
  { number: 84, name: "Тафофобия", description: "Боязнь быть погребённым заживо и похорон" },
  { number: 85, name: "Телефонофобия", description: "Боязнь телефонов" },
  { number: 86, name: "Тератофобия", description: "Боязнь уродств и чудовищ" },
  { number: 87, name: "Томофобия", description: "Боязнь хирургических операций" },
  { number: 88, name: "Трискаидекафобия", description: "Боязнь числа 13" },
  { number: 89, name: "Фагофобия", description: "Боязнь подавиться или быть съеденным" },
  { number: 90, name: "Фазмофобия", description: "Боязнь призраков" },
  { number: 91, name: "Фармакофобия", description: "Боязнь лекарств" },
  { number: 92, name: "Фелинофобия", description: "Боязнь кошек" },
  { number: 93, name: "Фенгофобия", description: "Боязнь солнечного света" },
  { number: 94, name: "Хоплофобия", description: "Боязнь огнестрельного оружия" },
  { number: 95, name: "Хрономентрофобия", description: "Боязнь часов" },
  { number: 96, name: "Эйсоптрофобия", description: "Боязнь зеркал и отражений" },
  { number: 97, name: "Экклезиофобия", description: "Боязнь церквей" },
  { number: 98, name: "Энетофобия", description: "Боязнь иголок и булавок" },
  { number: 99, name: "Энтомофобия", description: "Боязнь насекомых" },
  { number: 100, name: "Ятрофобия", description: "Боязнь врачей" },
];

/** Returns the exact effect for a rolled d10 (1–10). */
export function cocMadnessEffect(roll: number): CocMadnessEffect {
  if (!Number.isInteger(roll) || roll < 1 || roll > COC_MADNESS_SIDES) {
    throw new RangeError(`Бросок текущего безумия вне диапазона 1–${COC_MADNESS_SIDES}.`);
  }
  return COC_MADNESS_EFFECTS[roll - 1]!;
}

/** Returns the exact phobia for a d100 result (1–100). */
export function cocPhobia(number: number): CocPhobiaEntry {
  if (!Number.isInteger(number) || number < 1 || number > COC_MADNESS_PHOBIAS_COUNT) {
    throw new RangeError(`Значение фобии вне диапазона 1–${COC_MADNESS_PHOBIAS_COUNT}.`);
  }
  return COC_PHOBIAS[number - 1]!;
}

/** Case-insensitive search by phobia name, description or entry number. */
export function filterCocPhobias(query: string): CocPhobiaEntry[] {
  const normalized = query.trim().toLocaleLowerCase('ru');
  if (!normalized) return [...COC_PHOBIAS];
  return COC_PHOBIAS.filter((entry) =>
    String(entry.number) === normalized
    || entry.number.toString().padStart(2, '0') === normalized
    || entry.name.toLocaleLowerCase('ru').includes(normalized)
    || entry.description.toLocaleLowerCase('ru').includes(normalized),
  );
}

/** One row of the d100 mania table. */
export interface CocManiaEntry {
  number: number;
  name: string;
  description: string;
}

export const COC_MANIAS: readonly CocManiaEntry[] = [
  { number: 1, name: "Аблютомания", description: "Навязчивое желание мыть руки." },
  { number: 2, name: "Абуломания", description: "Патологическая нерешительность." },
  { number: 3, name: "Агатомания", description: "Патологическая доброта." },
  { number: 4, name: "Агорамания", description: "Навязчивое желание выйти на открытое место." },
  { number: 5, name: "Айлюромания", description: "Нездоровая любовь к кошкам." },
  { number: 6, name: "Айхмомания", description: "Одержимость колюще-режущими предметами." },
  { number: 7, name: "Акромания", description: "Одержимость большой высотой." },
  { number: 8, name: "Аллиомания", description: "Нездоровая любовь к чесноку." },
  { number: 9, name: "Алгомания", description: "Любовь к боли." },
  { number: 10, name: "Амаксомания", description: "Навязчивое желание ездить на транспорте." },
  { number: 11, name: "Аменомания", description: "Иррациональная жизнерадостность." },
  { number: 12, name: "Антомания", description: "Одержимость цветами." },
  { number: 13, name: "Арифмомания", description: "Навязчивая потребность считать предметы." },
  { number: 14, name: "Аутомания", description: "Навязчивое стремление к одиночеству." },
  { number: 15, name: "Ахлуомания", description: "Маниакальная любовь к темноте." },
  { number: 16, name: "Балетомания", description: "Патологическая любовь к балету." },
  { number: 17, name: "Библиоклептомания", description: "Навязчивое желание красть книги." },
  { number: 18, name: "Библиомания", description: "Одержимость книгами и/или чтением." },
  { number: 19, name: "Бруксомания", description: "Навязчивое желание скрежетать зубами." },
  { number: 20, name: "Вопросомания", description: "Навязчивое желание задавать вопросы." },
  { number: 21, name: "Габромания", description: "Стремление пребывать в приятном заблуждении." },
  { number: 22, name: "Гамомания", description: "Навязчивое стремление к заключению браков." },
  { number: 23, name: "Гелиомания", description: "Навязчивое стремление быть на солнце." },
  { number: 24, name: "Гельминтомания", description: "Патологическая любовь к червям." },
  { number: 25, name: "Гидромания", description: "Чрезмерная тяга к воде." },
  { number: 26, name: "Гимномания", description: "Одержимость наготой." },
  { number: 27, name: "Гоэтомания", description: "Одержимость ведьмами и колдовством." },
  { number: 28, name: "Графомания", description: "Навязчивое желание всё записывать." },
  { number: 29, name: "Дакномания", description: "Стремление кусать себя или окружающих." },
  { number: 30, name: "Демономания", description: "Патологическая уверенность в том, что в вас вселился демон." },
  { number: 31, name: "Дерматилломания", description: "Стремление обрывать и расковыривать свою кожу." },
  { number: 32, name: "Дикемания", description: "Нездоровый интерес к судебным процессам." },
  { number: 33, name: "Дипсомания", description: "Неудержимое влечение к алкоголю." },
  { number: 34, name: "Дорамания", description: "Одержимость мехом." },
  { number: 35, name: "Доромания", description: "Навязчивое стремление делать подарки." },
  { number: 36, name: "Драпетомания", description: "Навязчивое стремление убегать." },
  { number: 37, name: "Зоомания", description: "Болезненная любовь к животным." },
  { number: 38, name: "Идоломания", description: "Одержимость идолом, поклонение ему." },
  { number: 39, name: "Икономания", description: "Одержимость иконами или портретами." },
  { number: 40, name: "Инфомания", description: "Навязчивое стремление получать информацию." },
  { number: 41, name: "Ихтиомания", description: "Одержимость рыбами." },
  { number: 42, name: "Какодемономания", description: "Патологическая вера в то, что в вас вселился злой дух." },
  { number: 43, name: "Калломания", description: "Патологическая уверенность в своей красоте." },
  { number: 44, name: "Картакоэтез", description: "Привычка во всём видеть географические карты." },
  { number: 45, name: "Катапедамания", description: "Непреодолимое желание прыгать с большой высоты." },
  { number: 46, name: "Клазомания", description: "Неконтролируемое желание кричать." },
  { number: 47, name: "Клептомания", description: "Импульсивное стремление красть." },
  { number: 48, name: "Клиномания", description: "Навязчивое стремление лежать в постели." },
  { number: 49, name: "Койметромания", description: "Патологическая любовь к кладбищам." },
  { number: 50, name: "Колоромания", description: "Одержимость тем или иным цветом." },
  { number: 51, name: "Коулромания", description: "Патологическая любовь к клоунам." },
  { number: 52, name: "Коунтремания", description: "Навязчивое стремление испытывать страх." },
  { number: 53, name: "Ксеномания", description: "Одержимость всем чужеземным." },
  { number: 54, name: "Лигиромания", description: "Непреодолимое желание издавать громкие или резкие звуки." },
  { number: 55, name: "Линономания", description: "Нездоровая любовь к верёвкам." },
  { number: 56, name: "Липемания", description: "Глубокая меланхолия." },
  { number: 57, name: "Лотереемания", description: "Навязчивое желание участвовать в лотереях." },
  { number: 58, name: "Мегалитомания", description: "Патологическая привычка выдумывать безумные идеи рядом с кругами камней или мегалитами." },
  { number: 59, name: "Меломания", description: "Одержимость музыкой или конкретной мелодией." },
  { number: 60, name: "Метромания", description: "Непреодолимое желание писать стихи." },
  { number: 61, name: "Мизомания", description: "Ненависть ко всему; навязчивая ненависть к определённому предмету или группе." },
  { number: 62, name: "Мифомания", description: "Патологическое стремление лгать и преувеличивать." },
  { number: 63, name: "Мономания", description: "Чрезмерная увлечённость одной мыслью или идеей." },
  { number: 64, name: "Нозомания", description: "Навязчивое приписывание себе той или иной болезни." },
  { number: 65, name: "Нотомания", description: "Навязчивое стремление всё фиксировать (например, фотографировать)." },
  { number: 66, name: "Онихотиломания", description: "Болезненная привычка ковырять и отрывать свои ногти." },
  { number: 67, name: "Ономамания", description: "Одержимость именами и названиями (людей, мест, предметов)." },
  { number: 68, name: "Ономатомания", description: "Непреодолимое желание употреблять определённые слова." },
  { number: 69, name: "Опсомания", description: "Патологическая любовь к тому или иному блюду." },
  { number: 70, name: "Парамания", description: "Патологическое стремление жаловаться." },
  { number: 71, name: "Персонамания", description: "Навязчивое стремление носить маску." },
  { number: 72, name: "Пиромания", description: "Непреодолимое влечение к огню и поджогам." },
  { number: 73, name: "Планомания", description: "Патологическое стремление нарушать общественные нормы." },
  { number: 74, name: "Плутомания", description: "Навязчивое стремление к богатству." },
  { number: 75, name: "Псевдомания", description: "Патологическая склонность ко лжи и фантазиям." },
  { number: 76, name: "Ринотиллексомания", description: "Привычка ковырять в носу." },
  { number: 77, name: "Сидеродромомания", description: "Стремление ездить на поезде." },
  { number: 78, name: "Сквандермания", description: "Страсть тратить деньги." },
  { number: 79, name: "Скрибомания", description: "Навязчивое стремление писать несвязные тексты." },
  { number: 80, name: "Софомания", description: "Бредовая убеждённость в том, что вы очень умны." },
  { number: 81, name: "Танатомания", description: "Убеждённость в том, что вас прокляли и вы скоро умрёте." },
  { number: 82, name: "Теомания", description: "Убеждённость в том, что вы бог." },
  { number: 83, name: "Техномания", description: "Одержимость новыми технологиями." },
  { number: 84, name: "Титилломания", description: "Навязчивое стремление царапать себя." },
  { number: 85, name: "Тифломания", description: "Патологическая слепота." },
  { number: 86, name: "Томомания", description: "Стремление подвергать себя хирургическим операциям." },
  { number: 87, name: "Трихотилломания", description: "Болезненное стремление выдёргивать себе волосы." },
  { number: 88, name: "Фазмомания", description: "Одержимость призраками." },
  { number: 89, name: "Фономания", description: "Патологическое стремление убивать." },
  { number: 90, name: "Фотомания", description: "Патологическая тяга к свету." },
  { number: 91, name: "Хематомания", description: "Неестественная любовь к холоду и/или холодным предметам." },
  { number: 92, name: "Хопломания", description: "Одержимость огнестрельным оружием." },
  { number: 93, name: "Хореомания", description: "Непреодолимое желание танцевать." },
  { number: 94, name: "Эгомания", description: "Чрезмерное самолюбование, эгоизм." },
  { number: 95, name: "Экдемомания", description: "Страсть к бродяжничеству." },
  { number: 96, name: "Эмплеомания", description: "Непреодолимое желание занять высокий пост." },
  { number: 97, name: "Энозимания", description: "Патологическая уверенность в своей греховности." },
  { number: 98, name: "Эпистемомания", description: "Страсть к приобретению знаний." },
  { number: 99, name: "Эремомания", description: "Навязчивое желание, чтобы вас оставили в покое." },
  { number: 100, name: "Эфиромания (наркомания)", description: "Пристрастие к эфиру." },
];

/** Returns the exact mania for a d100 result (1–100). */
export function cocMania(number: number): CocManiaEntry {
  if (!Number.isInteger(number) || number < 1 || number > COC_MADNESS_MANIAS_COUNT) {
    throw new RangeError(`Значение мании вне диапазона 1–${COC_MADNESS_MANIAS_COUNT}.`);
  }
  return COC_MANIAS[number - 1]!;
}

/** Case-insensitive search by mania name, description or entry number. */
export function filterCocManias(query: string): CocManiaEntry[] {
  const normalized = query.trim().toLocaleLowerCase('ru');
  if (!normalized) return [...COC_MANIAS];
  return COC_MANIAS.filter((entry) =>
    String(entry.number) === normalized
    || entry.number.toString().padStart(2, '0') === normalized
    || entry.name.toLocaleLowerCase('ru').includes(normalized)
    || entry.description.toLocaleLowerCase('ru').includes(normalized),
  );
}

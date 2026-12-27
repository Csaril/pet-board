import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  COC_MADNESS_EFFECTS,
  COC_MADNESS_MANIAS_COUNT,
  COC_MADNESS_PHOBIAS_COUNT,
  COC_MANIAS,
  COC_PHOBIAS,
  cocMadnessEffect,
  cocMania,
  cocPhobia,
  filterCocManias,
  filterCocPhobias,
} from '../src/modules/system/coc-7th/madness.js';
import {
  COC_MADNESS_SUMMARY_EFFECTS,
  COC_MADNESS_SUMMARY_SIDES,
  cocMadnessSummaryEffect,
} from '../src/modules/system/coc-7th/summary.js';
import { parseCoc7thSheetData } from '../src/modules/system/coc-7th/schema.js';
import type { DiceRollEntry } from '../src/shared/board.js';
import { RoomStore, type Identity } from './store.js';
import { loadSystemServer } from './system-registry.js';
import { executeSheetCommand } from './sheets.js';
import { buildServer } from './index.js';
import { configFor, nextMessage } from './test-helpers.js';

const GM: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const PLAYER: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };
const OTHER: Identity = { participantId: 'player-2', name: 'Bo', role: 'player' };

const EXPECTED_EFFECTS = [
  {
    roll: 1,
    key: 'amnesia',
    name: 'Амнезия',
    description: 'Сыщик не помнит ничего с тех пор, как он последний раз был в безопасном месте. Он уверен, что секунду назад завтракал, а теперь оказался лицом к лицу с чудовищем.',
  },
  {
    roll: 2,
    key: 'psychosomatic',
    name: 'Психосоматическое расстройство',
    description: 'От шока сыщик временно слепнет, глохнет или у него парализует конечность.',
  },
  {
    roll: 3,
    key: 'frenzy',
    name: 'Буйство',
    description: 'Сыщику застилает глаза алая пелена, и он приходит в необузданную ярость, круша всё вокруг и нападая как на врагов, так и на друзей.',
  },
  {
    roll: 4,
    key: 'paranoia',
    name: 'Паранойя',
    description: 'Сыщик страдает манией преследования: ему кажется, что все за ним охотятся и никому нельзя доверять. За ним следят, его предали, всё, что он видит, — обман или иллюзия.',
  },
  {
    roll: 5,
    key: 'significant-person',
    name: 'Значимый человек',
    description: 'Сыщик принимает одного из присутствующих за значимого для себя человека и ведёт себя с ним соответственно.',
  },
  {
    roll: 6,
    key: 'fainting',
    name: 'Обморок',
    description: 'Сыщик теряет сознание.',
  },
  {
    roll: 7,
    key: 'panic-flight',
    name: 'Паническое бегство',
    description: 'Сыщика обуревает стремление любой ценой убежать как можно дальше, даже если ради этого придётся забрать единственную машину и бросить товарищей.',
  },
  {
    roll: 8,
    key: 'hysterics',
    name: 'Истерика или взрыв эмоций',
    description: 'Сыщик способен только смеяться, рыдать, кричать и тому подобное.',
  },
  {
    roll: 9,
    key: 'phobia',
    name: 'Фобия',
    description: 'Сыщик приобретает новую фобию. Даже если причин для страха сейчас нет, она мерещится сыщику.',
  },
  {
    roll: 10,
    key: 'mania',
    name: 'Мания',
    description: 'Сыщик приобретает новую манию, которая овладевает им на время действия безумия.',
  },
];

const EXPECTED_PHOBIAS = [
  {
    "number": 1,
    "name": "Аблютофобия",
    "description": "Боязнь мытья или стирки"
  },
  {
    "number": 2,
    "name": "Агорафобия",
    "description": "Боязнь открытых и людных пространств"
  },
  {
    "number": 3,
    "name": "Акротомофобия",
    "description": "Боязнь людей с ампутированными конечностями"
  },
  {
    "number": 4,
    "name": "Акрофобия",
    "description": "Боязнь высоты"
  },
  {
    "number": 5,
    "name": "Алекторофобия",
    "description": "Боязнь кур"
  },
  {
    "number": 6,
    "name": "Аллиумфобия",
    "description": "Боязнь чеснока"
  },
  {
    "number": 7,
    "name": "Амаксофобия",
    "description": "Боязнь езды на транспорте"
  },
  {
    "number": 8,
    "name": "Англофобия",
    "description": "Боязнь Англии и всего английского"
  },
  {
    "number": 9,
    "name": "Андрофобия",
    "description": "Боязнь мужчин"
  },
  {
    "number": 10,
    "name": "Анемофобия",
    "description": "Боязнь сильного ветра"
  },
  {
    "number": 11,
    "name": "Антофобия",
    "description": "Боязнь цветов"
  },
  {
    "number": 12,
    "name": "Арахнофобия",
    "description": "Боязнь пауков"
  },
  {
    "number": 13,
    "name": "Астрафобия",
    "description": "Боязнь молний"
  },
  {
    "number": 14,
    "name": "Атефобия",
    "description": "Боязнь руин и развалин"
  },
  {
    "number": 15,
    "name": "Аулофобия",
    "description": "Боязнь флейт"
  },
  {
    "number": 16,
    "name": "Аутофобия",
    "description": "Боязнь одиночества"
  },
  {
    "number": 17,
    "name": "Аэрофобия",
    "description": "Боязнь полётов или сквозняков"
  },
  {
    "number": 18,
    "name": "Базофобия",
    "description": "Боязнь ходьбы"
  },
  {
    "number": 19,
    "name": "Бактериофобия",
    "description": "Боязнь бактерий"
  },
  {
    "number": 20,
    "name": "Баллистофобия",
    "description": "Боязнь снарядов и пуль"
  },
  {
    "number": 21,
    "name": "Библиофобия",
    "description": "Боязнь книг"
  },
  {
    "number": 22,
    "name": "Блаттофобия",
    "description": "Боязнь тараканов"
  },
  {
    "number": 23,
    "name": "Бленнофобия",
    "description": "Боязнь слизи"
  },
  {
    "number": 24,
    "name": "Ботанофобия",
    "description": "Боязнь растений"
  },
  {
    "number": 25,
    "name": "Бронтофобия",
    "description": "Боязнь грома"
  },
  {
    "number": 26,
    "name": "Вестифобия",
    "description": "Боязнь одежды"
  },
  {
    "number": 27,
    "name": "Виккафобия",
    "description": "Боязнь ведьм и колдовства"
  },
  {
    "number": 28,
    "name": "Гамартофобия",
    "description": "Боязнь совершить недостойный поступок"
  },
  {
    "number": 29,
    "name": "Гаптофобия",
    "description": "Боязнь прикосновений"
  },
  {
    "number": 30,
    "name": "Гемофобия",
    "description": "Боязнь крови"
  },
  {
    "number": 31,
    "name": "Геронтофобия",
    "description": "Боязнь стариков и старения"
  },
  {
    "number": 32,
    "name": "Герпетофобия",
    "description": "Боязнь рептилий"
  },
  {
    "number": 33,
    "name": "Гефирофобия",
    "description": "Боязнь мостов"
  },
  {
    "number": 34,
    "name": "Гидрофобия",
    "description": "Боязнь воды"
  },
  {
    "number": 35,
    "name": "Гинофобия",
    "description": "Боязнь женщин"
  },
  {
    "number": 36,
    "name": "Гипнофобия",
    "description": "Боязнь заснуть"
  },
  {
    "number": 37,
    "name": "Гомихлофобия",
    "description": "Боязнь тумана"
  },
  {
    "number": 38,
    "name": "Демонофобия",
    "description": "Боязнь злых духов и демонов"
  },
  {
    "number": 39,
    "name": "Демофобия",
    "description": "Боязнь толпы"
  },
  {
    "number": 40,
    "name": "Дентофобия",
    "description": "Боязнь зубных врачей"
  },
  {
    "number": 41,
    "name": "Диспозофобия",
    "description": "Боязнь выбрасывать вещи"
  },
  {
    "number": 42,
    "name": "Дорафобия",
    "description": "Боязнь меха"
  },
  {
    "number": 43,
    "name": "Дромофобия",
    "description": "Боязнь переходить улицу"
  },
  {
    "number": 44,
    "name": "Зоофобия",
    "description": "Боязнь животных"
  },
  {
    "number": 45,
    "name": "Ихтиофобия",
    "description": "Боязнь рыб"
  },
  {
    "number": 46,
    "name": "Калигинефобия",
    "description": "Боязнь красивых женщин"
  },
  {
    "number": 47,
    "name": "Кинофобия",
    "description": "Боязнь собак"
  },
  {
    "number": 48,
    "name": "Клаустрофобия",
    "description": "Боязнь замкнутых пространств"
  },
  {
    "number": 49,
    "name": "Коулрофобия",
    "description": "Боязнь клоунов"
  },
  {
    "number": 50,
    "name": "Ксантофобия",
    "description": "Боязнь жёлтого цвета или слова «жёлтый»"
  },
  {
    "number": 51,
    "name": "Ксеноглоссофобия",
    "description": "Боязнь иностранных языков"
  },
  {
    "number": 52,
    "name": "Ксенофобия",
    "description": "Боязнь незнакомцев или иностранцев"
  },
  {
    "number": 53,
    "name": "Лаканофобия",
    "description": "Боязнь овощей"
  },
  {
    "number": 54,
    "name": "Лигирофобия",
    "description": "Боязнь громких звуков"
  },
  {
    "number": 55,
    "name": "Лимнофобия",
    "description": "Боязнь озёр и прудов"
  },
  {
    "number": 56,
    "name": "Мегалофобия",
    "description": "Боязнь больших предметов"
  },
  {
    "number": 57,
    "name": "Меринтофобия",
    "description": "Боязнь быть связанным"
  },
  {
    "number": 58,
    "name": "Метеорофобия",
    "description": "Боязнь метеоров и метеоритов"
  },
  {
    "number": 59,
    "name": "Механофобия",
    "description": "Боязнь машин и механизмов"
  },
  {
    "number": 60,
    "name": "Мизофобия",
    "description": "Боязнь грязи и заражения"
  },
  {
    "number": 61,
    "name": "Некрофобия",
    "description": "Боязнь мертвецов"
  },
  {
    "number": 62,
    "name": "Одонтофобия",
    "description": "Боязнь зубов"
  },
  {
    "number": 63,
    "name": "Октофобия",
    "description": "Боязнь числа 8"
  },
  {
    "number": 64,
    "name": "Онейрофобия",
    "description": "Боязнь сновидений"
  },
  {
    "number": 65,
    "name": "Ономатофобия",
    "description": "Боязнь определённого слова или слов"
  },
  {
    "number": 66,
    "name": "Орнитофобия",
    "description": "Боязнь птиц"
  },
  {
    "number": 67,
    "name": "Офидиофобия",
    "description": "Боязнь змей"
  },
  {
    "number": 68,
    "name": "Паразитофобия",
    "description": "Боязнь паразитов"
  },
  {
    "number": 69,
    "name": "Педиофобия",
    "description": "Боязнь кукол"
  },
  {
    "number": 70,
    "name": "Пирофобия",
    "description": "Боязнь огня"
  },
  {
    "number": 71,
    "name": "Погонофобия",
    "description": "Боязнь бород"
  },
  {
    "number": 72,
    "name": "Потамофобия",
    "description": "Боязнь рек"
  },
  {
    "number": 73,
    "name": "Потофобия",
    "description": "Боязнь алкоголя и спиртных напитков"
  },
  {
    "number": 74,
    "name": "Психрофобия",
    "description": "Боязнь холода"
  },
  {
    "number": 75,
    "name": "Рабдофобия",
    "description": "Боязнь наказания"
  },
  {
    "number": 76,
    "name": "Селенофобия",
    "description": "Боязнь луны"
  },
  {
    "number": 77,
    "name": "Сидеродромофобия",
    "description": "Боязнь езды на поезде"
  },
  {
    "number": 78,
    "name": "Сидерофобия",
    "description": "Боязнь звёзд"
  },
  {
    "number": 79,
    "name": "Симметрофобия",
    "description": "Боязнь симметрии"
  },
  {
    "number": 80,
    "name": "Скотофобия",
    "description": "Боязнь темноты и ночи"
  },
  {
    "number": 81,
    "name": "Стенофобия",
    "description": "Боязнь узких предметов и пространств"
  },
  {
    "number": 82,
    "name": "Талассофобия",
    "description": "Боязнь моря"
  },
  {
    "number": 83,
    "name": "Таурофобия",
    "description": "Боязнь быков"
  },
  {
    "number": 84,
    "name": "Тафофобия",
    "description": "Боязнь быть погребённым заживо и похорон"
  },
  {
    "number": 85,
    "name": "Телефонофобия",
    "description": "Боязнь телефонов"
  },
  {
    "number": 86,
    "name": "Тератофобия",
    "description": "Боязнь уродств и чудовищ"
  },
  {
    "number": 87,
    "name": "Томофобия",
    "description": "Боязнь хирургических операций"
  },
  {
    "number": 88,
    "name": "Трискаидекафобия",
    "description": "Боязнь числа 13"
  },
  {
    "number": 89,
    "name": "Фагофобия",
    "description": "Боязнь подавиться или быть съеденным"
  },
  {
    "number": 90,
    "name": "Фазмофобия",
    "description": "Боязнь призраков"
  },
  {
    "number": 91,
    "name": "Фармакофобия",
    "description": "Боязнь лекарств"
  },
  {
    "number": 92,
    "name": "Фелинофобия",
    "description": "Боязнь кошек"
  },
  {
    "number": 93,
    "name": "Фенгофобия",
    "description": "Боязнь солнечного света"
  },
  {
    "number": 94,
    "name": "Хоплофобия",
    "description": "Боязнь огнестрельного оружия"
  },
  {
    "number": 95,
    "name": "Хрономентрофобия",
    "description": "Боязнь часов"
  },
  {
    "number": 96,
    "name": "Эйсоптрофобия",
    "description": "Боязнь зеркал и отражений"
  },
  {
    "number": 97,
    "name": "Экклезиофобия",
    "description": "Боязнь церквей"
  },
  {
    "number": 98,
    "name": "Энетофобия",
    "description": "Боязнь иголок и булавок"
  },
  {
    "number": 99,
    "name": "Энтомофобия",
    "description": "Боязнь насекомых"
  },
  {
    "number": 100,
    "name": "Ятрофобия",
    "description": "Боязнь врачей"
  }
];

const EXPECTED_MANIAS = [
  {
    "number": 1,
    "name": "Аблютомания",
    "description": "Навязчивое желание мыть руки."
  },
  {
    "number": 2,
    "name": "Абуломания",
    "description": "Патологическая нерешительность."
  },
  {
    "number": 3,
    "name": "Агатомания",
    "description": "Патологическая доброта."
  },
  {
    "number": 4,
    "name": "Агорамания",
    "description": "Навязчивое желание выйти на открытое место."
  },
  {
    "number": 5,
    "name": "Айлюромания",
    "description": "Нездоровая любовь к кошкам."
  },
  {
    "number": 6,
    "name": "Айхмомания",
    "description": "Одержимость колюще-режущими предметами."
  },
  {
    "number": 7,
    "name": "Акромания",
    "description": "Одержимость большой высотой."
  },
  {
    "number": 8,
    "name": "Аллиомания",
    "description": "Нездоровая любовь к чесноку."
  },
  {
    "number": 9,
    "name": "Алгомания",
    "description": "Любовь к боли."
  },
  {
    "number": 10,
    "name": "Амаксомания",
    "description": "Навязчивое желание ездить на транспорте."
  },
  {
    "number": 11,
    "name": "Аменомания",
    "description": "Иррациональная жизнерадостность."
  },
  {
    "number": 12,
    "name": "Антомания",
    "description": "Одержимость цветами."
  },
  {
    "number": 13,
    "name": "Арифмомания",
    "description": "Навязчивая потребность считать предметы."
  },
  {
    "number": 14,
    "name": "Аутомания",
    "description": "Навязчивое стремление к одиночеству."
  },
  {
    "number": 15,
    "name": "Ахлуомания",
    "description": "Маниакальная любовь к темноте."
  },
  {
    "number": 16,
    "name": "Балетомания",
    "description": "Патологическая любовь к балету."
  },
  {
    "number": 17,
    "name": "Библиоклептомания",
    "description": "Навязчивое желание красть книги."
  },
  {
    "number": 18,
    "name": "Библиомания",
    "description": "Одержимость книгами и/или чтением."
  },
  {
    "number": 19,
    "name": "Бруксомания",
    "description": "Навязчивое желание скрежетать зубами."
  },
  {
    "number": 20,
    "name": "Вопросомания",
    "description": "Навязчивое желание задавать вопросы."
  },
  {
    "number": 21,
    "name": "Габромания",
    "description": "Стремление пребывать в приятном заблуждении."
  },
  {
    "number": 22,
    "name": "Гамомания",
    "description": "Навязчивое стремление к заключению браков."
  },
  {
    "number": 23,
    "name": "Гелиомания",
    "description": "Навязчивое стремление быть на солнце."
  },
  {
    "number": 24,
    "name": "Гельминтомания",
    "description": "Патологическая любовь к червям."
  },
  {
    "number": 25,
    "name": "Гидромания",
    "description": "Чрезмерная тяга к воде."
  },
  {
    "number": 26,
    "name": "Гимномания",
    "description": "Одержимость наготой."
  },
  {
    "number": 27,
    "name": "Гоэтомания",
    "description": "Одержимость ведьмами и колдовством."
  },
  {
    "number": 28,
    "name": "Графомания",
    "description": "Навязчивое желание всё записывать."
  },
  {
    "number": 29,
    "name": "Дакномания",
    "description": "Стремление кусать себя или окружающих."
  },
  {
    "number": 30,
    "name": "Демономания",
    "description": "Патологическая уверенность в том, что в вас вселился демон."
  },
  {
    "number": 31,
    "name": "Дерматилломания",
    "description": "Стремление обрывать и расковыривать свою кожу."
  },
  {
    "number": 32,
    "name": "Дикемания",
    "description": "Нездоровый интерес к судебным процессам."
  },
  {
    "number": 33,
    "name": "Дипсомания",
    "description": "Неудержимое влечение к алкоголю."
  },
  {
    "number": 34,
    "name": "Дорамания",
    "description": "Одержимость мехом."
  },
  {
    "number": 35,
    "name": "Доромания",
    "description": "Навязчивое стремление делать подарки."
  },
  {
    "number": 36,
    "name": "Драпетомания",
    "description": "Навязчивое стремление убегать."
  },
  {
    "number": 37,
    "name": "Зоомания",
    "description": "Болезненная любовь к животным."
  },
  {
    "number": 38,
    "name": "Идоломания",
    "description": "Одержимость идолом, поклонение ему."
  },
  {
    "number": 39,
    "name": "Икономания",
    "description": "Одержимость иконами или портретами."
  },
  {
    "number": 40,
    "name": "Инфомания",
    "description": "Навязчивое стремление получать информацию."
  },
  {
    "number": 41,
    "name": "Ихтиомания",
    "description": "Одержимость рыбами."
  },
  {
    "number": 42,
    "name": "Какодемономания",
    "description": "Патологическая вера в то, что в вас вселился злой дух."
  },
  {
    "number": 43,
    "name": "Калломания",
    "description": "Патологическая уверенность в своей красоте."
  },
  {
    "number": 44,
    "name": "Картакоэтез",
    "description": "Привычка во всём видеть географические карты."
  },
  {
    "number": 45,
    "name": "Катапедамания",
    "description": "Непреодолимое желание прыгать с большой высоты."
  },
  {
    "number": 46,
    "name": "Клазомания",
    "description": "Неконтролируемое желание кричать."
  },
  {
    "number": 47,
    "name": "Клептомания",
    "description": "Импульсивное стремление красть."
  },
  {
    "number": 48,
    "name": "Клиномания",
    "description": "Навязчивое стремление лежать в постели."
  },
  {
    "number": 49,
    "name": "Койметромания",
    "description": "Патологическая любовь к кладбищам."
  },
  {
    "number": 50,
    "name": "Колоромания",
    "description": "Одержимость тем или иным цветом."
  },
  {
    "number": 51,
    "name": "Коулромания",
    "description": "Патологическая любовь к клоунам."
  },
  {
    "number": 52,
    "name": "Коунтремания",
    "description": "Навязчивое стремление испытывать страх."
  },
  {
    "number": 53,
    "name": "Ксеномания",
    "description": "Одержимость всем чужеземным."
  },
  {
    "number": 54,
    "name": "Лигиромания",
    "description": "Непреодолимое желание издавать громкие или резкие звуки."
  },
  {
    "number": 55,
    "name": "Линономания",
    "description": "Нездоровая любовь к верёвкам."
  },
  {
    "number": 56,
    "name": "Липемания",
    "description": "Глубокая меланхолия."
  },
  {
    "number": 57,
    "name": "Лотереемания",
    "description": "Навязчивое желание участвовать в лотереях."
  },
  {
    "number": 58,
    "name": "Мегалитомания",
    "description": "Патологическая привычка выдумывать безумные идеи рядом с кругами камней или мегалитами."
  },
  {
    "number": 59,
    "name": "Меломания",
    "description": "Одержимость музыкой или конкретной мелодией."
  },
  {
    "number": 60,
    "name": "Метромания",
    "description": "Непреодолимое желание писать стихи."
  },
  {
    "number": 61,
    "name": "Мизомания",
    "description": "Ненависть ко всему; навязчивая ненависть к определённому предмету или группе."
  },
  {
    "number": 62,
    "name": "Мифомания",
    "description": "Патологическое стремление лгать и преувеличивать."
  },
  {
    "number": 63,
    "name": "Мономания",
    "description": "Чрезмерная увлечённость одной мыслью или идеей."
  },
  {
    "number": 64,
    "name": "Нозомания",
    "description": "Навязчивое приписывание себе той или иной болезни."
  },
  {
    "number": 65,
    "name": "Нотомания",
    "description": "Навязчивое стремление всё фиксировать (например, фотографировать)."
  },
  {
    "number": 66,
    "name": "Онихотиломания",
    "description": "Болезненная привычка ковырять и отрывать свои ногти."
  },
  {
    "number": 67,
    "name": "Ономамания",
    "description": "Одержимость именами и названиями (людей, мест, предметов)."
  },
  {
    "number": 68,
    "name": "Ономатомания",
    "description": "Непреодолимое желание употреблять определённые слова."
  },
  {
    "number": 69,
    "name": "Опсомания",
    "description": "Патологическая любовь к тому или иному блюду."
  },
  {
    "number": 70,
    "name": "Парамания",
    "description": "Патологическое стремление жаловаться."
  },
  {
    "number": 71,
    "name": "Персонамания",
    "description": "Навязчивое стремление носить маску."
  },
  {
    "number": 72,
    "name": "Пиромания",
    "description": "Непреодолимое влечение к огню и поджогам."
  },
  {
    "number": 73,
    "name": "Планомания",
    "description": "Патологическое стремление нарушать общественные нормы."
  },
  {
    "number": 74,
    "name": "Плутомания",
    "description": "Навязчивое стремление к богатству."
  },
  {
    "number": 75,
    "name": "Псевдомания",
    "description": "Патологическая склонность ко лжи и фантазиям."
  },
  {
    "number": 76,
    "name": "Ринотиллексомания",
    "description": "Привычка ковырять в носу."
  },
  {
    "number": 77,
    "name": "Сидеродромомания",
    "description": "Стремление ездить на поезде."
  },
  {
    "number": 78,
    "name": "Сквандермания",
    "description": "Страсть тратить деньги."
  },
  {
    "number": 79,
    "name": "Скрибомания",
    "description": "Навязчивое стремление писать несвязные тексты."
  },
  {
    "number": 80,
    "name": "Софомания",
    "description": "Бредовая убеждённость в том, что вы очень умны."
  },
  {
    "number": 81,
    "name": "Танатомания",
    "description": "Убеждённость в том, что вас прокляли и вы скоро умрёте."
  },
  {
    "number": 82,
    "name": "Теомания",
    "description": "Убеждённость в том, что вы бог."
  },
  {
    "number": 83,
    "name": "Техномания",
    "description": "Одержимость новыми технологиями."
  },
  {
    "number": 84,
    "name": "Титилломания",
    "description": "Навязчивое стремление царапать себя."
  },
  {
    "number": 85,
    "name": "Тифломания",
    "description": "Патологическая слепота."
  },
  {
    "number": 86,
    "name": "Томомания",
    "description": "Стремление подвергать себя хирургическим операциям."
  },
  {
    "number": 87,
    "name": "Трихотилломания",
    "description": "Болезненное стремление выдёргивать себе волосы."
  },
  {
    "number": 88,
    "name": "Фазмомания",
    "description": "Одержимость призраками."
  },
  {
    "number": 89,
    "name": "Фономания",
    "description": "Патологическое стремление убивать."
  },
  {
    "number": 90,
    "name": "Фотомания",
    "description": "Патологическая тяга к свету."
  },
  {
    "number": 91,
    "name": "Хематомания",
    "description": "Неестественная любовь к холоду и/или холодным предметам."
  },
  {
    "number": 92,
    "name": "Хопломания",
    "description": "Одержимость огнестрельным оружием."
  },
  {
    "number": 93,
    "name": "Хореомания",
    "description": "Непреодолимое желание танцевать."
  },
  {
    "number": 94,
    "name": "Эгомания",
    "description": "Чрезмерное самолюбование, эгоизм."
  },
  {
    "number": 95,
    "name": "Экдемомания",
    "description": "Страсть к бродяжничеству."
  },
  {
    "number": 96,
    "name": "Эмплеомания",
    "description": "Непреодолимое желание занять высокий пост."
  },
  {
    "number": 97,
    "name": "Энозимания",
    "description": "Патологическая уверенность в своей греховности."
  },
  {
    "number": 98,
    "name": "Эпистемомания",
    "description": "Страсть к приобретению знаний."
  },
  {
    "number": 99,
    "name": "Эремомания",
    "description": "Навязчивое желание, чтобы вас оставили в покое."
  },
  {
    "number": 100,
    "name": "Эфиромания (наркомания)",
    "description": "Пристрастие к эфиру."
  }
];

function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `tabletop-coc-madness-${label}-`));
}

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  return (async () => {
    const dataDir = tempDir(label);
    const store = new RoomStore(dataDir, 'Campaign');
    try {
      store.initializeSystem('coc-7th', '1.0.0');
      store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
      store.createSession('player-session', { name: PLAYER.name, role: 'player' }, Date.now() + 60_000);
      store.createSession('other-session', { name: OTHER.name, role: 'player' }, Date.now() + 60_000);
      await run(store);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  })();
}

function sequence(values: readonly number[]): (min: number, max: number) => number {
  let index = 0;
  return (min, max) => {
    assert.equal(min, 1);
    const value = values[index++ % values.length]!;
    assert.ok(value >= min && value <= max, `${value} must be within ${min}–${max}`);
    return value;
  };
}

async function createMadness(
  store: RoomStore,
  identity: Identity,
  command: Record<string, unknown>,
  randomInt: (min: number, max: number) => number = sequence([1, 1]),
): Promise<DiceRollEntry> {
  const module = await loadSystemServer('coc-7th', '1.0.0');
  assert.ok(module.createRoll, 'CoC module exposes createRoll');
  return module.createRoll({
    store,
    identity,
    command: { type: 'dice:coc:madness', ...command },
    activeSystem: { id: 'coc-7th', version: '1.0.0' },
    randomInt,
  });
}

async function resolveMadness(
  store: RoomStore,
  identity: Identity,
  command: Record<string, unknown>,
  randomInt: (min: number, max: number) => number = sequence([1]),
): Promise<DiceRollEntry> {
  const module = await loadSystemServer('coc-7th', '1.0.0');
  assert.ok(module.createRoll, 'CoC module exposes createRoll');
  return module.createRoll({
    store,
    identity,
    command: { type: 'dice:coc:madness-resolve', ...command },
    activeSystem: { id: 'coc-7th', version: '1.0.0' },
    randomInt,
  });
}

async function createSummary(
  store: RoomStore,
  identity: Identity,
  command: Record<string, unknown>,
  randomInt: (min: number, max: number) => number = sequence([1, 1]),
): Promise<DiceRollEntry> {
  const module = await loadSystemServer('coc-7th', '1.0.0');
  assert.ok(module.createRoll, 'CoC module exposes createRoll');
  return module.createRoll({
    store,
    identity,
    command: { type: 'dice:coc:madness-summary', ...command },
    activeSystem: { id: 'coc-7th', version: '1.0.0' },
    randomInt,
  });
}

async function resolveSummary(
  store: RoomStore,
  identity: Identity,
  command: Record<string, unknown>,
  randomInt: (min: number, max: number) => number = sequence([1]),
): Promise<DiceRollEntry> {
  const module = await loadSystemServer('coc-7th', '1.0.0');
  assert.ok(module.createRoll, 'CoC module exposes createRoll');
  return module.createRoll({
    store,
    identity,
    command: { type: 'dice:coc:madness-summary-resolve', ...command },
    activeSystem: { id: 'coc-7th', version: '1.0.0' },
    randomInt,
  });
}

async function setupSheet(store: RoomStore): Promise<{ sheetId: string; gm: Identity; player: Identity; other: Identity }> {
  const gm = store.getSession('gm-session')!;
  const player = store.getSession('player-session')!;
  const other = store.getSession('other-session')!;
  await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Оккультист' });
  const sheetId = store.getSheetsFor(gm).find((sheet) => sheet.characterName === 'Оккультист')!.id;
  store.assignSheet(sheetId, player.participantId, player.name);
  const setField = (field: string, value: unknown) =>
    executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
  await setField('sanity.current', 45);
  await setField('skills.cthulhu_mythos', 12);
  await setField('skills.spot_hidden', 40);
  await setField('characteristics.int', 65);
  return { sheetId, gm, player, other };
}

function sheetSnapshot(store: RoomStore, sheetId: string): string {
  return JSON.stringify(parseCoc7thSheetData(store.getSheet(sheetId)!.systemData));
}

/* ---------- Tables ---------- */

test('current madness table keeps all 10 effects, 100 phobias and 100 manias exact', () => {
  assert.deepEqual(COC_MADNESS_EFFECTS, EXPECTED_EFFECTS);
  assert.equal(COC_MADNESS_EFFECTS.length, 10);
  assert.deepEqual(COC_PHOBIAS, EXPECTED_PHOBIAS);
  assert.equal(COC_PHOBIAS.length, 100);
  assert.equal(COC_MADNESS_PHOBIAS_COUNT, 100);
  assert.deepEqual(COC_PHOBIAS.map((entry) => entry.number), Array.from({ length: 100 }, (_, i) => i + 1));
  assert.deepEqual(COC_MANIAS, EXPECTED_MANIAS);
  assert.equal(COC_MANIAS.length, 100);
  assert.equal(COC_MADNESS_MANIAS_COUNT, 100);
  assert.deepEqual(COC_MANIAS.map((entry) => entry.number), Array.from({ length: 100 }, (_, i) => i + 1));
  for (let roll = 1; roll <= 10; roll += 1) assert.equal(cocMadnessEffect(roll).roll, roll);
  assert.throws(() => cocMadnessEffect(0), /диапазона/);
  assert.throws(() => cocMadnessEffect(11), /диапазона/);
  assert.throws(() => cocPhobia(0), /диапазона/);
  assert.throws(() => cocPhobia(101), /диапазона/);
  assert.equal(cocPhobia(57).name, 'Меринтофобия');
  assert.equal(filterCocPhobias('пауков')[0]?.number, 12);
  assert.equal(filterCocPhobias('30')[0]?.number, 30);
  assert.equal(filterCocPhobias('').length, 100);
  assert.throws(() => cocMania(0), /диапазона/);
  assert.throws(() => cocMania(101), /диапазона/);
  assert.equal(cocMania(47).name, 'Клептомания');
  assert.equal(cocMania(47).description, 'Импульсивное стремление красть.');
  assert.equal(cocMania(100).name, 'Эфиромания (наркомания)');
  assert.ok(filterCocManias('клептомания').some((entry) => entry.number === 47));
  assert.equal(filterCocManias('поджог')[0]?.number, 72);
  assert.equal(filterCocManias('эфир')[0]?.number, 100);
  assert.equal(filterCocManias('47')[0]?.number, 47);
  assert.equal(filterCocManias('').length, 100);
});

/* ---------- d10 effects and duration ---------- */

test('every d10 result stores its effect and automatic duration and never changes the sheet', () =>
  withStore('effects', async (store) => {
    const { sheetId, player } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);
    for (let roll = 1; roll <= 10; roll += 1) {
      const duration = (roll % 10) + 1;
      const calls: Array<[number, number]> = [];
      const randomInt = (min: number, max: number): number => {
        calls.push([min, max]);
        return calls.length === 1 ? roll : duration;
      };
      const entry = await createMadness(store, player, { requestId: `madness-${roll}`, sheetId }, randomInt);
      assert.deepEqual(calls, [[1, 11], [1, 11]], 'effect and duration use inclusive d10 bounds');
      assert.equal(entry.kind, 'coc');
      assert.equal(entry.systemId, 'coc-7th');
      assert.equal(entry.systemVersion, '1.0.0');
      assert.equal(entry.characteristicName, 'Текущее безумие');
      assert.equal(entry.characterId, sheetId);
      assert.equal(entry.characterOwnerId, player.participantId);
      assert.equal(entry.abilityCharacterName, 'Оккультист');
      assert.equal(entry.authorId, player.participantId);
      assert.equal(entry.total, roll);
      assert.equal(entry.sides, 10);
      assert.deepEqual(entry.dice, [roll, duration]);
      assert.deepEqual(entry.keptDice, [roll, duration]);
      assert.equal(entry.cocRoll?.difficulty, 10);
      assert.deepEqual(entry.cocRoll?.rolls, [roll, duration]);
      assert.equal(entry.cocRoll?.selected, roll);
      const expected = EXPECTED_EFFECTS[roll - 1]!;
      const madness = entry.cocRoll?.madness;
      assert.ok(madness);
      assert.equal(madness.roll, roll);
      assert.equal(madness.effectKey, expected.key);
      assert.equal(madness.effectName, expected.name);
      assert.equal(madness.description, expected.description);
      assert.equal(madness.durationRoll, duration);
      assert.equal(madness.durationRounds, duration);
      assert.equal(madness.characterName, 'Оккультист');
      assert.equal(madness.sheetId, sheetId);
      assert.equal(madness.mania, null);
      if (roll === 10) {
        assert.equal(madness.effectName, 'Мания');
        assert.doesNotMatch(madness.description, /будет добавлена отдельно/);
      }
    }
    assert.equal(sheetSnapshot(store, sheetId), before, 'sanity, characteristics and skills stay untouched');
    const data = parseCoc7thSheetData(store.getSheet(sheetId)!.systemData);
    assert.equal(data.sanity.current, 45);
    assert.equal(data.sanity.max, null);
    assert.equal(store.getDiceRolls().length, 10);
  }));

test('starting a madness roll is idempotent, attributed and access-controlled', () =>
  withStore('start-guards', async (store) => {
    const { sheetId, gm, player, other } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);
    const first = await createMadness(store, player, { requestId: 'start-once', sheetId }, sequence([2, 7]));
    const repeated = await createMadness(
      store,
      player,
      { requestId: 'start-once', sheetId },
      () => { throw new Error('idempotent request must not roll again'); },
    );
    assert.equal(repeated.id, first.id);
    assert.equal(store.getDiceRolls().length, 1);

    await assert.rejects(
      () => createMadness(store, other, { requestId: 'foreign', sheetId }, sequence([1, 1])),
      /чужому листу/,
    );
    const byGm = await createMadness(store, gm, { requestId: 'gm-start', sheetId }, sequence([6, 3]));
    assert.equal(byGm.cocRoll?.madness?.effectName, 'Обморок');
    assert.equal(byGm.characterOwnerId, player.participantId);
    assert.equal(byGm.authorId, gm.participantId);

    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Без игрока' });
    const unassigned = store.getSheetsFor(gm).find((sheet) => sheet.characterName === 'Без игрока')!;
    await assert.rejects(
      () => createMadness(store, gm, { requestId: 'unassigned', sheetId: unassigned.id }, sequence([1, 1])),
      /не назначен игроку/,
    );
    await assert.rejects(
      () => createMadness(store, player, { sheetId: 'missing' }, sequence([1, 1])),
      /не найден/,
    );
    await assert.rejects(
      () => createMadness(store, player, { sheetId, extra: true }, sequence([1, 1])),
      /Некорректная команда/,
    );
    assert.equal(sheetSnapshot(store, sheetId), before);
  }));

/* ---------- Clarification: result 2 ---------- */

test('result 2 adds the chosen psychosomatic manifestation without changing duration', () =>
  withStore('psychosomatic', async (store) => {
    const { sheetId, player, other } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);

    const blindEntry = await createMadness(store, player, { requestId: 'psy-blind-start', sheetId }, sequence([2, 6]));
    const blind = await resolveMadness(store, player, {
      requestId: 'psy-blind-resolve',
      rollId: blindEntry.id,
      psychosomatic: { manifestation: 'blindness' },
    });
    assert.deepEqual(blind.cocRoll?.madness?.psychosomatic, { manifestation: 'blindness', limb: null });
    assert.equal(blind.cocRoll?.madness?.durationRoll, 6);
    assert.equal(blind.cocRoll?.madness?.durationRounds, 6);
    assert.equal(blind.id, blindEntry.id);
    assert.equal(store.getDiceRolls().length, 1, 'clarification updates the same history entry');

    const repeated = await resolveMadness(store, player, {
      requestId: 'psy-blind-resolve',
      rollId: blindEntry.id,
      psychosomatic: { manifestation: 'blindness' },
    });
    assert.equal(repeated.id, blindEntry.id);
    assert.deepEqual(repeated.cocRoll?.madness?.psychosomatic, { manifestation: 'blindness', limb: null });
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'psy-blind-second',
        rollId: blindEntry.id,
        psychosomatic: { manifestation: 'deafness' },
      }),
      /уже применено/,
    );

    const deafEntry = await createMadness(store, player, { requestId: 'psy-deaf-start', sheetId }, sequence([2, 4]));
    const deaf = await resolveMadness(store, player, {
      requestId: 'psy-deaf-resolve',
      rollId: deafEntry.id,
      psychosomatic: { manifestation: 'deafness' },
    });
    assert.deepEqual(deaf.cocRoll?.madness?.psychosomatic, { manifestation: 'deafness', limb: null });
    assert.equal(deaf.cocRoll?.madness?.durationRounds, 4);

    const limbEntry = await createMadness(store, player, { requestId: 'psy-limb-start', sheetId }, sequence([2, 8]));
    await assert.rejects(
      () => resolveMadness(store, other, {
        requestId: 'psy-limb-foreign',
        rollId: limbEntry.id,
        psychosomatic: { manifestation: 'limb-paralysis', limb: 'рука' },
      }),
      /чужому/,
    );
    const limb = await resolveMadness(store, player, {
      requestId: 'psy-limb-resolve',
      rollId: limbEntry.id,
      psychosomatic: { manifestation: 'limb-paralysis', limb: '  правая рука  ' },
    });
    assert.deepEqual(limb.cocRoll?.madness?.psychosomatic, { manifestation: 'limb-paralysis', limb: 'правая рука' });
    assert.equal(limb.cocRoll?.madness?.durationRounds, 8);

    const invalidEntry = await createMadness(store, player, { requestId: 'psy-invalid-start', sheetId }, sequence([2, 3]));
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'psy-invalid-1',
        rollId: invalidEntry.id,
        psychosomatic: { manifestation: 'limb-paralysis' },
      }),
      /конкретную конечность/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'psy-invalid-2',
        rollId: invalidEntry.id,
        psychosomatic: { manifestation: 'limb-paralysis', limb: '   ' },
      }),
      /конкретную конечность/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'psy-invalid-3',
        rollId: invalidEntry.id,
        psychosomatic: { manifestation: 'blindness', limb: 'рука' },
      }),
      /только при параличе/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'psy-invalid-4',
        rollId: invalidEntry.id,
        psychosomatic: { manifestation: 'unknown' },
      }),
      /Выберите проявление/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'psy-invalid-5',
        rollId: invalidEntry.id,
        significantPerson: 'Анна',
      }),
      /не подходит/,
    );

    const gmResolved = await resolveMadness(store, store.getSession('gm-session')!, {
      requestId: 'psy-gm',
      rollId: invalidEntry.id,
      psychosomatic: { manifestation: 'blindness' },
    });
    assert.deepEqual(gmResolved.cocRoll?.madness?.psychosomatic, { manifestation: 'blindness', limb: null });
    assert.equal(gmResolved.cocRoll?.madness?.durationRounds, 3);
    assert.equal(sheetSnapshot(store, sheetId), before);
  }));

/* ---------- Clarification: result 5 ---------- */

test('result 5 stores the significant person only in the roll result', () =>
  withStore('significant-person', async (store) => {
    const { sheetId, player } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);
    const entry = await createMadness(store, player, { requestId: 'person-start', sheetId }, sequence([5, 4]));
    const resolved = await resolveMadness(store, player, {
      requestId: 'person-resolve',
      rollId: entry.id,
      significantPerson: '  Анна  ',
    });
    assert.equal(resolved.cocRoll?.madness?.significantPerson, 'Анна');
    assert.equal(resolved.cocRoll?.madness?.durationRounds, 4);
    assert.equal(resolved.cocRoll?.madness?.durationRoll, 4);
    assert.equal(store.getDiceRolls().length, 1);
    assert.equal(sheetSnapshot(store, sheetId), before, 'the sheet gains no new persistent field');

    const invalid = await createMadness(store, player, { requestId: 'person-invalid-start', sheetId }, sequence([5, 2]));
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'person-empty',
        rollId: invalid.id,
        significantPerson: '   ',
      }),
      /значимого человека/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'person-long',
        rollId: invalid.id,
        significantPerson: 'а'.repeat(121),
      }),
      /значимого человека/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'person-wrong-field',
        rollId: invalid.id,
        psychosomatic: { manifestation: 'blindness' },
      }),
      /не подходит/,
    );
  }));

/* ---------- Clarification: result 9 ---------- */

test('result 9 maps manual and d100 phobia choices to the exact entries', () =>
  withStore('phobia', async (store) => {
    const { sheetId, player } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);

    // Every table row 1–100 resolves to its exact name and description.
    for (let number = 1; number <= 100; number += 1) {
      const entry = await createMadness(
        store,
        player,
        { requestId: `phobia-start-${number}`, sheetId },
        sequence([9, (number % 10) + 1]),
      );
      const resolved = await resolveMadness(store, player, {
        requestId: `phobia-manual-${number}`,
        rollId: entry.id,
        phobia: { method: 'manual', number },
      });
      assert.deepEqual(resolved.cocRoll?.madness?.phobia, {
        number,
        name: COC_PHOBIAS[number - 1]!.name,
        description: COC_PHOBIAS[number - 1]!.description,
        method: 'manual',
      });
      assert.equal(resolved.cocRoll?.madness?.durationRounds, (number % 10) + 1);
    }

    const rollEntry = await createMadness(store, player, { requestId: 'phobia-roll-start', sheetId }, sequence([9, 3]));
    const calls: Array<[number, number]> = [];
    const d100 = (min: number, max: number): number => {
      calls.push([min, max]);
      return 57;
    };
    const rolled = await resolveMadness(store, player, {
      requestId: 'phobia-roll-resolve',
      rollId: rollEntry.id,
      phobia: { method: 'roll' },
    }, d100);
    assert.deepEqual(calls, [[1, 101]], 'd100 uses the inclusive 1–100 range');
    assert.deepEqual(rolled.cocRoll?.madness?.phobia, {
      number: 57,
      name: 'Меринтофобия',
      description: 'Боязнь быть связанным',
      method: 'roll',
    });
    assert.equal(rolled.cocRoll?.madness?.durationRounds, 3);
    assert.equal(rolled.cocRoll?.madness?.durationRoll, 3);
    assert.equal(rolled.cocRoll?.madness?.effectKey, 'phobia');

    const invalid = await createMadness(store, player, { requestId: 'phobia-invalid-start', sheetId }, sequence([9, 5]));
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'phobia-zero', rollId: invalid.id, phobia: { method: 'manual', number: 0 },
      }),
      /от 1 до 100/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'phobia-hundred-one', rollId: invalid.id, phobia: { method: 'manual', number: 101 },
      }),
      /от 1 до 100/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'phobia-fraction', rollId: invalid.id, phobia: { method: 'manual', number: 1.5 },
      }),
      /от 1 до 100/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'phobia-roll-number', rollId: invalid.id, phobia: { method: 'roll', number: 3 },
      }),
      /определяет сервер/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'phobia-method', rollId: invalid.id, phobia: { method: 'random', number: 3 },
      }),
      /manual или roll/,
    );
    assert.equal(sheetSnapshot(store, sheetId), before, 'phobia never edits skills or characteristics');
  }));

/* ---------- Clarification: result 10 ---------- */

test('result 10 maps manual and d100 mania choices to the exact entries and keeps duration', () =>
  withStore('mania', async (store) => {
    const { sheetId, player } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);

    // Example from the task: effect 10, duration 7, mania 47.
    const entry = await createMadness(store, player, { requestId: 'mania-start', sheetId }, sequence([10, 7]));
    const initial = entry.cocRoll?.madness;
    assert.equal(initial?.effectKey, 'mania');
    assert.equal(initial?.effectName, 'Мания');
    assert.equal(initial?.description, EXPECTED_EFFECTS[9]!.description);
    assert.equal(initial?.mania, null);
    assert.equal(initial?.durationRoll, 7);
    assert.equal(initial?.durationRounds, 7);

    const manual = await resolveMadness(store, player, {
      requestId: 'mania-manual-47',
      rollId: entry.id,
      mania: { method: 'manual', number: 47 },
    });
    assert.deepEqual(manual.cocRoll?.madness?.mania, {
      number: 47,
      name: 'Клептомания',
      description: 'Импульсивное стремление красть.',
      method: 'manual',
    });
    assert.equal(manual.cocRoll?.madness?.durationRoll, 7, 'duration roll is not repeated');
    assert.equal(manual.cocRoll?.madness?.durationRounds, 7, 'duration rounds stay unchanged');
    assert.equal(manual.id, entry.id);
    assert.equal(store.getDiceRolls().length, 1, 'the mania updates the same history entry');

    const repeated = await resolveMadness(store, player, {
      requestId: 'mania-manual-47',
      rollId: entry.id,
      mania: { method: 'manual', number: 47 },
    });
    assert.equal(repeated.id, entry.id);
    assert.deepEqual(repeated.cocRoll?.madness?.mania, manual.cocRoll?.madness?.mania);
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'mania-second',
        rollId: entry.id,
        mania: { method: 'manual', number: 1 },
      }),
      /уже применено/,
    );

    // Random d100 choice uses one d100 roll and keeps the existing duration.
    const rollEntry = await createMadness(store, player, { requestId: 'mania-roll-start', sheetId }, sequence([10, 3]));
    const calls: Array<[number, number]> = [];
    const d100 = (min: number, max: number): number => {
      calls.push([min, max]);
      return 47;
    };
    const rolled = await resolveMadness(store, player, {
      requestId: 'mania-roll-resolve',
      rollId: rollEntry.id,
      mania: { method: 'roll' },
    }, d100);
    assert.deepEqual(calls, [[1, 101]], 'only d100 is rolled, no extra duration roll');
    assert.deepEqual(rolled.cocRoll?.madness?.mania, {
      number: 47,
      name: 'Клептомания',
      description: 'Импульсивное стремление красть.',
      method: 'roll',
    });
    assert.equal(rolled.cocRoll?.madness?.durationRoll, 3);
    assert.equal(rolled.cocRoll?.madness?.durationRounds, 3);

    // Every table row 1–100 resolves to its exact name and description.
    for (let number = 1; number <= 100; number += 1) {
      const duration = (number % 10) + 1;
      const started = await createMadness(
        store,
        player,
        { requestId: `mania-start-${number}`, sheetId },
        sequence([10, duration]),
      );
      const resolved = await resolveMadness(store, player, {
        requestId: `mania-manual-${number}`,
        rollId: started.id,
        mania: { method: 'manual', number },
      });
      assert.deepEqual(resolved.cocRoll?.madness?.mania, {
        number,
        name: COC_MANIAS[number - 1]!.name,
        description: COC_MANIAS[number - 1]!.description,
        method: 'manual',
      });
      assert.equal(resolved.cocRoll?.madness?.durationRoll, duration);
      assert.equal(resolved.cocRoll?.madness?.durationRounds, duration);
    }

    // Random d100 mapping is one-to-one for selected boundary values.
    for (const number of [1, 2, 47, 100]) {
      const started = await createMadness(
        store,
        player,
        { requestId: `mania-d100-start-${number}`, sheetId },
        sequence([10, 6]),
      );
      const resolved = await resolveMadness(store, player, {
        requestId: `mania-d100-${number}`,
        rollId: started.id,
        mania: { method: 'roll' },
      }, sequence([number]));
      assert.equal(resolved.cocRoll?.madness?.mania?.number, number);
      assert.equal(resolved.cocRoll?.madness?.mania?.name, COC_MANIAS[number - 1]!.name);
      assert.equal(resolved.cocRoll?.madness?.mania?.description, COC_MANIAS[number - 1]!.description);
      assert.equal(resolved.cocRoll?.madness?.mania?.method, 'roll');
      assert.equal(resolved.cocRoll?.madness?.durationRounds, 6);
    }

    assert.equal(sheetSnapshot(store, sheetId), before, 'mania never edits sanity, skills or characteristics');
  }));

test('result 10 rejects invalid mania input and wrong clarification fields', () =>
  withStore('mania-invalid', async (store) => {
    const { sheetId, player } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);
    const invalid = await createMadness(store, player, { requestId: 'mania-invalid-start', sheetId }, sequence([10, 5]));
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'mania-zero', rollId: invalid.id, mania: { method: 'manual', number: 0 },
      }),
      /от 1 до 100/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'mania-hundred-one', rollId: invalid.id, mania: { method: 'manual', number: 101 },
      }),
      /от 1 до 100/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'mania-fraction', rollId: invalid.id, mania: { method: 'manual', number: 1.5 },
      }),
      /от 1 до 100/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'mania-roll-number', rollId: invalid.id, mania: { method: 'roll', number: 3 },
      }),
      /определяет сервер/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'mania-method', rollId: invalid.id, mania: { method: 'random', number: 3 },
      }),
      /manual или roll/,
    );
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'mania-wrong-field', rollId: invalid.id, phobia: { method: 'manual', number: 1 },
      }),
      /не подходит/,
    );
    const phobia = await createMadness(store, player, { requestId: 'phobia-cross-start', sheetId }, sequence([9, 2]));
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'phobia-get-mania', rollId: phobia.id, mania: { method: 'manual', number: 1 },
      }),
      /не подходит/,
    );
    const otherEffect = await createMadness(store, player, { requestId: 'amnesia-mania-start', sheetId }, sequence([1, 2]));
    await assert.rejects(
      () => resolveMadness(store, player, {
        requestId: 'amnesia-get-mania', rollId: otherEffect.id, mania: { method: 'manual', number: 1 },
      }),
      /не предусмотрено/,
    );
    assert.equal(sheetSnapshot(store, sheetId), before);
  }));

/* ---------- Combined history and persistence ---------- */

test('linked madness rolls and clarification stay one history entry after reopening', async () => {
  const dataDir = tempDir('persist');
  let store = new RoomStore(dataDir, 'Campaign');
  let entryId = '';
  let ownerId = '';
  try {
    store.initializeSystem('coc-7th', '1.0.0');
    store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
    store.createSession('player-session', { name: PLAYER.name, role: 'player' }, Date.now() + 60_000);
    store.createSession('other-session', { name: OTHER.name, role: 'player' }, Date.now() + 60_000);
    const { sheetId, player } = await setupSheet(store);
    ownerId = player.participantId;
    const before = sheetSnapshot(store, sheetId);
    const entry = await createMadness(store, player, { requestId: 'persist-start', sheetId }, sequence([9, 8]));
    entryId = entry.id;
    const resolved = await resolveMadness(store, player, {
      requestId: 'persist-resolve',
      rollId: entry.id,
      phobia: { method: 'roll' },
    }, sequence([57]));
    assert.equal(resolved.id, entry.id);
    assert.equal(store.getDiceRolls().length, 1, 'd10, duration and d100 live in one entry');
    assert.equal(sheetSnapshot(store, sheetId), before);
  } finally {
    store.close();
  }

  store = new RoomStore(dataDir, 'Campaign');
  try {
    const rolls = store.getDiceRolls();
    assert.equal(rolls.length, 1);
    const stored = rolls.find((roll) => roll.id === entryId);
    assert.ok(stored, 'the madness result remains in shared history');
    assert.equal(stored.kind, 'coc');
    assert.equal(stored.characteristicName, 'Текущее безумие');
    assert.equal(stored.abilityCharacterName, 'Оккультист');
    assert.equal(stored.characterOwnerId, ownerId);
    assert.equal(stored.authorId, ownerId);
    assert.deepEqual(stored.dice, [9, 8]);
    const madness = stored.cocRoll?.madness;
    assert.ok(madness);
    assert.equal(madness.roll, 9);
    assert.equal(madness.effectKey, 'phobia');
    assert.equal(madness.effectName, 'Фобия');
    assert.equal(madness.durationRoll, 8);
    assert.equal(madness.durationRounds, 8);
    assert.deepEqual(madness.phobia, {
      number: 57,
      name: 'Меринтофобия',
      description: 'Боязнь быть связанным',
      method: 'roll',
    });
    assert.equal(madness.resolutionRequestId, 'persist-resolve');
    const sheet = store.getSheet(stored.characterId!)!;
    const data = parseCoc7thSheetData(sheet.systemData);
    assert.equal(data.sanity.current, 45);
    assert.equal(data.sanity.max, null);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('resolved mania survives reopening the room store as one history entry', async () => {
  const dataDir = tempDir('persist-mania');
  let store = new RoomStore(dataDir, 'Campaign');
  let entryId = '';
  let ownerId = '';
  try {
    store.initializeSystem('coc-7th', '1.0.0');
    store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
    store.createSession('player-session', { name: PLAYER.name, role: 'player' }, Date.now() + 60_000);
    store.createSession('other-session', { name: OTHER.name, role: 'player' }, Date.now() + 60_000);
    const { sheetId, player } = await setupSheet(store);
    ownerId = player.participantId;
    const before = sheetSnapshot(store, sheetId);
    const entry = await createMadness(store, player, { requestId: 'mania-persist-start', sheetId }, sequence([10, 7]));
    entryId = entry.id;
    const resolved = await resolveMadness(store, player, {
      requestId: 'mania-persist-resolve',
      rollId: entry.id,
      mania: { method: 'roll' },
    }, sequence([47]));
    assert.equal(resolved.id, entry.id);
    assert.equal(store.getDiceRolls().length, 1);
    assert.equal(sheetSnapshot(store, sheetId), before);
  } finally {
    store.close();
  }

  store = new RoomStore(dataDir, 'Campaign');
  try {
    const rolls = store.getDiceRolls();
    assert.equal(rolls.length, 1);
    const stored = rolls.find((roll) => roll.id === entryId);
    assert.ok(stored);
    assert.equal(stored.characteristicName, 'Текущее безумие');
    assert.equal(stored.characterOwnerId, ownerId);
    assert.equal(stored.authorId, ownerId);
    assert.deepEqual(stored.dice, [10, 7]);
    const madness = stored.cocRoll?.madness;
    assert.equal(madness?.roll, 10);
    assert.equal(madness?.effectKey, 'mania');
    assert.equal(madness?.effectName, 'Мания');
    assert.equal(madness?.durationRoll, 7);
    assert.equal(madness?.durationRounds, 7);
    assert.deepEqual(madness?.mania, {
      number: 47,
      name: 'Клептомания',
      description: 'Импульсивное стремление красть.',
      method: 'roll',
    });
    assert.equal(madness?.resolutionRequestId, 'mania-persist-resolve');
    const sheet = store.getSheet(stored.characterId!)!;
    const data = parseCoc7thSheetData(sheet.systemData);
    assert.equal(data.sanity.current, 45);
    assert.equal(data.sanity.max, null);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ---------- WebSocket pipeline ---------- */

test('current madness uses the CoC WebSocket dice pipeline and ack result', async () => {
  const dataDir = tempDir('ws');
  const config = configFor(dataDir, { roomName: 'CoC Madness' });
  const store = new RoomStore(dataDir, config.roomName);
  const rolls = [9, 6, 57, 10, 7, 47];
  let rollIndex = 0;
  const app = await buildServer({
    config,
    store,
    logger: false,
    randomInt: (min, max) => {
      assert.equal(min, 1);
      const value = rolls[rollIndex++ % rolls.length]!;
      assert.ok(value <= max);
      return value;
    },
  });
  const sockets: WebSocket[] = [];
  try {
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;
    const login = async (name: string, role: 'gm' | 'player') => {
      const response = await app.inject({
        method: 'POST', url: '/api/session', headers: { origin, host },
        payload: { name, role, roomCode: config.roomCode, gmPassword: role === 'gm' ? config.gmPassword : undefined },
      });
      assert.equal(response.statusCode, 200);
      return (response.headers['set-cookie'] as string).split(';')[0]!;
    };
    const connect = async (cookie: string) => {
      const socket = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } });
      sockets.push(socket);
      const initialState = nextMessage(socket, (message) => message.type === 'room:state', 'initial room state');
      await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
      return { socket, state: await initialState };
    };
    const ackFor = (socket: WebSocket, requestId: string) =>
      nextMessage(socket, (message) => message.type === 'command:result' && message.requestId === requestId, `ack ${requestId}`);
    const sendAck = async (socket: WebSocket, input: Record<string, unknown>, requestId: string) => {
      const ack = ackFor(socket, requestId);
      socket.send(JSON.stringify({ ...input, requestId }));
      return ack;
    };
    const sendExpectState = async (
      socket: WebSocket,
      input: Record<string, unknown>,
      requestId: string,
      target: WebSocket,
      predicate: (message: Record<string, unknown>) => boolean,
    ) => {
      const ack = ackFor(socket, requestId);
      const state = nextMessage(target, predicate, `state ${requestId}`);
      socket.send(JSON.stringify({ ...input, requestId }));
      return { ack: await ack, state: await state };
    };
    const currentSanity = (state: Record<string, unknown>, sheetId: string): number | null => {
      const sheets = state.sheets as Array<{ id: string; systemData: unknown }>;
      return parseCoc7thSheetData(sheets.find((sheet) => sheet.id === sheetId)?.systemData).sanity.current;
    };

    const gm = await connect(await login('Keeper', 'gm'));
    const player = await connect(await login('Ari', 'player'));
    const other = await connect(await login('Bo', 'player'));

    assert.equal((await sendAck(gm.socket, {
      type: 'room:system:initialize', systemId: 'coc-7th', version: '1.0.0',
    }, 'init')).ok, true);
    assert.equal((await sendAck(gm.socket, {
      type: 'sheet:create', characterName: 'Оккультист',
    }, 'create')).ok, true);
    const sheetId = store.getSheets().find((sheet) => sheet.characterName === 'Оккультист')!.id;
    const playerId = (player.state.identity as { participantId: string }).participantId;
    assert.equal((await sendAck(gm.socket, {
      type: 'sheet:assign', id: sheetId, playerId,
    }, 'assign')).ok, true);
    assert.equal((await sendAck(gm.socket, {
      type: 'sheet:coc:field', sheetId, field: 'sanity.current', value: 40,
    }, 'sanity-current')).ok, true);
    assert.equal((await sendAck(gm.socket, {
      type: 'sheet:coc:field', sheetId, field: 'skills.cthulhu_mythos', value: 10,
    }, 'mythos')).ok, true);
    const sheetBefore = sheetSnapshot(store, sheetId);

    const started = await sendExpectState(
      player.socket,
      { type: 'dice:coc:madness', sheetId },
      'ws-madness-1',
      player.socket,
      (message) => message.type === 'room:state'
        && Array.isArray(message.diceRolls)
        && (message.diceRolls as DiceRollEntry[]).some((roll) => roll.requestId === 'ws-madness-1'),
    );
    assert.equal(started.ack.ok, true, String(started.ack.error ?? ''));
    const startedEntry = started.ack.result as DiceRollEntry;
    assert.equal(startedEntry.characteristicName, 'Текущее безумие');
    assert.equal(startedEntry.cocRoll?.madness?.roll, 9);
    assert.equal(startedEntry.cocRoll?.madness?.durationRoll, 6);
    assert.equal(currentSanity(started.state, sheetId), 40);

    const resolved = await sendExpectState(
      player.socket,
      { type: 'dice:coc:madness-resolve', rollId: startedEntry.id, phobia: { method: 'roll' } },
      'ws-madness-resolve-1',
      player.socket,
      (message) => message.type === 'room:state'
        && Array.isArray(message.diceRolls)
        && (message.diceRolls as DiceRollEntry[]).some((roll) => roll.id === startedEntry.id && roll.cocRoll?.madness?.phobia?.number === 57),
    );
    assert.equal(resolved.ack.ok, true, String(resolved.ack.error ?? ''));
    const resolvedEntry = resolved.ack.result as DiceRollEntry;
    assert.deepEqual(resolvedEntry.cocRoll?.madness?.phobia, {
      number: 57,
      name: 'Меринтофобия',
      description: 'Боязнь быть связанным',
      method: 'roll',
    });
    assert.equal(resolvedEntry.cocRoll?.madness?.durationRounds, 6);
    assert.equal((resolved.state.diceRolls as DiceRollEntry[]).length, 1, 'linked rolls stay one history entry');
    assert.equal(currentSanity(resolved.state, sheetId), 40);
    assert.equal(sheetSnapshot(store, sheetId), sheetBefore);

    const repeatedResolve = await sendAck(player.socket, {
      type: 'dice:coc:madness-resolve', rollId: startedEntry.id, phobia: { method: 'roll' },
    }, 'ws-madness-resolve-1');
    assert.equal(repeatedResolve.ok, true);
    assert.equal((repeatedResolve.result as DiceRollEntry).cocRoll?.madness?.phobia?.number, 57);
    const repeatedStart = await sendAck(player.socket, {
      type: 'dice:coc:madness', sheetId,
    }, 'ws-madness-1');
    assert.equal(repeatedStart.ok, true);
    assert.equal((repeatedStart.result as DiceRollEntry).id, startedEntry.id);
    assert.equal(store.getDiceRolls().length, 1, 'repeated requests add no history entries');

    const foreignStart = await sendAck(other.socket, {
      type: 'dice:coc:madness', sheetId,
    }, 'ws-foreign-start');
    assert.equal(foreignStart.ok, false);
    assert.match(String(foreignStart.error ?? ''), /чужому листу/);
    const foreignResolve = await sendAck(other.socket, {
      type: 'dice:coc:madness-resolve', rollId: startedEntry.id, phobia: { method: 'manual', number: 1 },
    }, 'ws-foreign-resolve');
    assert.equal(foreignResolve.ok, false);
    assert.match(String(foreignResolve.error ?? ''), /чужому/);
    assert.equal(store.getDiceRolls().length, 1);

    const maniaStarted = await sendExpectState(
      player.socket,
      { type: 'dice:coc:madness', sheetId },
      'ws-mania-start',
      player.socket,
      (message) => message.type === 'room:state'
        && Array.isArray(message.diceRolls)
        && (message.diceRolls as DiceRollEntry[]).some((roll) => roll.requestId === 'ws-mania-start'),
    );
    assert.equal(maniaStarted.ack.ok, true, String(maniaStarted.ack.error ?? ''));
    const maniaEntry = maniaStarted.ack.result as DiceRollEntry;
    assert.equal(maniaEntry.cocRoll?.madness?.roll, 10);
    assert.equal(maniaEntry.cocRoll?.madness?.durationRoll, 7);
    assert.equal(maniaEntry.cocRoll?.madness?.mania, null);
    assert.equal(currentSanity(maniaStarted.state, sheetId), 40);

    const maniaResolved = await sendExpectState(
      player.socket,
      { type: 'dice:coc:madness-resolve', rollId: maniaEntry.id, mania: { method: 'roll' } },
      'ws-mania-resolve',
      player.socket,
      (message) => message.type === 'room:state'
        && Array.isArray(message.diceRolls)
        && (message.diceRolls as DiceRollEntry[]).some((roll) => roll.id === maniaEntry.id && roll.cocRoll?.madness?.mania?.number === 47),
    );
    assert.equal(maniaResolved.ack.ok, true, String(maniaResolved.ack.error ?? ''));
    const maniaResolvedEntry = maniaResolved.ack.result as DiceRollEntry;
    assert.deepEqual(maniaResolvedEntry.cocRoll?.madness?.mania, {
      number: 47,
      name: 'Клептомания',
      description: 'Импульсивное стремление красть.',
      method: 'roll',
    });
    assert.equal(maniaResolvedEntry.cocRoll?.madness?.durationRounds, 7);
    assert.equal((maniaResolved.state.diceRolls as DiceRollEntry[]).length, 2, 'the mania is one linked history entry');
    assert.equal(currentSanity(maniaResolved.state, sheetId), 40);
    assert.equal(sheetSnapshot(store, sheetId), sheetBefore);
  } finally {
    await Promise.all(sockets.map((socket) => new Promise<void>((resolve) => {
      if (socket.readyState === WebSocket.CLOSED) return resolve();
      socket.once('close', () => resolve());
      socket.close();
    })));
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ---------- Summary of madness ---------- */

const EXPECTED_SUMMARY_EFFECTS = [
  {
    roll: 1,
    key: 'amnesia',
    name: 'Амнезия',
    description: 'Сыщик приходит в себя в незнакомом месте и не помнит, кто он такой. Со временем память возвращается.',
    durationHoursRoll: false,
    minimumDuration: false,
  },
  {
    roll: 2,
    key: 'robbed',
    name: 'Ограблен',
    description: 'Сыщик приходит в себя через 1d10 часов ограбленным, но невредимым. Если у него при себе было ценное имущество из биографии сыщика, проводится проверка Удачи, чтобы определить, не украдено ли оно. Все остальные ценности похищены автоматически.',
    durationHoursRoll: true,
    minimumDuration: false,
  },
  {
    roll: 3,
    key: 'beaten',
    name: 'Избит',
    description: 'Сыщик приходит в себя через 1d10 часов избитым и в синяках. Его не ограбили. Очки здоровья снижаются до половины значения, которое было до безумия. Серьёзных ран нет. Как был получен этот урон, решает Хранитель.',
    durationHoursRoll: true,
    minimumDuration: false,
  },
  {
    roll: 4,
    key: 'riot',
    name: 'Буйство',
    description: 'Сыщик приходит в ярость и крушит всё вокруг. Придя в себя, он может не помнить, что делал, и не видеть последствий своего буйства. Кому или чему он нанёс повреждения, убил ли кого-то или просто ранил, решает Хранитель.',
    durationHoursRoll: false,
    minimumDuration: false,
  },
  {
    roll: 5,
    key: 'ideals',
    name: 'Идеалы и принципы',
    description: 'Сыщик в приступе безумия проявляет одну из своих черт, указанных в разделе «Идеалы и принципы», в радикальной, безумной и демонстративной форме. Например, религиозный человек начинает читать проповеди в метро.',
    durationHoursRoll: false,
    minimumDuration: false,
  },
  {
    roll: 6,
    key: 'significant-people',
    name: 'Значимые люди',
    description: 'Сыщик пытается добраться до самого значимого для него человека и сделать что-то важное в зависимости от их отношений. Приступ длится 1d10 часов или более.',
    durationHoursRoll: true,
    minimumDuration: true,
  },
  {
    roll: 7,
    key: 'incarceration',
    name: 'Заключение',
    description: 'Сыщик приходит в себя в психиатрической больнице или полицейском участке. Постепенно он вспоминает, какие события привели его сюда.',
    durationHoursRoll: false,
    minimumDuration: false,
  },
  {
    roll: 8,
    key: 'panic-flight',
    name: 'Паническое бегство',
    description: 'Сыщик приходит в себя вдали от места событий — возможно, блуждает в лесу или едет в поезде либо автобусе дальнего следования.',
    durationHoursRoll: false,
    minimumDuration: false,
  },
  {
    roll: 9,
    key: 'phobia',
    name: 'Фобия',
    description: 'Сыщик приобретает новую фобию. Можно выбрать подходящую из таблицы фобий или бросить 1d100. Сыщик приходит в себя через 1d10 часов, после того как всеми силами пытался избежать предмета новой фобии.',
    durationHoursRoll: true,
    minimumDuration: false,
  },
  {
    roll: 10,
    key: 'mania',
    name: 'Мания',
    description: 'Сыщик приобретает новую манию. Можно выбрать подходящую из таблицы маний или бросить 1d100. Сыщик приходит в себя через 1d10 часов. Всё это время он вовсю предавался новой мании. Заметили ли это другие люди, решают Хранитель и игрок.',
    durationHoursRoll: true,
    minimumDuration: false,
  },
] as const;

test('madness d10 generator includes face 10 and reaches the mania branch', () =>
  withStore('d10-bounds', async (store) => {
    const { sheetId, player } = await setupSheet(store);
    for (const boundary of [1, 10]) {
      const calls: Array<[number, number]> = [];
      const randomInt = (min: number, max: number): number => {
        calls.push([min, max]);
        return calls.length === 1 ? boundary : 1;
      };
      const entry = await createMadness(store, player, { requestId: `d10-boundary-${boundary}`, sheetId }, randomInt);
      assert.deepEqual(calls, [[1, 11], [1, 11]], 'd10 calls use an inclusive 1–10 upper bound');
      const madness = entry.cocRoll?.madness;
      assert.ok(madness);
      assert.equal(madness.roll, boundary);
      assert.equal(madness.effectKey, boundary === 1 ? 'amnesia' : 'mania');
      if (boundary === 10) {
        assert.equal(madness.effectKey, 'mania');
        assert.equal(madness.effectName, 'Мания');
        assert.equal(madness.description, COC_MADNESS_EFFECTS[9]!.description);
      }
    }
    for (const bad of [0, 11, 1.5]) {
      await assert.rejects(
        () => createMadness(store, player, { requestId: `d10-bad-${bad}`, sheetId }, () => bad),
        /Некорректный результат броска d10|Некорректный результат броска d10 длительности/,
      );
    }

    const maniaStart = await createMadness(store, player, { requestId: 'mania-boundary-start', sheetId }, sequence([10, 3]));
    const d100Calls: Array<[number, number]> = [];
    const resolved = await resolveMadness(store, player, {
      requestId: 'mania-boundary-roll',
      rollId: maniaStart.id,
      mania: { method: 'roll' },
    }, (min, max) => {
      d100Calls.push([min, max]);
      return 100;
    });
    assert.deepEqual(d100Calls, [[1, 101]], 'd100 mania selection uses inclusive 1–100 bounds');
    assert.deepEqual(resolved.cocRoll?.madness?.mania, {
      number: 100,
      name: COC_MANIAS[99]!.name,
      description: COC_MANIAS[99]!.description,
      method: 'roll',
    });
    assert.equal(resolved.cocRoll?.madness?.durationRoll, 3);
  }));

test('summary table keeps all 10 rows and effects exact and separate from current madness', () => {
  assert.equal(COC_MADNESS_SUMMARY_SIDES, 10);
  assert.equal(COC_MADNESS_SUMMARY_EFFECTS.length, 10);
  assert.deepEqual(COC_MADNESS_SUMMARY_EFFECTS, EXPECTED_SUMMARY_EFFECTS);
  for (let roll = 1; roll <= 10; roll += 1) {
    const effect = cocMadnessSummaryEffect(roll);
    assert.equal(effect.roll, roll);
    assert.equal(effect.key, EXPECTED_SUMMARY_EFFECTS[roll - 1]!.key);
  }
  assert.equal(cocMadnessSummaryEffect(1).durationHoursRoll, false);
  assert.equal(cocMadnessSummaryEffect(2).durationHoursRoll, true);
  assert.equal(cocMadnessSummaryEffect(3).durationHoursRoll, true);
  assert.equal(cocMadnessSummaryEffect(4).durationHoursRoll, false);
  assert.equal(cocMadnessSummaryEffect(5).durationHoursRoll, false);
  assert.equal(cocMadnessSummaryEffect(6).durationHoursRoll, true);
  assert.equal(cocMadnessSummaryEffect(6).minimumDuration, true);
  assert.equal(cocMadnessSummaryEffect(7).durationHoursRoll, false);
  assert.equal(cocMadnessSummaryEffect(8).durationHoursRoll, false);
  assert.equal(cocMadnessSummaryEffect(9).durationHoursRoll, true);
  assert.equal(cocMadnessSummaryEffect(10).durationHoursRoll, true);
  assert.throws(() => cocMadnessSummaryEffect(0), /диапазона/);
  assert.throws(() => cocMadnessSummaryEffect(11), /диапазона/);
});

test('summary rolls all 10 effects and duration only for 2, 3, 6, 9 and 10', () =>
  withStore('summary-effects', async (store) => {
    const { sheetId, gm, player } = await setupSheet(store);
    await executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field: 'health.current', value: 9 });
    const before = sheetSnapshot(store, sheetId);
    const durationRolls = new Set([2, 3, 6, 9, 10]);
    for (let roll = 1; roll <= 10; roll += 1) {
      const calls: Array<[number, number]> = [];
      const randomInt = (min: number, max: number): number => {
        calls.push([min, max]);
        return calls.length === 1 ? roll : 4;
      };
      const entry = await createSummary(store, player, { requestId: `summary-${roll}`, sheetId }, randomInt);
      assert.deepEqual(
        calls,
        durationRolls.has(roll) ? [[1, 11], [1, 11]] : [[1, 11]],
        `summary ${roll} rolls only what its rule requires`,
      );
      assert.equal(entry.kind, 'coc');
      assert.equal(entry.systemId, 'coc-7th');
      assert.equal(entry.systemVersion, '1.0.0');
      assert.equal(entry.characteristicName, 'Сводка безумия');
      assert.equal(entry.characterId, sheetId);
      assert.equal(entry.characterOwnerId, player.participantId);
      assert.equal(entry.abilityCharacterName, 'Оккультист');
      assert.equal(entry.authorId, player.participantId);
      assert.equal(entry.total, roll);
      assert.equal(entry.sides, 10);
      const details = entry.cocRoll;
      assert.ok(details);
      assert.equal(details.madness, undefined, 'summary never mixes with current madness');
      const summary = details.madnessSummary;
      assert.ok(summary);
      const expected = EXPECTED_SUMMARY_EFFECTS[roll - 1]!;
      assert.equal(summary.roll, roll);
      assert.equal(summary.effectKey, expected.key);
      assert.equal(summary.effectName, expected.name);
      assert.equal(summary.description, expected.description);
      assert.equal(summary.durationRoll, durationRolls.has(roll) ? 4 : null);
      assert.equal(summary.durationHours, durationRolls.has(roll) ? 4 : null);
      assert.equal(summary.isMinimumDuration, roll === 6);
      assert.equal(summary.luck, null);
      assert.equal(summary.ideal, null);
      assert.equal(summary.significantPerson, null);
      assert.equal(summary.placement, null);
      assert.equal(summary.flightLocation, null);
      assert.equal(summary.phobia, null);
      assert.equal(summary.mania, null);
      assert.equal(summary.resolutionRequestId, null);
      if (roll === 3) {
        assert.deepEqual(summary.health, { before: 9, after: 4, loss: 5, applied: false });
      } else {
        assert.equal(summary.health, null);
      }
      assert.equal(details.rolls.length, durationRolls.has(roll) ? 2 : 1);
    }
    assert.equal(sheetSnapshot(store, sheetId), before, 'summary rolls do not mutate the sheet');
    assert.equal(store.getDiceRolls().length, 10);
  }));

test('summary start is idempotent, attributed and access-controlled', () =>
  withStore('summary-guards', async (store) => {
    const { sheetId, gm, player, other } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);
    const first = await createSummary(store, player, { requestId: 'summary-once', sheetId }, sequence([4]));
    const repeated = await createSummary(
      store,
      player,
      { requestId: 'summary-once', sheetId },
      () => { throw new Error('idempotent summary must not roll again'); },
    );
    assert.equal(repeated.id, first.id);
    assert.equal(store.getDiceRolls().length, 1);
    assert.equal(first.cocRoll?.madnessSummary?.effectKey, 'riot');
    await assert.rejects(
      () => createSummary(store, other, { requestId: 'summary-foreign', sheetId }, sequence([1])),
      /чужому листу/,
    );
    const byGm = await createSummary(store, gm, { requestId: 'summary-gm', sheetId }, sequence([1]));
    assert.equal(byGm.cocRoll?.madnessSummary?.effectName, 'Амнезия');
    assert.equal(byGm.authorId, gm.participantId);
    assert.equal(byGm.characterOwnerId, player.participantId);

    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Без игрока' });
    const unassigned = store.getSheetsFor(gm).find((sheet) => sheet.characterName === 'Без игрока')!;
    await assert.rejects(
      () => createSummary(store, gm, { requestId: 'summary-unassigned', sheetId: unassigned.id }, sequence([1])),
      /не назначен игроку/,
    );
    await assert.rejects(
      () => createSummary(store, player, { requestId: 'summary-missing', sheetId: 'missing' }, sequence([1])),
      /не найден/,
    );
    await assert.rejects(
      () => createSummary(store, player, { requestId: 'summary-extra', sheetId, extra: true }, sequence([1])),
      /Некорректная команда/,
    );
    assert.equal(sheetSnapshot(store, sheetId), before);
  }));

test('summary result 2 offers a real Luck check only with valuable biography property and never deletes it', () =>
  withStore('summary-robbed', async (store) => {
    const { sheetId, gm, player, other } = await setupSheet(store);
    await executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field: 'luck', value: 55 });
    await executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field: 'property', value: 'Фамильный медальон' });
    const before = sheetSnapshot(store, sheetId);
    const entry = await createSummary(store, player, { requestId: 'robbed-start', sheetId }, sequence([2, 6]));
    const summary = entry.cocRoll?.madnessSummary;
    assert.ok(summary);
    assert.equal(summary.effectKey, 'robbed');
    assert.equal(summary.durationHours, 6);
    assert.equal(summary.hasValuableProperty, true);
    assert.equal(summary.luck, null);
    assert.equal(sheetSnapshot(store, sheetId), before);

    const network: Array<[number, number]> = [];
    const resolved = await resolveSummary(store, player, {
      requestId: 'robbed-luck',
      rollId: entry.id,
      luckCheck: true,
    }, (min, max) => {
      network.push([min, max]);
      return 55;
    });
    assert.deepEqual(network, [[1, 101]], 'Luck check uses the existing d100 generator range');
    assert.equal(resolved.id, entry.id);
    assert.equal(store.getDiceRolls().length, 1, 'Luck check stays in the summary card');
    const luck = resolved.cocRoll?.madnessSummary?.luck;
    assert.ok(luck);
    assert.deepEqual(luck.check, { kind: 'luck', key: 'luck', name: 'Удача' });
    assert.equal(luck.target, 55);
    assert.equal(luck.selected, 55);
    assert.equal(luck.degree, 'success');
    assert.equal(luck.success, true);
    assert.equal(sheetSnapshot(store, sheetId), before, 'Luck check and robbery never delete sheet property');

    const repeated = await resolveSummary(store, player, {
      requestId: 'robbed-luck',
      rollId: entry.id,
      luckCheck: true,
    }, () => { throw new Error('repeated Luck check must not roll'); });
    assert.equal(repeated.id, entry.id);
    assert.equal(repeated.cocRoll?.madnessSummary?.luck?.selected, 55);
    await assert.rejects(
      () => resolveSummary(store, player, { requestId: 'robbed-again', rollId: entry.id, luckCheck: true }, sequence([8])),
      /уже применено/,
    );
    await assert.rejects(
      () => resolveSummary(store, other, { requestId: 'robbed-foreign', rollId: entry.id, luckCheck: true }, sequence([8])),
      /чужому/,
    );

    await executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field: 'property', value: '' });
    await executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field: 'assets', value: '' });
    const noProperty = await createSummary(store, player, { requestId: 'no-property-start', sheetId }, sequence([2, 2]));
    const emptySheetBefore = sheetSnapshot(store, sheetId);
    await assert.rejects(
      () => resolveSummary(store, player, {
        requestId: 'no-property-luck',
        rollId: noProperty.id,
        luckCheck: true,
      }, sequence([10])),
      /не требуется/,
    );
    assert.equal(sheetSnapshot(store, sheetId), emptySheetBefore);

    await executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field: 'property', value: 'Фамильное кольцо' });
    await executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field: 'luck', value: null });
    const noLuck = await createSummary(store, player, { requestId: 'no-luck-start', sheetId }, sequence([2, 2]));
    assert.equal(noLuck.cocRoll?.madnessSummary?.hasValuableProperty, true);
    await assert.rejects(
      () => resolveSummary(store, player, {
        requestId: 'no-luck-resolve',
        rollId: noLuck.id,
        luckCheck: true,
      }, sequence([10])),
      /Удачи не заполнено/,
    );
  }));

test('summary result 2 failure is stored on the same card without deleting items', () =>
  withStore('summary-robbed-fail', async (store) => {
    const { sheetId, gm, player } = await setupSheet(store);
    await executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field: 'luck', value: 40 });
    await executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field: 'assets', value: 'Старинные часы' });
    const entry = await createSummary(store, player, { requestId: 'robbed-fail-start', sheetId }, sequence([2, 5]));
    const resolved = await resolveSummary(store, player, {
      requestId: 'robbed-fail-resolve',
      rollId: entry.id,
      luckCheck: true,
    }, sequence([99]));
    const luck = resolved.cocRoll?.madnessSummary?.luck;
    assert.ok(luck);
    assert.equal(luck.degree, 'critical-failure');
    assert.equal(luck.success, false);
    assert.equal(parseCoc7thSheetData(store.getSheet(sheetId)!.systemData).assets, 'Старинные часы');
    assert.equal(store.getDiceRolls().length, 1);
  }));

test('summary result 3 applies floor(half HP) only after confirmation and never twice', () =>
  withStore('summary-beaten', async (store) => {
    const { sheetId, gm, player } = await setupSheet(store);
    await executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field: 'health.current', value: 9 });
    const before = sheetSnapshot(store, sheetId);
    const entry = await createSummary(store, player, { requestId: 'beaten-start', sheetId }, sequence([3, 4]));
    const summary = entry.cocRoll?.madnessSummary;
    assert.ok(summary);
    assert.equal(summary.durationHours, 4);
    assert.deepEqual(summary.health, { before: 9, after: 4, loss: 5, applied: false });
    assert.equal(sheetSnapshot(store, sheetId), before, 'HP is not applied on roll or render');

    const resolved = await resolveSummary(store, player, {
      requestId: 'beaten-apply',
      rollId: entry.id,
      applyHealth: true,
    });
    assert.equal(resolved.id, entry.id);
    assert.deepEqual(resolved.cocRoll?.madnessSummary?.health, { before: 9, after: 4, loss: 5, applied: true });
    let data = parseCoc7thSheetData(store.getSheet(sheetId)!.systemData);
    assert.equal(data.health.current, 4);
    assert.equal(data.conditions.wounded, false);
    assert.equal(data.sanity.current, 45);
    assert.equal(store.getDiceRolls().length, 1);

    const repeated = await resolveSummary(store, player, {
      requestId: 'beaten-apply',
      rollId: entry.id,
      applyHealth: true,
    });
    assert.equal(repeated.id, entry.id);
    data = parseCoc7thSheetData(store.getSheet(sheetId)!.systemData);
    assert.equal(data.health.current, 4, 'repeated confirmation does not halve HP again');
    await assert.rejects(
      () => resolveSummary(store, player, { requestId: 'beaten-new', rollId: entry.id, applyHealth: true }),
      /уже применено/,
    );
    await assert.rejects(
      () => resolveSummary(store, player, { rollId: entry.id, applyHealth: true }),
      /уже применено/,
      'a direct retry without requestId is rejected too',
    );
    data = parseCoc7thSheetData(store.getSheet(sheetId)!.systemData);
    assert.equal(data.health.current, 4);
  }));

test('summary result 3 rejects confirmation when HP was not filled and rejects wrong fields', () =>
  withStore('summary-beaten-unset', async (store) => {
    const { sheetId, player } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);
    const entry = await createSummary(store, player, { requestId: 'beaten-unset-start', sheetId }, sequence([3, 2]));
    assert.deepEqual(entry.cocRoll?.madnessSummary?.health, {
      before: null, after: null, loss: null, applied: false,
    });
    await assert.rejects(
      () => resolveSummary(store, player, { requestId: 'beaten-unset-apply', rollId: entry.id, applyHealth: true }),
      /не были заполнены/,
    );
    await assert.rejects(
      () => resolveSummary(store, player, { requestId: 'beaten-wrong', rollId: entry.id, ideal: 'test' }),
      /только подтверждение/,
    );
    assert.equal(sheetSnapshot(store, sheetId), before);
  }));

test('summary results 5, 7 and 8 record manual clarification and keep the sheet untouched', () =>
  withStore('summary-clarifications', async (store) => {
    const { sheetId, gm, player } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);

    const ideals = await createSummary(store, player, { requestId: 'ideals-start', sheetId }, sequence([5]));
    assert.equal(ideals.cocRoll?.madnessSummary?.ideal, null);
    await assert.rejects(
      () => resolveSummary(store, gm, { requestId: 'ideals-empty', rollId: ideals.id, ideal: '   ' }),
      /Укажите/,
    );
    const idealsResolved = await resolveSummary(store, gm, {
      requestId: 'ideals-resolve',
      rollId: ideals.id,
      ideal: 'Религиозные убеждения',
    });
    assert.equal(idealsResolved.cocRoll?.madnessSummary?.ideal, 'Религиозные убеждения');
    assert.equal(idealsResolved.cocRoll?.madnessSummary?.durationRoll, null);
    await assert.rejects(
      () => resolveSummary(store, gm, { requestId: 'ideals-again', rollId: ideals.id, ideal: 'Другое' }),
      /уже применено/,
    );

    const incarceration = await createSummary(store, player, { requestId: 'prison-start', sheetId }, sequence([7]));
    await assert.rejects(
      () => resolveSummary(store, player, { requestId: 'prison-bad', rollId: incarceration.id, placement: 'jail' }),
      /больница|участок/,
    );
    const hospital = await resolveSummary(store, player, {
      requestId: 'prison-hospital',
      rollId: incarceration.id,
      placement: 'hospital',
    });
    assert.equal(hospital.cocRoll?.madnessSummary?.placement, 'hospital');
    assert.equal(hospital.cocRoll?.madnessSummary?.durationRoll, null);
    const policeEntry = await createSummary(store, player, { requestId: 'police-start', sheetId }, sequence([7]));
    const police = await resolveSummary(store, player, {
      requestId: 'police-resolve',
      rollId: policeEntry.id,
      placement: 'police',
    });
    assert.equal(police.cocRoll?.madnessSummary?.placement, 'police');

    const flight = await createSummary(store, player, { requestId: 'flight-start', sheetId }, sequence([8]));
    await assert.rejects(
      () => resolveSummary(store, player, { requestId: 'flight-empty', rollId: flight.id, flightLocation: '' }),
      /Укажите/,
    );
    const flightResolved = await resolveSummary(store, player, {
      requestId: 'flight-resolve',
      rollId: flight.id,
      flightLocation: 'Лес вдали от города',
    });
    assert.equal(flightResolved.cocRoll?.madnessSummary?.flightLocation, 'Лес вдали от города');
    assert.equal(flightResolved.cocRoll?.madnessSummary?.durationRoll, null);
    assert.equal(sheetSnapshot(store, sheetId), before, 'clarifications 5, 7 and 8 never edit the sheet');
  }));

test('summary result 6 records the significant person and a minimum duration, allowing a longer one', () =>
  withStore('summary-people', async (store) => {
    const { sheetId, gm, player } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);
    const entry = await createSummary(store, player, { requestId: 'people-start', sheetId }, sequence([6, 3]));
    const summary = entry.cocRoll?.madnessSummary;
    assert.ok(summary);
    assert.equal(summary.durationRoll, 3);
    assert.equal(summary.durationHours, 3);
    assert.equal(summary.isMinimumDuration, true);
    assert.equal(summary.significantPerson, null);
    await assert.rejects(
      () => resolveSummary(store, gm, {
        requestId: 'people-short', rollId: entry.id, significantPerson: 'Сестра', durationHours: 2,
      }),
      /не меньше 3/,
    );
    await assert.rejects(
      () => resolveSummary(store, gm, {
        requestId: 'people-fraction', rollId: entry.id, significantPerson: 'Сестра', durationHours: 4.5,
      }),
      /целым числом/,
    );
    const resolved = await resolveSummary(store, gm, {
      requestId: 'people-resolve',
      rollId: entry.id,
      significantPerson: 'Сестра Анна',
      durationHours: 5,
    });
    assert.equal(resolved.cocRoll?.madnessSummary?.significantPerson, 'Сестра Анна');
    assert.equal(resolved.cocRoll?.madnessSummary?.durationRoll, 3);
    assert.equal(resolved.cocRoll?.madnessSummary?.durationHours, 5);
    assert.equal(resolved.cocRoll?.madnessSummary?.isMinimumDuration, true);
    assert.equal(sheetSnapshot(store, sheetId), before);

    const minimumOnly = await createSummary(store, player, { requestId: 'people-min-start', sheetId }, sequence([6, 4]));
    const resolvedMinimum = await resolveSummary(store, player, {
      requestId: 'people-min-resolve',
      rollId: minimumOnly.id,
      significantPerson: 'Старый друг',
    });
    assert.equal(resolvedMinimum.cocRoll?.madnessSummary?.durationHours, 4);
    assert.equal(resolvedMinimum.cocRoll?.madnessSummary?.durationRoll, 4);
  }));

test('summary results 9 and 10 reuse the existing phobia and mania tables and d100 selection', () =>
  withStore('summary-phobia-mania', async (store) => {
    const { sheetId, player } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);

    const phobiaEntry = await createSummary(store, player, { requestId: 'summary-phobia-start', sheetId }, sequence([9, 4]));
    const phobiaManual = await resolveSummary(store, player, {
      requestId: 'summary-phobia-manual',
      rollId: phobiaEntry.id,
      phobia: { method: 'manual', number: 12 },
    });
    assert.deepEqual(phobiaManual.cocRoll?.madnessSummary?.phobia, {
      number: 12,
      name: 'Арахнофобия',
      description: 'Боязнь пауков',
      method: 'manual',
    });
    assert.equal(phobiaManual.cocRoll?.madnessSummary?.durationHours, 4);

    const phobiaRollEntry = await createSummary(store, player, { requestId: 'summary-phobia-roll-start', sheetId }, sequence([9, 2]));
    const phobiaCalls: Array<[number, number]> = [];
    const phobiaRolled = await resolveSummary(store, player, {
      requestId: 'summary-phobia-roll',
      rollId: phobiaRollEntry.id,
      phobia: { method: 'roll' },
    }, (min, max) => {
      phobiaCalls.push([min, max]);
      return 57;
    });
    assert.deepEqual(phobiaCalls, [[1, 101]]);
    assert.deepEqual(phobiaRolled.cocRoll?.madnessSummary?.phobia, {
      number: 57,
      name: COC_PHOBIAS[56]!.name,
      description: COC_PHOBIAS[56]!.description,
      method: 'roll',
    });
    assert.equal(phobiaRolled.cocRoll?.madnessSummary?.durationHours, 2);

    const maniaEntry = await createSummary(store, player, { requestId: 'summary-mania-start', sheetId }, sequence([10, 6]));
    const maniaManual = await resolveSummary(store, player, {
      requestId: 'summary-mania-manual',
      rollId: maniaEntry.id,
      mania: { method: 'manual', number: 47 },
    });
    assert.deepEqual(maniaManual.cocRoll?.madnessSummary?.mania, {
      number: 47,
      name: 'Клептомания',
      description: 'Импульсивное стремление красть.',
      method: 'manual',
    });
    assert.equal(maniaManual.cocRoll?.madnessSummary?.durationHours, 6);

    const maniaRollEntry = await createSummary(store, player, { requestId: 'summary-mania-roll-start', sheetId }, sequence([10, 1]));
    const maniaCalls: Array<[number, number]> = [];
    const maniaRolled = await resolveSummary(store, player, {
      requestId: 'summary-mania-roll',
      rollId: maniaRollEntry.id,
      mania: { method: 'roll' },
    }, (min, max) => {
      maniaCalls.push([min, max]);
      return 100;
    });
    assert.deepEqual(maniaCalls, [[1, 101]]);
    assert.deepEqual(maniaRolled.cocRoll?.madnessSummary?.mania, {
      number: 100,
      name: COC_MANIAS[99]!.name,
      description: COC_MANIAS[99]!.description,
      method: 'roll',
    });
    assert.equal(maniaRolled.cocRoll?.madnessSummary?.durationHours, 1);
    await assert.rejects(
      () => resolveSummary(store, player, {
        requestId: 'summary-phobia-again', rollId: phobiaManual.id, phobia: { method: 'manual', number: 1 },
      }),
      /уже применено/,
    );
    assert.equal(sheetSnapshot(store, sheetId), before);
    assert.equal(store.getDiceRolls().length, 4, 'each summary result is one self-contained history card');
  }));

test('summary results 1 and 4 do not accept clarifications or mutate the sheet', () =>
  withStore('summary-no-clarification', async (store) => {
    const { sheetId, player } = await setupSheet(store);
    const before = sheetSnapshot(store, sheetId);
    for (const roll of [1, 4]) {
      const entry = await createSummary(store, player, { requestId: `no-clarification-${roll}`, sheetId }, sequence([roll]));
      assert.equal(entry.cocRoll?.madnessSummary?.durationRoll, null);
      await assert.rejects(
        () => resolveSummary(store, player, { requestId: `no-clarification-${roll}-apply`, rollId: entry.id, applyHealth: true }),
        /не предусмотрено/,
      );
      await assert.rejects(
        () => resolveSummary(store, player, { requestId: `no-clarification-${roll}-place`, rollId: entry.id, flightLocation: 'X' }),
        /не предусмотрено/,
      );
    }
    assert.equal(sheetSnapshot(store, sheetId), before);
  }));

test('linked summary rolls, Luck/HP and clarifications stay one card after restarting', async () => {
  const dataDir = tempDir('summary-persist');
  let store = new RoomStore(dataDir, 'Campaign');
  let entryId = '';
  let ownerId = '';
  try {
    store.initializeSystem('coc-7th', '1.0.0');
    store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
    store.createSession('player-session', { name: PLAYER.name, role: 'player' }, Date.now() + 60_000);
    store.createSession('other-session', { name: OTHER.name, role: 'player' }, Date.now() + 60_000);
    const { sheetId, gm, player } = await setupSheet(store);
    ownerId = player.participantId;
    await executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field: 'health.current', value: 11 });
    const entry = await createSummary(store, player, { requestId: 'summary-persist-start', sheetId }, sequence([3, 7]));
    entryId = entry.id;
    const resolved = await resolveSummary(store, player, {
      requestId: 'summary-persist-resolve',
      rollId: entry.id,
      applyHealth: true,
    });
    assert.equal(resolved.id, entry.id);
    assert.equal(store.getDiceRolls().length, 1);
    assert.equal(parseCoc7thSheetData(store.getSheet(sheetId)!.systemData).health.current, 5);
  } finally {
    store.close();
  }

  store = new RoomStore(dataDir, 'Campaign');
  try {
    const rolls = store.getDiceRolls();
    assert.equal(rolls.length, 1);
    const stored = rolls.find((roll) => roll.id === entryId);
    assert.ok(stored);
    assert.equal(stored.characteristicName, 'Сводка безумия');
    assert.equal(stored.abilityCharacterName, 'Оккультист');
    assert.equal(stored.characterOwnerId, ownerId);
    const summary = stored.cocRoll?.madnessSummary;
    assert.ok(summary);
    assert.equal(summary.effectKey, 'beaten');
    assert.equal(summary.durationRoll, 7);
    assert.equal(summary.durationHours, 7);
    assert.deepEqual(summary.health, { before: 11, after: 5, loss: 6, applied: true });
    const sheet = store.getSheet(stored.characterId!)!;
    assert.equal(parseCoc7thSheetData(sheet.systemData).health.current, 5);
    const player = store.getSession('player-session')!;
    await assert.rejects(
      () => resolveSummary(store, player, { requestId: 'summary-persist-again', rollId: entryId, applyHealth: true }),
      /уже применено/,
    );
    const afterReload = parseCoc7thSheetData(store.getSheet(stored.characterId!)!.systemData);
    assert.equal(afterReload.health.current, 5, 'reopening the history never re-applies HP loss');
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('summary uses the CoC WebSocket dice pipeline, persists HP once and rejects foreign access', async () => {
  const dataDir = tempDir('summary-ws');
  const config = configFor(dataDir, { roomName: 'CoC Summary' });
  const store = new RoomStore(dataDir, config.roomName);
  const rolls = [3, 4];
  let rollIndex = 0;
  const app = await buildServer({
    config,
    store,
    logger: false,
    randomInt: (min, max) => {
      assert.equal(min, 1);
      const value = rolls[rollIndex++ % rolls.length]!;
      assert.ok(value <= max);
      return value;
    },
  });
  const sockets: WebSocket[] = [];
  try {
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;
    const login = async (name: string, role: 'gm' | 'player') => {
      const response = await app.inject({
        method: 'POST', url: '/api/session', headers: { origin, host },
        payload: { name, role, roomCode: config.roomCode, gmPassword: role === 'gm' ? config.gmPassword : undefined },
      });
      assert.equal(response.statusCode, 200);
      return (response.headers['set-cookie'] as string).split(';')[0]!;
    };
    const connect = async (cookie: string) => {
      const socket = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } });
      sockets.push(socket);
      const initialState = nextMessage(socket, (message) => message.type === 'room:state', 'initial room state');
      await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
      return { socket, state: await initialState };
    };
    const ackFor = (socket: WebSocket, requestId: string) =>
      nextMessage(socket, (message) => message.type === 'command:result' && message.requestId === requestId, `ack ${requestId}`);
    const sendAck = async (socket: WebSocket, input: Record<string, unknown>, requestId: string) => {
      const ack = ackFor(socket, requestId);
      socket.send(JSON.stringify({ ...input, requestId }));
      return ack;
    };
    const sendExpectState = async (
      socket: WebSocket,
      input: Record<string, unknown>,
      requestId: string,
      target: WebSocket,
      predicate: (message: Record<string, unknown>) => boolean,
    ) => {
      const ack = ackFor(socket, requestId);
      const state = nextMessage(target, predicate, `state ${requestId}`);
      socket.send(JSON.stringify({ ...input, requestId }));
      return { ack: await ack, state: await state };
    };
    const currentHealth = (state: Record<string, unknown>, sheetId: string): number | null => {
      const sheets = state.sheets as Array<{ id: string; systemData: unknown }>;
      return parseCoc7thSheetData(sheets.find((sheet) => sheet.id === sheetId)?.systemData).health.current;
    };

    const gm = await connect(await login('Keeper', 'gm'));
    const player = await connect(await login('Ari', 'player'));
    const other = await connect(await login('Bo', 'player'));
    assert.equal((await sendAck(gm.socket, {
      type: 'room:system:initialize', systemId: 'coc-7th', version: '1.0.0',
    }, 'init')).ok, true);
    assert.equal((await sendAck(gm.socket, {
      type: 'sheet:create', characterName: 'Оккультист',
    }, 'create')).ok, true);
    const sheetId = store.getSheets().find((sheet) => sheet.characterName === 'Оккультист')!.id;
    const playerId = (player.state.identity as { participantId: string }).participantId;
    assert.equal((await sendAck(gm.socket, {
      type: 'sheet:assign', id: sheetId, playerId,
    }, 'assign')).ok, true);
    assert.equal((await sendAck(gm.socket, {
      type: 'sheet:coc:field', sheetId, field: 'health.current', value: 9,
    }, 'health')).ok, true);
    const sheetBefore = sheetSnapshot(store, sheetId);

    const started = await sendExpectState(
      player.socket,
      { type: 'dice:coc:madness-summary', sheetId },
      'ws-summary-start',
      player.socket,
      (message) => message.type === 'room:state'
        && Array.isArray(message.diceRolls)
        && (message.diceRolls as DiceRollEntry[]).some((roll) => roll.requestId === 'ws-summary-start'),
    );
    assert.equal(started.ack.ok, true, String(started.ack.error ?? ''));
    const entry = started.ack.result as DiceRollEntry;
    assert.equal(entry.characteristicName, 'Сводка безумия');
    assert.equal(entry.cocRoll?.madnessSummary?.effectKey, 'beaten');
    assert.equal(entry.cocRoll?.madnessSummary?.durationHours, 4);
    assert.deepEqual(entry.cocRoll?.madnessSummary?.health, { before: 9, after: 4, loss: 5, applied: false });
    assert.equal(currentHealth(started.state, sheetId), 9);
    assert.equal(sheetSnapshot(store, sheetId), sheetBefore);

    const resolved = await sendExpectState(
      player.socket,
      { type: 'dice:coc:madness-summary-resolve', rollId: entry.id, applyHealth: true },
      'ws-summary-resolve',
      player.socket,
      (message) => message.type === 'room:state'
        && Array.isArray(message.diceRolls)
        && (message.diceRolls as DiceRollEntry[]).some((roll) => roll.id === entry.id && roll.cocRoll?.madnessSummary?.health?.applied === true),
    );
    assert.equal(resolved.ack.ok, true, String(resolved.ack.error ?? ''));
    assert.equal(currentHealth(resolved.state, sheetId), 4);
    assert.equal((resolved.state.diceRolls as DiceRollEntry[]).length, 1, 'summary stays one history entry');
    const healthAfterResolve = sheetSnapshot(store, sheetId);

    const repeated = await sendAck(player.socket, {
      type: 'dice:coc:madness-summary-resolve', rollId: entry.id, applyHealth: true,
    }, 'ws-summary-resolve');
    assert.equal(repeated.ok, true);
    assert.equal(currentHealth({ sheets: store.getSheets() }, sheetId), 4);
    const rejected = await sendAck(player.socket, {
      type: 'dice:coc:madness-summary-resolve', rollId: entry.id, applyHealth: true,
    }, 'ws-summary-resolve-new');
    assert.equal(rejected.ok, false);
    assert.match(String(rejected.error ?? ''), /уже применено/);
    assert.equal(currentHealth({ sheets: store.getSheets() }, sheetId), 4);
    assert.equal(sheetSnapshot(store, sheetId), healthAfterResolve, 'no repeated HP loss through WebSocket');

    const foreign = await sendAck(other.socket, {
      type: 'dice:coc:madness-summary', sheetId,
    }, 'ws-summary-foreign');
    assert.equal(foreign.ok, false);
    assert.match(String(foreign.error ?? ''), /чужому листу/);
    assert.equal(store.getDiceRolls().length, 1);
  } finally {
    await Promise.all(sockets.map((socket) => new Promise<void>((resolve) => {
      if (socket.readyState === WebSocket.CLOSED) return resolve();
      socket.once('close', () => resolve());
      socket.close();
    })));
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ---------- Static client contract ---------- */

test('CoC client exposes current madness actions, clarifications and history card', () => {
  const client = readFileSync('src/modules/system/coc-7th/client.ts', 'utf8');
  const app = readFileSync('src/client/app.ts', 'utf8');
  const css = readFileSync('src/styles/global.css', 'utf8');
  assert.match(client, /coc7th-madness-current/);
  assert.match(client, /coc7th-madness-summary/);
  assert.match(client, /currentButton\.disabled = !canRoll/);
  assert.match(client, /summaryButton\.disabled = !canRoll/);
  assert.doesNotMatch(client, /summaryButton\.disabled = true/);
  assert.match(client, /commandResult\('dice:coc:madness'/);
  assert.match(client, /commandResult\('dice:coc:madness-resolve'/);
  assert.match(client, /commandResult\('dice:coc:madness-summary'/);
  assert.match(client, /commandResult\('dice:coc:madness-summary-resolve'/);
  assert.match(client, /coc-madness-dialog/);
  assert.match(client, /filterCocPhobias/);
  assert.match(client, /filterCocManias/);
  assert.match(client, /COC_MADNESS_MANIAS_COUNT/);
  assert.match(client, /Выбор мании/);
  assert.match(client, /Добавить манию/);
  assert.doesNotMatch(client, /COC_MADNESS_MANIA_NOTICE/);
  assert.match(client, /Приобретённая фобия/);
  assert.match(client, /coc-madness-mania/);
  assert.match(client, /Бросок d100: \$\{madness\.mania\.number\}/);
  assert.match(client, /dice:coc:madness-resolve[\s\S]*?phobia/);
  assert.doesNotMatch(
    readFileSync('src/modules/system/coc-7th/madness.ts', 'utf8'),
    /Подробная таблица маний будет добавлена отдельно/,
  );
  assert.match(app, /madness\s*\?\s*'Текущее безумие'/);
  assert.match(app, /madness \? 'is-madness' : ''/);
  assert.match(app, /madnessSummary \? 'is-madness-summary' : ''/);
  assert.match(app, /madnessSummary \? 'Сводка безумия'/);
  assert.match(client, /Сводка безумия/);
  assert.match(client, /renderMadnessSummaryCard/);
  assert.match(css, /\.coc-madness-dialog/);
  assert.match(css, /\.coc-madness-phobia-list/);
  assert.match(css, /\.dice-entry-coc\.is-madness/);
  assert.match(css, /\.dice-entry-coc\.is-madness-summary/);
});

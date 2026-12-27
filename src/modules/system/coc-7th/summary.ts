import type { CocMadnessSummaryEffectKey } from '../../../shared/board.js';

/**
 * Pure rules for the separate CoC-7th «Сводка безумия» table.
 *
 * Every description is copied verbatim from the task table. The d10 maps
 * one-to-one to the row number; nothing here reads, merges or rewrites the
 * «Текущее безумие» table, phobia list or mania list.
 */

export const COC_MADNESS_SUMMARY_SIDES = 10;

/** One row of the d10 summary table. */
export interface CocMadnessSummaryEffect {
  roll: number;
  key: CocMadnessSummaryEffectKey;
  name: string;
  description: string;
  /** Whether the rule itself calls for an automatic 1d10 hours roll. */
  durationHoursRoll: boolean;
  /** Result 6 is «1d10 часов или более», not an exact duration. */
  minimumDuration: boolean;
}

export const COC_MADNESS_SUMMARY_EFFECTS: readonly CocMadnessSummaryEffect[] = [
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
];

/** Returns the exact summary row for a rolled d10 (1–10). */
export function cocMadnessSummaryEffect(roll: number): CocMadnessSummaryEffect {
  if (!Number.isInteger(roll) || roll < 1 || roll > COC_MADNESS_SUMMARY_SIDES) {
    throw new RangeError(`Бросок сводки безумия вне диапазона 1–${COC_MADNESS_SUMMARY_SIDES}.`);
  }
  return COC_MADNESS_SUMMARY_EFFECTS[roll - 1]!;
}

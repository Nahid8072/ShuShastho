import type { Localized } from '../services/mock';
import { toBanglaDigits } from './format';

/** When a medicine is taken relative to food. */
export type MealTiming = 'before' | 'after' | 'any';

/** How many to take in the morning, at noon and at night ("1+0+1"), and before/after food. */
export type Dose = { morning: number; noon: number; night: number; meal: MealTiming };

export const DOSE_TIMES = ['morning', 'noon', 'night'] as const;
export type DoseTime = (typeof DOSE_TIMES)[number];

export const TIME_LABEL: Record<DoseTime, Localized> = {
  morning: { en: 'Morning', bn: 'সকাল' },
  noon: { en: 'Noon', bn: 'দুপুর' },
  night: { en: 'Night', bn: 'রাত' },
};

export const MEAL_LABEL: Record<MealTiming, Localized> = {
  before: { en: 'Before meal', bn: 'খাবারের আগে' },
  after: { en: 'After meal', bn: 'খাবারের পরে' },
  any: { en: 'Any time', bn: 'যেকোনো সময়' },
};

/** "1+0+1" / "১+০+১". */
export function doseCode(dose: Dose): Localized {
  const en = `${dose.morning}+${dose.noon}+${dose.night}`;
  return { en, bn: toBanglaDigits(en) };
}

/**
 * The one-line schedule shown wherever a medicine is listed (home reminders, prescription):
 * "Morning · Night · After meal · 5 days". Must match `_schedule()` in backend/app/care.py.
 */
export function scheduleText(dose: Dose | null, days: number, note: Localized | null): Localized {
  const parts: Localized[] = [];
  if (dose) {
    for (const time of DOSE_TIMES) {
      const n = dose[time];
      if (n <= 0) continue;
      const label = TIME_LABEL[time];
      parts.push(n === 1 ? label : { en: `${label.en} ×${n}`, bn: `${label.bn} ×${toBanglaDigits(n)}` });
    }
    if (dose.meal !== 'any') parts.push(MEAL_LABEL[dose.meal]);
  }
  if (note && note.en.trim()) parts.push({ en: note.en.trim(), bn: note.bn.trim() || note.en.trim() });
  if (days > 0) parts.push({ en: `${days} days`, bn: `${toBanglaDigits(days)} দিন` });
  return { en: parts.map((p) => p.en).join(' · '), bn: parts.map((p) => p.bn).join(' · ') };
}

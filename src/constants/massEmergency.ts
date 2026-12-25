import type { MassType, MassVictims } from '../services/api';
import type { TranslationKey } from './i18n';

/** Labels shared by the reporter's screen and the hospital front desk. */
export const MASS_TYPE_LABEL: Record<MassType, TranslationKey> = {
  collapse: 'meCollapse', fire: 'meFire', road: 'meRoad', other: 'meOther',
};
export const MASS_VICTIMS_LABEL: Record<MassVictims, TranslationKey> = {
  unknown: 'meUnknown', under10: 'meUnder10', '10to50': 'me10to50', over50: 'meOver50',
};
export const MASS_TYPES = Object.keys(MASS_TYPE_LABEL) as MassType[];
export const MASS_VICTIMS: MassVictims[] = ['unknown', 'under10', '10to50', 'over50'];

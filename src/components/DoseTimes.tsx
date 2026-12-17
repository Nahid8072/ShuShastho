import { MaterialCommunityIcons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppText } from './ui';
import colors from '../constants/colors';
import { useLanguage } from '../context/LanguageContext';
import { DOSE_TIMES, TIME_LABEL, type Dose, type DoseTime } from '../utils/dose';

const ICON: Record<DoseTime, React.ComponentProps<typeof MaterialCommunityIcons>['name']> = {
  morning: 'weather-sunset-up',
  noon: 'white-balance-sunny',
  night: 'weather-night',
};

/** Most a doctor can set per time with a tap (0 → 1 → 2 → 0). */
const MAX_PER_TIME = 2;

/**
 * Morning / noon / night boxes with how many to take ("1+0+1" as a picture). Read-only for the patient;
 * with `onChange` (the doctor's prescription) a tap on a box cycles its count.
 */
export function DoseTimes({ dose, onChange }: { dose: Dose; onChange?: (dose: Dose) => void }) {
  const { language, nf } = useLanguage();
  return (
    <View style={styles.row}>
      {DOSE_TIMES.map((time) => {
        const n = dose[time];
        const on = n > 0;
        const label = TIME_LABEL[time][language];
        const body = (
          <>
            <MaterialCommunityIcons name={ICON[time]} size={18} color={on ? colors.brand : colors.muted} />
            <AppText style={[styles.label, !on && styles.off]}>{label}</AppText>
            <AppText style={[styles.count, !on && styles.off]}>{on ? nf(n) : '–'}</AppText>
          </>
        );
        if (!onChange) {
          return <View key={time} style={[styles.cell, on && styles.cellOn]}>{body}</View>;
        }
        return (
          <Pressable
            key={time}
            accessibilityRole="adjustable"
            accessibilityLabel={`${label}: ${n}`}
            onPress={() => onChange({ ...dose, [time]: (n + 1) % (MAX_PER_TIME + 1) })}
            style={({ pressed }) => [styles.cell, on && styles.cellOn, pressed && styles.pressed]}
          >
            {body}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8 },
  cell: {
    flex: 1, alignItems: 'center', gap: 2, paddingVertical: 8, borderRadius: 12,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface,
  },
  cellOn: { borderColor: colors.green2, backgroundColor: colors.mint },
  pressed: { opacity: 0.7 },
  label: { color: colors.text, fontSize: 12, lineHeight: 17 },
  count: { color: colors.brand, fontSize: 18, lineHeight: 24, fontWeight: '700' },
  off: { color: colors.muted },
});

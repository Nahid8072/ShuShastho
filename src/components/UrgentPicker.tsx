import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { useLanguage } from '../context/LanguageContext';
import type { UrgentReason } from '../services/api';
import { AppText } from './ui';

export const URGENT_REASONS: { id: UrgentReason; key: TranslationKey }[] = [
  { id: 'high_fever', key: 'urgentHighFever' },
  { id: 'severe_pain', key: 'urgentSeverePain' },
  { id: 'breathing', key: 'urgentBreathing' },
  { id: 'very_weak', key: 'urgentVeryWeak' },
  { id: 'abnormal_report', key: 'urgentAbnormalReport' },
  { id: 'other', key: 'urgentOther' },
];

export function urgentReasonKey(reason?: UrgentReason | null): TranslationKey {
  return URGENT_REASONS.find((r) => r.id === reason)?.key ?? 'urgentOther';
}

/** Red "Urgent · reason" badge. */
export function UrgentBadge({ reason }: { reason?: UrgentReason | null }) {
  const { t } = useLanguage();
  return (
    <View style={styles.badge}>
      <Ionicons name="alert-circle" size={12} color={colors.surface} />
      <AppText style={styles.badgeText}>{t('urgentTag')}{reason ? ` · ${t(urgentReasonKey(reason))}` : ''}</AppText>
    </View>
  );
}

/**
 * Reason chips for "see this patient first". Always shows the 999 line: a life-threatening emergency belongs
 * with 999 / the hospital emergency department, not in a chamber queue.
 */
export function UrgentPicker({
  selected,
  onPick,
  onCancel,
  busy = false,
}: {
  selected?: UrgentReason | null;
  onPick: (reason: UrgentReason) => void;
  onCancel?: () => void;
  busy?: boolean;
}) {
  const { t } = useLanguage();
  return (
    <View style={styles.panel}>
      <AppText style={styles.title}>{t('urgentPickReason')}</AppText>
      <View style={styles.chips}>
        {URGENT_REASONS.map((reason) => {
          const on = selected === reason.id;
          return (
            <Pressable
              key={reason.id}
              accessibilityRole="button"
              accessibilityState={{ selected: on, disabled: busy }}
              disabled={busy}
              onPress={() => onPick(reason.id)}
              style={({ pressed }) => [styles.chip, on && styles.chipOn, (pressed || busy) && styles.pressed]}
            >
              <AppText style={[styles.chipText, on && styles.chipTextOn]}>{t(reason.key)}</AppText>
            </Pressable>
          );
        })}
        {onCancel ? (
          <Pressable accessibilityRole="button" onPress={onCancel} style={styles.cancel}>
            <AppText style={styles.cancelText}>{t('urgentCancel')}</AppText>
          </Pressable>
        ) : null}
      </View>
      <AppText style={styles.hint}>{t('urgentHint')}</AppText>
      <View style={styles.sos}>
        <Ionicons name="call" size={14} color={colors.danger} />
        <AppText style={styles.sosText}>{t('urgent999')}</AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: colors.danger, borderRadius: 20, paddingHorizontal: 8, paddingVertical: 3 },
  badgeText: { color: colors.surface, fontSize: 11, fontWeight: '700' },
  panel: { gap: 8, backgroundColor: colors.redSoft, borderRadius: 12, padding: 10 },
  title: { color: colors.text, fontSize: 13, fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { minHeight: 34, paddingHorizontal: 12, borderRadius: 20, borderWidth: 1, borderColor: colors.danger, backgroundColor: colors.surface, justifyContent: 'center' },
  chipOn: { backgroundColor: colors.danger },
  chipText: { color: colors.danger, fontSize: 12, fontWeight: '600' },
  chipTextOn: { color: colors.surface },
  cancel: { minHeight: 34, paddingHorizontal: 12, justifyContent: 'center' },
  cancelText: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  pressed: { opacity: 0.7 },
  hint: { color: colors.muted, fontSize: 11, lineHeight: 16 },
  sos: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
  sosText: { flex: 1, color: colors.danger, fontSize: 11, lineHeight: 16, fontWeight: '600' },
});

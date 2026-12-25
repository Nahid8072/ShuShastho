import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import { useLanguage } from '../context/LanguageContext';
import type { DoctorBooking } from '../services/data';
import { timeLabel } from '../services/mock';
import { ConfirmButton, SmallButton } from './manage/kit';
import { AppText } from './ui';

/** Doctor: one booked patient. Tap for the details, to call them or to cancel the booking (needs a second tap). */
export function BookingRow({ booking, open, onToggle, onCancel, divider = false, badge }: {
  booking: DoctorBooking;
  open: boolean;
  onToggle: () => void;
  /** Resolves when the server answered (the screen shows a failure). */
  onCancel: (appointmentId: string) => Promise<void>;
  divider?: boolean;
  badge?: React.ReactNode;
}) {
  const { t, tf, nf, language } = useLanguage();
  const [busy, setBusy] = useState(false);
  const { appointmentId, phone } = booking;
  const summary = booking.summary[language];
  const time = booking.time ? timeLabel(booking.time)[language] : '';

  const cancel = async (id: string) => {
    setBusy(true);
    await onCancel(id);
    setBusy(false);
  };

  return (
    <View style={divider && styles.divider}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={onToggle}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <View style={styles.serial}><AppText style={styles.serialText}>#{nf(booking.serial)}</AppText></View>
        <View style={styles.flex}>
          <AppText style={styles.name}>{booking.name[language]}</AppText>
          <AppText style={styles.meta} numberOfLines={1}>{[time, summary].filter(Boolean).join(' · ')}</AppText>
        </View>
        {badge}
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.muted} />
      </Pressable>
      {open ? (
        <View style={styles.details}>
          <AppText style={styles.text}>
            {[booking.age ? tf('csAge', { n: booking.age }) : '', phone ? nf(phone) : ''].filter(Boolean).join(' · ')}
          </AppText>
          {summary ? <AppText style={styles.text}>{t('drReason')}: {summary}</AppText> : null}
          <View style={styles.actions}>
            {phone ? (
              <SmallButton label={t('drCallPatient')} icon="call-outline" onPress={() => Linking.openURL(`tel:${phone}`).catch(() => undefined)} />
            ) : null}
            {appointmentId ? (
              <ConfirmButton
                label={t('drCancelBooking')}
                confirmLabel={t('drCancelConfirm')}
                icon="close-circle-outline"
                disabled={busy}
                onConfirm={() => { void cancel(appointmentId); }}
              />
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.8 },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56 },
  serial: { minWidth: 46, paddingVertical: 4, borderRadius: 10, backgroundColor: colors.mint2, alignItems: 'center' },
  serialText: { color: colors.brand, fontSize: 13, fontWeight: '700' },
  name: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  details: { gap: 8, padding: 12, marginBottom: 10, borderRadius: 12, backgroundColor: colors.mint },
  text: { color: colors.text, fontSize: 13, lineHeight: 20 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});

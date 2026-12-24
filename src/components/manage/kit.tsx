import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import colors from '../../constants/colors';
import type { TranslationKey } from '../../constants/i18n';
import { useLanguage } from '../../context/LanguageContext';
import { ApiError } from '../../services/api';
import type { Localized } from '../../services/mock';
import { apiErrorText } from '../../utils/apiError';
import { toAsciiDigits } from '../../utils/format';
import { Chip, FormField } from '../form';
import { AppText, BiText, Card, FONT_FAMILIES, KanthaCard } from '../ui';

/** Server error codes of the Manage routes that have their own message in both languages. */
const ERROR_KEYS: Record<string, TranslationKey> = {
  phone_taken: 'mgErrPhoneTaken', phone_invalid: 'mgErrPhone', email_taken: 'mgErrEmailTaken', email_invalid: 'mgErrEmail',
  bmdc_taken: 'mgErrBmdcTaken', bmdc_invalid: 'mgErrBmdc', department_invalid: 'mgErrDepartment',
  schedule_too_long: 'mgErrSchedule', plate_taken: 'mgErrPlateTaken', plate_invalid: 'mgErrPlate',
  vehicle_on_trip: 'mgErrOnTrip', vehicle_type_mismatch: 'mgErrType', vehicle_not_available: 'mgErrVehicleBusy',
  request_not_waiting: 'mgErrRequestChanged', request_not_active: 'mgErrRequestChanged', hold_not_active: 'mgErrHoldGone',
  beds_over_total: 'mgErrBedsOver', login_exists: 'mgErrLoginExists', forbidden: 'mgErrForbidden',
};

export function manageErrorText(error: unknown, t: (key: TranslationKey) => string): string {
  if (error instanceof ApiError && error.kind === 'not_configured') return t('mgNeedsBackend');
  if (error instanceof ApiError && error.code && ERROR_KEYS[error.code]) return t(ERROR_KEYS[error.code]);
  if (error instanceof ApiError && error.status === 422) return t('mgErrInvalid');
  return apiErrorText(error, t);
}

export type Tone = 'primary' | 'secondary' | 'danger';

export function SmallButton({ label, onPress, tone = 'secondary', disabled = false, icon }: {
  label: string; onPress: () => void; tone?: Tone; disabled?: boolean; icon?: React.ComponentProps<typeof Ionicons>['name'];
}) {
  const fg = tone === 'primary' ? colors.surface : tone === 'danger' ? colors.danger : colors.brand;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.small, styles[tone], (pressed || disabled) && styles.pressed]}
    >
      {icon ? <Ionicons name={icon} size={14} color={fg} /> : null}
      <AppText style={[styles.smallText, { color: fg }]}>{label}</AppText>
    </Pressable>
  );
}

/** Asks for a second tap within 4 s before a change that is hard to notice (deactivate, cancel, release). */
export function ConfirmButton({ label, confirmLabel, onConfirm, tone = 'danger', disabled, icon }: {
  label: string; confirmLabel: string; onConfirm: () => void; tone?: Tone; disabled?: boolean;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const press = () => {
    if (armed) {
      setArmed(false);
      onConfirm();
      return;
    }
    setArmed(true);
    timer.current = setTimeout(() => setArmed(false), 4000);
  };
  return <SmallButton label={armed ? confirmLabel : label} onPress={press} tone={armed ? 'primary' : tone} disabled={disabled} icon={icon} />;
}

/** A labelled single-line input in the form style (Bangla label + small English line). */
export function Input({ label, value, onChange, placeholder, numeric = false, wide = false, autoCapitalize }: {
  label: Localized; value: string; onChange: (text: string) => void; placeholder?: string; numeric?: boolean; wide?: boolean;
  autoCapitalize?: 'none' | 'words' | 'characters';
}) {
  return (
    <View style={[styles.input, wide && styles.inputWide]}>
      <FormField label={label}>
        <TextInput
          accessibilityLabel={label.en}
          value={value}
          onChangeText={(text) => onChange(numeric ? toAsciiDigits(text).replace(/[^\d]/g, '') : text)}
          placeholder={placeholder}
          placeholderTextColor={colors.muted}
          keyboardType={numeric ? 'number-pad' : 'default'}
          autoCapitalize={autoCapitalize}
          style={styles.field}
        />
      </FormField>
    </View>
  );
}

/** Weekday chips in the Bangladesh week order (Saturday first). 0 = Sunday ... 6 = Saturday. */
const WEEK = [6, 0, 1, 2, 3, 4, 5];
const DAY_KEYS: TranslationKey[] = ['mgSun', 'mgMon', 'mgTue', 'mgWed', 'mgThu', 'mgFri', 'mgSat'];

export function dayName(day: number, t: (key: TranslationKey) => string) {
  return t(DAY_KEYS[day]);
}

export function DayPicker({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) {
  const { t, L } = useLanguage();
  return (
    <FormField label={L('mgDays')}>
      <View style={styles.chips}>
        {WEEK.map((day) => (
          <Chip
            key={day}
            label={t(DAY_KEYS[day])}
            active={value.includes(day)}
            onPress={() => onChange(value.includes(day) ? value.filter((d) => d !== day) : [...value, day].sort())}
          />
        ))}
      </View>
    </FormField>
  );
}

export function ChipRow<T extends string>({ label, options, value, onChange }: {
  label: Localized; options: { value: T; label: string }[]; value: T | ''; onChange: (value: T) => void;
}) {
  return (
    <FormField label={label}>
      <View style={styles.chips}>
        {options.map((o) => <Chip key={o.value} label={o.label} active={o.value === value} onPress={() => onChange(o.value)} />)}
      </View>
    </FormField>
  );
}

export function ErrorNote({ text }: { text: string }) {
  if (!text) return null;
  return (
    <View style={styles.error}>
      <Ionicons name="alert-circle-outline" size={18} color={colors.danger} />
      <AppText style={styles.errorText}>{text}</AppText>
    </View>
  );
}

export function SuccessNote({ text }: { text: string }) {
  if (!text) return null;
  return (
    <View style={styles.success}>
      <Ionicons name="checkmark-circle" size={18} color={colors.brand} />
      <AppText style={styles.successText}>{text}</AppText>
    </View>
  );
}

/**
 * A new login's one-time password: shown here once (the server keeps only a hash and never sends it again).
 * Selectable so the admin can copy it; it disappears when they tap Done or leave the screen.
 */
export function TempPasswordCard({ name, phone, password, onDone }: { name: string; phone: string; password: string; onDone: () => void }) {
  const { t, L, nf, tf } = useLanguage();
  return (
    <KanthaCard style={styles.temp}>
      <View style={styles.row}>
        <Ionicons name="key" size={20} color={colors.brand} />
        <BiText text={L('mgTempTitle')} style={styles.tempTitle} />
      </View>
      <AppText style={styles.meta}>{tf('mgTempFor', { name })}</AppText>
      <View style={styles.credentials}>
        <AppText style={styles.credLabel}>{t('mgLoginId')}</AppText>
        <AppText selectable style={styles.credValue}>{nf(phone)}</AppText>
        <AppText style={styles.credLabel}>{t('mgTempPassword')}</AppText>
        {/* The password itself is never translated or reformatted: digits stay as they are. */}
        <AppText selectable style={[styles.credValue, styles.mono]}>{password}</AppText>
      </View>
      <AppText style={styles.warnText}>{t('mgTempOnce')}</AppText>
      <SmallButton label={t('mgDone')} onPress={onDone} tone="primary" icon="checkmark" />
    </KanthaCard>
  );
}

export function StatusChip({ label, tone }: { label: string; tone: 'green' | 'grey' | 'red' | 'yellow' | 'blue' }) {
  const palette = {
    green: [colors.mint2, colors.brand], grey: [colors.grey, colors.muted], red: [colors.redSoft, colors.danger],
    yellow: [colors.yellow, colors.yellowText], blue: [colors.blue, colors.blueText],
  }[tone];
  return (
    <View style={[styles.status, { backgroundColor: palette[0] }]}>
      <AppText style={[styles.statusText, { color: palette[1] }]}>{label}</AppText>
    </View>
  );
}

export function PanelHead({ title, count, action }: { title: Localized; count?: number; action?: React.ReactNode }) {
  const { nf } = useLanguage();
  return (
    <View style={styles.head}>
      <BiText text={count === undefined ? title : { en: `${title.en} (${count})`, bn: `${title.bn} (${nf(count)})` }} style={styles.heading} />
      {action}
    </View>
  );
}

export function EmptyRow({ text }: { text: string }) {
  return (
    <Card style={styles.empty}>
      <Ionicons name="file-tray-outline" size={20} color={colors.muted} />
      <AppText style={styles.meta}>{text}</AppText>
    </Card>
  );
}

export const kit = StyleSheet.create({
  form: { gap: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  rowCard: { gap: 8 },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  flex: { flex: 1 },
  name: { color: colors.text, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  dim: { opacity: 0.6 },
  formTitle: { color: colors.brand, fontSize: 15, lineHeight: 22, fontWeight: '700' },
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
  heading: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  small: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 34, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1 },
  primary: { backgroundColor: colors.brand, borderColor: colors.brand },
  secondary: { backgroundColor: colors.surface, borderColor: colors.border },
  danger: { backgroundColor: colors.surface, borderColor: colors.danger },
  smallText: { fontSize: 12, fontWeight: '700' },
  pressed: { opacity: 0.6 },
  input: { flexGrow: 1, flexBasis: 200, minWidth: 160 },
  inputWide: { flexBasis: 320 },
  field: {
    minHeight: 44, borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12,
    backgroundColor: colors.surface, color: colors.text, fontSize: 14, fontFamily: FONT_FAMILIES.regular,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  error: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 12, backgroundColor: colors.redSoft },
  errorText: { flex: 1, color: colors.danger, fontSize: 13, lineHeight: 19 },
  success: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 12, backgroundColor: colors.mint2 },
  successText: { flex: 1, color: colors.brand, fontSize: 13, lineHeight: 19, fontWeight: '600' },
  temp: { gap: 10 },
  tempTitle: { color: colors.brand, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  credentials: { backgroundColor: colors.mint, borderRadius: 12, padding: 12, gap: 2 },
  credLabel: { color: colors.muted, fontSize: 11, lineHeight: 16 },
  credValue: { color: colors.text, fontSize: 18, lineHeight: 26, fontWeight: '700' },
  mono: { letterSpacing: 1 },
  warnText: { color: colors.yellowText, fontSize: 12, lineHeight: 18 },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  status: { borderRadius: 20, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  statusText: { fontSize: 11, fontWeight: '700' },
  empty: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});

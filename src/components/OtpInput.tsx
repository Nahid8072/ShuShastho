import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { useLanguage } from '../context/LanguageContext';
import { ApiError } from '../services/api';
import { apiErrorText } from '../utils/apiError';
import { toAsciiDigits } from '../utils/format';
import { AppText, FONT_FAMILIES } from './ui';

export const OTP_LENGTH = 6;

/** A failed send / verify of an SMS code, in the user's language. */
export function otpErrorText(error: unknown, t: (key: TranslationKey) => string): string {
  if (!(error instanceof ApiError)) return t('connectionError');
  const n = (key: string) => String(error.details[key] ?? '');
  switch (error.code) {
    case 'otp_wrong':
      return error.details.attemptsLeft !== undefined ? t('otpWrongLeft').replace('{n}', n('attemptsLeft')) : t('otpWrong');
    case 'otp_expired': return t('otpExpired');
    case 'otp_too_many': return t('otpTooMany');
    case 'otp_cooldown': return t('otpCooldown').replace('{n}', n('retryAfter'));
    case 'otp_limit': return t('otpLimit');
    case 'sms_failed': return t('otpSmsFailed');
    case 'otp_unavailable': return t('otpUnavailable');
    case 'otp_token_invalid': return t('otpVerifyExpired');
    case 'phone_invalid': return t('phoneInvalid');
    case 'identity_mismatch': return t('identityMismatch');
    case 'identity_locked': return t('identityLocked');
    default: return apiErrorText(error, t);
  }
}

/** TEMPORARY while SMS is paused: the code from the server, shown to the user, with a button to fill it in. */
export function OnScreenCode({ code, onFill }: { code: string; onFill: () => void }) {
  const { t, nf } = useLanguage();
  return (
    <View style={styles.screenCode}>
      <AppText style={styles.screenCodeTitle}>{t('otpOnScreenTitle')}</AppText>
      <AppText style={styles.screenCodeValue} selectable accessibilityLabel={code.split('').join(' ')}>{nf(code)}</AppText>
      <AppText style={styles.screenCodeNote}>{t('otpOnScreenNote')}</AppText>
      <Pressable accessibilityRole="button" onPress={onFill} hitSlop={8} style={styles.fill}>
        <AppText style={styles.fillText}>{t('otpFillIn')}</AppText>
      </Pressable>
    </View>
  );
}

/** "Resend in 0:45" counting down, then a "Resend code" link. `seconds` restarts the wait whenever it changes. */
export function ResendCode({ seconds, sentAt, onResend, busy = false }: {
  seconds: number;
  /** Time of the last send (Date.now()); a new value restarts the countdown. */
  sentAt: number;
  onResend: () => void;
  busy?: boolean;
}) {
  const { t, nf } = useLanguage();
  const [now, setNow] = useState(() => Date.now());
  const left = Math.max(0, Math.ceil((sentAt + seconds * 1000 - now) / 1000));
  useEffect(() => {
    if (left <= 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [left]);
  if (left > 0) {
    const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    return <AppText style={styles.resendWait}>{t('otpResendIn').replace('{time}', nf(time))}</AppText>;
  }
  return (
    <Pressable accessibilityRole="button" onPress={onResend} disabled={busy} hitSlop={8} style={styles.resend}>
      <AppText style={styles.resendText}>{busy ? '…' : t('otpResend')}</AppText>
    </Pressable>
  );
}

/** Six boxes over one invisible input: tapping a box focuses it. */
export function OtpInput({ value, onChange, label, error = false }: {
  value: string;
  onChange: (code: string) => void;
  label: string;
  error?: boolean;
}) {
  const { nf } = useLanguage();
  const complete = value.length === OTP_LENGTH;
  return (
    <View style={styles.boxes}>
      {Array.from({ length: OTP_LENGTH }, (_, i) => {
        const filled = i < value.length;
        const active = i === Math.min(value.length, OTP_LENGTH - 1) && !complete;
        return (
          <View key={i} style={[styles.box, filled && styles.boxFilled, active && styles.boxActive, error && styles.boxError]}>
            <AppText style={styles.boxText}>{filled ? nf(value[i]) : ''}</AppText>
          </View>
        );
      })}
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={(text) => onChange(toAsciiDigits(text).replace(/\D/g, '').slice(0, OTP_LENGTH))}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="sms-otp"
        maxLength={OTP_LENGTH}
        autoFocus
        caretHidden
        style={styles.hiddenInput}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  boxes: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  box: {
    flex: 1, maxWidth: 52, aspectRatio: 0.9, borderRadius: 12, borderWidth: 1, borderColor: colors.border,
    backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center',
  },
  boxFilled: { borderWidth: 1.5, borderColor: colors.brand },
  boxActive: { borderWidth: 2, borderColor: colors.brand },
  boxError: { borderColor: colors.danger },
  boxText: { color: colors.text, fontSize: 24, lineHeight: 34, fontWeight: '700' },
  screenCode: {
    alignItems: 'center', gap: 4, padding: 14, borderRadius: 16, borderWidth: 1.5, borderStyle: 'dashed',
    borderColor: colors.green2, backgroundColor: colors.mint,
  },
  screenCodeTitle: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  screenCodeValue: { color: colors.brand, fontSize: 30, lineHeight: 40, fontWeight: '700', letterSpacing: 6 },
  screenCodeNote: { color: colors.muted, fontSize: 11, lineHeight: 16, textAlign: 'center' },
  fill: { marginTop: 4, paddingHorizontal: 14, paddingVertical: 6, borderRadius: 20, backgroundColor: colors.mint2 },
  fillText: { color: colors.brand, fontSize: 13, fontWeight: '700' },
  resend: { alignSelf: 'center', padding: 6 },
  resendText: { color: colors.brand, fontSize: 14, fontWeight: '700' },
  resendWait: { alignSelf: 'center', color: colors.muted, fontSize: 13, padding: 6 },
  hiddenInput: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, opacity: 0.02, color: 'transparent', fontFamily: FONT_FAMILIES.regular },
});

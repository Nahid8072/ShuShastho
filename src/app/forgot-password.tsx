import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Alpana } from '../components/Alpana';
import { FormInput, PasswordInput } from '../components/form';
import { OnScreenCode, OTP_LENGTH, OtpInput, otpErrorText, ResendCode } from '../components/OtpInput';
import { MIN_PASSWORD } from '../components/ProfileFields';
import { ActionButton, AppScreen, AppText, BackButton, BiText, LanguagePill } from '../components/ui';
import colors from '../constants/colors';
import { useLanguage } from '../context/LanguageContext';
import { ApiError } from '../services/api';
import { resetPassword, sendCode, verifyCode } from '../services/data';
import { formatDobInput, toAsciiDigits } from '../utils/format';
import { goBack } from '../utils/navigation';

type Step = 'identify' | 'otp' | 'password';

/**
 * Forgot password: phone/email (+ name and birth date / age while SMS is paused) → a code for the account's phone
 * (shown on screen for now; by SMS later) → new password, saved with the verification token → back to Log in.
 */
export default function ForgotPasswordScreen() {
  const { t, L, nf } = useLanguage();
  const [step, setStep] = useState<Step>('identify');
  const [identifier, setIdentifier] = useState('');
  const [name, setName] = useState('');
  const [dob, setDob] = useState('');
  const [age, setAge] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<{ to: string; resendIn: number; at: number; code?: string } | null>(null);
  const [token, setToken] = useState('');

  const back = () => {
    setError('');
    setNotice('');
    if (step === 'otp') setStep('identify');
    // The code was used up by verifying: going back means asking for a new one.
    else if (step === 'password') { setToken(''); setCode(''); setStep('identify'); }
    else goBack('/login');
  };

  /** Send (or resend) the code to the account's phone. False when nothing was sent (error shown). */
  const requestCode = async (): Promise<boolean> => {
    if (busy || identifier.trim() === '') {
      if (identifier.trim() === '') setError(t('fpNotFound'));
      return false;
    }
    setBusy(true);
    try {
      const result = await sendCode('reset', identifier.trim(), { name: name.trim(), dob: toAsciiDigits(dob), age: toAsciiDigits(age) });
      if (!result) {
        setError(t('fpNotFound'));
        return false;
      }
      setSent({ to: result.to, resendIn: result.resendIn, at: Date.now(), code: result.code });
      setError('');
      return true;
    } catch (e) {
      setError(otpErrorText(e, t));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    if (await requestCode()) {
      setCode('');
      setNotice('');
      setStep('otp');
    }
  };

  const resend = async () => {
    setCode('');
    setNotice('');
    if (await requestCode()) setNotice(t('otpResent'));
  };

  const verify = async () => {
    if (busy || code.length < OTP_LENGTH) return;
    setBusy(true);
    try {
      setToken(await verifyCode('reset', identifier.trim(), code));
      setError('');
      setNotice('');
      setStep('password');
    } catch (e) {
      setError(otpErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (busy) return;
    if (password.length < MIN_PASSWORD) return setError(t('suPasswordShort'));
    if (password !== confirm) return setError(t('suPasswordMismatch'));
    setBusy(true);
    let changed: boolean;
    try {
      changed = await resetPassword(identifier.trim(), token, password);
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiError && e.code === 'otp_token_invalid') {
        // Took too long (or already used): verify the phone again.
        setToken('');
        setCode('');
        setStep('otp');
      }
      setError(otpErrorText(e, t));
      return;
    }
    if (!changed) {
      setBusy(false);
      setError(t('fpNotFound'));
      return;
    }
    router.replace({ pathname: '/login', params: { reset: '1' } });
  };

  const icon = step === 'password' ? 'lock-closed-outline' : step === 'otp' ? 'shield-checkmark-outline' : 'key-outline';
  const heading = step === 'otp' ? 'otpTitle' : step === 'password' ? 'fpNewPassword' : 'fpTitle';

  return (
    <AppScreen contentStyle={styles.content}>
      <View style={styles.alpana}><Alpana size={190} opacity={0.12} /></View>
      <View style={styles.topRow}>
        <BackButton onPress={back} />
        <LanguagePill />
      </View>

      <View style={styles.icon}><Ionicons name={icon} size={32} color={colors.brand} /></View>
      <BiText text={L(heading)} style={styles.heading} subStyle={styles.headingSub} />

      {step === 'identify' && (
        <>
          <AppText style={styles.subtitle}>{t('fpSubtitle')}</AppText>
          <FormInput
            label={L('loginIdentifier')}
            value={identifier}
            onChangeText={(text) => { setIdentifier(text); setError(''); }}
            placeholder={t('loginIdentifierHint')}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
          />
          <AppText style={styles.subtitle}>{t('fpIdentityNote')}</AppText>
          <FormInput label={L('pfFullName')} value={name} onChangeText={(text) => { setName(text); setError(''); }} autoCapitalize="words" />
          <View style={styles.row}>
            <View style={styles.flex}>
              <FormInput
                label={L('pfDob')}
                value={nf(dob)}
                onChangeText={(text) => { setDob(formatDobInput(text)); setError(''); }}
                keyboardType="number-pad"
                placeholder={t('pfDobHint')}
                maxLength={10}
              />
            </View>
            <View style={styles.ageBox}>
              <FormInput
                label={L('pfAge')}
                value={nf(age)}
                onChangeText={(text) => { setAge(toAsciiDigits(text).replace(/D/g, '').slice(0, 3)); setError(''); }}
                keyboardType="number-pad"
              />
            </View>
          </View>
          <AppText style={styles.hint}>{t('fpDobOrAge')}</AppText>
          {error ? <AppText style={styles.error}>{error}</AppText> : null}
          <ActionButton label={busy ? '…' : t('fpSendCode')} onPress={start} disabled={busy} />
        </>
      )}

      {step === 'otp' && (
        <>
          {sent?.code
            ? <OnScreenCode code={sent.code} onFill={() => { setCode(sent.code ?? ''); setError(''); }} />
            : sent ? <AppText style={styles.subtitle}>{t('otpSentTo').replace('{phone}', nf(sent.to))}</AppText> : null}
          <OtpInput value={code} onChange={(next) => { setCode(next); setError(''); setNotice(''); }} label={t('otpTitle')} error={!!error} />
          {error ? <AppText style={styles.error}>{error}</AppText> : null}
          {notice ? <AppText style={styles.notice}>{notice}</AppText> : null}
          <ActionButton label={busy ? '…' : t('otpVerify')} onPress={verify} disabled={busy || code.length < OTP_LENGTH} />
          {sent ? <ResendCode seconds={sent.resendIn} sentAt={sent.at} onResend={resend} busy={busy} /> : null}
        </>
      )}

      {step === 'password' && (
        <>
          <PasswordInput label={L('fpNewPasswordLabel')} value={password} onChangeText={(text) => { setPassword(text); setError(''); }} />
          <PasswordInput label={L('suConfirmPassword')} value={confirm} onChangeText={(text) => { setConfirm(text); setError(''); }} />
          {error ? <AppText style={styles.error}>{error}</AppText> : null}
          <ActionButton label={busy ? '…' : t('fpSave')} onPress={save} disabled={busy} />
        </>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 14, gap: 16 },
  alpana: { position: 'absolute', top: -40, right: -50 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  icon: { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.mint2, alignItems: 'center', justifyContent: 'center' },
  heading: { color: colors.brand, fontSize: 26, lineHeight: 38, fontWeight: '700' },
  headingSub: { color: colors.muted, fontSize: 15, lineHeight: 22 },
  subtitle: { color: colors.muted, fontSize: 13, lineHeight: 20 },
  error: { color: colors.danger, fontSize: 13, lineHeight: 19 },
  hint: { color: colors.muted, fontSize: 11, lineHeight: 16, marginTop: -8 },
  row: { flexDirection: 'row', gap: 10 },
  flex: { flex: 1 },
  ageBox: { width: 96 },
  notice: { color: colors.brand, fontSize: 13, lineHeight: 19 },
});

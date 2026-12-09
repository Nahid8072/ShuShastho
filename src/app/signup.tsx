import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { OnScreenCode, OTP_LENGTH, OtpInput, otpErrorText, ResendCode } from '../components/OtpInput';
import {
  BasicFields,
  DetailFields,
  toDraft,
  toProfile,
  validateBasic,
  validateDetails,
  type Draft,
  type Errors,
} from '../components/ProfileFields';
import { StepIndicator } from '../components/StepIndicator';
import { ActionButton, AppScreen, AppText, BiText, ScreenHeader } from '../components/ui';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { ROLE_META } from '../constants/roles';
import { EMPTY_PROFILE, Role, SIGNUP_ROLES, useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { AuthError, isTaken, sendCode, verifyCode } from '../services/data';
import { normalizePhone } from '../utils/format';
import { goBack } from '../utils/navigation';

const STEP_KEYS: TranslationKey[] = ['suStepRole', 'suStepBasic', 'suStepDetails', 'suStepVerify'];
const STEP = { role: 0, basic: 1, details: 2, verify: 3 } as const;

const ROLE_DESC: Record<string, TranslationKey> = {
  patient: 'suRoleDescPatient',
  doctor: 'suRoleDescDoctor',
  receptionist: 'suRoleDescReceptionist',
  pharmacist: 'suRoleDescPharmacist',
  hospitalAdmin: 'suRoleDescHospitalAdmin',
};

/**
 * Create account: role → basic info → role details → SMS code to the phone (server-verified; 123456 only in pure
 * demo mode) → account created with the verification token → that role's home.
 */
export default function SignupScreen() {
  const { t, L, nf } = useLanguage();
  const { signUp } = useAuth();
  // With a single sign-up role (patient) the role step is skipped.
  const singleRole = SIGNUP_ROLES.length === 1;
  const [step, setStep] = useState<number>(singleRole ? STEP.basic : STEP.role);
  const [draft, setDraft] = useState<Draft>(toDraft({ ...EMPTY_PROFILE, role: SIGNUP_ROLES[0] }));
  const [errors, setErrors] = useState<Errors>({});
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [notice, setNotice] = useState('');
  const [sendError, setSendError] = useState('');
  const [sent, setSent] = useState<{ to: string; resendIn: number; at: number; code?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // A verified, unspent token: lets "Verify & create" be retried after a network error without a new code.
  const token = useRef<string | null>(null);
  const phone = normalizePhone(draft.phone) ?? draft.phone;

  const patch = (changes: Partial<Draft>) => {
    if ('phone' in changes) {
      // A code or token belongs to the number it was sent to.
      setSent(null);
      token.current = null;
    }
    setDraft((current) => ({ ...current, ...changes }));
    setErrors((current) => {
      const next = { ...current };
      (Object.keys(changes) as (keyof Draft)[]).forEach((key) => delete next[key]);
      return next;
    });
  };

  const chooseRole = (role: Role) => {
    patch({ role });
    setStep(STEP.basic);
  };

  const back = () => {
    if (step === STEP.role || (singleRole && step === STEP.basic)) goBack('/splash');
    else setStep((current) => current - 1);
  };

  const nextFromBasic = async () => {
    const found = validateBasic(draft, t, true);
    if (Object.keys(found).length > 0) return setErrors(found);
    setBusy(true);
    const taken = await isTaken(normalizePhone(draft.phone) ?? draft.phone, draft.email);
    setBusy(false);
    if (taken) return setErrors(taken === 'phone_taken' ? { phone: t('suPhoneTaken') } : { email: t('suEmailTaken') });
    setStep(STEP.details);
  };

  /** Send (or resend) the SMS code. False when it could not be sent; the error is shown. */
  const requestCode = async (): Promise<boolean> => {
    setBusy(true);
    try {
      const result = await sendCode('signup', phone);
      if (!result) throw new Error('not sent');
      setSent({ to: result.to, resendIn: result.resendIn, at: Date.now(), code: result.code });
      token.current = null;
      return true;
    } catch (error) {
      if (error instanceof AuthError) {
        setStep(STEP.basic);
        setErrors({ phone: t('suPhoneTaken') });
      } else {
        const text = otpErrorText(error, t);
        setSendError(text);
        setCodeError(text);
      }
      return false;
    } finally {
      setBusy(false);
    }
  };

  const nextFromDetails = async () => {
    if (busy) return;
    const found = validateDetails(draft, t);
    if (Object.keys(found).length > 0) return setErrors(found);
    setSendError('');
    // Same number, code still valid: go back to it instead of sending another SMS.
    if (sent && sent.at + 5 * 60_000 > Date.now() && step !== STEP.verify) {
      setStep(STEP.verify);
      return;
    }
    if (await requestCode()) {
      setCode('');
      setCodeError('');
      setNotice('');
      setStep(STEP.verify);
    }
  };

  const resend = async () => {
    setCode('');
    setCodeError('');
    setNotice('');
    if (await requestCode()) setNotice(t('otpResent'));
  };

  const createAccount = async () => {
    if (busy || code.length < OTP_LENGTH) return;
    setBusy(true);
    setNotice('');
    if (!token.current) {
      try {
        token.current = await verifyCode('signup', phone, code);
      } catch (error) {
        setBusy(false);
        setCodeError(otpErrorText(error, t));
        return;
      }
    }
    const problem = await signUp(toProfile(draft), draft.password, token.current);
    // On success the session changes and the root layout opens the role's home.
    if (problem === 'verification_expired') {
      token.current = null;
      setBusy(false);
      setCode('');
      setCodeError(t('otpVerifyExpired'));
    } else if (problem === 'unavailable') {
      // Server unreachable or failed: no account was created. Stay on this step so the user can try again.
      setBusy(false);
      setCodeError(t('connectionError'));
    } else if (problem) {
      // The token was spent on this attempt: a new code is needed after fixing the phone / email.
      token.current = null;
      setSent(null);
      setBusy(false);
      setStep(STEP.basic);
      setErrors(problem === 'phone_taken' ? { phone: t('suPhoneTaken') } : { email: t('suEmailTaken') });
    }
  };

  const footer =
    step === STEP.basic ? <ActionButton label={busy ? '…' : t('bkNext')} onPress={nextFromBasic} disabled={busy} />
    : step === STEP.details ? <ActionButton label={busy ? '…' : t('bkNext')} onPress={nextFromDetails} disabled={busy} />
    : step === STEP.verify ? (
      <ActionButton label={busy ? '…' : t('suVerifyAndCreate')} onPress={createAccount} disabled={busy || code.length < OTP_LENGTH} />
    ) : undefined;

  return (
    <AppScreen
      header={
        <ScreenHeader title={L('suTitle')} onBack={back}>
          <StepIndicator steps={STEP_KEYS.map((key) => L(key))} current={step} />
        </ScreenHeader>
      }
      footer={footer ? <View style={styles.flex}>{footer}</View> : undefined}
      contentStyle={styles.content}
    >
      {step === STEP.role && (
        <>
          <BiText text={L('suChooseRole')} style={styles.title} />
          {SIGNUP_ROLES.map((role) => (
            <Pressable
              key={role}
              accessibilityRole="button"
              accessibilityState={{ selected: draft.role === role }}
              onPress={() => chooseRole(role)}
              style={({ pressed }) => [styles.roleCard, draft.role === role && styles.roleCardActive, pressed && styles.pressed]}
            >
              <View style={styles.roleIcon}><Ionicons name={ROLE_META[role].icon} size={24} color={colors.brand} /></View>
              <View style={styles.flex}>
                <BiText text={L(ROLE_META[role].label)} style={styles.roleName} subStyle={styles.roleSub} />
                <AppText style={styles.roleDesc}>{t(ROLE_DESC[role])}</AppText>
                {role !== 'patient' ? (
                  <View style={styles.approvalChip}>
                    <Ionicons name="shield-checkmark-outline" size={12} color={colors.yellowText} />
                    <AppText style={styles.approvalText}>{t('suNeedsApproval')}</AppText>
                  </View>
                ) : null}
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.brand} />
            </Pressable>
          ))}
        </>
      )}

      {step === STEP.basic && (
        <>
          <BiText text={L('suBasicTitle')} style={styles.title} />
          <BasicFields draft={draft} patch={patch} errors={errors} creating />
        </>
      )}

      {step === STEP.details && (
        <>
          <BiText text={L('suDetailsTitle')} style={styles.title} />
          <AppText style={styles.roleTag}>{t(ROLE_META[draft.role].label)}</AppText>
          {draft.role !== 'patient' ? <AppText style={styles.reviewNote}>{t('suStaffReviewNote')}</AppText> : null}
          <DetailFields draft={draft} patch={patch} errors={errors} />
          {sendError ? <AppText style={styles.error}>{sendError}</AppText> : null}
        </>
      )}

      {step === STEP.verify && (
        <>
          <View style={styles.shield}><Ionicons name="shield-checkmark-outline" size={34} color={colors.brand} /></View>
          <BiText text={L('suVerifyTitle')} style={styles.title} />
          {sent?.code
            ? <OnScreenCode code={sent.code} onFill={() => { setCode(sent.code ?? ''); setCodeError(''); }} />
            : <AppText style={styles.sent}>{t('otpSentTo').replace('{phone}', nf(sent?.to ?? phone))}</AppText>}
          <OtpInput value={code} onChange={(next) => { setCode(next); setCodeError(''); setNotice(''); }} label={t('otpTitle')} error={!!codeError} />
          {codeError ? <AppText style={styles.error}>{codeError}</AppText> : null}
          {notice ? <AppText style={styles.notice}>{notice}</AppText> : null}
          {sent ? <ResendCode seconds={sent.resendIn} sentAt={sent.at} onResend={resend} busy={busy} /> : null}
        </>
      )}

      {step === STEP.role && (
        <Pressable accessibilityRole="link" onPress={() => router.replace('/login')} hitSlop={8} style={styles.haveAccount}>
          <AppText style={styles.haveAccountText}>{t('suHaveAccount')} <AppText style={styles.haveAccountLink}>{t('logIn')}</AppText></AppText>
        </Pressable>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: 16, gap: 16 },
  pressed: { opacity: 0.85 },
  title: { color: colors.text, fontSize: 18, lineHeight: 26, fontWeight: '700' },
  roleCard: {
    flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 16, borderWidth: 1,
    borderColor: colors.border, backgroundColor: colors.surface,
  },
  roleCardActive: { borderColor: colors.brand, borderWidth: 2, backgroundColor: colors.mint },
  roleIcon: { width: 46, height: 46, borderRadius: 14, backgroundColor: colors.mint2, alignItems: 'center', justifyContent: 'center' },
  roleName: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  roleSub: { fontSize: 10, lineHeight: 14 },
  roleDesc: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  approvalChip: {
    flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', marginTop: 4,
    backgroundColor: colors.yellow, borderRadius: 20, paddingHorizontal: 8, paddingVertical: 2,
  },
  approvalText: { color: colors.yellowText, fontSize: 10, lineHeight: 14, fontWeight: '600' },
  reviewNote: { color: colors.yellowText, backgroundColor: colors.yellow, borderRadius: 12, padding: 10, fontSize: 12, lineHeight: 18 },
  roleTag: { alignSelf: 'flex-start', color: colors.brand, backgroundColor: colors.mint2, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 4, fontSize: 12, fontWeight: '700' },
  shield: { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.mint2, alignItems: 'center', justifyContent: 'center' },
  sent: { color: colors.text, fontSize: 13, lineHeight: 20 },
  error: { color: colors.danger, fontSize: 13, lineHeight: 19 },
  notice: { color: colors.brand, fontSize: 13, lineHeight: 19 },
  haveAccount: { alignSelf: 'center', padding: 6 },
  haveAccountText: { color: colors.muted, fontSize: 14 },
  haveAccountLink: { color: colors.brand, fontWeight: '700' },
});

import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { PasswordInput } from './form';
import { MIN_PASSWORD } from './ProfileFields';
import { ActionButton, AppText } from './ui';

/**
 * Current password, then the new one twice. `firstLogin`: a login the hospital admin created still has its one-time
 * password; the "current" field is that temporary password, and on success the account opens normally.
 */
export function ChangePasswordForm({ firstLogin = false, onDone }: { firstLogin?: boolean; onDone: () => void }) {
  const { t, L } = useLanguage();
  const { changePassword, refreshProfile } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (busy) return;
    if (next.length < MIN_PASSWORD) return setError(t('suPasswordShort'));
    if (next !== confirm) return setError(t('suPasswordMismatch'));
    if (next === current) return setError(t('cpSame'));
    setBusy(true);
    let ok: boolean;
    try {
      ok = await changePassword(current, next);
      // The server has cleared the one-time password: reading the profile again opens the role's home.
      if (ok && firstLogin) await refreshProfile();
    } catch {
      setBusy(false);
      return setError(t('connectionError'));
    }
    setBusy(false);
    if (!ok) return setError(t(firstLogin ? 'flWrongTemp' : 'cpWrongCurrent'));
    setError('');
    setDone(true);
  };

  const edit = (setter: (value: string) => void) => (text: string) => {
    setter(text);
    setError('');
  };

  if (done) {
    return (
      <View style={styles.wrap}>
        <View style={styles.success}>
          <Ionicons name="checkmark-circle" size={22} color={colors.brand} />
          <AppText style={styles.successText}>{t('cpDone')}</AppText>
        </View>
        {firstLogin ? null : <ActionButton label={t('goBack')} onPress={onDone} />}
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <PasswordInput label={L(firstLogin ? 'flTempPassword' : 'cpCurrent')} value={current} onChangeText={edit(setCurrent)} />
      <PasswordInput label={L('cpNew')} value={next} onChangeText={edit(setNext)} />
      <PasswordInput label={L('suConfirmPassword')} value={confirm} onChangeText={edit(setConfirm)} onSubmitEditing={save} returnKeyType="go" />
      {error ? (
        <View style={styles.errorBox}>
          <Ionicons name="alert-circle-outline" size={20} color={colors.danger} />
          <AppText style={styles.errorText}>{error}</AppText>
        </View>
      ) : null}
      <ActionButton label={busy ? '…' : t('cpSave')} onPress={save} disabled={busy} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 16 },
  success: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 14, backgroundColor: colors.mint2 },
  successText: { flex: 1, color: colors.brand, fontSize: 14, lineHeight: 21, fontWeight: '600' },
  errorBox: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12, backgroundColor: colors.redSoft },
  errorText: { flex: 1, color: colors.danger, fontSize: 13, lineHeight: 20 },
});

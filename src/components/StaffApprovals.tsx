import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import { ROLE_META } from '../constants/roles';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { usePoll } from '../hooks/usePolling';
import { useCatalog } from '../services/catalog';
import { decideStaff, listPendingStaff, type PendingStaff } from '../services/data';
import { apiErrorText } from '../utils/apiError';
import { AppText, BiText, Card } from './ui';

export type PendingStaffState = {
  items: PendingStaff[] | null;
  error: string;
  busy: string;
  decide: (phone: string, approve: boolean) => Promise<void>;
};

/** Staff sign-ups waiting for this admin (super admin: everyone; hospital admin: their hospital's doctors and desk). */
export function usePendingStaff(): PendingStaffState {
  const { t } = useLanguage();
  const { profile } = useAuth();
  const [items, setItems] = useState<PendingStaff[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const inFlight = useRef(false);

  const load = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    listPendingStaff(profile)
      .then((next) => {
        setItems(next);
        setError('');
      })
      .catch((e) => setError(apiErrorText(e, t)))
      .finally(() => {
        inFlight.current = false;
      });
  }, [profile, t]);
  usePoll(load, 15_000);

  const decide = useCallback(async (phone: string, approve: boolean) => {
    setBusy(phone);
    try {
      await decideStaff(profile, phone, approve);
      setItems((current) => (current ?? []).filter((item) => item.phone !== phone));
      setError('');
    } catch (e) {
      setError(apiErrorText(e, t));
    } finally {
      setBusy('');
    }
  }, [profile, t]);

  return { items, error, busy, decide };
}

/** Approvals list with Approve / Reject. `scope` says whose requests this admin sees. */
export function StaffApprovals({ state, scope }: { state: PendingStaffState; scope: 'hospital' | 'all' }) {
  const { t, L, nf, language } = useLanguage();
  const catalog = useCatalog();
  const { items, error, busy, decide } = state;

  return (
    <View style={styles.wrap}>
      <BiText text={L('stTitle')} style={styles.heading} />
      <AppText style={styles.note}>{t(scope === 'hospital' ? 'stScopeHospital' : 'stScopeAll')}</AppText>
      {error ? <Card style={styles.warn}><AppText style={styles.warnText}>{error}</AppText></Card> : null}
      <Card style={styles.list}>
        {items !== null && items.length === 0 ? (
          <View style={styles.empty}>
            <Ionicons name="checkmark-done-outline" size={22} color={colors.muted} />
            <AppText style={styles.meta}>{t('stEmpty')}</AppText>
          </View>
        ) : null}
        {(items ?? []).map((item, index) => {
          const department = catalog.departments.find((d) => d.id === item.departmentId)?.name[language];
          const hospital = catalog.hospitals.find((h) => h.id === item.hospitalId)?.name[language] || item.hospitalName[language];
          const facts = [
            item.bmdc ? `${t('pfBmdc')} ${nf(item.bmdc)}` : '',
            department ?? '',
            item.staffId ? `${t('suStaffId')} ${nf(item.staffId)}` : '',
            item.designation,
          ].filter(Boolean);
          const deciding = busy === item.phone;
          return (
            <View key={item.phone} style={[styles.row, index > 0 && styles.divider]}>
              <View style={styles.rowTop}>
                <View style={styles.icon}><Ionicons name={ROLE_META[item.role].icon} size={20} color={colors.brand} /></View>
                <View style={styles.flex}>
                  <AppText style={styles.name}>{item.name}</AppText>
                  <AppText style={styles.meta}>{[t(ROLE_META[item.role].label), nf(item.phone)].join(' · ')}</AppText>
                  {facts.length > 0 ? <AppText style={styles.meta}>{facts.join(' · ')}</AppText> : null}
                  {hospital ? <AppText style={styles.meta} numberOfLines={1}>{hospital}</AppText> : null}
                </View>
              </View>
              <View style={styles.actions}>
                <SmallButton label={t('saApprove')} onPress={() => decide(item.phone, true)} disabled={deciding} primary />
                <SmallButton label={t('stReject')} onPress={() => decide(item.phone, false)} disabled={deciding} />
              </View>
            </View>
          );
        })}
      </Card>
    </View>
  );
}

function SmallButton({ label, onPress, disabled, primary = false }: { label: string; onPress: () => void; disabled?: boolean; primary?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.small, primary ? styles.smallPrimary : styles.smallDanger, (pressed || disabled) && styles.pressed]}
    >
      <AppText style={[styles.smallText, primary ? styles.smallTextPrimary : styles.smallTextDanger]}>{label}</AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  wrap: { gap: 8 },
  heading: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  note: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  list: { paddingVertical: 4 },
  empty: { alignItems: 'center', gap: 6, paddingVertical: 18 },
  row: { paddingVertical: 12, gap: 10 },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  icon: { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.mint2, alignItems: 'center', justifyContent: 'center' },
  name: { color: colors.text, fontSize: 14, lineHeight: 20, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  actions: { flexDirection: 'row', gap: 8, paddingLeft: 50 },
  small: { minHeight: 36, paddingHorizontal: 16, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  smallPrimary: { backgroundColor: colors.brand, borderColor: colors.brand },
  smallDanger: { backgroundColor: colors.surface, borderColor: colors.danger },
  smallText: { fontSize: 12, fontWeight: '700' },
  smallTextPrimary: { color: colors.surface },
  smallTextDanger: { color: colors.danger },
  pressed: { opacity: 0.7 },
  warn: { backgroundColor: colors.yellow, borderColor: colors.yellow },
  warnText: { color: colors.yellowText, fontSize: 13, lineHeight: 19 },
});

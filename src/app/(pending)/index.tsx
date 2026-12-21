import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { StaffFooter } from '../../components/StaffFooter';
import { ActionButton, AppScreen, AppText, BiText, Card, KanthaCard, ScreenHeader } from '../../components/ui';
import colors from '../../constants/colors';
import type { TranslationKey } from '../../constants/i18n';
import { ROLE_META } from '../../constants/roles';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePoll } from '../../hooks/usePolling';
import { isBackendConfigured } from '../../services/api';
import { useCatalog } from '../../services/catalog';
import { apiErrorText } from '../../utils/apiError';

/**
 * Home of a self-registered staff account until an admin approves it: status, the details they submitted,
 * who approves them, "Check status". No queue, patients or orders are loaded here.
 */
export default function PendingApprovalScreen() {
  const { t, tf, L, nf, language } = useLanguage();
  const { profile, refreshProfile } = useAuth();
  const catalog = useCatalog();
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState('');

  const check = useCallback(async (manual: boolean) => {
    if (manual) setChecking(true);
    try {
      // On approval the root layout swaps this screen for the role's dashboard.
      await refreshProfile();
      if (manual) setMessage(t('apStillPending'));
    } catch (e) {
      if (manual) setMessage(apiErrorText(e, t));
    } finally {
      if (manual) setChecking(false);
    }
  }, [refreshProfile, t]);
  // Check by itself now and then, so approval opens the dashboard without a tap.
  usePoll(useCallback(() => { check(false); }, [check]), 20_000);

  if (!profile) return null;
  const rejected = profile.approval === 'rejected';
  const roleLabel = t(ROLE_META[profile.role].label);
  const department = catalog.departments.find((d) => d.id === profile.departmentId)?.name[language];
  const hospital = catalog.hospitals.find((h) => h.id === profile.hospitalId)?.name[language];

  const rows: [TranslationKey, string][] = [
    ['apRole', roleLabel],
    ['pfFullName', profile.name],
    ['mobileNumber', nf(profile.phone)],
    ['pfBmdc', nf(profile.bmdc)],
    ['suDepartment', department ?? ''],
    ['suHospital', hospital ?? ''],
    ['suOrganization', hospital ? '' : profile.organization],
    ['suStaffId', nf(profile.staffId)],
    ['suDesignation', profile.designation],
  ];
  const approver: TranslationKey = profile.role === 'doctor' || profile.role === 'receptionist' ? 'apWhoHospital' : 'apWhoPlatform';

  return (
    <AppScreen
      header={<ScreenHeader title={L('apTitle')} extra={profile.name} />}
      contentStyle={styles.content}
      footer={<StaffFooter assistant={false} />}
    >
      <KanthaCard style={styles.status}>
        <View style={[styles.badge, rejected && styles.badgeRejected]}>
          <Ionicons name={rejected ? 'close-circle-outline' : 'hourglass-outline'} size={34} color={rejected ? colors.danger : colors.brand} />
        </View>
        <BiText text={L(rejected ? 'apRejectedHeading' : 'apPendingHeading')} style={styles.heading} />
        <AppText style={styles.body}>
          {rejected ? t('apRejectedBody') : tf('apPendingBody', { role: roleLabel })}
        </AppText>
        <View style={[styles.chip, rejected ? styles.chipRejected : styles.chipPending]}>
          <AppText style={[styles.chipText, rejected ? styles.chipTextRejected : styles.chipTextPending]}>
            {t(rejected ? 'apStatusRejected' : 'apStatusPending')}
          </AppText>
        </View>
      </KanthaCard>

      {!rejected ? (
        <>
          <Card style={styles.who}>
            <Ionicons name="shield-checkmark-outline" size={20} color={colors.brand} />
            <AppText style={styles.whoText}>{t(approver)}</AppText>
          </Card>
          <ActionButton label={checking ? '…' : t('apCheckAgain')} onPress={() => check(true)} disabled={checking} />
          {message ? <AppText style={styles.message}>{message}</AppText> : null}
        </>
      ) : null}

      <BiText text={L('apSubmitted')} style={styles.section} />
      <Card style={styles.details}>
        {rows.filter(([, value]) => value.trim() !== '').map(([label, value], index) => (
          <View key={label} style={[styles.row, index > 0 && styles.divider]}>
            <AppText style={styles.label}>{t(label)}</AppText>
            <AppText style={styles.value}>{value}</AppText>
          </View>
        ))}
      </Card>

      {!isBackendConfigured() ? <AppText style={styles.demo}>{t('apDemoHint')}</AppText> : null}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 16, gap: 14 },
  status: { alignItems: 'center', gap: 10, paddingVertical: 20 },
  badge: { width: 68, height: 68, borderRadius: 34, backgroundColor: colors.mint2, alignItems: 'center', justifyContent: 'center' },
  badgeRejected: { backgroundColor: colors.redSoft },
  heading: { color: colors.text, fontSize: 18, lineHeight: 26, fontWeight: '700', textAlign: 'center' },
  body: { color: colors.muted, fontSize: 13, lineHeight: 20, textAlign: 'center' },
  chip: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: 20 },
  chipPending: { backgroundColor: colors.yellow },
  chipRejected: { backgroundColor: colors.redSoft },
  chipText: { fontSize: 12, fontWeight: '700' },
  chipTextPending: { color: colors.yellowText },
  chipTextRejected: { color: colors.danger },
  who: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.mint },
  whoText: { flex: 1, color: colors.text, fontSize: 13, lineHeight: 20 },
  message: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center' },
  section: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  details: { paddingVertical: 4 },
  row: { flexDirection: 'row', gap: 12, paddingVertical: 10 },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  label: { flex: 1, color: colors.muted, fontSize: 13, lineHeight: 19 },
  value: { flex: 1.4, color: colors.text, fontSize: 13, lineHeight: 19, fontWeight: '600', textAlign: 'right' },
  demo: { color: colors.muted, fontSize: 11, lineHeight: 16, textAlign: 'center' },
});

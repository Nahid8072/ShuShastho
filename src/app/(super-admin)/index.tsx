import { router } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { QuickActions, RoleWelcome, useSectionScroll } from '../../components/RoleDashboard';
import { StaffApprovals, usePendingStaff } from '../../components/StaffApprovals';
import { StaffFooter } from '../../components/StaffFooter';
import { AppScreen, AppText, BiText, Card, ScreenHeader } from '../../components/ui';
import colors from '../../constants/colors';
import { useLanguage } from '../../context/LanguageContext';
import { usePoll } from '../../hooks/usePolling';
import { approveHospital, fetchAdminOverview, type AdminOverview } from '../../services/care';
import { apiErrorText } from '../../utils/apiError';

/**
 * Super admin dashboard (web): platform totals and hospital approvals, counted live from the database
 * (GET /v1/admin/overview). Only pure demo mode (no backend) shows the fictional demo figures.
 */
export default function SuperAdminScreen() {
  const { t, tf, L, nf, language } = useLanguage();
  const pending = usePendingStaff();
  const { scrollRef, mark, scrollTo } = useSectionScroll();
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [error, setError] = useState('');
  const [approving, setApproving] = useState('');

  const load = useCallback(() => {
    fetchAdminOverview()
      .then((next) => {
        setOverview(next);
        setError('');
      })
      .catch((e) => setError(apiErrorText(e, t)));
  }, [t]);
  usePoll(load, 30_000);

  async function approve(id: string) {
    setApproving(id);
    try {
      setOverview(await approveHospital(id));
      setError('');
    } catch (e) {
      setError(apiErrorText(e, t));
    } finally {
      setApproving('');
    }
  }

  const totals = overview?.totals;
  const hospitalsToApprove = (overview?.hospitals ?? []).filter((h) => !h.approved).length;

  return (
    <AppScreen
      header={<ScreenHeader title={L('destSuperAdmin')} />}
      contentStyle={styles.content}
      scrollRef={scrollRef}
      footer={<StaffFooter />}
    >
      <RoleWelcome />
      <QuickActions
        actions={[
          { key: 'approvals', icon: 'shield-checkmark-outline', label: t('stTitle'), onPress: () => scrollTo('approvals'), count: pending.items?.length ?? 0, alert: true },
          { key: 'hospitals', icon: 'business-outline', label: t('qaPendingHospitals'), onPress: () => scrollTo('hospitals'), count: hospitalsToApprove, alert: true },
          { key: 'profile', icon: 'person-circle-outline', label: t('myProfile'), onPress: () => router.push('/my-profile') },
        ]}
      />

      {error ? <Card style={styles.warn}><AppText style={styles.warnText}>{t('saLoadError')} {error}</AppText></Card> : null}
      {!overview && !error ? <ActivityIndicator color={colors.brand} /> : null}

      {totals ? (
        <View style={styles.grid}>
          <Kpi label={t('saHospitals')} value={nf(totals.hospitals)} bg={colors.mint2} fg={colors.brand} />
          <Kpi label={t('saDoctors')} value={nf(totals.doctors)} bg={colors.blue} fg={colors.blueText} />
          <Kpi label={t('saPatients')} value={nf(totals.patients.toLocaleString('en-US'))} bg={colors.pink} fg={colors.pinkText} />
          <Kpi label={t('saAiChats')} value={nf(totals.aiChatsToday)} bg={colors.yellow} fg={colors.yellowText} />
        </View>
      ) : null}

      <View onLayout={mark('approvals')}>
        <StaffApprovals state={pending} scope="all" />
      </View>

      <View onLayout={mark('hospitals')}><BiText text={L('saHospitals')} style={styles.heading} /></View>
      <Card style={styles.table}>
        {(overview?.hospitals ?? []).map((hospital, index) => {
          const ok = hospital.approved;
          return (
            <View key={hospital.id} style={[styles.row, index > 0 && styles.divider]}>
              <View style={styles.flex}>
                <AppText style={styles.name}>{hospital.name[language]}</AppText>
                <AppText style={styles.meta}>
                  {tf('saDoctorsCount', { n: nf(hospital.doctors) })} · {tf('saPatientsToday', { n: nf(hospital.patientsToday) })}
                </AppText>
              </View>
              <View style={[styles.chip, { backgroundColor: ok ? colors.mint2 : colors.yellow }]}>
                <AppText style={[styles.chipText, { color: ok ? colors.brand : colors.yellowText }]}>
                  {t(ok ? 'saActive' : 'saPending')}
                </AppText>
              </View>
              {!ok ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={approving === hospital.id}
                  onPress={() => approve(hospital.id)}
                  style={({ pressed }) => [styles.approve, (pressed || approving === hospital.id) && styles.pressed]}
                >
                  <AppText style={styles.approveText}>{t('saApprove')}</AppText>
                </Pressable>
              ) : null}
            </View>
          );
        })}
      </Card>
    </AppScreen>
  );
}

function Kpi({ label, value, bg, fg }: { label: string; value: string; bg: string; fg: string }) {
  return (
    <View style={[styles.kpi, { backgroundColor: bg }]}>
      <AppText style={[styles.kpiValue, { color: fg }]}>{value}</AppText>
      <AppText style={styles.kpiLabel}>{label}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingTop: 16, gap: 14, width: '100%', maxWidth: 960, alignSelf: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpi: { flexGrow: 1, flexBasis: 170, borderRadius: 16, paddingVertical: 16, paddingHorizontal: 14, gap: 2 },
  kpiValue: { fontSize: 28, lineHeight: 38, fontWeight: '700' },
  kpiLabel: { color: colors.muted, fontSize: 12 },
  heading: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  table: { paddingVertical: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 60, paddingVertical: 6 },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  name: { color: colors.text, fontSize: 14, lineHeight: 20, fontWeight: '600' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  chip: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 20 },
  chipText: { fontSize: 11, fontWeight: '600' },
  approve: { backgroundColor: colors.brand, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8 },
  approveText: { color: colors.surface, fontSize: 12, fontWeight: '700' },
  pressed: { opacity: 0.8 },
  warn: { backgroundColor: colors.yellow, borderColor: colors.yellow },
  warnText: { color: colors.yellowText, fontSize: 13, lineHeight: 19 },
});

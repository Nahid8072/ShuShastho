import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { AiSummary } from '../../components/AiSummary';
import { StaffFooter } from '../../components/StaffFooter';
import { ActionButton, AppScreen, AppText, BiText, Card, KanthaCard, ScreenHeader } from '../../components/ui';
import colors from '../../constants/colors';
import { useAuth } from '../../context/AuthContext';
import { useDesk } from '../../context/DeskContext';
import { useLanguage } from '../../context/LanguageContext';
import { EmergencyAlerts } from '../../components/EmergencyAlerts';
import { useQueuePoll } from '../../hooks/usePolling';
import { isBackendConfigured } from '../../services/api';
import { UrgentBadge } from '../../components/UrgentPicker';
import { StaffDoctorPicker, useWorkplaceName } from '../../components/StaffDoctorPicker';

/** Doctor's "today" screen: who is with the doctor, who is next (with AI pre-visit summary), Call next. */
export default function DoctorQueueScreen() {
  const { t, tf, L, nf, language } = useLanguage();
  const { session } = useAuth();
  const desk = useDesk();
  const workplace = useWorkplaceName();
  useQueuePoll();

  // In calling order: urgent patients first, then by serial (serial numbers never change).
  const waiting = desk.patients
    .filter((p) => p.status === 'waiting')
    .sort((a, b) => Number(b.priority) - Number(a.priority) || a.serial - b.serial);
  const seen = desk.patients.filter((p) => p.status === 'done').length;
  // Booked for today but not checked in yet: shown so the doctor knows who is expected.
  const booked = desk.patients.filter((p) => p.status === 'notArrived');
  const focus = desk.serving ?? desk.nextCallable;

  const open = (serial: number) => router.push({ pathname: '/consult', params: { serial: String(serial) } });
  const callNext = () => {
    const called = desk.callNext();
    if (called) open(called.serial);
  };

  return (
    <AppScreen
      header={<ScreenHeader title={L('destDoctor')} extra={[workplace, session?.name[language]].filter(Boolean).join(' · ')} />}
      contentStyle={styles.content}
      footer={<StaffFooter />}
    >
      <EmergencyAlerts />
      <StaffDoctorPicker />

      <View style={styles.stats}>
        <Stat label={t('areaWaiting')} value={nf(waiting.length)} />
        <Stat label={t('areaNotArrived')} value={nf(booked.length)} />
        <Stat label={t('areaSeen')} value={nf(seen)} />
      </View>

      {focus ? (
        <KanthaCard style={styles.focus}>
          <AppText style={styles.eyebrow}>{t(desk.serving ? 'drNowConsulting' : 'drNextUp')}</AppText>
          <View style={styles.focusTop}>
            <View style={styles.serial}><AppText style={styles.serialText}>#{nf(focus.serial)}</AppText></View>
            <View style={styles.flex}>
              <AppText style={styles.name}>{focus.name[language]}</AppText>
              <AppText style={styles.meta}>{tf('csAge', { n: focus.age })}</AppText>
            </View>
            {focus.priority ? <UrgentBadge reason={focus.priorityReason} /> : null}
          </View>
          <AiSummary summary={focus.summary} />
          {desk.serving
            ? <ActionButton label={t('drOpenConsult')} onPress={() => open(focus.serial)} />
            : <ActionButton label={t('drCallNext')} onPress={callNext} />}
        </KanthaCard>
      ) : (
        <Card style={styles.empty}>
          <Ionicons name="people-outline" size={26} color={colors.muted} />
          <AppText style={styles.meta}>{t('drNoWaiting')}</AppText>
        </Card>
      )}

      <BiText text={L('drWaitingList')} style={styles.heading} />
      <Card style={styles.list}>
        {waiting.length === 0 ? <AppText style={[styles.meta, styles.pad]}>{t('drNoWaiting')}</AppText> : null}
        {waiting.map((patient, index) => (
          <View key={patient.serial} style={[styles.row, index > 0 && styles.divider]}>
            <View style={styles.serial}><AppText style={styles.serialText}>#{nf(patient.serial)}</AppText></View>
            <View style={styles.flex}>
              <AppText style={styles.name}>{patient.name[language]}</AppText>
              <AppText style={styles.meta} numberOfLines={1}>{patient.summary[language]}</AppText>
            </View>
            {patient.priority ? <UrgentBadge reason={patient.priorityReason} /> : null}
          </View>
        ))}
      </Card>

      {booked.length > 0 ? (
        <>
          <BiText text={L('drBookedList')} style={styles.heading} />
          <AppText style={styles.meta}>{t('drBookedHint')}</AppText>
          <Card style={styles.list}>
            {booked.map((patient, index) => (
              <View key={patient.serial} style={[styles.row, index > 0 && styles.divider]}>
                <View style={[styles.serial, styles.serialMuted]}><AppText style={styles.serialTextMuted}>#{nf(patient.serial)}</AppText></View>
                <View style={styles.flex}>
                  <AppText style={styles.name}>{patient.name[language]}</AppText>
                  <AppText style={styles.meta} numberOfLines={1}>{patient.summary[language]}</AppText>
                </View>
              </View>
            ))}
          </Card>
        </>
      ) : null}

      {/* Visiting days, times and fee: saved on the server, so needs a backend. */}
      {isBackendConfigured() ? (
        <ActionButton label={t('schLink')} onPress={() => router.push('/schedule')} variant="secondary" />
      ) : null}
    </AppScreen>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <AppText style={styles.statValue}>{value}</AppText>
      <AppText style={styles.statLabel}>{label}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingTop: 16, gap: 14 },
  stats: { flexDirection: 'row', gap: 10 },
  stat: { flex: 1, backgroundColor: colors.mint2, borderRadius: 16, padding: 14, alignItems: 'center' },
  statValue: { color: colors.brand, fontSize: 26, lineHeight: 36, fontWeight: '700' },
  statLabel: { color: colors.muted, fontSize: 12 },
  focus: { gap: 12 },
  eyebrow: { color: colors.green2, fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  focusTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  serial: { minWidth: 46, paddingVertical: 4, borderRadius: 10, backgroundColor: colors.mint2, alignItems: 'center' },
  serialText: { color: colors.brand, fontSize: 13, fontWeight: '700' },
  serialMuted: { backgroundColor: colors.grey },
  serialTextMuted: { color: colors.muted, fontSize: 13, fontWeight: '700' },
  name: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  empty: { alignItems: 'center', gap: 6, paddingVertical: 22 },
  heading: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  list: { paddingVertical: 4 },
  pad: { paddingVertical: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56 },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
});

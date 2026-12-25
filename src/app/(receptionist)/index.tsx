import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AmbulanceRequests } from '../../components/AmbulanceRequests';
import { EmergencyAlerts } from '../../components/EmergencyAlerts';
import { MassEmergencyDesk } from '../../components/MassEmergencyDesk';
import { EmergencyBedBookings } from '../../components/EmergencyBedBookings';
import { QuickActions, RoleWelcome, useSectionScroll } from '../../components/RoleDashboard';
import { StaffFooter } from '../../components/StaffFooter';
import { AppScreen, AppText, BiText, Card, ErrorRetry, ScreenHeader } from '../../components/ui';
import { STAFF_QUEUE_POLL_MS } from '../../constants/clinical';
import colors from '../../constants/colors';
import type { TranslationKey } from '../../constants/i18n';
import { DeskPatient, useDesk, VisitStatus } from '../../context/DeskContext';
import { useLanguage } from '../../context/LanguageContext';
import { useQueuePoll } from '../../hooks/usePolling';
import { StaffDoctorPicker, useWorkplaceName } from '../../components/StaffDoctorPicker';
import { UrgentBadge, UrgentPicker } from '../../components/UrgentPicker';
import { isBackendConfigured, type UrgentReason } from '../../services/api';
import { UpcomingSection, useUpcomingBookings } from '../../components/UpcomingBookings';
import { apiErrorText } from '../../utils/apiError';

const STATUS_STYLE: Record<VisitStatus, { label: TranslationKey; bg: string; fg: string }> = {
  done: { label: 'fdDone', bg: colors.grey, fg: colors.muted },
  serving: { label: 'fdWithDoctor', bg: colors.brand, fg: colors.surface },
  waiting: { label: 'areaWaiting', bg: colors.mint2, fg: colors.brand },
  noShow: { label: 'fdNoShow', bg: colors.redSoft, fg: colors.danger },
};

type Filter = 'all' | 'waiting' | 'urgent' | 'noShow';

const FILTERS: Record<Filter, (p: DeskPatient) => boolean> = {
  all: () => true,
  waiting: (p) => p.status === 'waiting',
  urgent: (p) => p.status === 'waiting' && p.priority,
  noShow: (p) => p.status === 'noShow',
};

/**
 * Receptionist home. Booked patients join the doctor's line by themselves (no check-in); the desk sees the
 * queue and handles the exceptions: emergency alerts (SOS / AI red flags), urgent priority, walk-ins,
 * no-show / restore.
 */
export default function FrontDeskScreen() {
  const { t, L } = useLanguage();
  const desk = useDesk();
  const workplace = useWorkplaceName();
  const { scrollRef, mark, scrollTo } = useSectionScroll();
  const upcoming = useUpcomingBookings();
  const [filter, setFilter] = useState<Filter>('all');
  useQueuePoll(STAFF_QUEUE_POLL_MS);
  const queueError = desk.loadError ? `${t('queueLoadFailed')} ${apiErrorText(desk.loadError, t)}` : '';
  const shown = desk.patients.filter(FILTERS[filter]);
  // Tapping the active filter again shows everyone.
  const pick = (next: Filter) => setFilter((current) => (current === next ? 'all' : next));

  return (
    <AppScreen
      header={<ScreenHeader title={L('destReceptionist')} extra={workplace} />}
      contentStyle={styles.content}
      scrollRef={scrollRef}
      footer={<StaffFooter />}
    >
      <RoleWelcome workplace={workplace} />
      <MassEmergencyDesk />
      <EmergencyAlerts />
      <EmergencyBedBookings />
      <AmbulanceRequests canDispatch />
      <StaffDoctorPicker />
      <QuickActions
        actions={[
          { key: 'walkIn', icon: 'person-add-outline', label: t('fdWalkIn'), onPress: () => router.push('/walk-in') },
          { key: 'waiting', icon: 'time-outline', label: t('areaWaiting'), onPress: () => pick('waiting'), count: desk.counts.waiting, active: filter === 'waiting' },
          { key: 'urgent', icon: 'alert-circle-outline', label: t('urgentTag'), onPress: () => pick('urgent'), count: desk.counts.urgent, active: filter === 'urgent', alert: true },
          { key: 'noShow', icon: 'person-remove-outline', label: t('fdNoShow'), onPress: () => pick('noShow'), count: desk.counts.noShow, active: filter === 'noShow' },
          { key: 'upcoming', icon: 'calendar-number-outline', label: t('drUpcoming'), onPress: () => scrollTo('upcoming'), count: upcoming.list?.length ?? 0 },
        ]}
      />

      <Card style={styles.roleCard}>
        <Ionicons name="information-circle-outline" size={20} color={colors.brand} />
        <AppText style={styles.roleText}>{t('fdRoleHint')}</AppText>
      </Card>

      <View style={styles.listHead}>
        <BiText text={L('fdQueue')} style={styles.heading} />
        {filter !== 'all' ? (
          <Pressable accessibilityRole="button" onPress={() => setFilter('all')} hitSlop={8}>
            <AppText style={styles.showAll}>{t('qaAll')}</AppText>
          </Pressable>
        ) : null}
      </View>
      {queueError ? <ErrorRetry message={queueError} onRetry={desk.reload} /> : null}
      <Card style={styles.list}>
        {desk.patients.length === 0 && !queueError ? <AppText style={styles.emptyList}>{t('fdQueueEmpty')}</AppText> : null}
        {desk.patients.length > 0 && shown.length === 0 ? <AppText style={styles.emptyList}>{t('qaNothingHere')}</AppText> : null}
        {shown.map((patient, index) => (
          <PatientRow key={patient.serial} patient={patient} first={index === 0} />
        ))}
      </Card>

      <View onLayout={mark('upcoming')}><UpcomingSection state={upcoming} /></View>
    </AppScreen>
  );
}

function PatientRow({ patient, first }: { patient: DeskPatient; first: boolean }) {
  const { t, nf, language } = useLanguage();
  const desk = useDesk();
  const style = STATUS_STYLE[patient.status];
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Urgent priority is saved on the server (it reorders the doctor's calling order and notifies patients).
  const canUrgent = isBackendConfigured() && Boolean(patient.appointmentId)
    && patient.status === 'waiting';

  // No-show / restore: the row changes only after the server saved it; otherwise the reason shows under the row.
  async function noShow(value: boolean) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await desk.setNoShow(patient.serial, value);
    } catch (e) {
      setError(`${t('actionNotSaved')} ${apiErrorText(e, t)}`);
    } finally {
      setBusy(false);
    }
  }

  async function urgent(reason: UrgentReason | null) {
    setBusy(true);
    setError('');
    try {
      await desk.setUrgent(patient.serial, reason);
      setPicking(false);
    } catch (e) {
      setError(apiErrorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[styles.row, !first && styles.divider]}>
      <View style={styles.rowTop}>
        <View style={styles.serial}><AppText style={styles.serialText}>#{nf(patient.serial)}</AppText></View>
        <View style={styles.flex}>
          <AppText style={styles.name}>{patient.name[language]}</AppText>
          <AppText style={styles.meta} numberOfLines={1}>
            {patient.walkIn ? `${t('fdWalkInTag')} · ` : ''}{patient.summary[language]}
          </AppText>
        </View>
        <View style={styles.chips}>
          {patient.priority ? <UrgentBadge reason={patient.priorityReason} /> : null}
          <View style={[styles.chip, { backgroundColor: style.bg }]}>
            <AppText style={[styles.chipText, { color: style.fg }]}>{t(style.label)}</AppText>
          </View>
          {patient.payment.status === 'paid' ? (
            <View style={[styles.chip, styles.paidChip]}>
              <Ionicons name="checkmark-circle" size={12} color={colors.brand} />
              <AppText style={[styles.chipText, { color: colors.brand }]}>{t('payChipPaid')}</AppText>
            </View>
          ) : patient.status === 'waiting' ? (
            <View style={[styles.chip, { backgroundColor: colors.yellow }]}>
              <AppText style={[styles.chipText, { color: colors.yellowText }]}>{t('payCashDue')}</AppText>
            </View>
          ) : null}
        </View>
      </View>
      {patient.status === 'waiting' || patient.status === 'noShow' ? (
        <View style={styles.rowActions}>
          {patient.status === 'noShow'
            ? <SmallButton label={busy ? t('pleaseWait') : t('fdRestore')} onPress={() => { void noShow(false); }} primary />
            : <SmallButton label={busy ? t('pleaseWait') : t('fdNoShow')} onPress={() => { void noShow(true); }} />}
          {canUrgent && !picking
            ? patient.priority
              ? <SmallButton label={t('urgentRemove')} onPress={() => urgent(null)} />
              : <SmallButton label={t('urgentMark')} onPress={() => setPicking(true)} danger />
            : null}
        </View>
      ) : null}
      {picking ? (
        <View style={styles.picker}>
          <UrgentPicker onPick={urgent} onCancel={() => setPicking(false)} busy={busy} />
        </View>
      ) : null}
      {error ? <AppText style={styles.error}>{error}</AppText> : null}
    </View>
  );
}

function SmallButton({ label, onPress, primary = false, danger = false }: { label: string; onPress: () => void; primary?: boolean; danger?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.small, primary && styles.smallPrimary, danger && styles.smallDanger, pressed && styles.pressed]}
    >
      <AppText style={[styles.smallText, primary && styles.smallTextPrimary, danger && styles.smallTextDanger]}>{label}</AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // Room under the last row for the floating "Ask AI" button.
  content: { paddingTop: 16, gap: 14, paddingBottom: 90 },
  roleCard: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.mint },
  roleText: { flex: 1, color: colors.text, fontSize: 13, lineHeight: 20 },
  actions: { flexDirection: 'row', gap: 10 },
  heading: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  showAll: { color: colors.brand, fontSize: 13, fontWeight: '700' },
  list: { paddingVertical: 4 },
  row: { paddingVertical: 10, gap: 8 },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  serial: { minWidth: 46, paddingVertical: 4, borderRadius: 10, backgroundColor: colors.mint2, alignItems: 'center' },
  serialText: { color: colors.brand, fontSize: 13, fontWeight: '700' },
  name: { color: colors.text, fontSize: 14, lineHeight: 20, fontWeight: '600' },
  meta: { color: colors.muted, fontSize: 11, lineHeight: 16 },
  chips: { alignItems: 'flex-end', gap: 4 },
  paidChip: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: colors.mint3 },
  chip: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 20 },
  chipText: { fontSize: 11, fontWeight: '600' },
  rowActions: { flexDirection: 'row', gap: 8, paddingLeft: 56 },
  small: { minHeight: 34, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  smallPrimary: { backgroundColor: colors.brand, borderColor: colors.brand },
  smallText: { color: colors.text, fontSize: 12, fontWeight: '600' },
  smallTextPrimary: { color: colors.surface },
  pressed: { opacity: 0.8 },
  smallDanger: { borderColor: colors.danger },
  smallTextDanger: { color: colors.danger },
  picker: { paddingLeft: 56 },
  error: { color: colors.danger, fontSize: 12, lineHeight: 18, paddingLeft: 56 },
  emptyList: { color: colors.muted, fontSize: 13, textAlign: 'center', paddingVertical: 18 },
});

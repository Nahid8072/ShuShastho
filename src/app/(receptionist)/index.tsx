import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { StaffFooter } from '../../components/StaffFooter';
import { ActionButton, AppScreen, AppText, BiText, Card, ScreenHeader } from '../../components/ui';
import colors from '../../constants/colors';
import type { TranslationKey } from '../../constants/i18n';
import { useAuth } from '../../context/AuthContext';
import { DeskPatient, useDesk, VisitStatus } from '../../context/DeskContext';
import { useLanguage } from '../../context/LanguageContext';
import { useQueuePoll } from '../../hooks/usePolling';
import { StaffDoctorPicker, useWorkplaceName } from '../../components/StaffDoctorPicker';
import { UrgentBadge, UrgentPicker } from '../../components/UrgentPicker';
import { isBackendConfigured, type UrgentReason } from '../../services/api';
import { apiErrorText } from '../../utils/apiError';

const STATUS_STYLE: Record<VisitStatus, { label: TranslationKey; bg: string; fg: string }> = {
  done: { label: 'fdDone', bg: colors.grey, fg: colors.muted },
  serving: { label: 'fdWithDoctor', bg: colors.brand, fg: colors.surface },
  waiting: { label: 'areaWaiting', bg: colors.mint2, fg: colors.brand },
  noShow: { label: 'fdNoShow', bg: colors.redSoft, fg: colors.danger },
};

/**
 * Receptionist home. Booked patients join the doctor's line by themselves (no check-in); the desk sees the
 * queue and handles the exceptions: urgent priority, walk-ins, no-show / restore.
 */
export default function FrontDeskScreen() {
  const { t, L, nf, language } = useLanguage();
  const { session } = useAuth();
  const desk = useDesk();
  const workplace = useWorkplaceName();
  useQueuePoll();


  return (
    <AppScreen
      header={<ScreenHeader title={L('destReceptionist')} extra={[workplace, session?.name[language]].filter(Boolean).join(' · ')} />}
      contentStyle={styles.content}
      footer={<StaffFooter />}
    >
      <StaffDoctorPicker />
      <View style={styles.stats}>
        <Stat label={t('areaWaiting')} value={nf(desk.counts.waiting)} bg={colors.mint2} fg={colors.brand} />
        <Stat label={t('urgentTag')} value={nf(desk.counts.urgent)} bg={colors.redSoft} fg={colors.danger} />
        <Stat label={t('fdNoShow')} value={nf(desk.counts.noShow)} bg={colors.redSoft} fg={colors.danger} />
      </View>

      <Card style={styles.roleCard}>
        <Ionicons name="information-circle-outline" size={20} color={colors.brand} />
        <AppText style={styles.roleText}>{t('fdRoleHint')}</AppText>
      </Card>
      <ActionButton label={t('fdWalkIn')} onPress={() => router.push('/walk-in')} variant="secondary" />

      <BiText text={L('fdQueue')} style={styles.heading} />
      <Card style={styles.list}>
        {desk.patients.length === 0 ? <AppText style={styles.emptyList}>{t('fdQueueEmpty')}</AppText> : null}
        {desk.patients.map((patient, index) => (
          <PatientRow key={patient.serial} patient={patient} first={index === 0} />
        ))}
      </Card>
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
            ? <SmallButton label={t('fdRestore')} onPress={() => desk.setNoShow(patient.serial, false)} primary />
            : <SmallButton label={t('fdNoShow')} onPress={() => desk.setNoShow(patient.serial, true)} />}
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

function Stat({ label, value, bg, fg }: { label: string; value: string; bg: string; fg: string }) {
  return (
    <View style={[styles.stat, { backgroundColor: bg }]}>
      <AppText style={[styles.statValue, { color: fg }]}>{value}</AppText>
      <AppText style={styles.statLabel}>{label}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingTop: 16, gap: 14 },
  stats: { flexDirection: 'row', gap: 10 },
  stat: { flex: 1, borderRadius: 16, paddingVertical: 12, alignItems: 'center' },
  statValue: { fontSize: 24, lineHeight: 32, fontWeight: '700' },
  statLabel: { color: colors.muted, fontSize: 11 },
  roleCard: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.mint },
  roleText: { flex: 1, color: colors.text, fontSize: 13, lineHeight: 20 },
  actions: { flexDirection: 'row', gap: 10 },
  heading: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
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

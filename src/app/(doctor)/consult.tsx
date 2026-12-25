import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { AiSummary } from '../../components/AiSummary';
import { newDraft, RxEditor, useRxForm } from '../../components/RxEditor';
import { ActionButton, AppScreen, AppText, KanthaCard, ScreenHeader } from '../../components/ui';
import colors from '../../constants/colors';
import { useDesk } from '../../context/DeskContext';
import { useLanguage } from '../../context/LanguageContext';
import { useQueue } from '../../context/QueueContext';
import { isBackendConfigured } from '../../services/api';
import { demoAppointmentId, finishVisit, sendPrescription } from '../../services/care';
import { DEMO, prescription as demoRx } from '../../services/mock';
import { apiErrorText } from '../../utils/apiError';
import { goBack } from '../../utils/navigation';

/**
 * Consultation + e-prescription. "Send & finish" stores the prescription for this visit on the server (the
 * patient sees it in their app) and finishes the visit; with nothing filled in it only finishes the visit.
 * Medicines come from the medicine list (GET /v1/medicines), never from AI text.
 */
export default function ConsultScreen() {
  const { t, tf, L, nf, language } = useLanguage();
  const desk = useDesk();
  const queue = useQueue();
  const params = useLocalSearchParams<{ serial?: string }>();
  const patient = desk.patients.find((p) => String(p.serial) === params.serial);
  // Pure demo only: the demo patient's visit starts from the demo prescription.
  const demoStory = !isBackendConfigured() && patient?.serial === DEMO.serial;

  const form = useRxForm(() => (demoStory
    ? {
        diagnosis: demoRx.diagnosis[language],
        drafts: demoRx.items.map((item) => newDraft({
          id: item.id, name: item.name, dose: item.dose, days: item.days,
          note: typeof item.note === 'string' ? item.note : item.note[language],
        })),
        tests: demoRx.tests,
        followUp: demoRx.followUpInDays,
      }
    : {}));
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sent, setSent] = useState(false);

  async function sendAndFinish() {
    if (!patient || sending) return;
    const appointmentId = patient.appointmentId ?? demoAppointmentId(patient.serial);
    if (isBackendConfigured() && !patient.appointmentId) {
      setSendError(t('connectionError'));
      return;
    }
    setSending(true);
    setSendError('');
    try {
      if (form.filled) {
        await sendPrescription({ appointmentId, ...form.values() });
        queue.refresh();
      } else {
        const updated = await finishVisit(appointmentId);
        if (updated) queue.applyRemote(updated);
      }
      desk.finishVisit(patient.serial);
      setSent(true);
    } catch (error) {
      // Not saved: the form stays as it is so the doctor can try again.
      setSendError(apiErrorText(error, t));
    } finally {
      setSending(false);
    }
  }

  if (!patient) {
    return (
      <AppScreen header={<ScreenHeader title={L('csTitle')} onBack={() => goBack('/(doctor)')} />}>
        <AppText style={styles.meta}>{t('csNoPatient')}</AppText>
      </AppScreen>
    );
  }

  return (
    <AppScreen
      header={<ScreenHeader title={L('csTitle')} extra={`${patient.name[language]} · #${nf(patient.serial)}`} onBack={() => goBack('/(doctor)')} />}
      contentStyle={styles.content}
      footer={
        <View style={styles.flex}>
          {sent
            ? <ActionButton label={t('csBackToQueue')} onPress={() => goBack('/(doctor)')} />
            : <ActionButton label={sending ? t('pleaseWait') : t('csSendFinish')} onPress={sendAndFinish} disabled={sending} />}
        </View>
      }
    >
      {sent ? (
        <KanthaCard style={styles.done}>
          <View style={styles.doneIcon}><Ionicons name="checkmark" size={30} color={colors.surface} /></View>
          <AppText style={styles.doneTitle}>{t('csSent')}</AppText>
          <AppText style={styles.meta}>{tf('csSentHint', { name: patient.name[language] })}</AppText>
        </KanthaCard>
      ) : (
        <>
          <View style={styles.patientRow}>
            <AppText style={styles.name}>{patient.name[language]}</AppText>
            <AppText style={styles.meta}>{tf('csAge', { n: patient.age })}</AppText>
          </View>
          <AiSummary summary={patient.summary} />

          <RxEditor form={form} />
          {sendError ? <AppText style={styles.error}>{sendError}</AppText> : null}
        </>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingTop: 16, gap: 16 },
  patientRow: { gap: 2 },
  name: { color: colors.text, fontSize: 18, lineHeight: 26, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  error: { color: colors.danger, fontSize: 12, lineHeight: 18 },
  done: { alignItems: 'center', gap: 8, paddingVertical: 28 },
  doneIcon: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center' },
  doneTitle: { color: colors.brand, fontSize: 22, lineHeight: 30, fontWeight: '700' },
});

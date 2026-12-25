import { useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { newDraft, RxEditor, useRxForm } from '../../components/RxEditor';
import { ActionButton, AppScreen, AppText, Card, ErrorRetry, ScreenHeader } from '../../components/ui';
import colors from '../../constants/colors';
import { useLanguage } from '../../context/LanguageContext';
import { daysBetween, type Prescription } from '../../services/care';
import {
  chatErrorText, fetchConsultation, updateSharedPrescription, type ConsultationChat,
} from '../../services/consultations';
import { toIsoDate } from '../../utils/format';
import { goBack } from '../../utils/navigation';

/** The doctor updates a prescription the patient shared in the chat (`?id=` = the appointment id). */
export default function ReviseScreen() {
  const { L, t } = useLanguage();
  const { id = '' } = useLocalSearchParams<{ id?: string }>();
  const [visit, setVisit] = useState<ConsultationChat | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  // Loaded once: the form must not change under the doctor while they write.
  useEffect(() => {
    let active = true;
    fetchConsultation(id, 'doctor')
      .then((next) => {
        if (!active) return;
        setVisit(next);
        setError('');
      })
      .catch((e) => active && setError(chatErrorText(e, t)));
    return () => {
      active = false;
    };
  }, [id, t, attempt]);

  const back = () => goBack({ pathname: '/care-chat', params: { id } });
  if (visit?.prescription) return <ReviseForm visit={visit} rx={visit.prescription} onBack={back} />;
  return (
    <AppScreen header={<ScreenHeader title={L('rvTitle')} onBack={back} />}>
      {error ? <ErrorRetry message={error} onRetry={() => setAttempt((n) => n + 1)} />
        : visit ? <Card><AppText style={styles.meta}>{t(visit.hasPrescription ? 'ccPrivateRx' : 'ccNoRx')}</AppText></Card>
          : <ActivityIndicator color={colors.brand} />}
    </AppScreen>
  );
}

function ReviseForm({ visit, rx, onBack }: { visit: ConsultationChat; rx: Prescription; onBack: () => void }) {
  const { L, t, language } = useLanguage();
  const form = useRxForm(() => {
    const left = rx.followUpDate ? daysBetween(toIsoDate(new Date()), rx.followUpDate) : 0;
    return {
      diagnosis: rx.diagnosis[language],
      drafts: rx.medicines.map((m) => {
        const typed = m.id.startsWith('custom-');
        // Prescriptions from before doses existed only have the one-line schedule: keep it as the note.
        const note = m.dose === undefined && m.note === undefined ? m.schedule : m.note;
        return newDraft({
          id: typed ? '' : m.id, name: typed ? m.name[language] : '', dose: m.dose ?? null, days: m.days,
          note: note?.[language] ?? '',
        });
      }),
      tests: rx.tests,
      followUp: left > 0 ? left : null,
    };
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await updateSharedPrescription(visit.id, rx.version ?? 1, form.values());
      onBack(); // the chat shows "The doctor updated the prescription"
    } catch (e) {
      // Not saved: the form stays as it is.
      setError(chatErrorText(e, t));
      setSaving(false);
    }
  }

  return (
    <AppScreen
      header={<ScreenHeader title={L('rvTitle')} extra={visit.patientName[language]} onBack={onBack} />}
      contentStyle={styles.content}
      footer={
        <View style={styles.flex}>
          {error ? <AppText style={styles.error} accessibilityRole="alert">{error}</AppText> : null}
          <ActionButton label={saving ? t('pleaseWait') : t('rvSave')} onPress={() => { void save(); }} disabled={saving || !form.filled} />
        </View>
      }
    >
      <AppText style={styles.meta}>{t('rvHint')}</AppText>
      <RxEditor form={form} />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: 6 },
  content: { paddingTop: 16, gap: 16 },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  error: { color: colors.danger, fontSize: 12, lineHeight: 18 },
});

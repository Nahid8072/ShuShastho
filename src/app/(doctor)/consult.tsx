import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { AiSummary } from '../../components/AiSummary';
import { DoseTimes } from '../../components/DoseTimes';
import { ActionButton, AppScreen, AppText, BiText, ErrorRetry, FONT_FAMILIES, KanthaCard, ScreenHeader } from '../../components/ui';
import colors from '../../constants/colors';
import { useDesk } from '../../context/DeskContext';
import { useLanguage } from '../../context/LanguageContext';
import { useQueue } from '../../context/QueueContext';
import { isBackendConfigured } from '../../services/api';
import { demoAppointmentId, fetchMedicines, finishVisit, sendPrescription, type Medicine, type RxItemInput } from '../../services/care';
import { DEMO, MEDICINES, prescription as demoRx } from '../../services/mock';
import { apiErrorText } from '../../utils/apiError';
import { doseCode, MEAL_LABEL, type Dose, type MealTiming } from '../../utils/dose';
import { goBack } from '../../utils/navigation';

const FOLLOW_UP_DAYS = [null, 3, 7, 14] as const;
const COURSE_DAYS = [3, 5, 7, 14, 30] as const;
const MEALS: MealTiming[] = ['before', 'after', 'any'];
const NO_DOSE: Dose = { morning: 0, noon: 0, night: 0, meal: 'any' };

/** One medicine line the doctor is writing: a catalog medicine (`id`) or a typed one (`name`). */
type Draft = { key: string; id: string; name: string; dose: Dose; days: number; note: string };

let draftSeq = 0;
const draftKey = () => `d${++draftSeq}`;

function draftFrom(medicine: Medicine): Draft {
  return { key: draftKey(), id: medicine.id, name: '', dose: medicine.dose ?? NO_DOSE, days: medicine.days, note: medicine.note?.en ?? '' };
}

const hasTimes = (dose: Dose) => dose.morning + dose.noon + dose.night > 0;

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

  const [catalog, setCatalog] = useState<{ medicines: Medicine[]; tests: string[] } | null>(null);
  const [catalogError, setCatalogError] = useState('');
  const [catalogTry, setCatalogTry] = useState(0);
  const [drafts, setDrafts] = useState<Draft[]>(() =>
    demoStory
      ? demoRx.items.map((item) => ({
          key: draftKey(), id: item.id, name: item.name, dose: item.dose ?? NO_DOSE, days: item.days,
          note: typeof item.note === 'string' ? item.note : item.note[language],
        }))
      : [],
  );
  const [customName, setCustomName] = useState('');
  const [tests, setTests] = useState<string[]>(demoStory ? demoRx.tests : []);
  const [diagnosis, setDiagnosis] = useState(demoStory ? demoRx.diagnosis[language] : '');
  const [followUp, setFollowUp] = useState<number | null>(demoStory ? demoRx.followUpInDays : null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sent, setSent] = useState(false);

  useEffect(() => {
    let active = true;
    fetchMedicines()
      .then((list) => {
        if (!active) return;
        setCatalog(list);
        setCatalogError('');
      })
      .catch((error) => active && setCatalogError(apiErrorText(error, t)));
    return () => {
      active = false;
    };
  }, [t, catalogTry]);

  const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  const hasRx = drafts.length + tests.length > 0 || diagnosis.trim().length > 0;
  const updateDraft = (key: string, change: Partial<Draft>) =>
    setDrafts((list) => list.map((d) => (d.key === key ? { ...d, ...change } : d)));
  const removeDraft = (key: string) => setDrafts((list) => list.filter((d) => d.key !== key));
  const toggleMedicine = (medicine: Medicine) =>
    setDrafts((list) => (list.some((d) => d.id === medicine.id) ? list.filter((d) => d.id !== medicine.id) : [...list, draftFrom(medicine)]));
  function addCustom() {
    const name = customName.replace(/\s+/g, ' ').trim();
    if (!name) return;
    setDrafts((list) => [...list, { key: draftKey(), id: '', name, dose: { morning: 1, noon: 0, night: 1, meal: 'after' }, days: 5, note: '' }]);
    setCustomName('');
  }
  const draftName = (d: Draft) =>
    d.id ? (catalog?.medicines ?? MEDICINES).find((m) => m.id === d.id)?.name[language] ?? d.id : d.name;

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
      if (hasRx) {
        const items: RxItemInput[] = drafts.map((d) => ({
          id: d.id, name: d.name, dose: hasTimes(d.dose) ? d.dose : null, days: d.days, note: d.note.trim(),
        }));
        await sendPrescription({ appointmentId, diagnosis: diagnosis.trim(), items, tests, followUpDays: followUp });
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

          <View style={styles.section}>
            <BiText text={L('csDiagnosis')} style={styles.heading} />
            <TextInput
              accessibilityLabel={t('csDiagnosis')}
              value={diagnosis}
              onChangeText={setDiagnosis}
              placeholder={t('csDiagnosisPlaceholder')}
              placeholderTextColor={colors.muted}
              maxLength={300}
              style={styles.input}
            />
          </View>

          <View style={styles.section}>
            <BiText text={L('csMedicines')} style={styles.heading} />
            {catalogError ? <ErrorRetry message={`${t('csLoadMedicines')} ${catalogError}`} onRetry={() => setCatalogTry((n) => n + 1)} /> : null}
            {!catalog && !catalogError ? <ActivityIndicator color={colors.brand} /> : null}
            {(catalog?.medicines ?? []).map((medicine) => {
              const on = drafts.some((d) => d.id === medicine.id);
              return (
                <Pressable
                  key={medicine.id}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  onPress={() => toggleMedicine(medicine)}
                  style={[styles.pick, on && styles.pickOn]}
                >
                  <Ionicons name={on ? 'checkbox' : 'square-outline'} size={22} color={on ? colors.brand : colors.muted} />
                  <MaterialCommunityIcons name="pill" size={18} color={colors.green2} />
                  <View style={styles.flex}>
                    <AppText style={styles.pickName}>{medicine.name[language]}</AppText>
                    <AppText style={styles.meta}>{medicine.schedule[language]}</AppText>
                  </View>
                </Pressable>
              );
            })}

            <View style={styles.addRow}>
              <TextInput
                accessibilityLabel={t('csMedicinePlaceholder')}
                value={customName}
                onChangeText={setCustomName}
                onSubmitEditing={addCustom}
                placeholder={t('csMedicinePlaceholder')}
                placeholderTextColor={colors.muted}
                maxLength={80}
                returnKeyType="done"
                style={[styles.input, styles.flex]}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('csAddMedicine')}
                onPress={addCustom}
                disabled={!customName.trim()}
                style={[styles.addButton, !customName.trim() && styles.addButtonOff]}
              >
                <Ionicons name="add" size={20} color={colors.surface} />
                <AppText style={styles.addText}>{t('csAdd')}</AppText>
              </Pressable>
            </View>
          </View>

          {drafts.length > 0 ? (
            <View style={styles.section}>
              <BiText text={L('csWhen')} style={styles.heading} />
              <AppText style={styles.meta}>{tf('csWrittenCount', { n: nf(drafts.length) })} · {t('csDoseHint')}</AppText>
              {drafts.map((d) => (
                <KanthaCard key={d.key} style={styles.draft}>
                  <View style={styles.draftTop}>
                    <MaterialCommunityIcons name="pill" size={20} color={colors.green2} />
                    <AppText style={[styles.pickName, styles.flex]}>{draftName(d)}</AppText>
                    {hasTimes(d.dose) ? <AppText style={styles.code}>{doseCode(d.dose)[language]}</AppText> : null}
                    <Pressable accessibilityRole="button" accessibilityLabel={t('csRemove')} onPress={() => removeDraft(d.key)} hitSlop={8}>
                      <Ionicons name="close-circle" size={22} color={colors.muted} />
                    </Pressable>
                  </View>
                  <DoseTimes dose={d.dose} onChange={(dose) => updateDraft(d.key, { dose })} />
                  <View style={styles.chips}>
                    {MEALS.map((meal) => {
                      const on = d.dose.meal === meal;
                      return (
                        <Pressable
                          key={meal}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: on }}
                          onPress={() => updateDraft(d.key, { dose: { ...d.dose, meal } })}
                          style={[styles.smallChip, on && styles.chipOn]}
                        >
                          <AppText style={[styles.smallChipText, on && styles.chipTextOn]}>{MEAL_LABEL[meal][language]}</AppText>
                        </Pressable>
                      );
                    })}
                  </View>
                  <AppText style={styles.meta}>{t('csDays')}</AppText>
                  <View style={styles.chips}>
                    {[...new Set<number>([...COURSE_DAYS, d.days])].filter((n) => n > 0).sort((x, y) => x - y).map((n) => {
                      const on = d.days === n;
                      return (
                        <Pressable
                          key={n}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: on }}
                          onPress={() => updateDraft(d.key, { days: n })}
                          style={[styles.smallChip, on && styles.chipOn]}
                        >
                          <AppText style={[styles.smallChipText, on && styles.chipTextOn]}>{tf('csFollowUpDays', { n: nf(n) })}</AppText>
                        </Pressable>
                      );
                    })}
                  </View>
                  <TextInput
                    accessibilityLabel={t('csNotePlaceholder')}
                    value={d.note}
                    onChangeText={(note) => updateDraft(d.key, { note })}
                    placeholder={t('csNotePlaceholder')}
                    placeholderTextColor={colors.muted}
                    maxLength={120}
                    style={[styles.input, styles.noteInput]}
                  />
                </KanthaCard>
              ))}
            </View>
          ) : null}

          <View style={styles.section}>
            <BiText text={L('csTests')} style={styles.heading} />
            <View style={styles.chips}>
              {(catalog?.tests ?? []).map((test) => {
                const on = tests.includes(test);
                return (
                  <Pressable
                    key={test}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    onPress={() => setTests((list) => toggle(list, test))}
                    style={[styles.chip, on && styles.chipOn]}
                  >
                    <AppText style={[styles.chipText, on && styles.chipTextOn]}>{test}</AppText>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={styles.section}>
            <BiText text={L('csFollowUp')} style={styles.heading} />
            <View style={styles.chips}>
              {FOLLOW_UP_DAYS.map((days) => {
                const on = followUp === days;
                return (
                  <Pressable
                    key={String(days)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: on }}
                    onPress={() => setFollowUp(days)}
                    style={[styles.chip, on && styles.chipOn]}
                  >
                    <AppText style={[styles.chipText, on && styles.chipTextOn]}>
                      {days === null ? t('csFollowUpNone') : tf('csFollowUpDays', { n: nf(days) })}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>
          </View>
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
  section: { gap: 8 },
  heading: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  diagnosis: { color: colors.brand, fontSize: 14, lineHeight: 22, fontWeight: '600' },
  input: {
    minHeight: 50, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface,
    color: colors.text, paddingHorizontal: 14, fontSize: 16, fontFamily: FONT_FAMILIES.regular,
  },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  pickOn: { borderColor: colors.green2, backgroundColor: colors.mint },
  pickName: { color: colors.text, fontSize: 14, lineHeight: 20, fontWeight: '600' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 40, paddingHorizontal: 16, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  chipOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  chipText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  chipTextOn: { color: colors.surface },
  error: { color: colors.danger, fontSize: 12, lineHeight: 18 },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  addButton: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 14, borderRadius: 12, backgroundColor: colors.brand },
  addButtonOff: { opacity: 0.5 },
  addText: { color: colors.surface, fontSize: 14, fontWeight: '600' },
  draft: { gap: 10 },
  draftTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  code: { color: colors.brand, fontSize: 15, fontWeight: '700' },
  smallChip: { minHeight: 34, paddingHorizontal: 12, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  smallChipText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  noteInput: { minHeight: 44, fontSize: 14 },
  done: { alignItems: 'center', gap: 8, paddingVertical: 28 },
  doneIcon: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center' },
  doneTitle: { color: colors.brand, fontSize: 22, lineHeight: 30, fontWeight: '700' },
});

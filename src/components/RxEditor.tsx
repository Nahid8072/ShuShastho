import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';
import colors from '../constants/colors';
import { useLanguage } from '../context/LanguageContext';
import { fetchMedicines, type Medicine, type RxItemInput } from '../services/care';
import { MEDICINES } from '../services/mock';
import { apiErrorText } from '../utils/apiError';
import { doseCode, MEAL_LABEL, type Dose, type MealTiming } from '../utils/dose';
import { DoseTimes } from './DoseTimes';
import { AppText, BiText, ErrorRetry, FONT_FAMILIES, KanthaCard } from './ui';

const FOLLOW_UP_DAYS = [3, 7, 14] as const;
const COURSE_DAYS = [3, 5, 7, 14, 30] as const;
const MEALS: MealTiming[] = ['before', 'after', 'any'];
const NO_DOSE: Dose = { morning: 0, noon: 0, night: 0, meal: 'any' };

/** One medicine line the doctor is writing: a catalog medicine (`id`) or a typed one (`name`). */
export type Draft = { key: string; id: string; name: string; dose: Dose; days: number; note: string };

let draftSeq = 0;
export function newDraft(line: { id: string; name: string; dose: Dose | null; days: number; note: string }): Draft {
  return { ...line, key: `d${++draftSeq}`, dose: line.dose ?? NO_DOSE };
}

const hasTimes = (dose: Dose) => dose.morning + dose.noon + dose.night > 0;

export type RxFormStart = { diagnosis?: string; drafts?: Draft[]; tests?: string[]; followUp?: number | null };

/** The state of a prescription the doctor is writing (a new one, or an update of a shared one). */
export function useRxForm(start: () => RxFormStart) {
  const [first] = useState(start);
  const [diagnosis, setDiagnosis] = useState(first.diagnosis ?? '');
  const [drafts, setDrafts] = useState<Draft[]>(first.drafts ?? []);
  const [tests, setTests] = useState<string[]>(first.tests ?? []);
  const [followUp, setFollowUp] = useState<number | null>(first.followUp ?? null);
  return {
    diagnosis, setDiagnosis, drafts, setDrafts, tests, setTests, followUp, setFollowUp,
    /** The follow-up this form started with: offered as a chip too, so it can be kept. */
    firstFollowUp: first.followUp ?? null,
    /** Something is written: there is a prescription to send. */
    filled: drafts.length + tests.length > 0 || diagnosis.trim().length > 0,
    values: (): { diagnosis: string; items: RxItemInput[]; tests: string[]; followUpDays: number | null } => ({
      diagnosis: diagnosis.trim(),
      items: drafts.map((d) => ({
        id: d.id, name: d.name, dose: hasTimes(d.dose) ? d.dose : null, days: d.days, note: d.note.trim(),
      })),
      tests,
      followUpDays: followUp,
    }),
  };
}

export type RxForm = ReturnType<typeof useRxForm>;

/**
 * Diagnosis, medicines (with morning/noon/night, food and days), tests and follow-up.
 * Medicines come from the medicine list (GET /v1/medicines), never from AI text.
 */
export function RxEditor({ form }: { form: RxForm }) {
  const { t, tf, L, nf, language } = useLanguage();
  const { diagnosis, setDiagnosis, drafts, setDrafts, tests, setTests, followUp, setFollowUp } = form;
  const [catalog, setCatalog] = useState<{ medicines: Medicine[]; tests: string[] } | null>(null);
  const [catalogError, setCatalogError] = useState('');
  const [catalogTry, setCatalogTry] = useState(0);
  const [customName, setCustomName] = useState('');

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
  const updateDraft = (key: string, change: Partial<Draft>) =>
    setDrafts((list) => list.map((d) => (d.key === key ? { ...d, ...change } : d)));
  const removeDraft = (key: string) => setDrafts((list) => list.filter((d) => d.key !== key));
  const toggleMedicine = (medicine: Medicine) =>
    setDrafts((list) => (list.some((d) => d.id === medicine.id)
      ? list.filter((d) => d.id !== medicine.id)
      : [...list, newDraft({ id: medicine.id, name: '', dose: medicine.dose ?? null, days: medicine.days, note: medicine.note?.en ?? '' })]));
  function addCustom() {
    const name = customName.replace(/\s+/g, ' ').trim();
    if (!name) return;
    setDrafts((list) => [...list, newDraft({ id: '', name, dose: { morning: 1, noon: 0, night: 1, meal: 'after' }, days: 5, note: '' })]);
    setCustomName('');
  }
  const draftName = (d: Draft) =>
    d.id ? (catalog?.medicines ?? MEDICINES).find((m) => m.id === d.id)?.name[language] ?? d.id : d.name;
  // The list from the server, plus tests already on the prescription that are not in it.
  const testList = catalog ? [...new Set([...catalog.tests, ...tests])] : tests;
  const followUps: (number | null)[] = [
    null,
    ...[...new Set<number>([...FOLLOW_UP_DAYS, ...(form.firstFollowUp ? [form.firstFollowUp] : [])])].sort((x, y) => x - y),
  ];

  return (
    <>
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
          {testList.map((test) => {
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
          {followUps.map((days) => {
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
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  section: { gap: 8 },
  heading: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700' },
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
});

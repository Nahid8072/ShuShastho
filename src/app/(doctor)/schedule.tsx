import React, { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { ActionButton, AppScreen, AppText, BiText, Card, FONT_FAMILIES, ScreenHeader } from '../../components/ui';
import colors from '../../constants/colors';
import { useLanguage } from '../../context/LanguageContext';
import { useQueue } from '../../context/QueueContext';
import { saveSchedule } from '../../services/care';
import { catalogDoctor, loadCatalog, useCatalog } from '../../services/catalog';
import { timeLabel } from '../../services/mock';
import { apiErrorText } from '../../utils/apiError';
import { toAsciiDigits } from '../../utils/format';
import { goBack } from '../../utils/navigation';

/** Bangladesh week, Saturday first (0 = Sunday, as in JavaScript). */
const WEEK = [
  { day: 6, en: 'Sat', bn: 'শনি' },
  { day: 0, en: 'Sun', bn: 'রবি' },
  { day: 1, en: 'Mon', bn: 'সোম' },
  { day: 2, en: 'Tue', bn: 'মঙ্গল' },
  { day: 3, en: 'Wed', bn: 'বুধ' },
  { day: 4, en: 'Thu', bn: 'বৃহ' },
  { day: 5, en: 'Fri', bn: 'শুক্র' },
] as const;

/** Half-hour times from 08:00 to 21:30. */
const TIMES = Array.from({ length: 28 }, (_, i) => `${String(8 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);

/**
 * The signed-in doctor's visiting days, times and fee (PUT /v1/doctors/me/schedule). Patients see the new
 * times when booking; existing bookings are kept.
 */
export default function ScheduleScreen() {
  const { language, t, L, nf } = useLanguage();
  const queue = useQueue();
  useCatalog();
  const doctor = catalogDoctor(queue.staffDoctorIds[0] ?? queue.doctorId);
  const [weekdays, setWeekdays] = useState<number[] | null>(null);
  const [times, setTimes] = useState<string[] | null>(null);
  const [fee, setFee] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Until the doctor changes something, the form shows what is saved.
  const days = weekdays ?? doctor?.chambers[0]?.weekdays ?? [];
  const slots = times ?? doctor?.slotTimes ?? [];
  const feeText = fee ?? (doctor ? String(doctor.fee) : '');
  const toggle = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

  async function save() {
    if (days.length === 0 || slots.length === 0) {
      setMessage({ ok: false, text: t('schNeedOne') });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      await saveSchedule({ weekdays: days, slotTimes: slots, fee: feeText ? Number(feeText) : null });
      await loadCatalog(true);
      setWeekdays(null);
      setTimes(null);
      setFee(null);
      setMessage({ ok: true, text: t('schSaved') });
    } catch (error) {
      setMessage({ ok: false, text: apiErrorText(error, t) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppScreen
      header={<ScreenHeader title={L('schTitle')} extra={doctor?.name[language]} onBack={() => goBack('/(doctor)')} />}
      contentStyle={styles.content}
      footer={<View style={styles.flex}><ActionButton label={saving ? t('pleaseWait') : t('schSave')} onPress={save} disabled={saving || !doctor} /></View>}
    >
      {!doctor ? (
        <Card style={styles.warn}><AppText style={styles.warnText}>{t('staffNoDoctors')}</AppText></Card>
      ) : (
        <>
          <View style={styles.section}>
            <BiText text={L('schDays')} style={styles.heading} />
            <View style={styles.chips}>
              {WEEK.map(({ day, ...label }) => {
                const on = days.includes(day);
                return (
                  <Pressable
                    key={day}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    onPress={() => setWeekdays(toggle(days, day))}
                    style={[styles.chip, on && styles.chipOn]}
                  >
                    <AppText style={[styles.chipText, on && styles.chipTextOn]}>{label[language]}</AppText>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={styles.section}>
            <BiText text={L('schTimes')} style={styles.heading} />
            <View style={styles.chips}>
              {TIMES.map((time) => {
                const on = slots.includes(time);
                return (
                  <Pressable
                    key={time}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    onPress={() => setTimes(toggle(slots, time).sort())}
                    style={[styles.chip, on && styles.chipOn]}
                  >
                    <AppText style={[styles.chipText, on && styles.chipTextOn]}>{timeLabel(time)[language]}</AppText>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={styles.section}>
            <BiText text={L('schFee')} style={styles.heading} />
            <TextInput
              accessibilityLabel={t('schFee')}
              value={nf(feeText)}
              onChangeText={(text) => setFee(toAsciiDigits(text).replace(/\D/g, '').slice(0, 6))}
              keyboardType="number-pad"
              style={styles.input}
            />
          </View>
        </>
      )}
      {message ? <AppText style={[styles.message, { color: message.ok ? colors.brand : colors.danger }]}>{message.text}</AppText> : null}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingTop: 16, gap: 18 },
  section: { gap: 8 },
  heading: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 38, paddingHorizontal: 12, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  chipOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  chipText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  chipTextOn: { color: colors.surface },
  input: {
    minHeight: 50, maxWidth: 200, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface,
    color: colors.text, paddingHorizontal: 14, fontSize: 16, fontFamily: FONT_FAMILIES.regular,
  },
  message: { fontSize: 13, lineHeight: 20, textAlign: 'center' },
  warn: { backgroundColor: colors.yellow, borderColor: colors.yellow },
  warnText: { color: colors.yellowText, fontSize: 13, lineHeight: 19 },
});

import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { STAFF_QUEUE_POLL_MS } from '../constants/clinical';
import colors from '../constants/colors';
import { useDesk } from '../context/DeskContext';
import { useLanguage } from '../context/LanguageContext';
import { useQueue } from '../context/QueueContext';
import { usePoll } from '../hooks/usePolling';
import { cancelAppointment, getUpcomingBookings, type DoctorBooking } from '../services/data';
import { apiErrorText } from '../utils/apiError';
import { MONTHS_SHORT, WEEKDAYS } from '../utils/format';
import { BookingRow } from './BookingRow';
import { ErrorNote, SuccessNote } from './manage/kit';
import { AppText, BiText, Card, ErrorRetry } from './ui';

type Loaded = { list?: DoctorBooking[]; error?: unknown };
type CancelResult = { doctorId: string; error?: unknown };

/**
 * Bookings after today of the doctor whose queue is shown (the live queue only holds one day), and cancelling a
 * booking. Kept per doctor, because the front desk and the hospital admin switch between doctors.
 */
export function useUpcomingBookings() {
  const { doctorId } = useQueue();
  const desk = useDesk();
  const [byDoctor, setByDoctor] = useState<Record<string, Loaded>>({});
  const [result, setResult] = useState<CancelResult | null>(null);

  const reload = useCallback(() => {
    if (!doctorId) return;
    getUpcomingBookings(doctorId)
      .then((list) => setByDoctor((all) => ({ ...all, [doctorId]: { list } })))
      .catch((error: unknown) => setByDoctor((all) => ({ ...all, [doctorId]: { ...all[doctorId], error } })));
  }, [doctorId]);
  usePoll(reload, STAFF_QUEUE_POLL_MS);
  useEffect(reload, [reload]);

  const cancel = async (appointmentId: string) => {
    setResult(null);
    try {
      await cancelAppointment(appointmentId);
      setResult({ doctorId });
    } catch (error) {
      setResult({ doctorId, error });
    }
    desk.reload();
    reload();
  };

  const { list, error } = byDoctor[doctorId] ?? {};
  return { list: list ?? null, error, reload, cancel, result: result?.doctorId === doctorId ? result : null };
}

export type UpcomingState = ReturnType<typeof useUpcomingBookings>;

/** Whether the last cancellation was saved. */
export function CancelNote({ result }: { result: UpcomingState['result'] }) {
  const { t } = useLanguage();
  if (!result) return null;
  return result.error
    ? <ErrorNote text={`${t('actionNotSaved')} ${apiErrorText(result.error, t)}`} />
    : <SuccessNote text={t('drCancelled')} />;
}

/** The later bookings under their day; a row opens to call the patient or cancel. */
export function UpcomingBookings({ state, openId, onToggle }: {
  state: UpcomingState;
  openId: string;
  onToggle: (appointmentId: string) => void;
}) {
  const { t, L, nf, language } = useLanguage();
  const { list, error, reload, cancel } = state;

  const dayLabel = (iso: string) => {
    const [year, month, day] = iso.split('-').map(Number);
    return `${WEEKDAYS[language][new Date(year, month - 1, day).getDay()]}, ${nf(day)} ${MONTHS_SHORT[language][month - 1]}`;
  };

  return (
    <>
      <BiText text={L('drUpcoming')} style={styles.heading} />
      {error && !list ? <ErrorRetry message={`${t('drUpcomingFailed')} ${apiErrorText(error, t)}`} onRetry={reload} /> : null}
      {list ? (
        <Card style={styles.list}>
          {list.length === 0 ? <AppText style={styles.empty}>{t('drNoUpcoming')}</AppText> : null}
          {list.map((booking, index) => {
            const newDay = booking.date !== list[index - 1]?.date;
            return (
              <View key={booking.appointmentId}>
                {newDay ? <AppText style={styles.day}>{dayLabel(booking.date)}</AppText> : null}
                <BookingRow
                  booking={booking}
                  divider={!newDay}
                  open={openId === booking.appointmentId}
                  onToggle={() => onToggle(booking.appointmentId ?? '')}
                  onCancel={cancel}
                />
              </View>
            );
          })}
        </Card>
      ) : null}
    </>
  );
}

/** Front desk and hospital admin: the whole section, for the doctor picked at the top of the dashboard. */
export function UpcomingSection({ state }: { state: UpcomingState }) {
  const [openId, setOpenId] = useState('');
  return (
    <View style={styles.section}>
      <CancelNote result={state.result} />
      <UpcomingBookings state={state} openId={openId} onToggle={(id) => setOpenId((now) => (now === id ? '' : id))} />
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 14 },
  heading: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  list: { paddingVertical: 4 },
  day: { color: colors.brand, fontSize: 13, lineHeight: 20, fontWeight: '700', paddingTop: 10 },
  empty: { color: colors.muted, fontSize: 12, lineHeight: 18, paddingVertical: 12 },
});

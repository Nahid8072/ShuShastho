import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { BookingRow } from '../../components/BookingRow';
import { ErrorNote, SuccessNote } from '../../components/manage/kit';
import { AiSummary } from '../../components/AiSummary';
import { QuickActions, RoleWelcome, useSectionScroll } from '../../components/RoleDashboard';
import { StaffFooter } from '../../components/StaffFooter';
import { ActionButton, AppScreen, AppText, BiText, Card, ErrorRetry, KanthaCard, ScreenHeader } from '../../components/ui';
import { STAFF_QUEUE_POLL_MS } from '../../constants/clinical';
import { apiErrorText } from '../../utils/apiError';
import colors from '../../constants/colors';
import { useDesk } from '../../context/DeskContext';
import { useLanguage } from '../../context/LanguageContext';
import { useQueue } from '../../context/QueueContext';
import { usePoll, useQueuePoll } from '../../hooks/usePolling';
import { isBackendConfigured } from '../../services/api';
import { cancelAppointment, getUpcomingBookings, type DoctorBooking } from '../../services/data';
import { MONTHS_SHORT, toIsoDate, WEEKDAYS } from '../../utils/format';
import { UrgentBadge } from '../../components/UrgentPicker';
import { StaffDoctorPicker, useWorkplaceName } from '../../components/StaffDoctorPicker';

/**
 * Doctor's "today" screen: the booked-serial queue — who is with the doctor, who is next (with AI pre-visit
 * summary), Call next — and the bookings of the later days. A booking opens to its details (call, cancel); the
 * bell's notifications lead here with ?booking=. Emergency alerts go to the receptionist (and hospital admin), not here.
 */
export default function DoctorQueueScreen() {
  const { t, tf, L, nf, language } = useLanguage();
  const desk = useDesk();
  const { scrollRef, mark, scrollTo } = useSectionScroll();
  const workplace = useWorkplaceName();
  useQueuePoll(STAFF_QUEUE_POLL_MS);
  const [calling, setCalling] = useState(false);
  const [callError, setCallError] = useState('');

  // Bookings after today: the live queue above only holds one day.
  const { doctorId } = useQueue();
  const [upcoming, setUpcoming] = useState<{ doctorId: string; list: DoctorBooking[] } | null>(null);
  const [upcomingError, setUpcomingError] = useState<unknown>(null);
  const loadUpcoming = useCallback(() => {
    if (!doctorId) return;
    getUpcomingBookings(doctorId)
      .then((list) => {
        setUpcoming({ doctorId, list });
        setUpcomingError(null);
      })
      .catch(setUpcomingError);
  }, [doctorId]);
  usePoll(loadUpcoming, STAFF_QUEUE_POLL_MS);
  useEffect(loadUpcoming, [loadUpcoming]);
  const later = upcoming?.doctorId === doctorId ? upcoming.list : null;

  // The open booking: the one a notification points to, until the doctor opens or closes one here.
  const { booking = '', at = '' } = useLocalSearchParams<{ booking?: string; at?: string }>();
  const [picked, setPicked] = useState<{ at: string; id: string } | null>(null);
  const openId = picked?.at === at ? picked.id : booking;
  const toggle = (id: string) => setPicked({ at, id: openId === id ? '' : id });

  const [cancelled, setCancelled] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const cancel = async (id: string) => {
    setCancelled(false);
    setCancelError('');
    try {
      await cancelAppointment(id);
      setCancelled(true);
    } catch (error) {
      setCancelError(`${t('actionNotSaved')} ${apiErrorText(error, t)}`);
    }
    desk.reload();
    loadUpcoming();
  };

  // In calling order: urgent patients first, then by serial (serial numbers never change).
  const waiting = desk.patients
    .filter((p) => p.status === 'waiting')
    .sort((a, b) => Number(b.priority) - Number(a.priority) || a.serial - b.serial);
  const seen = desk.patients.filter((p) => p.status === 'done').length;
  const serving = desk.serving;
  const focus = serving ?? desk.nextCallable;

  const inUpcoming = later?.some((b) => b.appointmentId === booking) ?? false;
  const section = inUpcoming ? 'upcoming' : waiting.some((p) => p.appointmentId === booking) ? 'waiting' : '';
  const scrolledFor = useRef('');
  useEffect(() => {
    if (!booking || !section || scrolledFor.current === at) return;
    // After the lists above have been laid out.
    const timer = setTimeout(() => {
      scrolledFor.current = at;
      scrollTo(section);
    }, 400);
    return () => clearTimeout(timer);
  }, [booking, at, section, scrollTo]);

  const dayLabel = (iso: string) => {
    const [year, month, day] = iso.split('-').map(Number);
    return `${WEEKDAYS[language][new Date(year, month - 1, day).getDay()]}, ${nf(day)} ${MONTHS_SHORT[language][month - 1]}`;
  };
  const today = toIsoDate(new Date());

  const open = (serial: number) => router.push({ pathname: '/consult', params: { serial: String(serial) } });
  // Opens the consultation only after the server has called the patient; otherwise the reason shows with Retry.
  const callNext = async () => {
    if (calling) return;
    setCalling(true);
    setCallError('');
    try {
      const serial = await desk.callNext();
      if (serial) open(serial);
    } catch (error) {
      setCallError(`${t('actionNotSaved')} ${apiErrorText(error, t)}`);
    } finally {
      setCalling(false);
    }
  };
  const queueError = desk.loadError ? `${t('queueLoadFailed')} ${apiErrorText(desk.loadError, t)}` : '';

  return (
    <AppScreen
      header={<ScreenHeader title={L('destDoctor')} extra={workplace} />}
      contentStyle={styles.content}
      scrollRef={scrollRef}
      footer={<StaffFooter />}
    >
      <RoleWelcome workplace={workplace} />
      <StaffDoctorPicker />

      <QuickActions
        actions={[
          serving
            ? { key: 'consult', icon: 'document-text-outline', label: t('drOpenConsult'), onPress: () => open(serving.serial) }
            : { key: 'next', icon: 'megaphone-outline', label: t('drCallNext'), onPress: () => { void callNext(); }, count: waiting.length, disabled: !desk.nextCallable || calling },
          { key: 'list', icon: 'people-outline', label: L('drWaitingList')[language], onPress: () => scrollTo('waiting'), count: waiting.length },
          { key: 'upcoming', icon: 'calendar-number-outline', label: L('drUpcoming')[language], onPress: () => scrollTo('upcoming'), count: later?.length ?? 0 },
          // Visiting days, times and fee: saved on the server, so needs a backend.
          ...(isBackendConfigured()
            ? [{ key: 'schedule', icon: 'calendar-outline' as const, label: t('schLink'), onPress: () => router.push('/schedule') }]
            : []),
          { key: 'profile', icon: 'person-circle-outline', label: t('myProfile'), onPress: () => router.push('/my-profile') },
        ]}
      />

      {queueError ? <ErrorRetry message={queueError} onRetry={desk.reload} /> : null}
      {callError ? <ErrorRetry message={callError} onRetry={() => { void callNext(); }} busy={calling} /> : null}

      <View style={styles.stats}>
        <Stat label={t('areaWaiting')} value={nf(waiting.length)} />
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
            : <ActionButton label={calling ? t('pleaseWait') : t('drCallNext')} onPress={() => { void callNext(); }} disabled={calling} />}
        </KanthaCard>
      ) : queueError ? null : (
        <Card style={styles.empty}>
          <Ionicons name="people-outline" size={26} color={colors.muted} />
          <AppText style={styles.meta}>{t('drNoWaiting')}</AppText>
        </Card>
      )}

      <View onLayout={mark('waiting')}><BiText text={L('drWaitingList')} style={styles.heading} /></View>
      {cancelled ? <SuccessNote text={t('drCancelled')} /> : null}
      <ErrorNote text={cancelError} />
      <Card style={styles.list}>
        {waiting.length === 0 && !queueError ? <AppText style={[styles.meta, styles.pad]}>{t('drNoWaiting')}</AppText> : null}
        {waiting.map((patient, index) => (
          <BookingRow
            key={patient.serial}
            booking={{ ...patient, date: today }}
            divider={index > 0}
            badge={patient.priority ? <UrgentBadge reason={patient.priorityReason} /> : null}
            open={openId === (patient.appointmentId ?? `serial-${patient.serial}`)}
            onToggle={() => toggle(patient.appointmentId ?? `serial-${patient.serial}`)}
            onCancel={cancel}
          />
        ))}
      </Card>

      <View onLayout={mark('upcoming')}><BiText text={L('drUpcoming')} style={styles.heading} /></View>
      {upcomingError && !later ? <ErrorRetry message={`${t('drUpcomingFailed')} ${apiErrorText(upcomingError, t)}`} onRetry={loadUpcoming} /> : null}
      {later ? (
        <Card style={styles.list}>
          {later.length === 0 ? <AppText style={[styles.meta, styles.pad]}>{t('drNoUpcoming')}</AppText> : null}
          {later.map((b, index) => (
            <View key={b.appointmentId}>
              {b.date !== later[index - 1]?.date ? <AppText style={styles.day}>{dayLabel(b.date)}</AppText> : null}
              <BookingRow
                booking={b}
                divider={b.date === later[index - 1]?.date}
                open={openId === b.appointmentId}
                onToggle={() => toggle(b.appointmentId ?? '')}
                onCancel={cancel}
              />
            </View>
          ))}
        </Card>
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
  // Room under the last row for the floating "Ask AI" button.
  content: { paddingTop: 16, gap: 14, paddingBottom: 90 },
  stats: { flexDirection: 'row', gap: 10 },
  stat: { flex: 1, backgroundColor: colors.mint2, borderRadius: 16, padding: 14, alignItems: 'center' },
  statValue: { color: colors.brand, fontSize: 26, lineHeight: 36, fontWeight: '700' },
  statLabel: { color: colors.muted, fontSize: 12 },
  focus: { gap: 12 },
  eyebrow: { color: colors.green2, fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  focusTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  serial: { minWidth: 46, paddingVertical: 4, borderRadius: 10, backgroundColor: colors.mint2, alignItems: 'center' },
  serialText: { color: colors.brand, fontSize: 13, fontWeight: '700' },
  name: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  empty: { alignItems: 'center', gap: 6, paddingVertical: 22 },
  heading: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  list: { paddingVertical: 4 },
  day: { color: colors.brand, fontSize: 13, lineHeight: 20, fontWeight: '700', paddingTop: 10 },
  pad: { paddingVertical: 12 },
});

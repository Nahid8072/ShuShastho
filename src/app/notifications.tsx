import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect, type Href } from 'expo-router';
import React, { useCallback, useEffect, type ComponentProps } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppScreen, AppText, BiText, Card, ErrorRetry, ScreenHeader } from '../components/ui';
import { urgentReasonKey } from '../components/UrgentPicker';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { useAuth, type Role } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useNotifications } from '../context/NotificationContext';
import { timeLabel } from '../services/mock';
import type { AppNotification } from '../services/notifications';
import { apiErrorText } from '../utils/apiError';
import { MONTHS_SHORT, toIsoDate } from '../utils/format';
import { goBack } from '../utils/navigation';

type IconName = ComponentProps<typeof Ionicons>['name'];
type Tone = 'good' | 'bad' | 'warn' | 'info';
type Look = { icon: IconName; tone: Tone; title: TranslationKey; text?: TranslationKey };

const TONES: Record<Tone, { bg: string; fg: string }> = {
  good: { bg: colors.mint2, fg: colors.brand },
  bad: { bg: colors.redSoft, fg: colors.danger },
  warn: { bg: colors.yellow, fg: colors.yellowText },
  info: { bg: colors.blue, fg: colors.blueText },
};

const BED: Record<NonNullable<AppNotification['bedType']>, TranslationKey> = {
  general: 'bedGeneral', cabin: 'bedCabin', icu: 'bedIcu', ccu: 'bedCcu', nicu: 'bedNicu',
};
const AMBULANCE: Record<NonNullable<AppNotification['ambulanceType']>, TranslationKey> = {
  basic: 'ambulanceTypeBasic', ac: 'ambulanceTypeAc', icu: 'ambulanceTypeIcu',
};

/** Null for a type this version does not know yet. */
function lookOf(n: AppNotification): Look | null {
  const hospital = n.by === 'hospital';
  switch (n.type) {
    case 'booking_confirmed': return { icon: 'calendar', tone: 'good', title: 'ntBookingConfirmed' };
    case 'booking_cancelled': return { icon: 'close-circle', tone: 'bad', title: hospital ? 'ntBookingCancelledHospital' : 'ntBookingCancelledYou' };
    case 'serial_called': return { icon: 'megaphone', tone: 'good', title: 'ntCalled', text: 'ntCalledText' };
    case 'serial_next': return { icon: 'hourglass', tone: 'info', title: 'ntNext', text: 'ntNextText' };
    case 'serial_no_show': return { icon: 'person-remove', tone: 'bad', title: 'ntNoShow', text: 'ntNoShowText' };
    case 'serial_restored': return { icon: 'person-add', tone: 'good', title: 'ntRestored' };
    case 'serial_urgent': return { icon: 'flash', tone: 'warn', title: 'ntUrgent', text: 'ntUrgentText' };
    case 'queue_delay': return { icon: 'time', tone: 'warn', title: 'ntDelay', text: 'ntDelayText' };
    case 'ambulance_booked': return { icon: 'car', tone: 'good', title: 'ntAmbulanceBooked' };
    case 'ambulance_sent': return { icon: 'car', tone: 'good', title: 'ntAmbulanceSent' };
    case 'ambulance_cancelled': return hospital
      ? { icon: 'close-circle', tone: 'bad', title: 'ntAmbulanceCancelledHospital', text: 'ntAmbulanceCancelledText' }
      : { icon: 'close-circle', tone: 'bad', title: 'ntAmbulanceCancelledYou' };
    case 'bed_held': return { icon: 'bed', tone: 'good', title: 'ntBedHeld' };
    case 'bed_cancelled': return { icon: 'close-circle', tone: 'bad', title: hospital ? 'ntBedCancelledHospital' : 'ntBedCancelledYou' };
    case 'staff_booking_new': return { icon: 'calendar', tone: 'good', title: n.walkIn ? 'ntStaffWalkIn' : 'ntStaffBooking' };
    case 'staff_booking_cancelled': return { icon: 'close-circle', tone: 'bad', title: hospital ? 'ntStaffCancelledHospital' : 'ntStaffCancelledPatient' };
    case 'staff_serial_urgent': return { icon: 'flash', tone: 'warn', title: 'ntStaffUrgent' };
    case 'staff_serial_no_show': return { icon: 'person-remove', tone: 'bad', title: 'ntStaffNoShow' };
    case 'staff_serial_restored': return { icon: 'person-add', tone: 'good', title: 'ntStaffRestored' };
    case 'staff_ambulance_new': return { icon: 'car', tone: 'info', title: 'ntStaffAmbulance' };
    case 'staff_ambulance_cancelled': return { icon: 'close-circle', tone: 'bad', title: hospital ? 'ntStaffAmbulanceCancelledHospital' : 'ntStaffAmbulanceCancelledPatient' };
    case 'staff_bed_new': return { icon: 'bed', tone: 'info', title: 'ntStaffBed' };
    case 'staff_bed_cancelled': return { icon: 'close-circle', tone: 'bad', title: hospital ? 'ntStaffBedCancelledHospital' : 'ntStaffBedCancelledPatient' };
    default: return null;
  }
}

/** Patient: the screen it is about. Doctor: that booking on their dashboard. Other staff: no link. */
function hasLink(note: AppNotification, role?: Role): boolean {
  if (!note.type.startsWith('staff_')) return true;
  return role === 'doctor' && Boolean(note.appointmentId) && note.type !== 'staff_booking_cancelled';
}

function linkOf(note: AppNotification): Href {
  const { type } = note;
  if (type.startsWith('staff_')) {
    return { pathname: '/(doctor)', params: { booking: note.appointmentId ?? '', at: String(Date.now()) } };
  }
  if (type.startsWith('ambulance_')) return '/ambulance';
  if (type.startsWith('bed_')) return '/beds';
  return '/(tabs)/serials';
}

function minutesSince(at: Date): number {
  return Math.floor((Date.now() - at.getTime()) / 60_000);
}

/** Every role: the signed-in user's own booking, serial and cancellation updates. Opening it marks them read. */
export default function NotificationsScreen() {
  const { t, L } = useLanguage();
  const { items, unread, fresh, error, refresh, markSeen, closeList } = useNotifications();

  useFocusEffect(useCallback(() => {
    refresh();
    return closeList;
  }, [refresh, closeList]));
  // Also for the ones that arrive while the list is open.
  useEffect(() => {
    if (items && unread > 0) markSeen();
  }, [items, unread, markSeen]);

  return (
    <AppScreen header={<ScreenHeader title={L('ntTitle')} onBack={() => goBack('/')} />} contentStyle={styles.content}>
      {error && !items ? <ErrorRetry message={apiErrorText(error, t)} onRetry={refresh} /> : null}
      {!items && !error ? <AppText style={styles.meta}>{t('pleaseWait')}</AppText> : null}
      {items?.length === 0 ? (
        <Card style={styles.empty}>
          <Ionicons name="notifications-outline" size={34} color={colors.brand} />
          <BiText text={L('ntEmpty')} style={styles.title} />
          <AppText style={[styles.text, styles.center]}>{t('ntEmptyText')}</AppText>
        </Card>
      ) : null}
      {items?.length ? (
        <View style={styles.privateRow}>
          <Ionicons name="lock-closed-outline" size={13} color={colors.muted} />
          <AppText style={styles.meta}>{t('ntPrivate')}</AppText>
        </View>
      ) : null}
      {items?.map((note) => <NotificationRow key={note.id} note={note} isNew={!note.read || fresh.has(note.id)} />)}
    </AppScreen>
  );
}

function NotificationRow({ note, isNew }: { note: AppNotification; isNew: boolean }) {
  const { t, tf, nf, L, language } = useLanguage();
  const { session } = useAuth();
  const role = session?.role;
  const look = lookOf(note);
  if (!look) return null;
  const tone = TONES[look.tone];
  const open = () => {
    const link = linkOf(note);
    // The doctor's dashboard is already underneath: go back to it instead of stacking a second one.
    if (role === 'doctor') router.dismissTo(link);
    else router.navigate(link);
  };
  const linked = hasLink(note, role);

  const dayMonth = (iso: string) => {
    const [, month, day] = iso.split('-').map(Number);
    return `${nf(day)} ${MONTHS_SHORT[language][month - 1]}`;
  };
  const when = () => {
    const at = new Date(note.createdAt);
    const minutes = minutesSince(at);
    if (minutes < 1) return t('ntJustNow');
    if (minutes < 60) return tf('ntMinutes', { n: minutes });
    const clock = timeLabel(`${at.getHours()}:${at.getMinutes()}`)[language];
    return toIsoDate(at) === toIsoDate(new Date()) ? clock : `${dayMonth(toIsoDate(at))} · ${clock}`;
  };

  const facts = [
    note.patientName?.[language],
    note.serial ? tf('ntSerial', { serial: note.serial }) : '',
    note.doctorName?.[language],
    note.date ? dayMonth(note.date) : '',
    note.time ? timeLabel(note.time)[language] : '',
    note.placeName?.[language],
    note.ambulanceType ? t(AMBULANCE[note.ambulanceType]) : '',
    note.bedType ? t(BED[note.bedType]) : '',
    // The reference and the plate keep their own digits.
    note.plate, note.reference,
    note.reason && note.type.startsWith('staff_') ? t(urgentReasonKey(note.reason)) : '',
  ].filter(Boolean);

  const body = (
    <Card style={[styles.row, isNew && styles.rowNew]}>
      <View style={[styles.icon, { backgroundColor: tone.bg }]}>
        <Ionicons name={look.icon} size={20} color={tone.fg} />
      </View>
      <View style={styles.flex}>
        <BiText text={L(look.title)} style={styles.title} />
        {look.text ? (
          <AppText style={styles.text}>
            {tf(look.text, {
              reason: note.reason ? t(urgentReasonKey(note.reason)) : '',
              n: note.delayMinutes ?? 0, total: note.estimatedMinutes ?? 0,
            })}
          </AppText>
        ) : null}
        {facts.length > 0 ? <AppText style={styles.text}>{facts.join(' · ')}</AppText> : null}
        <AppText style={styles.meta}>{when()}</AppText>
      </View>
      {isNew ? <View style={styles.chip}><AppText style={styles.chipText}>{t('ntNew')}</AppText></View> : null}
      {linked ? <Ionicons name="chevron-forward" size={18} color={colors.muted} style={styles.chevron} /> : null}
    </Card>
  );
  if (!linked) return body;
  return (
    <Pressable accessibilityRole="button" onPress={open} style={({ pressed }) => pressed && styles.pressed}>
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { gap: 10 },
  pressed: { opacity: 0.85 },
  empty: { alignItems: 'center', gap: 8, paddingVertical: 32 },
  center: { textAlign: 'center' },
  privateRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 14 },
  rowNew: { borderColor: colors.green2, backgroundColor: colors.mint },
  icon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  title: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  text: { color: colors.text, fontSize: 13, lineHeight: 20 },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  chip: { backgroundColor: colors.danger, borderRadius: 20, paddingHorizontal: 8, paddingVertical: 1 },
  chipText: { color: colors.surface, fontSize: 10, lineHeight: 15, fontWeight: '700' },
  chevron: { alignSelf: 'center' },
});

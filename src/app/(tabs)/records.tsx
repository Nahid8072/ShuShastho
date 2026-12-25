import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { AppScreen, AppText, BiText, ErrorRetry, KanthaCard, ScreenHeader } from '../../components/ui';
import { useJourney } from '../../context/JourneyContext';
import { useLanguage } from '../../context/LanguageContext';
import colors from '../../constants/colors';
import { useUnreadChats } from '../../hooks/useConsultationChat';
import type { TranslationKey } from '../../constants/i18n';
import { daysBetween, type OrderStatus } from '../../services/care';
import { catalogDoctor, useCatalog } from '../../services/catalog';
import { getMyAppointments, subscribeAppointments, type Appointment } from '../../services/data';
import { timeLabel, type Localized } from '../../services/mock';
import { MONTHS_SHORT, toBanglaDigits, toIsoDate } from '../../utils/format';

type Filter = 'all' | 'visits' | 'reports' | 'medicines';
type Kind = 'visits' | 'reports' | 'medicines';
type IconName = React.ComponentProps<typeof MaterialCommunityIcons>['name'];
type Tone = 'plain' | 'report' | 'due' | 'upcoming';

type Item = {
  id: string;
  kind: Kind;
  icon: IconName;
  /** YYYY-MM-DD */
  date: string;
  /** Order within one day: visit, prescription, medicines, report, check-in, follow-up. */
  rank: number;
  time?: Localized;
  title: Localized;
  tone: Tone;
  done: boolean;
  tag?: { label: Localized; bg: string; fg: string };
  action?: { label: Localized; icon: IconName };
  onPress?: () => void;
  /** The action button's own target; without it the button does what the card does. */
  onAction?: () => void;
};

const FILTERS: { id: Filter; key: TranslationKey }[] = [
  { id: 'all', key: 'all' },
  { id: 'visits', key: 'visits' },
  { id: 'reports', key: 'reports' },
  { id: 'medicines', key: 'medicines' },
];

const PHARMACY_TAG_STYLE: Record<OrderStatus, { key: TranslationKey; bg: string; fg: string }> = {
  requested: { key: 'phStatusRequested', bg: colors.yellow, fg: colors.yellowText },
  accepted: { key: 'phStatusAccepted', bg: colors.blue, fg: colors.blueText },
  partial: { key: 'phStatusPartial', bg: colors.yellow, fg: colors.yellowText },
  rejected: { key: 'phStatusRejected', bg: colors.redSoft, fg: colors.danger },
  ready: { key: 'phStatusReady', bg: colors.mint2, fg: colors.brand },
};

const NO_NAME: Localized = { en: '', bn: '' };

/**
 * The patient's whole journey in one list, built from their real data: visits (bookings), prescriptions,
 * pharmacy reservations, lab reports, recovery check-ins (and today's due one) and the follow-up date.
 */
export default function RecordsScreen() {
  const { language, t, L } = useLanguage();
  const journey = useJourney();
  useCatalog(); // doctor names
  const [filter, setFilter] = useState<Filter>('all');
  const [appointments, setAppointments] = useState<Appointment[]>([]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      const load = () => {
        getMyAppointments().then((list) => active && setAppointments(list)).catch(() => undefined);
      };
      load();
      journey.reload();
      const unsubscribe = subscribeAppointments(load);
      return () => {
        active = false;
        unsubscribe();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  const today = toIsoDate(new Date());
  const { records, rx: latestRx, checkInToday } = journey;
  const { ids: unreadChats } = useUnreadChats('patient');

  const items = useMemo<Item[]>(() => {
    const list: Item[] = [];
    // The chat with the doctor about a finished visit: on its prescription, or on the visit when there is none.
    const chatAbout = (appointmentId: string): Partial<Item> => ({
      action: { label: L('ccMessageDoctor'), icon: 'chat-processing-outline' },
      onAction: () => router.push({ pathname: '/care-chat', params: { id: appointmentId } }),
      tag: unreadChats.includes(appointmentId) ? { label: L('ccNewTag'), bg: colors.redSoft, fg: colors.danger } : undefined,
    });
    const withRx = new Set(records.prescriptions.map((rx) => rx.appointmentId));
    for (const a of appointments) {
      if (a.status === 'cancelled') continue;
      const done = a.status === 'completed' || a.date < today;
      list.push({
        id: `visit-${a.id}`, kind: 'visits', icon: 'stethoscope', date: a.date, rank: 0,
        time: a.time ? timeLabel(a.time) : undefined,
        title: L('tlVisit', { doctor: catalogDoctor(a.doctorId)?.name ?? NO_NAME }),
        tone: done ? 'plain' : 'upcoming', done,
        onPress: done ? undefined : () => router.navigate('/(tabs)/serials'),
        ...(a.status === 'completed' && !withRx.has(a.id) ? chatAbout(a.id) : {}),
      });
    }
    for (const rx of records.prescriptions) {
      const open = () => router.push({ pathname: '/prescription', params: { id: rx.id } });
      list.push({
        id: `rx-${rx.id}`, kind: 'medicines', icon: 'file-document-outline', date: rx.date, rank: 1,
        title: L('tlRx', { n: rx.medicines.length }), tone: 'plain', done: true, onPress: open,
        ...chatAbout(rx.appointmentId),
      });
      if (rx.medicines.length === 0) continue;
      const order = records.orders.find((o) => o.prescriptionId === rx.id);
      if (order) {
        const style = PHARMACY_TAG_STYLE[order.status];
        list.push({
          id: `order-${order.id}`, kind: 'medicines', icon: 'pill', date: toIsoDate(new Date(order.createdAt)), rank: 2,
          title: L('tlMedReserved', { pharmacy: order.pharmacyName }), tone: 'plain', done: true,
          tag: { label: L(style.key), bg: style.bg, fg: style.fg }, onPress: open,
        });
      } else if (rx.id === latestRx?.id) {
        list.push({
          id: `order-pending-${rx.id}`, kind: 'medicines', icon: 'pill', date: rx.date, rank: 2,
          title: L('tlMedPending'), tone: 'upcoming', done: false, onPress: open,
        });
      }
    }
    for (const report of records.reports) {
      list.push({
        id: `report-${report.id}`, kind: 'reports', icon: 'flask-outline', date: report.date, rank: 3,
        title: L('tlReport', { title: report.title }), tone: 'report', done: true,
        tag: report.viewed ? undefined : { label: L('tagNew'), bg: colors.blue, fg: colors.blueText },
        action: report.summary ? { label: L('tlReportAction'), icon: 'creation' } : undefined,
        onPress: () => router.push({ pathname: '/report', params: { id: report.id } }),
      });
    }
    for (const checkIn of records.checkins) {
      list.push({
        id: `checkin-${checkIn.id}`, kind: 'visits', icon: 'heart-outline', date: checkIn.date, rank: 4,
        title: checkIn.day ? L('tlCheckin', { n: checkIn.day }) : L('tlCheckinPlain'), tone: 'plain', done: true,
        tag: checkIn.redFlag
          ? { label: L('ciAlertTitle'), bg: colors.redSoft, fg: colors.danger }
          : { label: L('tagDone'), bg: colors.mint2, fg: colors.brand },
      });
    }
    // Today's check-in is due while the latest medicine course is running.
    if (latestRx && latestRx.courseDays > 0 && !checkInToday) {
      const day = daysBetween(latestRx.date, today) + 1;
      if (day >= 1 && day <= latestRx.courseDays) {
        list.push({
          id: 'checkin-due', kind: 'visits', icon: 'heart-outline', date: today, rank: 4,
          title: L('tlCheckin', { n: day }), tone: 'due', done: false,
          tag: { label: L('tagDue'), bg: colors.yellow, fg: colors.yellowText },
          action: { label: L('startNow'), icon: 'heart-outline' },
          onPress: () => router.push('/checkin'),
        });
      }
    }
    if (latestRx?.followUpDate && latestRx.followUpDate >= today) {
      const doctorId = latestRx.doctorId;
      list.push({
        id: 'followup', kind: 'visits', icon: 'calendar-clock-outline', date: latestRx.followUpDate, rank: 5,
        title: L('tlFollowup'), tone: 'upcoming', done: false,
        onPress: () => router.push({ pathname: '/booking', params: { doctorId } }),
      });
    }
    return list.sort((a, b) => a.date.localeCompare(b.date) || a.rank - b.rank);
  }, [appointments, records, latestRx, checkInToday, unreadChats, today, L]);

  const visible = items.filter((item) => filter === 'all' || item.kind === filter);
  const doneCount = items.filter((item) => item.done).length;

  function dateOf(iso: string) {
    const [, m, d] = iso.split('-').map(Number);
    return `${language === 'bn' ? toBanglaDigits(d) : d} ${MONTHS_SHORT[language][m - 1]}`;
  }

  // The case card follows the latest prescription: its diagnosis (or the doctor) and the month of the visit.
  const caseDoctor = latestRx ? catalogDoctor(latestRx.doctorId)?.name ?? NO_NAME : NO_NAME;
  const caseTitle: Localized | null = latestRx
    ? latestRx.diagnosis.en.trim() ? latestRx.diagnosis : L('tlVisit', { doctor: caseDoctor })
    : null;
  const caseMonth = (lang: 'en' | 'bn') => {
    if (!latestRx) return '';
    const [y, m] = latestRx.date.split('-').map(Number);
    return `${MONTHS_SHORT[lang][m - 1]} ${lang === 'bn' ? toBanglaDigits(y) : y}`;
  };
  const caseOngoing = items.some((item) => !item.done);
  const loading = journey.status === 'loading' && items.length === 0;

  return (
    <AppScreen
      contentStyle={styles.content}
      header={
        <ScreenHeader title={L('timelineTitle')} extra="Records">
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
            {FILTERS.map(({ id, key }) => {
              const active = filter === id;
              return (
                <Pressable
                  key={id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => setFilter(id)}
                  style={[styles.filter, active && styles.filterActive]}
                >
                  <AppText style={[styles.filterText, active && styles.filterTextActive]}>{t(key)}</AppText>
                </Pressable>
              );
            })}
          </ScrollView>
        </ScreenHeader>
      }
    >

      {caseTitle ? (
        <KanthaCard style={styles.caseCard}>
          <View style={styles.caseTop}>
            <View style={styles.flex}>
              <AppText style={styles.caseTitle}>{caseTitle[language]} · {caseMonth(language)}</AppText>
              {language === 'bn' && caseTitle.en !== caseTitle.bn ? <AppText style={styles.caseSub}>{caseTitle.en} · {caseMonth('en')}</AppText> : null}
            </View>
            {caseOngoing ? <View style={styles.ongoing}><AppText style={styles.ongoingText}>{L('ongoing')[language]}</AppText></View> : null}
          </View>
          <View style={styles.progressRow}>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${items.length ? (doneCount / items.length) * 100 : 0}%` }]} />
            </View>
          </View>
          <AppText style={styles.caseSub}>{L('stepsProgress', { done: doneCount, total: items.length })[language]}</AppText>
        </KanthaCard>
      ) : null}

      {loading ? (
        <View style={styles.loading}><ActivityIndicator color={colors.brand} /><AppText style={styles.empty}>{t('loadingRecords')}</AppText></View>
      ) : journey.status === 'error' && items.length === 0 ? (
        <ErrorRetry message={t('connectionError')} onRetry={journey.reload} />
      ) : items.length === 0 ? (
        <AppText style={styles.empty}>{t('recordsEmpty')}</AppText>
      ) : visible.length === 0 ? (
        <AppText style={styles.empty}>{t('timelineEmpty')}</AppText>
      ) : null}

      <View>
        {visible.map((item, index) => (
          <TimelineRow
            key={item.id}
            item={item}
            date={dateOf(item.date)}
            isToday={item.date === today}
            last={index === visible.length - 1}
          />
        ))}
      </View>
      <AppText style={styles.privacy}>{t('privacyNote')}</AppText>
    </AppScreen>
  );
}

function TimelineRow({ item, date, isToday, last }: { item: Item; date: string; isToday: boolean; last: boolean }) {
  const { language, t } = useLanguage();
  const muted = item.tone === 'upcoming';
  const cardStyle = [
    styles.card,
    item.tone === 'report' && { borderColor: colors.blueText, borderWidth: 1.5 },
    item.tone === 'due' && { borderColor: colors.yellowText, borderWidth: 1.5 },
    muted && { backgroundColor: colors.mint },
  ];
  const accent = item.tone === 'report' ? colors.blueText : item.tone === 'due' ? colors.yellowText : colors.brand;
  const actionLabel = item.action ? (
    <>
      <MaterialCommunityIcons name={item.action.icon} size={14} color={accent} />
      <AppText style={[styles.actionText, { color: accent }]}>{item.action.label[language]}</AppText>
    </>
  ) : null;
  const content = (
    <>
      <View style={styles.cardHead}>
        <View style={styles.flex}>
          <BiText text={item.title} style={[styles.cardTitle, muted && { color: colors.muted }]} />
        </View>
        {item.tag ? (
          <View style={[styles.tag, { backgroundColor: item.tag.bg }]}>
            <AppText style={[styles.tagText, { color: item.tag.fg }]}>{item.tag.label[language]}</AppText>
          </View>
        ) : null}
        {item.onPress && (!item.action || item.onAction) ? <Ionicons name="chevron-forward" size={16} color={colors.muted} /> : null}
      </View>
      {item.action ? (
        item.onAction
          ? <Pressable accessibilityRole="button" onPress={item.onAction} hitSlop={6} style={[styles.action, { borderColor: accent }]}>{actionLabel}</Pressable>
          : <View style={[styles.action, { borderColor: accent }]}>{actionLabel}</View>
      ) : null}
    </>
  );

  return (
    <View style={styles.row}>
      <View style={styles.dateCol}>
        <AppText style={styles.date}>{date}</AppText>
        {isToday ? <AppText style={styles.time}>{t('today')}</AppText> : item.time ? <AppText style={styles.time}>{item.time[language]}</AppText> : null}
      </View>
      <View style={styles.rail}>
        <View style={[styles.dot, item.done ? styles.dotDone : styles.dotTodo]}>
          <MaterialCommunityIcons name={item.icon} size={17} color={item.done ? colors.brand : colors.muted} />
        </View>
        {!last ? <View style={styles.line} /> : null}
      </View>
      {item.onPress ? (
        <Pressable accessibilityRole="button" onPress={item.onPress} style={({ pressed }) => [cardStyle, styles.cardFlex, pressed && { opacity: 0.85 }]}>
          {content}
        </Pressable>
      ) : (
        <View style={[cardStyle, styles.cardFlex]}>{content}</View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { gap: 14 },
  filters: { gap: 8, paddingRight: 8 },
  filter: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 7 },
  filterActive: { backgroundColor: colors.brand, borderColor: colors.brand },
  filterText: { color: colors.text, fontSize: 12, fontWeight: '600' },
  filterTextActive: { color: colors.surface },
  caseCard: { gap: 8 },
  caseTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  caseTitle: { color: colors.text, fontSize: 15, lineHeight: 23, fontWeight: '700' },
  caseSub: { color: colors.muted, fontSize: 11, lineHeight: 16 },
  ongoing: { backgroundColor: colors.yellow, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4 },
  ongoingText: { color: colors.yellowText, fontSize: 12, fontWeight: '700' },
  progressRow: { flexDirection: 'row' },
  progressTrack: { flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.mint3, overflow: 'hidden' },
  progressFill: { height: 6, borderRadius: 3, backgroundColor: colors.brand },
  empty: { color: colors.muted, textAlign: 'center', fontSize: 13, lineHeight: 20, paddingVertical: 20 },
  loading: { alignItems: 'center', paddingTop: 20 },
  row: { flexDirection: 'row', gap: 8, minHeight: 64 },
  dateCol: { width: 52, alignItems: 'flex-end', paddingTop: 6 },
  date: { color: colors.text, fontSize: 11, fontWeight: '700' },
  time: { color: colors.muted, fontSize: 10, textAlign: 'right' },
  rail: { width: 34, alignItems: 'center' },
  dot: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  dotDone: { backgroundColor: colors.mint2 },
  dotTodo: { backgroundColor: colors.grey },
  line: { flex: 1, width: 2, backgroundColor: colors.border, marginVertical: 2 },
  card: { backgroundColor: colors.surface, borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 8, marginBottom: 10 },
  cardFlex: { flex: 1 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardTitle: { color: colors.text, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  tag: { borderRadius: 20, paddingHorizontal: 9, paddingVertical: 3 },
  tagText: { fontSize: 11, fontWeight: '700' },
  action: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 5 },
  actionText: { fontSize: 12, fontWeight: '600' },
  privacy: { color: colors.muted, textAlign: 'center', fontSize: 11, lineHeight: 17, paddingHorizontal: 10 },
});

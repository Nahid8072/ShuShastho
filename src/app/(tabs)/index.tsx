import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AmbulanceCancelledNotice } from '../../components/AmbulanceCancelledNotice';
import { AssistantLauncher, LAUNCHER_HEIGHT } from '../../components/AssistantLauncher';
import { ChatNotice } from '../../components/ChatNotice';
import { QueueNotices } from '../../components/QueueNotices';
import { AppScreen, AppText, BiText, Card, KanthaCard, ScreenHeader, SectionTitle } from '../../components/ui';
import { useAuth } from '../../context/AuthContext';
import { useJourney } from '../../context/JourneyContext';
import { useLanguage } from '../../context/LanguageContext';
import { useQueue } from '../../context/QueueContext';
import colors from '../../constants/colors';
import { byDistance, useApproxLocation } from '../../hooks/useApproxLocation';
import { catalogDoctor, catalogHospital, useCatalog } from '../../services/catalog';
import { timeLabel, type Localized } from '../../services/mock';
import { addDays, MONTHS_SHORT, toIsoDate, WEEKDAYS } from '../../utils/format';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

export default function HomeScreen() {
  const { language, t, tf, nf, L } = useLanguage();
  const queue = useQueue();
  const { session } = useAuth();
  const firstName = session?.name[language].trim().split(/\s+/)[0] ?? '';
  const catalog = useCatalog(); // re-render once doctors and hospitals have loaded
  // Nearest hospitals from the approximate location of the internet connection (no permission prompt).
  const here = useApproxLocation();
  const nearest = here ? byDistance(catalog.hospitals, here.coords, (h) => ({ lat: h.lat, lng: h.lng })).slice(0, 3) : [];
  const doctorCount = (hospitalId: string) => catalog.doctors.filter((d) => d.hospitalId === hospitalId).length;
  // The signed-in patient's own tracked booking (none: no card with someone else's serial).
  const doctor = queue.serial > 0 ? catalogDoctor(queue.doctorId) : undefined;
  const hospital = catalogHospital(doctor?.hospitalId);
  const weekday = WEEKDAYS[language][new Date().getDay()];
  // Medicine reminder only from the patient's own latest prescription, while its course is running.
  const { rx } = useJourney();
  const courseEnd = rx ? new Date(new Date(`${rx.date}T00:00:00`).getTime() + rx.courseDays * 86_400_000) : null;
  const reminders = rx && courseEnd && toIsoDate(courseEnd) >= toIsoDate(new Date()) ? rx.medicines.slice(0, 2) : [];
  const [, month, day] = queue.date.split('-').map(Number);
  const tomorrow = toIsoDate(addDays(new Date(), 1));
  const dayLabel = queue.date === toIsoDate(new Date()) ? t('today') : queue.date === tomorrow ? t('tomorrow') : `${nf(day)} ${MONTHS_SHORT[language][month - 1]}`;
  const visit = [dayLabel, queue.time ? timeLabel(queue.time)[language] : ''].filter(Boolean).join(' · ');

  return (
    <View style={styles.flex}>
    <AppScreen
      contentStyle={styles.screenContent}
      header={
        <ScreenHeader brand>
          <View style={styles.greeting}>
            <AppText style={styles.eyebrow}>{weekday} · {here?.city || t('dhaka')}</AppText>
            <BiText text={firstName ? L('greetingName', { name: firstName }) : L('greeting')} style={styles.greetingTitle} />
            <BiText text={L('greetingSubtitle')} style={styles.subtitle} />
          </View>
        </ScreenHeader>
      }
    >
      <AmbulanceCancelledNotice />
      <QueueNotices />

      {/* Booking entry points: a doctor's serial, an emergency bed / ICU / NICU right now, or an ambulance. */}
      {/* First on the page: nobody should have to scroll in an emergency. */}
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push('/emergency')}
        style={({ pressed }) => [styles.sosCard, pressed && styles.pressed]}
      >
        <View style={styles.sosIcon}><Ionicons name="warning" size={22} color={colors.surface} /></View>
        <View style={styles.flex}>
          <BiText text={L('emergencyButton')} style={styles.sosTitle} subStyle={styles.sosSubtitle} />
          <AppText style={styles.sosSubtitle}>{t('sosMeta')}</AppText>
        </View>
        <Ionicons name="chevron-forward" size={22} color={colors.surface} />
      </Pressable>
      <ChatNotice />
      <View style={styles.bookRow}>
        <BookButton
          icon="calendar-outline"
          title={L('bookSerialTitle')}
          meta={L('bookSerialMeta')}
          tone="green"
          onPress={() => router.push('/new-serial')}
        />
        <BookButton
          icon="bed-outline"
          title={L('bedsButtonTitle')}
          meta={L('bedsButtonMeta')}
          tone="red"
          onPress={() => router.push('/beds')}
        />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('ambulanceButtonTitle')}
        onPress={() => router.push('/ambulance')}
        style={({ pressed }) => [styles.ambulanceButton, pressed && styles.pressed]}
      >
        <View style={[styles.bookIcon, { backgroundColor: colors.danger }]}>
          <MaterialCommunityIcons name="ambulance" size={24} color={colors.surface} />
        </View>
        <View style={styles.flex}>
          <BiText text={L('ambulanceButtonTitle')} style={[styles.bookTitle, { color: '#A73D47' }]} subStyle={styles.bookSub} />
          <AppText style={styles.bookMeta} numberOfLines={1}>{t('ambulanceButtonMeta')}</AppText>
        </View>
        <Ionicons name="chevron-forward" size={20} color={colors.danger} />
      </Pressable>

      {doctor ? (
      <View style={styles.section}>
        <SectionTitle text={L('appointment')} />
        <KanthaCard style={styles.appointmentCard}>
          <View style={styles.appointmentTop}>
            <View style={styles.flex}>
              <AppText style={styles.doctorName}>{doctor.name[language]}</AppText>
              {hospital ? <AppText style={styles.meta}>{hospital.name[language]}</AppText> : null}
              <AppText style={styles.meta}>{visit}</AppText>
            </View>
            <View style={styles.serialBadge}>
              <AppText style={styles.serialLabel}>{t('yourSerial')}</AppText>
              <AppText style={styles.serialNumber}>#{nf(queue.serial)}</AppText>
            </View>
          </View>
          <View style={styles.appointmentFooter}>
            <View style={styles.statusRow}>
              <Ionicons name="ellipse" size={8} color={colors.success} />
              <AppText style={styles.waitingText}>
                {queue.notStarted
                  ? tf('queueStartsOn', { day: dayLabel })
                  : queue.isMyTurn ? t('yourTurn') : tf('peopleAhead', { n: queue.ahead })}
              </AppText>
            </View>
            <Pressable accessibilityRole="button" onPress={() => router.push('/(tabs)/serials')} style={styles.statusRow}>
              <AppText style={styles.linkText}>{t('seeQueue')}</AppText>
              <Ionicons name="chevron-forward" size={14} color={colors.brand} />
            </Pressable>
          </View>
        </KanthaCard>
      </View>
      ) : null}

      {here && nearest.length > 0 ? (
        <View style={styles.section}>
          <SectionTitle text={L('nearYou')} />
          <AppText style={styles.nearNote}>{tf('nearYouApprox', { city: here.city })}</AppText>
          <Card style={styles.nearList}>
            {nearest.map(({ item: place, km }, index) => (
              <Pressable
                key={place.id}
                accessibilityRole="button"
                accessibilityLabel={`${place.name[language]}, ${tf('distanceKm', { km: km.toFixed(1) })}`}
                onPress={() => router.push({ pathname: '/doctors', params: { q: place.name[language] } })}
                style={({ pressed }) => [styles.nearRow, index > 0 && styles.nearDivider, pressed && styles.pressed]}
              >
                <View style={styles.nearIcon}><Ionicons name="business-outline" size={20} color={colors.brand} /></View>
                <View style={styles.flex}>
                  <AppText style={styles.nearName} numberOfLines={1}>{place.name[language]}</AppText>
                  <AppText style={styles.meta} numberOfLines={1}>
                    {[place.area[language], tf('doctorsCountBase', { n: doctorCount(place.id) })].join(' · ')}
                  </AppText>
                </View>
                <View style={styles.nearRight}>
                  <AppText style={styles.nearKm}>{tf('distanceKm', { km: km.toFixed(1) })}</AppText>
                  <AppText style={styles.linkText}>{t('nearYouSeeDoctors')}</AppText>
                </View>
              </Pressable>
            ))}
          </Card>
        </View>
      ) : null}

      <View style={styles.section}>
        <SectionTitle text={L('quickActions')} />
        <View style={styles.quickGrid}>
          <QuickAction icon="medkit-outline" label={L('doctors')} color={colors.mint2} onPress={() => router.push('/(tabs)/doctors')} />
          <QuickAction icon="medical-outline" label={L('medicine')} color={colors.yellow} onPress={() => router.push('/prescription')} />
          <QuickAction icon="document-text-outline" label={L('reports')} color={colors.blue} onPress={() => router.push('/report')} />
        </View>
      </View>

      {reminders.length > 0 ? (
        <Pressable accessibilityRole="button" onPress={() => router.push('/prescription')}>
          <Card style={styles.reminderCard}>
            <View style={styles.reminderIcon}><Ionicons name="alarm-outline" size={22} color={colors.yellowText} /></View>
            <View style={styles.flex}>
              <BiText text={L('reminder')} style={styles.reminderTitle} />
              {reminders.map((med) => (
                <AppText key={med.id} style={styles.meta}>{med.name[language]} · {med.schedule[language]}</AppText>
              ))}
            </View>
          </Card>
        </Pressable>
      ) : null}
    </AppScreen>
    {/* AI chat: floating just above the tab bar; grows into the chat on tap. */}
    <AssistantLauncher />
    </View>
  );
}

function BookButton({ icon, title, meta, tone, onPress }: {
  icon: IconName;
  title: Localized;
  meta: Localized;
  tone: 'green' | 'red';
  onPress: () => void;
}) {
  const { language } = useLanguage();
  const red = tone === 'red';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title[language]}
      onPress={onPress}
      style={({ pressed }) => [styles.bookButton, red ? styles.bookRed : styles.bookGreen, pressed && styles.pressed]}
    >
      <View style={[styles.bookIcon, { backgroundColor: red ? colors.danger : colors.brand }]}>
        <Ionicons name={icon} size={22} color={colors.surface} />
      </View>
      <BiText text={title} style={[styles.bookTitle, red && { color: '#A73D47' }]} subStyle={styles.bookSub} />
      <AppText style={styles.bookMeta} numberOfLines={2}>{meta[language]}</AppText>
    </Pressable>
  );
}

function QuickAction({ icon, label, color, onPress }: {
  icon: IconName;
  label: Localized;
  color: string;
  onPress: () => void;
}) {
  const { language } = useLanguage();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label[language]}
      onPress={onPress}
      style={({ pressed }) => [styles.quickAction, pressed && styles.pressed]}
    >
      <View style={[styles.quickIcon, { backgroundColor: color }]}><Ionicons name={icon} size={22} color={colors.brand} /></View>
      <BiText text={label} style={styles.quickLabel} subStyle={styles.quickSub} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  greeting: { gap: 4, paddingTop: 2 },
  eyebrow: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  greetingTitle: { color: colors.text, fontSize: 26, lineHeight: 36, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 14, lineHeight: 22 },
  screenContent: { paddingBottom: LAUNCHER_HEIGHT + 32 },
  bookRow: { flexDirection: 'row', gap: 10 },
  bookButton: { flex: 1, borderRadius: 16, padding: 14, gap: 8, borderWidth: 1 },
  bookGreen: { backgroundColor: colors.mint2, borderColor: colors.mint3 },
  bookRed: { backgroundColor: colors.redSoft, borderColor: '#F6C9CF' },
  ambulanceButton: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, padding: 12, borderWidth: 1, backgroundColor: colors.redSoft, borderColor: '#F6C9CF', marginTop: -8 },
  bookIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  bookTitle: { color: colors.brand, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  bookSub: { fontSize: 10 },
  bookMeta: { color: colors.muted, fontSize: 11, lineHeight: 16 },
  pressed: { opacity: 0.83 },
  section: { gap: 12 },
  nearNote: { color: colors.muted, fontSize: 11, lineHeight: 16, marginTop: -6 },
  nearList: { paddingVertical: 4 },
  nearRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  nearDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  nearIcon: { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.mint2, alignItems: 'center', justifyContent: 'center' },
  nearName: { color: colors.text, fontSize: 14, lineHeight: 20, fontWeight: '600' },
  nearRight: { alignItems: 'flex-end', gap: 2 },
  nearKm: { color: colors.brand, fontSize: 13, fontWeight: '700' },
  appointmentCard: { gap: 14 },
  appointmentTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  doctorName: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 19 },
  serialBadge: { backgroundColor: colors.brandSoft, borderRadius: 12, paddingVertical: 7, paddingHorizontal: 12, alignItems: 'center' },
  serialLabel: { color: colors.brand, fontSize: 10, fontWeight: '700' },
  serialNumber: { color: colors.brand, fontSize: 24, lineHeight: 32, fontWeight: '700' },
  appointmentFooter: { paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  waitingText: { color: colors.success, fontSize: 13, fontWeight: '600' },
  linkText: { color: colors.brand, fontSize: 13, fontWeight: '600' },
  quickGrid: { flexDirection: 'row', gap: 10 },
  quickAction: { flex: 1, backgroundColor: colors.surface, borderRadius: 16, paddingVertical: 14, alignItems: 'center', gap: 8, borderColor: colors.border, borderWidth: 1 },
  quickIcon: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  quickLabel: { color: colors.text, fontSize: 12, fontWeight: '500', textAlign: 'center' },
  quickSub: { textAlign: 'center', fontSize: 10 },
  reminderCard: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  reminderIcon: { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.yellow, alignItems: 'center', justifyContent: 'center' },
  reminderTitle: { color: colors.text, fontSize: 14, lineHeight: 22, fontWeight: '700' },
  sosCard: { borderRadius: 16, padding: 15, backgroundColor: colors.danger, flexDirection: 'row', alignItems: 'center', gap: 12 },
  sosIcon: { width: 38, height: 38, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.2)', alignItems: 'center', justifyContent: 'center' },
  sosTitle: { color: colors.surface, fontSize: 18, lineHeight: 26, fontWeight: '700' },
  sosSubtitle: { color: colors.surface, fontSize: 12, lineHeight: 18 },
});

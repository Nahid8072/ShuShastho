import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { AmbulanceCancelledNotice } from '../components/AmbulanceCancelledNotice';
import { AppScreen, AppText, BiText, Card, Field, KanthaCard, ScreenHeader } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import type { TranslationKey } from '../constants/i18n';
import colors from '../constants/colors';
import { useApproxLocation } from '../hooks/useApproxLocation';
import {
  AMBULANCE_TYPES,
  bookAmbulance,
  cancelAmbulance,
  estimateFare,
  etaMinutes,
  loadAmbulances,
  useAmbulances,
  type Ambulance,
  type AmbulanceType,
  type PickupSource,
} from '../services/ambulances';
import { timeLabel } from '../services/mock';
import { call999 } from '../utils/emergency';
import { formatTaka } from '../utils/format';
import { AREAS, distanceKm, type Coords } from '../utils/geo';
import { coordsText, getDeviceLocation, readableAddress } from '../utils/location';
import { goBack } from '../utils/navigation';

const TYPE_LABEL: Record<AmbulanceType, TranslationKey> = {
  basic: 'ambulanceTypeBasic', ac: 'ambulanceTypeAc', icu: 'ambulanceTypeIcu',
};
const TYPE_TONE: Record<AmbulanceType, { bg: string; fg: string }> = {
  basic: { bg: colors.grey, fg: colors.text },
  ac: { bg: colors.blue, fg: colors.blueText },
  icu: { bg: colors.redSoft, fg: '#A73D47' },
};

type Filter = 'all' | AmbulanceType;
/** home = saved home address, gps = the phone's location now, here = approximate (internet) location, else an area id. */
type Origin = 'home' | 'gps' | 'here' | string;
type Gps =
  | { status: 'idle' | 'locating' | 'denied' | 'unavailable' }
  | { status: 'ok'; coords: Coords; place: string };

const hhmm = (date: Date) => `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
const dial = (phone: string, onFail: () => void) => Linking.openURL(`tel:${phone.replace(/[^\d+]/g, '')}`).catch(onFail);

/** Ambulance booking: AC, non-AC and ICU ambulances near the pickup area, call or book one. */
export default function AmbulanceScreen() {
  const { language, t, tf, L, nf } = useLanguage();
  const { session, profile } = useAuth();
  const data = useAmbulances();
  const here = useApproxLocation();
  const [filter, setFilter] = useState<Filter>('all');
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [pickup, setPickup] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [gps, setGps] = useState<Gps>({ status: 'idle' });
  const locateAttempt = useRef(0);
  const booking = data.activeBooking;

  // The patient's saved home address (profile), with its map point when they saved one.
  const homeAddress = profile?.address?.trim() ?? '';
  const homePoint: Coords | null = profile && profile.addressLat != null && profile.addressLng != null
    ? { lat: profile.addressLat, lng: profile.addressLng } : null;
  const gpsPoint = gps.status === 'ok' ? gps.coords : null;

  // Pickup: the user's choice, else home when saved, else "near me" when the location is known, else Dhanmondi.
  const chosen: Origin = origin ?? (homeAddress ? 'home' : here ? 'here' : AREAS[0].id);
  const areaPoint = (id: string) => AREAS.find((x) => x.id === id)?.coords ?? null;
  // Exact point to send the vehicle to (saved with the booking); distances fall back to an approximate one.
  const pickupPoint: Coords | null = chosen === 'home' ? homePoint : chosen === 'gps' ? gpsPoint : null;
  const from: Coords | null = pickupPoint
    ?? (chosen === 'home' || chosen === 'gps' || chosen === 'here' ? here?.coords ?? null : areaPoint(chosen));
  const source: PickupSource = chosen === 'home' ? 'home' : chosen === 'gps' && gpsPoint ? 'current' : 'area';

  const chooseHome = () => {
    locateAttempt.current += 1;
    setOrigin('home');
    setPickup(homeAddress);
  };

  const chooseArea = (id: string) => {
    locateAttempt.current += 1;
    setOrigin(id);
    setPickup('');
  };

  // "Use my current location": precise location (asks permission); denied / unavailable say what to do instead.
  const chooseCurrent = async () => {
    const mine = ++locateAttempt.current;
    setOrigin('gps');
    setPickup('');
    setGps({ status: 'locating' });
    const found = await getDeviceLocation();
    if (locateAttempt.current !== mine) return;
    if (!found.ok) return setGps({ status: found.reason });
    setGps({ status: 'ok', coords: found.coords, place: '' });
    const place = await readableAddress(found.coords);
    if (locateAttempt.current !== mine || !place) return;
    setGps({ status: 'ok', coords: found.coords, place });
    setPickup((typed) => typed || place);
  };

  const defaultPickup = () => {
    if (chosen === 'home') return homeAddress;
    if (chosen === 'gps') return gpsPoint ? tf('ambulanceCurrentPlace', { point: coordsText(gpsPoint) }) : '';
    if (chosen === 'here') return here?.city ?? '';
    return AREAS.find((x) => x.id === chosen)?.name[language] ?? '';
  };
  const kmTo = (x: Ambulance) => (from ? distanceKm(from, { lat: x.lat, lng: x.lng }) : null);

  const list = data.ambulances
    .filter((x) => filter === 'all' || x.type === filter)
    .map((ambulance) => ({ ambulance, km: kmTo(ambulance) }))
    // Free ones first, then nearest.
    .sort((p, q) => Number(q.ambulance.available > 0) - Number(p.ambulance.available > 0) || (p.km ?? 0) - (q.km ?? 0));

  const unavailable = () => setMessage(t('callUnavailable'));

  const onBook = async (ambulance: Ambulance, km: number | null) => {
    setBusyId(ambulance.id);
    setMessage('');
    const result = await bookAmbulance(ambulance, {
      pickup: pickup.trim() || defaultPickup(),
      distanceKm: km, name: session?.name.en, phone: session?.phone,
      point: pickupPoint, source,
    });
    setBusyId(null);
    if (!result.ok) {
      setMessage(t(result.reason === 'no_ambulance_free' ? 'ambulanceTaken' : result.reason === 'has_booking' ? 'ambulanceHasBooking' : 'ambulanceFailed'));
    }
  };

  const onCancel = async () => {
    setBusyId('cancel');
    const ok = await cancelAmbulance();
    setBusyId(null);
    if (!ok) setMessage(t('ambulanceFailed'));
  };

  const arrival = booking ? new Date(new Date(booking.createdAt).getTime() + booking.etaMinutes * 60_000) : null;

  return (
    <AppScreen
      header={<ScreenHeader tone="red" title={L('ambulanceTitle')} onBack={() => goBack('/(tabs)')} />}
      contentStyle={styles.content}
    >
      <AppText style={styles.intro}>{t('ambulanceIntro')}</AppText>

      {/* 999 always first: nothing on this screen may delay an emergency call. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t('emergencyButton')}: ${t('call999')}`}
        onPress={() => call999(unavailable, { patientName: session?.name.en, phone: session?.phone, source: 'sos' })}
        style={({ pressed }) => [styles.call999, pressed && styles.pressed]}
      >
        <Ionicons name="call" size={20} color={colors.surface} />
        <AppText style={styles.call999Text}>{t('emergencyButton')}</AppText>
      </Pressable>

      <AmbulanceCancelledNotice onAmbulanceScreen />

      {booking && arrival ? (
        <KanthaCard style={styles.bookedCard}>
          <View style={styles.row}>
            <MaterialCommunityIcons name="ambulance" size={24} color={colors.success} />
            <BiText text={L(booking.status === 'assigned' ? 'ambulanceBookedTitle' : 'ambulanceRequestedTitle')} style={styles.bookedTitle} />
          </View>
          <AppText style={styles.bookedLine}>{booking.ambulanceName[language]} · {t(TYPE_LABEL[booking.type])}</AppText>
          <View style={styles.refBox}>
            <AppText style={styles.refLabel}>{t('ambulanceBookedRef')}</AppText>
            <AppText style={styles.refValue}>{booking.reference}</AppText>
          </View>
          <AppText style={styles.meta}>
            {tf('ambulanceBookedEta', { time: timeLabel(hhmm(arrival))[language], min: booking.etaMinutes })}
          </AppText>
          {booking.pickup ? <AppText style={styles.meta}>{tf('ambulanceBookedPickup', { place: booking.pickup })}</AppText> : null}
          {booking.status === 'assigned' && booking.plate ? (
            <AppText style={styles.bookedLine}>{t('ambulanceAssignedVehicle').replace('{plate}', booking.plate).replace('{driver}', booking.driverName ?? '')}</AppText>
          ) : null}
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" onPress={() => dial(booking.driverPhone, unavailable)} style={[styles.smallButton, styles.smallPrimary]}>
              <Ionicons name="call" size={15} color={colors.surface} />
              <AppText style={styles.smallPrimaryText}>{t('ambulanceCallDriver')}</AppText>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={busyId !== null} onPress={onCancel} style={styles.smallButton}>
              <AppText style={styles.smallText}>{t('ambulanceCancel')}</AppText>
            </Pressable>
          </View>
        </KanthaCard>
      ) : null}

      {message ? <Card style={styles.note}><AppText style={styles.noteText}>{message}</AppText></Card> : null}

      {!booking ? (
        <View style={styles.section}>
          <AppText style={styles.label}>{t('ambulancePickupWhere')}</AppText>
          <PickupOption
            icon="home"
            title={t('ambulancePickupHome')}
            detail={homeAddress || t('ambulancePickupNoHome')}
            active={chosen === 'home'}
            disabled={!homeAddress}
            onPress={chooseHome}
            action={!homeAddress && profile ? { label: t('ambulanceAddHome'), onPress: () => router.push('/edit-profile') } : undefined}
          />
          <PickupOption
            icon="locate"
            title={t('ambulancePickupCurrent')}
            detail={
              chosen !== 'gps' ? '' : gps.status === 'locating' ? t('ambulanceLocating')
                : gps.status === 'ok' ? (gps.place || tf('ambulanceLocated', { point: nf(coordsText(gps.coords)) }))
                  : gps.status === 'denied' ? t('ambulanceLocationDenied')
                    : gps.status === 'unavailable' ? t('ambulanceLocationUnavailable') : ''
            }
            warn={chosen === 'gps' && (gps.status === 'denied' || gps.status === 'unavailable')}
            busy={chosen === 'gps' && gps.status === 'locating'}
            active={chosen === 'gps'}
            onPress={chooseCurrent}
          />
          <AppText style={styles.subLabel}>{t('ambulanceOrArea')}</AppText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            {[...(here ? [{ id: 'here', label: `${t('ambulanceNearMe')} · ${here.city}` }] : []),
              ...AREAS.map((x) => ({ id: x.id, label: x.name[language] }))].map(({ id, label }) => (
              <Chip key={id} label={label} active={chosen === id} onPress={() => chooseArea(id)} icon={id === 'here' ? 'locate' : undefined} />
            ))}
          </ScrollView>
          <Field value={pickup} onChangeText={setPickup} placeholder={t('ambulancePickup')} />
        </View>
      ) : null}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {(['all', ...AMBULANCE_TYPES] as Filter[]).map((key) => (
          <Chip
            key={key}
            label={key === 'all' ? t('ambulanceTypeAll') : t(TYPE_LABEL[key])}
            active={filter === key}
            onPress={() => setFilter(key)}
          />
        ))}
      </ScrollView>

      <View style={styles.statusRow}>
        <AppText style={styles.meta}>{data.ambulances.length > 0 ? tf('ambulanceCount', { n: list.length }) : ''}</AppText>
        <Pressable accessibilityRole="button" onPress={() => loadAmbulances()} style={styles.row}>
          <Ionicons name="refresh" size={14} color={colors.brand} />
          <AppText style={styles.linkText}>{t('bedsRefresh')}</AppText>
        </Pressable>
      </View>

      {data.status === 'loading' && data.ambulances.length === 0 ? <ActivityIndicator color={colors.brand} /> : null}
      {data.status === 'error' && data.ambulances.length === 0 ? (
        <Card style={styles.note}><AppText style={styles.noteText}>{t('ambulanceError')}</AppText></Card>
      ) : null}
      {data.status === 'ready' && !list.some(({ ambulance }) => ambulance.available > 0) ? (
        <Card style={styles.note}><AppText style={styles.noteText}>{t('ambulanceNoMatch')}</AppText></Card>
      ) : null}

      {list.map(({ ambulance, km }) => {
        const free = ambulance.available;
        const tone = TYPE_TONE[ambulance.type];
        const busy = busyId === ambulance.id;
        const canBook = free > 0 && !booking && busyId === null;
        const meta = [
          ambulance.area[language],
          km !== null ? tf('distanceKm', { km: km.toFixed(1) }) : '',
          free > 0 ? tf('ambulanceEta', { min: etaMinutes(km) }) : '',
        ].filter(Boolean).join(' · ');
        return (
          <Card key={ambulance.id} style={[styles.card, free === 0 && styles.cardBusy]}>
            <View style={styles.top}>
              <View style={[styles.icon, { backgroundColor: tone.bg }]}>
                <MaterialCommunityIcons name="ambulance" size={22} color={tone.fg} />
              </View>
              <View style={styles.flex}>
                <BiText text={ambulance.name} style={styles.name} subStyle={styles.nameSub} />
                <AppText style={styles.meta}>{meta}</AppText>
              </View>
            </View>

            <View style={styles.tags}>
              <Tag label={t(TYPE_LABEL[ambulance.type])} bg={tone.bg} fg={tone.fg} />
              {ambulance.oxygen ? <Tag label={t('ambulanceOxygen')} /> : null}
              {ambulance.paramedic ? <Tag label={t('ambulanceParamedic')} /> : null}
              <Tag label={t(ambulance.hospitalId ? 'ambulanceHospital' : 'ambulancePrivate')} />
            </View>

            <View style={styles.footer}>
              <View style={styles.flex}>
                <AppText style={[styles.free, free === 0 ? styles.freeNone : free === 1 ? styles.freeLow : styles.freeOk]}>
                  {free === 0 ? t('ambulanceNoneFree') : tf('ambulanceFreeOf', { n: free, total: ambulance.units })}
                </AppText>
                <AppText style={styles.fare}>{tf('ambulanceFare', { fare: formatTaka(estimateFare(ambulance, km)) })}</AppText>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${t('ambulanceCall')}: ${ambulance.name[language]}`}
                onPress={() => dial(ambulance.phone, unavailable)}
                style={({ pressed }) => [styles.smallButton, pressed && styles.pressed]}
              >
                <Ionicons name="call-outline" size={15} color={colors.brand} />
                <AppText style={styles.linkText}>{t('ambulanceCall')}</AppText>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: !canBook }}
                disabled={!canBook}
                onPress={() => onBook(ambulance, km)}
                style={({ pressed }) => [styles.smallButton, styles.bookButton, !canBook && !busy && styles.disabled, (pressed || busy) && styles.pressed]}
              >
                {busy ? <ActivityIndicator color={colors.surface} size="small" /> : null}
                <AppText style={styles.smallPrimaryText}>{busy ? t('ambulanceBooking') : t('ambulanceBook')}</AppText>
              </Pressable>
            </View>
          </Card>
        );
      })}

      <AppText style={styles.demo}>{t('ambulanceDemoNote')}</AppText>
    </AppScreen>
  );
}

function PickupOption({ icon, title, detail, active, onPress, disabled = false, busy = false, warn = false, action }: {
  icon: 'home' | 'locate';
  title: string;
  detail: string;
  active: boolean;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  warn?: boolean;
  action?: { label: string; onPress: () => void };
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled && !action}
      onPress={disabled ? action?.onPress : onPress}
      style={({ pressed }) => [styles.option, active && styles.optionActive, pressed && styles.pressed]}
    >
      <View style={[styles.optionIcon, active && styles.optionIconActive]}>
        {busy ? <ActivityIndicator size="small" color={colors.surface} />
          : <Ionicons name={icon} size={18} color={active ? colors.surface : colors.brand} />}
      </View>
      <View style={styles.flex}>
        <AppText style={styles.optionTitle}>{title}</AppText>
        {detail ? <AppText style={[styles.meta, warn && styles.warnText]}>{detail}</AppText> : null}
        {action ? <AppText style={styles.linkText}>{action.label}</AppText> : null}
      </View>
      {active ? <Ionicons name="checkmark-circle" size={20} color={colors.brand} /> : null}
    </Pressable>
  );
}

function Chip({ label, active, onPress, icon }: { label: string; active: boolean; onPress: () => void; icon?: 'locate' }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.chip, active && styles.chipActive]}
    >
      {icon ? <Ionicons name={icon} size={13} color={active ? colors.surface : colors.brand} /> : null}
      <AppText style={[styles.chipText, active && styles.chipTextActive]}>{label}</AppText>
    </Pressable>
  );
}

function Tag({ label, bg = colors.mint, fg = colors.muted }: { label: string; bg?: string; fg?: string }) {
  return (
    <View style={[styles.tag, { backgroundColor: bg }]}>
      <AppText style={[styles.tagText, { color: fg }]}>{label}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.4 },
  content: { gap: 14, paddingTop: 14 },
  intro: { color: colors.muted, fontSize: 13, lineHeight: 20 },
  call999: { minHeight: 52, borderRadius: 12, backgroundColor: colors.danger, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  call999Text: { color: colors.surface, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  bookedCard: { gap: 8 },
  bookedTitle: { color: colors.success, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  bookedLine: { color: colors.text, fontSize: 14, lineHeight: 21, fontWeight: '600' },
  refBox: { alignSelf: 'flex-start', backgroundColor: colors.mint2, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 8 },
  refLabel: { color: colors.brand, fontSize: 10, fontWeight: '700' },
  refValue: { color: colors.brand, fontSize: 22, lineHeight: 30, fontWeight: '700', letterSpacing: 1 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 4 },
  smallButton: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  smallPrimary: { backgroundColor: colors.brand, borderColor: colors.brand },
  smallPrimaryText: { color: colors.surface, fontSize: 13, fontWeight: '700' },
  smallText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  bookButton: { backgroundColor: colors.danger, borderColor: colors.danger },
  section: { gap: 8 },
  label: { color: colors.text, fontSize: 13, fontWeight: '700' },
  subLabel: { color: colors.muted, fontSize: 12, fontWeight: '600', marginTop: 2 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, padding: 12 },
  optionActive: { borderColor: colors.brand, backgroundColor: colors.mint },
  optionIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.mint2 },
  optionIconActive: { backgroundColor: colors.brand },
  optionTitle: { color: colors.text, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  warnText: { color: colors.yellowText },
  chips: { gap: 8, paddingRight: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, paddingHorizontal: 14, paddingVertical: 7 },
  chipActive: { backgroundColor: colors.brand, borderColor: colors.brand },
  chipText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  chipTextActive: { color: colors.surface },
  statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: -4 },
  linkText: { color: colors.brand, fontSize: 13, fontWeight: '600' },
  card: { gap: 10 },
  cardBusy: { opacity: 0.75 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  icon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  name: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  nameSub: { fontSize: 11 },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tag: { borderRadius: 20, paddingHorizontal: 10, paddingVertical: 3 },
  tagText: { fontSize: 11, fontWeight: '600' },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border },
  free: { fontSize: 13, fontWeight: '700' },
  freeOk: { color: colors.success },
  freeLow: { color: colors.yellowText },
  freeNone: { color: colors.danger },
  fare: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  note: { backgroundColor: colors.yellow, borderColor: colors.yellow },
  noteText: { color: colors.yellowText, fontSize: 13, lineHeight: 19 },
  demo: { color: colors.muted, fontSize: 11, lineHeight: 17, textAlign: 'center' },
});

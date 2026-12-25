import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { router, type Href } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { useLanguage } from '../context/LanguageContext';
import { usePoll } from '../hooks/usePolling';
import { DEMO_VEHICLE, cancelLocalBookingByHospital, dispatchLocalBooking, useLocalBooking, type AmbulanceBooking } from '../services/ambulances';
import { fetchAmbulanceRequests, isBackendConfigured, type ApiPickupSource } from '../services/api';
import { cancelHospitalRequest, dispatchRequest, loadFreeVehicles, type FreeVehicle, type FreeVehicles } from '../services/manage';
import { coordsText, mapsUrl } from '../utils/location';
import { Chip } from './form';
import { ConfirmButton, ErrorNote, SmallButton, SuccessNote, manageErrorText } from './manage/kit';
import { AppText, BiText, Card } from './ui';

const DISPATCH_POLL_MS = 10_000;

const TYPE_LABEL: Record<AmbulanceBooking['type'], TranslationKey> = {
  basic: 'ambulanceTypeBasic', ac: 'ambulanceTypeAc', icu: 'ambulanceTypeIcu',
};
const SOURCE_LABEL: Record<ApiPickupSource, TranslationKey> = {
  home: 'ambulanceSourceHome', current: 'ambulanceSourceCurrent', area: 'ambulanceSourceArea',
};
const STATUS_LABEL: Record<AmbulanceBooking['status'], TranslationKey> = {
  booked: 'mgReqWaiting', assigned: 'mgReqAssigned', cancelled: 'ambulanceStatusCancelled', completed: 'ambulanceStatusCompleted',
};
const isOpen = (x: AmbulanceBooking) => x.status === 'booked' || x.status === 'assigned';

function timeOf(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/**
 * The hospital's ambulance bookings: backend GET /v1/ambulances/requests (polled); demo mode: this device's booking.
 * `free` = the vehicles the front desk can send (null until loaded, or when not dispatching from here).
 */
function useDispatchList(canDispatch: boolean) {
  const local = useLocalBooking();
  const [items, setItems] = useState<AmbulanceBooking[]>([]);
  const [free, setFree] = useState<FreeVehicles | null>(null);
  // The newest read wins, so a poll that started before a dispatch / cancel cannot bring the old status back.
  const latest = useRef(0);
  const refresh = useCallback(() => {
    if (!isBackendConfigured()) return;
    const mine = ++latest.current;
    // A failure keeps the last list (the API client shows the connection banner for network problems).
    fetchAmbulanceRequests().then((rows) => { if (mine === latest.current) setItems(rows); }).catch(() => undefined);
    if (canDispatch) loadFreeVehicles().then((next) => { if (mine === latest.current) setFree(next); }).catch(() => undefined);
  }, [canDispatch]);
  usePoll(refresh, DISPATCH_POLL_MS);
  if (!isBackendConfigured()) {
    const vehicles: FreeVehicle[] = local ? [{ ...DEMO_VEHICLE, type: local.type }] : [];
    return { list: local ? [local] : [], free: canDispatch ? { managed: true, vehicles } : null, refresh };
  }
  return { list: items, free, refresh };
}

/**
 * Ambulance requests for the front desk and the hospital admin: who asked, which vehicle, and where to send it
 * (pickup address, plus a Google Maps pin when the patient shared a map point). The front desk also dispatches a
 * vehicle or cancels the request here.
 */
export function AmbulanceRequests({ manageHref, canDispatch = false }: {
  /** Hospital admin: where to accept / assign a vehicle / mark done (Manage → Ambulances). */
  manageHref?: Href;
  /** Front desk: Dispatch and Cancel buttons on each open request. */
  canDispatch?: boolean;
} = {}) {
  const { language, t, L, nf } = useLanguage();
  const { list, free, refresh } = useDispatchList(canDispatch);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ key: TranslationKey; ref: string; plate?: string } | null>(null);
  // Open requests first; a few finished / cancelled ones after them, dimmed.
  const active = list.filter(isOpen);
  const shown = [...active, ...list.filter((x) => !isOpen(x)).slice(0, 3)];
  const open = (url: string | null) => {
    if (url) Linking.openURL(url).catch(() => undefined);
  };

  // Plates and references keep their own digits (tf would turn them into Bangla digits).
  const act = async (item: AmbulanceBooking, job: () => Promise<unknown>, done: TranslationKey, plate?: string) => {
    setBusy(item.id);
    setError('');
    setNotice(null);
    try {
      await job();
      setNotice({ key: done, ref: item.reference, plate });
    } catch (e) {
      setError(manageErrorText(e, t));
    } finally {
      setBusy('');
      refresh();
    }
  };
  const dispatch = (item: AmbulanceBooking, vehicle?: FreeVehicle) => act(
    item,
    async () => (isBackendConfigured() ? dispatchRequest(item.id, vehicle?.id) : dispatchLocalBooking()),
    vehicle ? 'mgAssigned' : 'ambulanceDeskSent',
    vehicle?.plate,
  );
  const cancel = (item: AmbulanceBooking) => act(
    item, async () => (isBackendConfigured() ? cancelHospitalRequest(item.id) : cancelLocalBookingByHospital()), 'mgCancelled');

  return (
    <View style={styles.wrap}>
      <View style={styles.headRow}>
        <BiText text={L('ambulanceDispatchTitle')} style={styles.heading} />
        {manageHref ? (
          <Pressable accessibilityRole="link" onPress={() => router.push(manageHref)} style={[styles.button, styles.buttonPrimary]}>
            <Ionicons name="car-outline" size={14} color={colors.surface} />
            <AppText style={[styles.buttonText, styles.buttonTextPrimary]}>{t('mgDispatch')}</AppText>
          </Pressable>
        ) : null}
      </View>
      <ErrorNote text={error} />
      <SuccessNote text={notice ? t(notice.key).replace('{ref}', notice.ref).replace('{plate}', notice.plate ?? '') : ''} />
      {active.length === 0 ? <AppText style={styles.meta}>{t('ambulanceDispatchNone')}</AppText> : null}
      {shown.map((item) => {
        const point = item.pickupLat != null && item.pickupLng != null ? { lat: item.pickupLat, lng: item.pickupLng } : null;
        const link = mapsUrl(point, item.pickup);
        const booked = isOpen(item);
        const phone = item.phone?.replace(/[^\d+]/g, '') ?? '';
        return (
          <Card key={item.id} style={[styles.card, booked && styles.cardActive, !booked && styles.dim]}>
            <View style={styles.top}>
              <MaterialCommunityIcons name="ambulance" size={20} color={colors.danger} />
              <View style={styles.flex}>
                <AppText style={styles.name}>{item.patientName || (item.phone ? nf(item.phone) : '—')}</AppText>
                <AppText style={styles.meta}>
                  {[item.ambulanceName[language], t(TYPE_LABEL[item.type]), item.reference, nf(timeOf(item.createdAt))].filter(Boolean).join(' · ')}
                </AppText>
              </View>
              <View style={[styles.chip, booked && styles.chipActive]}>
                <AppText style={[styles.chipText, booked && styles.chipTextActive]}>{t(STATUS_LABEL[item.status])}</AppText>
              </View>
            </View>

            <View style={styles.place}>
              <Ionicons name="location" size={16} color={colors.brand} />
              <View style={styles.flex}>
                <AppText style={styles.placeLabel}>
                  {t('ambulanceDispatchFrom')}
                  {item.pickupSource ? ` · ${t(SOURCE_LABEL[item.pickupSource])}` : ''}
                </AppText>
                <AppText style={styles.placeText}>{item.pickup || t('ambulanceDispatchNoPlace')}</AppText>
                {point ? <AppText style={styles.meta}>{coordsText(point)}</AppText> : null}
                {item.status === 'assigned' && item.plate ? (
                  <AppText style={styles.meta}>{t('mgVehicle')}: {item.plate} · {item.driverName}</AppText>
                ) : null}
              </View>
            </View>

            {booked ? (
              <View style={styles.actions}>
                {link ? (
                  <Pressable accessibilityRole="link" onPress={() => open(link)} style={[styles.button, styles.buttonPrimary]}>
                    <Ionicons name="map" size={14} color={colors.surface} />
                    <AppText style={[styles.buttonText, styles.buttonTextPrimary]}>{t('ambulanceDispatchMap')}</AppText>
                  </Pressable>
                ) : null}
                {phone ? (
                  <Pressable accessibilityRole="button" onPress={() => open(`tel:${phone}`)} style={styles.button}>
                    <Ionicons name="call-outline" size={14} color={colors.brand} />
                    <AppText style={styles.buttonText}>{t('ambulanceDispatchCall')}</AppText>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {booked && canDispatch ? (
              <DeskActions item={item} free={free} busy={busy === item.id} onDispatch={(v) => dispatch(item, v)} onCancel={() => cancel(item)} />
            ) : null}
          </Card>
        );
      })}
    </View>
  );
}

/** Front desk: choose a free vehicle of the requested type and dispatch it, or cancel the request (second tap confirms). */
function DeskActions({ item, free, busy, onDispatch, onCancel }: {
  item: AmbulanceBooking; free: FreeVehicles | null; busy: boolean;
  onDispatch: (vehicle?: FreeVehicle) => void; onCancel: () => void;
}) {
  const { t } = useLanguage();
  const [chosen, setChosen] = useState('');
  const waiting = item.status === 'booked';
  const vehicles = free?.vehicles.filter((v) => v.type === item.type) ?? [];
  const pick = vehicles.find((v) => v.id === chosen) ?? vehicles[0];
  // A hospital without a vehicle list dispatches without choosing one.
  const canSend = waiting && free !== null && (!free.managed || pick !== undefined);

  return (
    <View style={styles.desk}>
      {waiting && vehicles.length ? (
        <View style={styles.actions}>
          {vehicles.map((v) => <Chip key={v.id} label={`${v.plate} · ${v.driverName}`} active={pick?.id === v.id} onPress={() => setChosen(v.id)} />)}
        </View>
      ) : null}
      {waiting && free?.managed && !pick ? <AppText style={styles.warn}>{t('ambulanceDeskNoVehicle')}</AppText> : null}
      <View style={styles.actions}>
        {canSend ? <SmallButton label={busy ? '…' : t('mgDispatch')} tone="primary" icon="car-outline" disabled={busy} onPress={() => onDispatch(pick)} /> : null}
        <ConfirmButton label={t('mgCancelRequest')} confirmLabel={t('mgCancelConfirm')} icon="close" disabled={busy} onConfirm={onCancel} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  wrap: { gap: 10 },
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  heading: { color: colors.danger, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  card: { gap: 10 },
  cardActive: { borderColor: '#F6C9CF' },
  dim: { opacity: 0.55 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { color: colors.text, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  place: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, backgroundColor: colors.mint, borderRadius: 12, padding: 10 },
  placeLabel: { color: colors.brand, fontSize: 11, fontWeight: '700' },
  placeText: { color: colors.text, fontSize: 13, lineHeight: 20 },
  chip: { borderRadius: 20, paddingHorizontal: 10, paddingVertical: 3, backgroundColor: colors.grey },
  chipActive: { backgroundColor: colors.danger },
  chipText: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  chipTextActive: { color: colors.surface },
  desk: { gap: 10, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 },
  warn: { color: colors.yellowText, fontSize: 12, lineHeight: 18 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, paddingHorizontal: 12, paddingVertical: 7 },
  buttonPrimary: { backgroundColor: colors.brand, borderColor: colors.brand },
  buttonText: { color: colors.text, fontSize: 12, fontWeight: '600' },
  buttonTextPrimary: { color: colors.surface },
});

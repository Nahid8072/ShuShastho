import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { router, type Href } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { useLanguage } from '../context/LanguageContext';
import { usePoll } from '../hooks/usePolling';
import { useLocalBooking, type AmbulanceBooking } from '../services/ambulances';
import { fetchAmbulanceRequests, isBackendConfigured, type ApiPickupSource } from '../services/api';
import { coordsText, mapsUrl } from '../utils/location';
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

/** The hospital's ambulance bookings: backend GET /v1/ambulances/requests (polled); demo mode: this device's booking. */
function useDispatchList(): AmbulanceBooking[] {
  const local = useLocalBooking();
  const [items, setItems] = useState<AmbulanceBooking[]>([]);
  const inFlight = useRef(false);
  const refresh = useCallback(() => {
    if (!isBackendConfigured() || inFlight.current) return;
    inFlight.current = true;
    // A failure keeps the last list (the API client shows the connection banner for network problems).
    fetchAmbulanceRequests()
      .then(setItems)
      .catch(() => undefined)
      .finally(() => {
        inFlight.current = false;
      });
  }, []);
  usePoll(refresh, DISPATCH_POLL_MS);
  if (!isBackendConfigured()) return local ? [local] : [];
  return items;
}

/**
 * Ambulance requests for the front desk and the hospital admin: who asked, which vehicle, and where to send it
 * (pickup address, plus a Google Maps pin when the patient shared a map point).
 */
export function AmbulanceRequests({ manageHref }: {
  /** Hospital admin: where to accept / assign a vehicle / mark done (Manage → Ambulances). */
  manageHref?: Href;
} = {}) {
  const { language, t, L, nf } = useLanguage();
  const list = useDispatchList();
  // Open requests first; a few finished / cancelled ones after them, dimmed.
  const active = list.filter(isOpen);
  const shown = [...active, ...list.filter((x) => !isOpen(x)).slice(0, 3)];
  const open = (url: string | null) => {
    if (url) Linking.openURL(url).catch(() => undefined);
  };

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
          </Card>
        );
      })}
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
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, paddingHorizontal: 12, paddingVertical: 7 },
  buttonPrimary: { backgroundColor: colors.brand, borderColor: colors.brand },
  buttonText: { color: colors.text, fontSize: 12, fontWeight: '600' },
  buttonTextPrimary: { color: colors.surface },
});

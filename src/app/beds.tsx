import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { AppScreen, AppText, BiText, Card, KanthaCard, ScreenHeader } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import type { TranslationKey } from '../constants/i18n';
import colors from '../constants/colors';
import { useApproxLocation } from '../hooks/useApproxLocation';
import { holdBed, loadBeds, releaseHold, useBeds, type BedHospital } from '../services/beds';
import { BED_TYPES, timeLabel, type BedType } from '../services/mock';
import { call999 } from '../utils/emergency';
import { distanceKm } from '../utils/geo';
import { goBack } from '../utils/navigation';

const BED_LABEL: Record<BedType, TranslationKey> = {
  general: 'bedGeneral', cabin: 'bedCabin', icu: 'bedIcu', ccu: 'bedCcu', nicu: 'bedNicu',
};
const BED_ICON: Record<BedType, React.ComponentProps<typeof Ionicons>['name']> = {
  general: 'bed-outline', cabin: 'home-outline', icu: 'pulse-outline', ccu: 'heart-outline', nicu: 'happy-outline',
};

type Filter = 'all' | BedType;
type Pick = { hospitalId: string; type: BedType } | null;

const hhmm = (date: Date) => `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;

/** Emergency bed finder: free general beds, cabins, ICU, CCU and NICU at Dhaka hospitals, with a 30-minute bed hold. */
export default function BedsScreen() {
  const { language, t, tf, L, nf } = useLanguage();
  const { session } = useAuth();
  const beds = useBeds();
  const here = useApproxLocation();
  const [filter, setFilter] = useState<Filter>('all');
  const [pick, setPick] = useState<Pick>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const hold = beds.activeHold;

  const free = (h: BedHospital, type: BedType) => h.beds[type]?.available ?? 0;
  const list = beds.hospitals
    .map((hospital) => ({ hospital, km: here ? distanceKm(here.coords, { lat: hospital.lat, lng: hospital.lng }) : null }))
    .filter(({ hospital }) => filter === 'all' || free(hospital, filter) > 0)
    .sort((a, b) => {
      // Nearest first when the location is known; otherwise the most free beds of the chosen type.
      if (a.km !== null && b.km !== null) return a.km - b.km;
      if (filter !== 'all') return free(b.hospital, filter) - free(a.hospital, filter);
      return 0;
    });

  const openMap = (lat: number, lng: number) => {
    Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`).catch(() => undefined);
  };

  const onHold = async (hospital: BedHospital, type: BedType) => {
    setBusy(true);
    setMessage('');
    const result = await holdBed(hospital, type, { name: session?.name.en, phone: session?.phone });
    setBusy(false);
    if (result.ok) setPick(null);
    else setMessage(t(result.reason === 'no_bed_free' ? 'bedsTaken' : result.reason === 'has_hold' ? 'bedsHasHold' : 'bedsHoldFailed'));
  };

  const onCancel = async () => {
    setBusy(true);
    const ok = await releaseHold();
    setBusy(false);
    if (!ok) setMessage(t('bedsHoldFailed'));
  };

  const heldHospital = hold ? beds.hospitals.find((h) => h.id === hold.hospitalId) : undefined;

  return (
    <AppScreen
      header={<ScreenHeader tone="red" title={L('bedsTitle')} onBack={() => goBack('/(tabs)')} />}
      contentStyle={styles.content}
    >
      <AppText style={styles.intro}>{t('bedsIntro')}</AppText>

      {/* 999 always first: nothing on this screen may delay an emergency call. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t('emergencyButton')}: ${t('call999')}`}
        onPress={() => call999(() => setMessage(t('callUnavailable')), { patientName: session?.name.en, phone: session?.phone, source: 'sos' })}
        style={({ pressed }) => [styles.call999, pressed && styles.pressed]}
      >
        <Ionicons name="call" size={20} color={colors.surface} />
        <AppText style={styles.call999Text}>{t('emergencyButton')}</AppText>
      </Pressable>

      {hold ? (
        <KanthaCard style={styles.holdCard}>
          <View style={styles.holdTop}>
            <Ionicons name="checkmark-circle" size={22} color={colors.success} />
            <BiText text={L('bedsHoldTitle')} style={styles.holdTitle} />
          </View>
          <AppText style={styles.holdLine}>{t(BED_LABEL[hold.bedType])} · {hold.hospitalName[language]}</AppText>
          <View style={styles.refBox}>
            <AppText style={styles.refLabel}>{t('bedsHoldRef')}</AppText>
            <AppText style={styles.refValue}>{hold.reference}</AppText>
          </View>
          <AppText style={styles.meta}>{tf('bedsHoldUntil', { time: timeLabel(hhmm(new Date(hold.expiresAt)))[language] })}</AppText>
          <View style={styles.holdActions}>
            {heldHospital ? (
              <Pressable accessibilityRole="button" onPress={() => openMap(heldHospital.lat, heldHospital.lng)} style={[styles.smallButton, styles.smallPrimary]}>
                <Ionicons name="navigate" size={15} color={colors.surface} />
                <AppText style={styles.smallPrimaryText}>{t('bedsDirections')}</AppText>
              </Pressable>
            ) : null}
            <Pressable accessibilityRole="button" disabled={busy} onPress={onCancel} style={styles.smallButton}>
              <AppText style={styles.smallText}>{t('bedsHoldCancel')}</AppText>
            </Pressable>
          </View>
        </KanthaCard>
      ) : null}

      {message ? <Card style={styles.note}><AppText style={styles.noteText}>{message}</AppText></Card> : null}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {(['all', ...BED_TYPES] as Filter[]).map((key) => {
          const active = filter === key;
          return (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => setFilter(key)}
              style={[styles.chip, active && styles.chipActive]}
            >
              <AppText style={[styles.chipText, active && styles.chipTextActive]}>
                {key === 'all' ? t('bedsFilterAll') : t(BED_LABEL[key])}
              </AppText>
            </Pressable>
          );
        })}
      </ScrollView>

      <View style={styles.statusRow}>
        <AppText style={styles.meta}>
          {[
            beds.hospitals.length > 0 ? tf('bedsCount', { n: list.length }) : '',
            beds.loadedAt ? tf('bedsUpdated', { time: timeLabel(hhmm(new Date(beds.loadedAt)))[language] }) : '',
          ].filter(Boolean).join(' · ')}
        </AppText>
        <Pressable accessibilityRole="button" onPress={() => loadBeds()} style={styles.refresh}>
          <Ionicons name="refresh" size={14} color={colors.brand} />
          <AppText style={styles.linkText}>{t('bedsRefresh')}</AppText>
        </Pressable>
      </View>
      {!hold ? <AppText style={styles.hint}>{t('bedsPickHint')}</AppText> : null}

      {beds.status === 'loading' && beds.hospitals.length === 0 ? <ActivityIndicator color={colors.brand} /> : null}
      {beds.status === 'error' && beds.hospitals.length === 0 ? (
        <Card style={styles.note}><AppText style={styles.noteText}>{t('bedsError')}</AppText></Card>
      ) : null}
      {beds.status === 'ready' && list.length === 0 ? (
        <Card style={styles.note}><AppText style={styles.noteText}>{t('bedsNoMatch')}</AppText></Card>
      ) : null}

      {list.map(({ hospital, km }) => {
        const picked = pick?.hospitalId === hospital.id ? pick.type : null;
        return (
          <Card key={hospital.id} style={styles.card}>
            <View style={styles.top}>
              <View style={styles.hospitalIcon}><Ionicons name="business-outline" size={20} color={colors.danger} /></View>
              <View style={styles.flex}>
                <BiText text={hospital.name} style={styles.name} subStyle={styles.nameSub} />
                <AppText style={styles.meta}>
                  {[hospital.area[language], km !== null ? tf('distanceKm', { km: km.toFixed(1) }) : '', hospital.emergency24h ? t('beds24h') : '']
                    .filter(Boolean).join(' · ')}
                </AppText>
              </View>
            </View>

            <View style={styles.grid}>
              {BED_TYPES.map((type) => {
                const bed = hospital.beds[type];
                const has = !!bed && bed.total > 0;
                const n = bed?.available ?? 0;
                const tone = !has ? styles.toneNone : n === 0 ? styles.toneFull : n <= 2 ? styles.toneLow : styles.toneOk;
                const selectable = has && n > 0 && !hold;
                return (
                  <Pressable
                    key={type}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: !selectable, selected: picked === type }}
                    disabled={!selectable}
                    onPress={() => { setMessage(''); setPick(picked === type ? null : { hospitalId: hospital.id, type }); }}
                    style={[styles.bed, tone, (picked === type || (!picked && filter === type)) && styles.bedSelected]}
                  >
                    <View style={styles.bedHead}>
                      <Ionicons name={BED_ICON[type]} size={14} color={colors.text} />
                      <AppText style={styles.bedLabel} numberOfLines={1}>{t(BED_LABEL[type])}</AppText>
                    </View>
                    <AppText style={styles.bedCount}>{has ? nf(n) : '—'}</AppText>
                    <AppText style={styles.bedMeta} numberOfLines={1}>
                      {!has ? t('bedsNone') : n === 0 ? t('bedsFull') : tf('bedsFreeOf', { n, total: bed.total })}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>

            {picked ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() => onHold(hospital, picked)}
                style={({ pressed }) => [styles.holdButton, (pressed || busy) && styles.pressed]}
              >
                {busy ? <ActivityIndicator color={colors.surface} size="small" /> : <Ionicons name="bed" size={18} color={colors.surface} />}
                <AppText style={styles.holdButtonText}>
                  {busy ? t('bedsHolding') : tf('bedsHoldButton', { type: t(BED_LABEL[picked]) })}
                </AppText>
              </Pressable>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${t('bedsDirections')}: ${hospital.name[language]}`}
                onPress={() => openMap(hospital.lat, hospital.lng)}
                style={({ pressed }) => [styles.directions, pressed && styles.pressed]}
              >
                <Ionicons name="navigate-outline" size={16} color={colors.brand} />
                <AppText style={styles.linkText}>{t('bedsDirections')}</AppText>
              </Pressable>
            )}
          </Card>
        );
      })}

      <AppText style={styles.demo}>{t('bedsDemoNote')}</AppText>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.85 },
  content: { gap: 14, paddingTop: 14 },
  intro: { color: colors.muted, fontSize: 13, lineHeight: 20 },
  call999: { minHeight: 52, borderRadius: 12, backgroundColor: colors.danger, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  call999Text: { color: colors.surface, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  holdCard: { gap: 8 },
  holdTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  holdTitle: { color: colors.success, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  holdLine: { color: colors.text, fontSize: 14, lineHeight: 21, fontWeight: '600' },
  refBox: { alignSelf: 'flex-start', backgroundColor: colors.mint2, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 8 },
  refLabel: { color: colors.brand, fontSize: 10, fontWeight: '700' },
  refValue: { color: colors.brand, fontSize: 22, lineHeight: 30, fontWeight: '700', letterSpacing: 1 },
  holdActions: { flexDirection: 'row', gap: 8, marginTop: 4 },
  smallButton: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  smallPrimary: { backgroundColor: colors.brand, borderColor: colors.brand },
  smallPrimaryText: { color: colors.surface, fontSize: 13, fontWeight: '600' },
  smallText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  chips: { gap: 8, paddingRight: 8 },
  chip: { borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, paddingHorizontal: 14, paddingVertical: 7 },
  chipActive: { backgroundColor: colors.brand, borderColor: colors.brand },
  chipText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  chipTextActive: { color: colors.surface },
  statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: -4 },
  refresh: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4 },
  hint: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: -8 },
  linkText: { color: colors.brand, fontSize: 13, fontWeight: '600' },
  card: { gap: 12 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  hospitalIcon: { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.redSoft, alignItems: 'center', justifyContent: 'center' },
  name: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  nameSub: { fontSize: 11 },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  bed: { flexBasis: '30%', flexGrow: 1, borderRadius: 12, padding: 10, gap: 2, borderWidth: 1.5, borderColor: 'transparent' },
  bedSelected: { borderColor: colors.brand },
  bedHead: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  bedLabel: { flex: 1, color: colors.text, fontSize: 11, fontWeight: '600' },
  bedCount: { color: colors.text, fontSize: 22, lineHeight: 30, fontWeight: '700' },
  bedMeta: { color: colors.muted, fontSize: 10, lineHeight: 14 },
  toneOk: { backgroundColor: colors.mint2 },
  toneLow: { backgroundColor: colors.yellow },
  toneFull: { backgroundColor: colors.redSoft },
  toneNone: { backgroundColor: colors.grey, opacity: 0.7 },
  holdButton: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 12, backgroundColor: colors.brand },
  holdButtonText: { color: colors.surface, fontSize: 14, fontWeight: '700' },
  directions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border },
  note: { backgroundColor: colors.yellow, borderColor: colors.yellow },
  noteText: { color: colors.yellowText, fontSize: 13, lineHeight: 19 },
  demo: { color: colors.muted, fontSize: 11, lineHeight: 17, textAlign: 'center' },
});

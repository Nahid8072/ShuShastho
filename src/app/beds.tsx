import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { AppScreen, AppText, BiText, Card, ScreenHeader } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import type { TranslationKey } from '../constants/i18n';
import colors from '../constants/colors';
import { useApproxLocation } from '../hooks/useApproxLocation';
import { useCatalog } from '../services/catalog';
import { BED_TYPES, type BedType, type Hospital } from '../services/mock';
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

/** Emergency bed finder: free general beds, cabins, ICU, CCU and NICU at nearby hospitals (from the catalog data). */
export default function BedsScreen() {
  const { language, t, tf, L, nf } = useLanguage();
  const { session } = useAuth();
  const { status, hospitals } = useCatalog();
  const here = useApproxLocation();
  const [filter, setFilter] = useState<Filter>('all');
  const [error, setError] = useState('');

  const free = (h: Hospital, type: BedType) => h.beds?.[type]?.available ?? 0;
  const list = hospitals
    .filter((h) => h.beds)
    .map((hospital) => ({ hospital, km: here ? distanceKm(here.coords, { lat: hospital.lat, lng: hospital.lng }) : null }))
    .filter(({ hospital }) => filter === 'all' || free(hospital, filter) > 0)
    .sort((a, b) => {
      // The chosen bed type: most free first; otherwise nearest first.
      if (filter !== 'all') return free(b.hospital, filter) - free(a.hospital, filter);
      return (a.km ?? 0) - (b.km ?? 0);
    });

  const openMap = (h: Hospital) => {
    Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${h.lat},${h.lng}`).catch(() => undefined);
  };

  return (
    <AppScreen
      header={<ScreenHeader tone="red" title={L('bedsTitle')} onBack={() => goBack('/(tabs)')} />}
      contentStyle={styles.content}
    >
      <AppText style={styles.intro}>{t('bedsIntro')}</AppText>

      {/* 999 always first: nothing on this screen may delay an emergency call. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('call999')}
        onPress={() => call999(() => setError(t('callUnavailable')), { patientName: session?.name.en, phone: session?.phone, source: 'sos' })}
        style={({ pressed }) => [styles.call999, pressed && styles.pressed]}
      >
        <Ionicons name="call" size={20} color={colors.surface} />
        <AppText style={styles.call999Text}>{t('call999')}</AppText>
      </Pressable>
      {error ? <Card style={styles.note}><AppText style={styles.noteText}>{error}</AppText></Card> : null}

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

      {status !== 'ready' && hospitals.length === 0 ? <AppText style={styles.meta}>{t('bedsLoading')}</AppText> : null}
      {status === 'ready' && list.length === 0 ? (
        <Card style={styles.note}><AppText style={styles.noteText}>{t('bedsNoMatch')}</AppText></Card>
      ) : null}

      {list.map(({ hospital, km }) => (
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
              const bed = hospital.beds?.[type];
              const has = !!bed && bed.total > 0;
              const n = bed?.available ?? 0;
              const tone = !has ? styles.toneNone : n === 0 ? styles.toneFull : n <= 2 ? styles.toneLow : styles.toneOk;
              return (
                <View key={type} style={[styles.bed, tone, filter === type && styles.bedSelected]}>
                  <View style={styles.bedHead}>
                    <Ionicons name={BED_ICON[type]} size={14} color={colors.text} />
                    <AppText style={styles.bedLabel} numberOfLines={1}>{t(BED_LABEL[type])}</AppText>
                  </View>
                  <AppText style={styles.bedCount}>{has ? nf(n) : '—'}</AppText>
                  <AppText style={styles.bedMeta} numberOfLines={1}>
                    {!has ? t('bedsNone') : n === 0 ? t('bedsFull') : tf('bedsFreeOf', { n, total: bed.total })}
                  </AppText>
                </View>
              );
            })}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t('bedsDirections')}: ${hospital.name[language]}`}
            onPress={() => openMap(hospital)}
            style={({ pressed }) => [styles.directions, pressed && styles.pressed]}
          >
            <Ionicons name="navigate-outline" size={16} color={colors.brand} />
            <AppText style={styles.directionsText}>{t('bedsDirections')}</AppText>
          </Pressable>
        </Card>
      ))}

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
  chips: { gap: 8, paddingRight: 8 },
  chip: { borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, paddingHorizontal: 14, paddingVertical: 7 },
  chipActive: { backgroundColor: colors.brand, borderColor: colors.brand },
  chipText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  chipTextActive: { color: colors.surface },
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
  directions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border },
  directionsText: { color: colors.brand, fontSize: 13, fontWeight: '600' },
  note: { backgroundColor: colors.yellow, borderColor: colors.yellow },
  noteText: { color: colors.yellowText, fontSize: 13, lineHeight: 19 },
  demo: { color: colors.muted, fontSize: 11, lineHeight: 17, textAlign: 'center' },
});

import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import { DemoCallSheet, LocationRow } from '../components/EmergencyKit';
import { AppScreen, AppText, BiText, Card, ScreenHeader } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import colors from '../constants/colors';
import { useEmergencyLocation, useNearbyHospitals } from '../hooks/useEmergencyLocation';
import { hospitalContact } from '../services/hospitalContacts';
import type { Hospital } from '../services/mock';
import { call999 } from '../utils/emergency';
import { goBack } from '../utils/navigation';

const SOS_BACKGROUND = '#FFF6F7';

export default function EmergencyScreen() {
  const { language, t, tf, L, nf } = useLanguage();
  const { session } = useAuth();
  const [error, setError] = useState('');
  const [demoCall, setDemoCall] = useState<Hospital | null>(null);
  // Uses GPS by itself only when it is already allowed: a permission prompt must never cover the Emergency button.
  // Otherwise "One patient" or "Use my location" asks.
  const location = useEmergencyLocation(false);
  const nearby = useNearbyHospitals(location.coords, 5);

  const callHospital = (hospital: Hospital) => {
    const contact = hospitalContact(hospital);
    if (contact.kind === 'verified') Linking.openURL(`tel:${contact.number}`).catch(() => setError(t('callUnavailable')));
    else setDemoCall(hospital);
  };
  const demoContact = demoCall ? hospitalContact(demoCall) : null;

  return (
    <AppScreen
      backgroundColor={SOS_BACKGROUND}
      header={<ScreenHeader tone="red" title={L('sos')} onBack={() => goBack('/(tabs)')} />}
      contentStyle={styles.content}
    >
      {/* Big Emergency button first. Dials 999 immediately: no confirmation step may delay a 999 call. */}
      <View style={styles.hero}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t('emergencyButton')}: ${t('call999')}`}
          onPress={() => call999(() => setError(t('callUnavailable')), { patientName: session?.name.en, phone: session?.phone, source: 'sos' })}
          style={({ pressed }) => [styles.bigButton, pressed && { opacity: 0.88 }]}
        >
          <Ionicons name="call-outline" size={34} color={colors.surface} />
          <BiText text={L('emergencyButton')} style={styles.bigTitle} subStyle={styles.bigSub} />
        </Pressable>
        <BiText text={L('nationalService')} style={styles.national} subStyle={styles.nationalSub} />
      </View>
      {error ? <Card style={styles.error}><AppText style={styles.errorText}>{error}</AppText></Card> : null}

      <View style={styles.options}>
        <Pressable
          accessibilityRole="button"
          onPress={location.locate}
          style={({ pressed }) => [styles.option, styles.optionOne, pressed && styles.pressed]}
        >
          <Ionicons name="person" size={24} color={colors.brand} />
          <BiText text={L('emOneTitle')} style={[styles.optionTitle, { color: colors.brand }]} subStyle={styles.optionSub} />
          <AppText style={styles.optionMeta}>{t('emOneMeta')}</AppText>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push('/mass-emergency')}
          style={({ pressed }) => [styles.option, styles.optionMany, pressed && styles.pressed]}
        >
          <Ionicons name="people" size={24} color={colors.danger} />
          <BiText text={L('emManyTitle')} style={[styles.optionTitle, { color: colors.danger }]} subStyle={styles.optionSub} />
          <AppText style={styles.optionMeta}>{t('emManyMeta')}</AppText>
        </Pressable>
      </View>

      <Card style={styles.card}>
        <BiText text={L('nearestEmergency')} style={styles.nearTitle} />
        <LocationRow location={location} />
        <AppText style={styles.demoText}>{t('emDemoCallsNote')}</AppText>
        {nearby.length === 0 ? <AppText style={styles.hospitalMeta}>{t('emNoHospitals')}</AppText> : null}
        {nearby.map(({ hospital, km }) => {
          const contact = hospitalContact(hospital);
          return (
            <View key={hospital.id} style={[styles.hospital, styles.hospitalDivider]}>
              <View style={styles.flex}>
                <BiText text={hospital.name} style={styles.hospitalName} subStyle={styles.hospitalSub} />
                <AppText style={styles.hospitalMeta}>
                  {[hospital.address[language], km !== null ? tf('distanceKm', { km: km.toFixed(1) }) : ''].filter(Boolean).join(' · ')}
                </AppText>
                <AppText style={styles.hospitalMeta}>
                  {contact.kind === 'none' ? t('emNoNumber')
                    : contact.kind === 'demo' ? tf('emDemoNumber', { n: contact.number }) : nf(contact.number)}
                </AppText>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${t('callLabel')}: ${hospital.name[language]}`}
                onPress={() => callHospital(hospital)}
                style={({ pressed }) => [styles.callButton, pressed && styles.pressed]}
              >
                <Ionicons name="call" size={16} color={colors.surface} />
                <AppText style={styles.callText}>{t('callLabel')}</AppText>
              </Pressable>
            </View>
          );
        })}
      </Card>

      <Card style={styles.card}>
        <View style={styles.locRow}>
          <Ionicons name="location-outline" size={20} color={colors.brand} />
          <View style={styles.flex}>
            <BiText text={L('locationSharing')} style={styles.locTitle} />
          </View>
        </View>
        <View style={styles.chips}>
          {(['contactSon', 'contactWife'] as const).map((key) => (
            <View key={key} style={styles.chip}>
              <Ionicons name="checkmark" size={14} color={colors.brand} />
              <AppText style={styles.chipText}>{t(key)}</AppText>
            </View>
          ))}
        </View>
        <AppText style={styles.demoText}>{t('locationDemo')}</AppText>
      </Card>

      <Card style={styles.medicalId}>
        <Ionicons name="heart-outline" size={22} color={colors.danger} />
        <View style={styles.flex}>
          <AppText style={styles.medicalLine}>{t('medicalId')}: {t('medicalIdLine')}</AppText>
          <AppText style={styles.hospitalMeta}>{t('medicalIdShown')}</AppText>
        </View>
      </Card>

      <Pressable accessibilityRole="button" onPress={() => goBack('/(tabs)')} style={styles.safe}>
        <BiText text={L('imSafe')} style={styles.safeText} subStyle={styles.safeSub} />
      </Pressable>
      <AppText style={styles.footer}>{t('noAutomaticAction')}</AppText>
      {demoCall ? (
        <DemoCallSheet
          name={demoCall.name}
          number={demoContact?.kind === 'demo' ? demoContact.number : null}
          onClose={() => setDemoCall(null)}
        />
      ) : null}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { gap: 14, paddingTop: 16 },
  hero: { alignItems: 'center', gap: 14 },
  bigButton: {
    width: 160, height: 160, borderRadius: 80, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center',
    shadowColor: colors.danger, shadowOpacity: 0.35, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
  bigTitle: { color: colors.surface, fontSize: 26, lineHeight: 36, fontWeight: '700', textAlign: 'center' },
  bigSub: { color: colors.surface, textAlign: 'center' },
  national: { color: colors.danger, fontSize: 14, lineHeight: 21, fontWeight: '600', textAlign: 'center' },
  nationalSub: { textAlign: 'center' },
  card: { gap: 10 },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  locTitle: { color: colors.brand, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  chips: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: colors.mint2, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 6 },
  chipText: { color: colors.brand, fontSize: 12, fontWeight: '600' },
  demoText: { color: colors.yellowText, backgroundColor: colors.yellow, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, fontSize: 11, lineHeight: 16 },
  nearTitle: { color: colors.muted, fontSize: 13, lineHeight: 20, fontWeight: '600' },
  hospital: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
  hospitalDivider: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12 },
  hospitalName: { color: colors.text, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  hospitalSub: { fontSize: 11 },
  hospitalMeta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  callButton: { minHeight: 44, borderRadius: 12, backgroundColor: colors.brand, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 14 },
  callText: { color: colors.surface, fontSize: 14, fontWeight: '700' },
  pressed: { opacity: 0.85 },
  options: { flexDirection: 'row', gap: 12 },
  option: { flex: 1, borderRadius: 16, borderWidth: 2, padding: 14, gap: 4, backgroundColor: colors.surface },
  optionOne: { borderColor: colors.brand },
  optionMany: { borderColor: colors.danger, backgroundColor: colors.redSoft },
  optionTitle: { fontSize: 17, lineHeight: 25, fontWeight: '700' },
  optionSub: { fontSize: 11 },
  optionMeta: { color: colors.text, fontSize: 12, lineHeight: 18 },
  medicalId: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  medicalLine: { color: colors.text, fontSize: 13, lineHeight: 20, fontWeight: '600' },
  safe: { minHeight: 52, borderRadius: 12, borderWidth: 1.5, borderColor: colors.muted, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  safeText: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700', textAlign: 'center' },
  safeSub: { textAlign: 'center' },
  footer: { color: colors.muted, textAlign: 'center', fontSize: 11, lineHeight: 17 },
  error: { borderColor: colors.yellow, backgroundColor: colors.yellow },
  errorText: { color: colors.yellowText, fontSize: 13 },
});

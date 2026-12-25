import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Modal, Pressable, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import type { EmergencyLocation } from '../hooks/useEmergencyLocation';
import type { Localized } from '../services/mock';
import { call999 } from '../utils/emergency';
import { AREAS } from '../utils/geo';
import { Chip } from './form';
import { ActionButton, AppText, BiText } from './ui';

/** "Emergency" bar for the emergency screens. Dials at once: no confirmation may delay a 999 call. */
export function Call999Bar() {
  const { t } = useLanguage();
  const { session } = useAuth();
  const [failed, setFailed] = useState(false);
  return (
    <View style={styles.bar}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t('emergencyButton')}: ${t('call999')}`}
        onPress={() => call999(() => setFailed(true), { patientName: session?.name.en, phone: session?.phone, source: 'sos' })}
        style={({ pressed }) => [styles.bar999, pressed && styles.pressed]}
      >
        <Ionicons name="call" size={20} color={colors.surface} />
        <AppText style={styles.bar999Text}>{t('emergencyButton')}</AppText>
      </Pressable>
      {failed ? <AppText style={styles.hint}>{t('callUnavailable')}</AppText> : null}
    </View>
  );
}

/** Where distances are measured from: GPS, or an area when location is off. */
export function LocationRow({ location }: { location: EmergencyLocation }) {
  const { language, t, tf } = useLanguage();
  const { status, areaId } = location;
  const area = AREAS.find((item) => item.id === areaId);
  const line = status === 'locating' ? t('emLocating')
    : status === 'gps' ? t('emFromGps')
      : status === 'area' && area ? tf('emFromArea', { area: area.name[language] })
        : status === 'denied' ? t('emLocDenied')
          : status === 'unavailable' ? t('emLocUnavailable')
            : t('emPickArea');
  return (
    <View style={styles.location}>
      <View style={styles.row} accessibilityLiveRegion="polite">
        {status === 'locating'
          ? <ActivityIndicator size="small" color={colors.brand} />
          : <Ionicons name={status === 'gps' ? 'navigate' : 'location-outline'} size={16} color={colors.brand} />}
        <AppText style={styles.locationText}>{line}</AppText>
      </View>
      {status === 'gps' || status === 'locating' ? null : (
        <View style={styles.chips}>
          <Chip label={t('emUseLocation')} active={false} onPress={location.locate} />
          {AREAS.map((item) => (
            <Chip key={item.id} label={item.name[language]} active={item.id === areaId} onPress={() => location.setArea(item.id)} />
          ))}
        </View>
      )}
    </View>
  );
}

export const HOLD_MS = 2000;

/** Runs `onComplete` only after a 2-second hold, so a pocket tap or a slip never alerts hospitals. */
export function HoldButton({ label, holdingLabel, onComplete, disabled = false }: {
  label: string; holdingLabel: string; onComplete: () => void; disabled?: boolean;
}) {
  const [progress] = useState(() => new Animated.Value(0));
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const release = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
    progress.stopAnimation();
    progress.setValue(0);
  };
  const press = () => {
    release();
    setHolding(true);
    Animated.timing(progress, { toValue: 1, duration: HOLD_MS, useNativeDriver: false }).start();
    timer.current = setTimeout(() => {
      release();
      onComplete();
    }, HOLD_MS);
  };
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      // Screen readers: "long press" is their deliberate action.
      accessibilityActions={[{ name: 'longpress', label }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'longpress' && !disabled) onComplete();
      }}
      disabled={disabled}
      onPressIn={press}
      onPressOut={release}
      style={[styles.hold, disabled && styles.disabled]}
    >
      <Animated.View
        style={[styles.holdFill, { width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }]}
      />
      <Ionicons name="megaphone" size={20} color={colors.surface} />
      <AppText style={styles.holdText}>{holding ? holdingLabel : label}</AppText>
    </Pressable>
  );
}

/** One hospital, called as a demo because its number is not verified. Nothing is dialled. */
export function DemoCallSheet({ name, number, onClose }: { name: Localized; number: string | null; onClose: () => void }) {
  const { t, tf, L } = useLanguage();
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setConnected(true), 3000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet} accessibilityViewIsModal>
          <View style={styles.demoTag}><AppText style={styles.demoTagText}>{t('dcTitle')}</AppText></View>
          <View style={[styles.callIcon, connected && styles.callIconOn]}>
            <Ionicons name="call" size={30} color={colors.surface} />
          </View>
          <BiText text={name} style={styles.sheetName} subStyle={styles.center} />
          {number ? <AppText style={styles.hint}>{tf('emDemoNumber', { n: number })}</AppText> : null}
          <View accessibilityLiveRegion="polite">
            <BiText text={L(connected ? 'dcConnected' : 'dcRinging')} style={styles.sheetStatus} subStyle={styles.center} />
          </View>
          <AppText style={styles.note}>{t('dcNote')}</AppText>
          <View style={styles.sheetActions}>
            <Call999Bar />
            <ActionButton label={t('dcEnd')} onPress={onClose} variant="secondary" />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  bar: { flexGrow: 1, flexShrink: 1 },
  center: { textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.45 },
  hint: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center' },
  note: { color: colors.yellowText, backgroundColor: colors.yellow, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, fontSize: 12, lineHeight: 18, textAlign: 'center' },
  bar999: { minHeight: 52, borderRadius: 12, backgroundColor: colors.danger, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 10 },
  bar999Text: { color: colors.surface, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  location: { gap: 8 },
  locationText: { flex: 1, color: colors.brand, fontSize: 13, lineHeight: 20, fontWeight: '600' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  hold: { minHeight: 60, borderRadius: 14, backgroundColor: colors.danger, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, overflow: 'hidden', paddingHorizontal: 14 },
  holdFill: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.28)' },
  holdText: { color: colors.surface, fontSize: 16, lineHeight: 24, fontWeight: '700', flexShrink: 1, textAlign: 'center' },
  backdrop: { flex: 1, backgroundColor: 'rgba(30,43,39,0.6)', justifyContent: 'center', padding: 20 },
  sheet: { width: '100%', maxWidth: 420, alignSelf: 'center', backgroundColor: colors.surface, borderRadius: 24, padding: 20, gap: 12, alignItems: 'center' },
  demoTag: { backgroundColor: colors.yellow, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 4 },
  demoTagText: { color: colors.yellowText, fontSize: 12, fontWeight: '700' },
  callIcon: { width: 72, height: 72, borderRadius: 36, backgroundColor: colors.muted, alignItems: 'center', justifyContent: 'center' },
  callIconOn: { backgroundColor: colors.success },
  sheetName: { color: colors.text, fontSize: 17, lineHeight: 26, fontWeight: '700', textAlign: 'center' },
  sheetStatus: { color: colors.brand, fontSize: 14, lineHeight: 22, fontWeight: '600', textAlign: 'center' },
  sheetActions: { alignSelf: 'stretch', gap: 10 },
});

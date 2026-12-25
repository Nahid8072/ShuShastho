import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AmbulancesPanel } from '../../components/manage/AmbulancesPanel';
import { BedsPanel } from '../../components/manage/BedsPanel';
import { DoctorsPanel } from '../../components/manage/DoctorsPanel';
import { StaffPanel } from '../../components/manage/StaffPanel';
import { useWorkplaceName } from '../../components/StaffDoctorPicker';
import { AppScreen, AppText, Card, ScreenHeader } from '../../components/ui';
import colors from '../../constants/colors';
import type { TranslationKey } from '../../constants/i18n';
import { useLanguage } from '../../context/LanguageContext';
import { isBackendConfigured } from '../../services/api';
import { goBack } from '../../utils/navigation';

export type ManageTab = 'doctors' | 'staff' | 'beds' | 'ambulances';

const TABS: { key: ManageTab; label: TranslationKey; icon: React.ReactNode }[] = [
  { key: 'doctors', label: 'mgTabDoctors', icon: <Ionicons name="medkit-outline" size={16} /> },
  { key: 'staff', label: 'mgTabStaff', icon: <Ionicons name="people-outline" size={16} /> },
  { key: 'beds', label: 'mgTabBeds', icon: <Ionicons name="bed-outline" size={16} /> },
  { key: 'ambulances', label: 'mgTabAmbulances', icon: <MaterialCommunityIcons name="ambulance" size={16} /> },
];

/**
 * Hospital admin (web): manage their own hospital — doctors and their logins, front desk accounts, bed figures and
 * holds, ambulance vehicles and requests. The server decides the hospital from the admin's session.
 */
export default function ManageScreen() {
  const { t, L, tf } = useLanguage();
  const params = useLocalSearchParams<{ tab?: string }>();
  const tab: ManageTab = TABS.some((x) => x.key === params.tab) ? (params.tab as ManageTab) : 'doctors';
  const workplace = useWorkplaceName();
  const open = (key: ManageTab) => router.setParams({ tab: key });

  return (
    <AppScreen
      header={<ScreenHeader title={L('mgTitle')} extra={workplace} onBack={() => goBack('/')} />}
      contentStyle={styles.content}
    >
      <View style={styles.tabs} accessibilityRole="tablist">
        {TABS.map((x) => {
          const active = x.key === tab;
          return (
            <Pressable
              key={x.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => open(x.key)}
              style={[styles.tab, active && styles.tabActive]}
            >
              {React.cloneElement(x.icon as React.ReactElement<{ color: string }>, { color: active ? colors.surface : colors.brand })}
              <AppText style={[styles.tabText, active && styles.tabTextActive]}>{t(x.label)}</AppText>
            </Pressable>
          );
        })}
      </View>
      <AppText style={styles.scope}>{tf('mgScope', { hospital: workplace || t('mgYourHospital') })}</AppText>

      {!isBackendConfigured() ? (
        <Card style={styles.warn}><AppText style={styles.warnText}>{t('mgNeedsBackend')}</AppText></Card>
      ) : tab === 'doctors' ? <DoctorsPanel />
        : tab === 'staff' ? <StaffPanel />
          : tab === 'beds' ? <BedsPanel />
            : <AmbulancesPanel />}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 16, gap: 14, width: '100%', maxWidth: 960, alignSelf: 'center' },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tab: {
    flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, minHeight: 40, borderRadius: 20,
    borderWidth: 1, borderColor: colors.mint3, backgroundColor: colors.surface,
  },
  tabActive: { backgroundColor: colors.brand, borderColor: colors.brand },
  tabText: { color: colors.brand, fontSize: 13, fontWeight: '700' },
  tabTextActive: { color: colors.surface },
  scope: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  warn: { backgroundColor: colors.yellow, borderColor: colors.yellow },
  warnText: { color: colors.yellowText, fontSize: 13, lineHeight: 19 },
});

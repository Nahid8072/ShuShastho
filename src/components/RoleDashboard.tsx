import { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import React, { useCallback, useRef } from 'react';
import { type LayoutChangeEvent, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { ROLE_META } from '../constants/roles';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useCatalog } from '../services/catalog';
import { AppText, BiText, Card } from './ui';

type IconName = ComponentProps<typeof Ionicons>['name'];

function greetingKey(hour: number): TranslationKey {
  if (hour < 12) return 'rwMorning';
  if (hour < 17) return 'rwAfternoon';
  return 'rwEvening';
}

/**
 * Top of every staff dashboard: greeting, name, role badge, "Verified", and the role's own ID line
 * (BMDC + specialty for a doctor, staff ID for front desk / pharmacy, designation for admins) and workplace.
 */
export function RoleWelcome({ workplace }: { workplace?: string }) {
  const { t, nf, language } = useLanguage();
  const { session, profile } = useAuth();
  const catalog = useCatalog();
  if (!session) return null;
  const role = session.role;
  const meta = ROLE_META[role];

  const department = profile?.departmentId
    ? catalog.departments.find((d) => d.id === profile.departmentId)?.name[language]
    : undefined;
  const hospital = profile?.hospitalId
    ? catalog.hospitals.find((h) => h.id === profile.hospitalId)?.name[language]
    : undefined;
  const place = workplace || hospital || profile?.organization || '';

  const facts: string[] = [];
  if (role === 'doctor') {
    if (profile?.bmdc) facts.push(`${t('pfBmdc')} ${nf(profile.bmdc)}`);
    if (department) facts.push(department);
  } else if (role === 'receptionist' || role === 'pharmacist') {
    if (profile?.staffId) facts.push(`${t('suStaffId')} ${nf(profile.staffId)}`);
  } else if (profile?.designation) {
    facts.push(profile.designation);
  }

  return (
    <Card style={styles.welcome}>
      <View style={styles.welcomeTop}>
        <View style={styles.avatar}><Ionicons name={meta.icon} size={26} color={colors.brand} /></View>
        <View style={styles.flex}>
          <AppText style={styles.greeting}>{t(greetingKey(new Date().getHours()))}</AppText>
          <AppText style={styles.name} numberOfLines={1}>{session.name[language]}</AppText>
        </View>
      </View>
      <View style={styles.badges}>
        <View style={styles.roleBadge}>
          <AppText style={styles.roleBadgeText}>{t(meta.label)}</AppText>
        </View>
        <View style={styles.verified}>
          <Ionicons name="checkmark-circle" size={13} color={colors.brand} />
          <AppText style={styles.verifiedText}>{t('apStatusVerified')}</AppText>
        </View>
      </View>
      {facts.length > 0 ? <AppText style={styles.fact}>{facts.join(' · ')}</AppText> : null}
      {place ? (
        <View style={styles.placeRow}>
          <Ionicons name="business-outline" size={14} color={colors.muted} />
          <AppText style={styles.fact} numberOfLines={1}>{place}</AppText>
        </View>
      ) : null}
    </Card>
  );
}

export type QuickAction = {
  key: string;
  icon: IconName;
  label: string;
  onPress: () => void;
  /** Small number in the corner (waiting patients, new orders, pending approvals...). */
  count?: number;
  /** Filter tiles: the one in use. */
  active?: boolean;
  /** Red count badge (urgent things). */
  alert?: boolean;
  disabled?: boolean;
};

/** Role's main tasks as icon tiles: actions, navigation or list filters. */
export function QuickActions({ actions }: { actions: QuickAction[] }) {
  const { L, nf } = useLanguage();
  return (
    <View style={styles.qaWrap}>
      <BiText text={L('quickActions')} style={styles.heading} />
      <View style={styles.grid}>
        {actions.map((action) => (
          <Pressable
            key={action.key}
            accessibilityRole="button"
            accessibilityLabel={action.count !== undefined ? `${action.label} (${action.count})` : action.label}
            accessibilityState={{ disabled: action.disabled, selected: action.active }}
            disabled={action.disabled}
            onPress={action.onPress}
            style={({ pressed }) => [
              styles.tile,
              action.active && styles.tileActive,
              action.disabled && styles.tileDisabled,
              pressed && styles.pressed,
            ]}
          >
            <View style={[styles.tileIcon, action.active && styles.tileIconActive]}>
              <Ionicons name={action.icon} size={22} color={action.active ? colors.surface : colors.brand} />
            </View>
            <AppText style={styles.tileLabel} numberOfLines={2}>{action.label}</AppText>
            {action.count !== undefined ? (
              <View style={[styles.count, action.alert && action.count > 0 && styles.countAlert]}>
                <AppText style={[styles.countText, action.alert && action.count > 0 && styles.countTextAlert]}>{nf(action.count)}</AppText>
              </View>
            ) : null}
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/**
 * Scroll a dashboard to one of its sections: put `scrollRef` on AppScreen and `onLayout={mark('name')}` on a
 * direct child of the screen content, then call `scrollTo('name')`.
 */
export function useSectionScroll() {
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const offsets = useRef<Record<string, number>>({});
  const mark = useCallback((name: string) => (event: LayoutChangeEvent) => {
    offsets.current[name] = event.nativeEvent.layout.y;
  }, []);
  const scrollTo = useCallback((name: string) => {
    const y = offsets.current[name];
    if (y !== undefined) scrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
  }, []);
  return { scrollRef, mark, scrollTo };
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.85 },
  welcome: { gap: 10 },
  welcomeTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.mint2, alignItems: 'center', justifyContent: 'center' },
  greeting: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  name: { color: colors.text, fontSize: 18, lineHeight: 26, fontWeight: '700' },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  roleBadge: { backgroundColor: colors.brand, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 3 },
  roleBadgeText: { color: colors.surface, fontSize: 11, fontWeight: '700' },
  verified: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: colors.mint2, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 3 },
  verifiedText: { color: colors.brand, fontSize: 11, fontWeight: '700' },
  fact: { color: colors.muted, fontSize: 12, lineHeight: 18, flexShrink: 1 },
  placeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  qaWrap: { gap: 10 },
  heading: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: {
    flexGrow: 1, flexBasis: '45%', maxWidth: 240, minHeight: 96, padding: 12, gap: 8, borderRadius: 16,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface,
  },
  tileActive: { borderColor: colors.brand, borderWidth: 2, backgroundColor: colors.mint },
  tileDisabled: { opacity: 0.5 },
  tileIcon: { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.mint2, alignItems: 'center', justifyContent: 'center' },
  tileIconActive: { backgroundColor: colors.brand },
  tileLabel: { color: colors.text, fontSize: 13, lineHeight: 19, fontWeight: '600' },
  count: { position: 'absolute', top: 10, right: 10, minWidth: 26, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 20, backgroundColor: colors.mint2, alignItems: 'center' },
  countAlert: { backgroundColor: colors.danger },
  countText: { color: colors.brand, fontSize: 12, fontWeight: '700' },
  countTextAlert: { color: colors.surface },
});

import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet } from 'react-native';
import colors from '../constants/colors';
import { useLanguage } from '../context/LanguageContext';
import { AppText } from './ui';

/**
 * Floating "Ask AI" button for staff screens: floats just above the screen's footer bar (render it inside the footer,
 * see StaffFooter) and opens the in-app agent, which can do this role's tasks after the user confirms.
 */
export function AgentFab() {
  const { t } = useLanguage();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('agAskAi')}
      onPress={() => router.push('/assistant')}
      style={({ pressed }) => [styles.fab, pressed && styles.pressed]}
    >
      <Ionicons name="sparkles" size={18} color={colors.surface} />
      <AppText style={styles.text}>{t('agAskAi')}</AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: 'absolute', right: 16, bottom: '100%', marginBottom: 12, flexDirection: 'row', alignItems: 'center', gap: 7,
    backgroundColor: colors.brand, borderRadius: 26, paddingVertical: 12, paddingHorizontal: 16,
    shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 5,
  },
  pressed: { opacity: 0.85 },
  text: { color: colors.surface, fontSize: 14, fontWeight: '700' },
});

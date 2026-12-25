import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import { useLanguage } from '../context/LanguageContext';
import { useUnreadChats } from '../hooks/useConsultationChat';
import { AppText } from './ui';

/** Patient's Home: the doctor wrote in the chat about a visit, or updated the prescription. Opens that chat. */
export function ChatNotice() {
  const { t } = useLanguage();
  const { ids } = useUnreadChats('patient');
  if (ids.length === 0) return null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: '/care-chat', params: { id: ids[0] } })}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.icon}><Ionicons name="chatbubbles" size={20} color={colors.surface} /></View>
      <View style={styles.flex}>
        <AppText style={styles.title}>{t('ccNewTitle')}</AppText>
        <AppText style={styles.meta}>{t('ccNewHint')}</AppText>
      </View>
      <Ionicons name="chevron-forward" size={20} color={colors.brand} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.85 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.mint2, borderRadius: 16, borderWidth: 1, borderColor: colors.green2, padding: 14 },
  icon: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center' },
  title: { color: colors.brand, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
});

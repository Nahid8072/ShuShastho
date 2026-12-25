import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import { useLanguage } from '../context/LanguageContext';
import { AppText } from './ui';

/** Bottom of the splash page: medical disclaimer, team credit and copyright. */
export function SplashFooter() {
  const { t, tf } = useLanguage();

  return (
    <View style={styles.footer}>
      <View style={styles.disclaimer}>
        <Ionicons name="information-circle-outline" size={16} color={colors.brand} />
        <AppText style={styles.disclaimerText}>{t('notSubstitute')}</AppText>
      </View>
      <View>
        <AppText style={styles.small}>{t('footerTeam')}</AppText>
        <AppText style={styles.small}>{tf('footerCopyright', { year: new Date().getFullYear() })}</AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  footer: { gap: 10, paddingTop: 16, borderTopWidth: 1, borderTopColor: colors.border, alignItems: 'center' },
  disclaimer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  disclaimerText: { flexShrink: 1, color: colors.text, fontSize: 12, lineHeight: 18, textAlign: 'center' },
  small: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center' },
});

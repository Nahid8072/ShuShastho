import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import colors from '../constants/colors';
import { useLanguage } from '../context/LanguageContext';
import { checkHealth, isBackendConfigured } from '../services/api';
import { requestRetry, useOffline } from '../services/connection';
import { AppText } from './ui';

/**
 * Small "Connection problem — Retry" banner, shown while the backend cannot be reached (network failure,
 * timeout or gateway error). Retry pings GET /health and asks every loading screen to fetch again; the banner
 * goes away by itself on the next successful answer from the server.
 */
export function OfflineBadge() {
  const offline = useOffline();
  const { t } = useLanguage();
  const insets = useSafeAreaInsets();
  const [retrying, setRetrying] = useState(false);
  if (!offline || !isBackendConfigured()) return null;

  const retry = () => {
    if (retrying) return;
    setRetrying(true);
    checkHealth()
      .catch(() => undefined)
      .finally(() => {
        setRetrying(false);
        requestRetry();
      });
  };

  return (
    <View pointerEvents="box-none" style={[styles.wrap, { top: insets.top + 4 }]}>
      <View style={styles.banner} accessibilityRole="alert">
        <Ionicons name="cloud-offline-outline" size={14} color={colors.yellowText} />
        <AppText style={styles.text}>{t('connectionProblem')}</AppText>
        <AppText style={styles.text}>—</AppText>
        <Pressable accessibilityRole="button" onPress={retry} disabled={retrying} hitSlop={8}>
          <AppText style={[styles.text, styles.action]}>{retrying ? '…' : t('retry')}</AppText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 100 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 20,
    backgroundColor: colors.yellow,
  },
  text: { color: colors.yellowText, fontSize: 12, lineHeight: 17, fontWeight: '600' },
  action: { textDecorationLine: 'underline' },
});

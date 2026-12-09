import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, View } from 'react-native';
import { useLanguage } from '../context/LanguageContext';
import colors from '../constants/colors';
import { AppText } from './ui';

/** Height of the floating banner; screens add this to their bottom padding so content is not hidden. */
export const LAUNCHER_HEIGHT = 76;
const MARGIN = 16;
const GAP_ABOVE_TABS = 12;
const DURATION = 460;

/**
 * Floating AI chat banner pinned just above the tab bar. On tap it grows upward to fill the screen, turns into the
 * chat's background colour and fades its own text out; the chat screen then fades in on top (Stack animation 'fade'),
 * so the banner seems to dissolve into the chat box. Render it as the last child of a `flex: 1` container.
 */
export function AssistantLauncher() {
  const { t, L, language } = useLanguage();
  // useState keeps one Animated.Value for the life of the component (reading it in render is fine, unlike a ref).
  const [progress] = useState(() => new Animated.Value(0));
  const [areaHeight, setAreaHeight] = useState(0);
  const opening = useRef(false);

  // Back on Home: the banner is small again.
  useFocusEffect(
    useCallback(() => {
      progress.setValue(0);
      opening.current = false;
    }, [progress]),
  );

  const open = async () => {
    if (opening.current) return;
    opening.current = true;
    const reduceMotion = await AccessibilityInfo.isReduceMotionEnabled().catch(() => false);
    if (reduceMotion || areaHeight === 0) {
      router.push('/assistant');
      return;
    }
    Animated.timing(progress, {
      toValue: 1,
      duration: DURATION,
      easing: Easing.inOut(Easing.cubic),
      useNativeDriver: false, // height / position are layout props
    }).start(({ finished }) => {
      if (finished) router.push('/assistant');
      else opening.current = false;
    });
  };

  const full = Math.max(areaHeight, LAUNCHER_HEIGHT);
  const frame = {
    left: progress.interpolate({ inputRange: [0, 1], outputRange: [MARGIN, 0] }),
    right: progress.interpolate({ inputRange: [0, 1], outputRange: [MARGIN, 0] }),
    bottom: progress.interpolate({ inputRange: [0, 1], outputRange: [GAP_ABOVE_TABS, 0] }),
    height: progress.interpolate({ inputRange: [0, 1], outputRange: [LAUNCHER_HEIGHT, full] }),
    borderRadius: progress.interpolate({ inputRange: [0, 1], outputRange: [18, 0] }),
    backgroundColor: progress.interpolate({
      inputRange: [0, 0.55, 1],
      outputRange: [colors.brand, colors.green2, colors.canvas],
    }),
  };
  const contentOpacity = progress.interpolate({ inputRange: [0, 0.35], outputRange: [1, 0], extrapolate: 'clamp' });

  return (
    <View
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      onLayout={(e) => setAreaHeight(e.nativeEvent.layout.height)}
    >
      <Animated.View style={[styles.banner, frame]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('assistantAction')}
          onPress={open}
          style={({ pressed }) => [styles.press, pressed && styles.pressed]}
        >
          <Animated.View style={[styles.row, { opacity: contentOpacity }]}>
            <View style={styles.icon}><Ionicons name="sparkles" size={20} color="#D7F2E6" /></View>
            <View style={styles.copy}>
              <AppText style={styles.eyebrow}>{t('aiBrand')}</AppText>
              <AppText style={styles.title} numberOfLines={1}>{L('assistantTitle')[language]}</AppText>
              <AppText style={styles.sub} numberOfLines={1}>
                {language === 'bn' ? L('assistantTitle').en : t('assistantDescription')}
              </AppText>
            </View>
            <View style={styles.go}><Ionicons name="chatbubble-ellipses" size={18} color={colors.brand} /></View>
          </Animated.View>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    position: 'absolute', overflow: 'hidden',
    shadowColor: '#00261B', shadowOpacity: 0.22, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
  press: { height: LAUNCHER_HEIGHT, justifyContent: 'center', paddingHorizontal: 14 },
  pressed: { opacity: 0.9 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  icon: { width: 40, height: 40, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  copy: { flex: 1 },
  eyebrow: { color: '#C6E8D9', fontSize: 9, lineHeight: 13, fontWeight: '700', letterSpacing: 1.2 },
  title: { color: colors.surface, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  sub: { color: '#B5D9C9', fontSize: 11, lineHeight: 15 },
  go: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
});

import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import { useLanguage } from '../context/LanguageContext';
import { usePoll } from '../hooks/usePolling';
import { fetchNotifications, markNotificationRead, subscribeCare, type QueueNotice } from '../services/care';
import { catalogDoctor, useCatalog } from '../services/catalog';
import { AppText, Card } from './ui';
import { urgentReasonKey } from './UrgentPicker';

const POLL_MS = 15_000;

/**
 * Patient: unread "your wait got longer" notices (an urgent patient is seen first; the serial stays the same).
 * Saved on the server by the front desk's "Mark urgent"; "OK" marks one as read. Nothing without a backend.
 */
export function QueueNotices() {
  const { t, tf, nf, language } = useLanguage();
  useCatalog();
  const [notices, setNotices] = useState<QueueNotice[]>([]);
  const [busy, setBusy] = useState('');

  const load = useCallback(() => {
    fetchNotifications()
      .then((list) => setNotices(list.filter((n) => !n.read).slice(0, 3)))
      .catch(() => undefined); // the connection banner covers errors
  }, []);
  usePoll(load, POLL_MS);
  useEffect(() => subscribeCare(load), [load]);

  if (notices.length === 0) return null;

  async function dismiss(id: string) {
    setBusy(id);
    try {
      await markNotificationRead(id);
      setNotices((list) => list.filter((n) => n.id !== id));
    } catch {
      // stays visible; Retry in the banner reloads
    } finally {
      setBusy('');
    }
  }

  return (
    <View style={styles.wrap}>
      <AppText style={styles.title}>{t('noticesTitle')}</AppText>
      {notices.map((notice) => (
        <Card key={notice.id} style={styles.card}>
          <Ionicons name="time-outline" size={20} color={colors.yellowText} />
          <AppText style={styles.text}>
            {tf('noticeDelay', {
              doctor: catalogDoctor(notice.doctorId)?.name[language] ?? '',
              reason: t(urgentReasonKey(notice.reason)),
              serial: nf(notice.serial),
              n: nf(notice.delayMinutes),
              total: nf(notice.estimatedMinutes),
            })}
          </AppText>
          <Pressable
            accessibilityRole="button"
            disabled={busy === notice.id}
            onPress={() => dismiss(notice.id)}
            style={({ pressed }) => [styles.ok, pressed && { opacity: 0.8 }]}
          >
            <AppText style={styles.okText}>{t('noticeOk')}</AppText>
          </Pressable>
        </Card>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  title: { color: colors.text, fontSize: 14, fontWeight: '700' },
  card: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.yellow, borderColor: colors.yellow },
  text: { flex: 1, color: colors.yellowText, fontSize: 13, lineHeight: 20 },
  ok: { borderRadius: 10, borderWidth: 1, borderColor: colors.yellowText, paddingHorizontal: 12, paddingVertical: 6 },
  okText: { color: colors.yellowText, fontSize: 12, fontWeight: '700' },
});

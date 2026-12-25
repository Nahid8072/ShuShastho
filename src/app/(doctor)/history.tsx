import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { AppScreen, AppText, Card, ErrorRetry, Field, ScreenHeader } from '../../components/ui';
import colors from '../../constants/colors';
import { useLanguage } from '../../context/LanguageContext';
import { usePoll } from '../../hooks/usePolling';
import { chatErrorText, fetchConsultations, type Consultation } from '../../services/consultations';
import { MONTHS_SHORT } from '../../utils/format';
import { goBack } from '../../utils/navigation';

const POLL_MS = 15_000;

/**
 * The doctor's finished visits, newest first; unread chats on top. The doctor keeps the visit and their diagnosis;
 * the prescription opens only while the patient shares it.
 */
export default function PatientHistoryScreen() {
  const { language, t, L, nf } = useLanguage();
  const [visits, setVisits] = useState<Consultation[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');

  const load = useCallback(() => {
    fetchConsultations('doctor')
      .then((list) => {
        setVisits(list);
        setError('');
      })
      .catch((e) => setError(chatErrorText(e, t)));
  }, [t]);
  usePoll(load, POLL_MS);

  const needle = query.trim().toLowerCase();
  const shown = (visits ?? [])
    .filter((v) => !needle || v.patientName.en.toLowerCase().includes(needle) || v.patientName.bn.includes(needle))
    // Stable sort: inside each group the server's order (newest first) stays.
    .sort((a, b) => Number(b.unread > 0) - Number(a.unread > 0));

  return (
    <AppScreen header={<ScreenHeader title={L('chTitle')} onBack={() => goBack('/(doctor)')} />} contentStyle={styles.content}>
      <AppText style={styles.meta}>{t('chHint')}</AppText>
      {visits && visits.length > 0 ? <Field value={query} onChangeText={setQuery} placeholder={t('chSearch')} /> : null}
      {error ? <ErrorRetry message={error} onRetry={load} /> : null}
      {!visits && !error ? <ActivityIndicator color={colors.brand} /> : null}
      {visits && shown.length === 0 ? (
        <Card style={styles.empty}>
          <Ionicons name="people-outline" size={26} color={colors.muted} />
          <AppText style={styles.meta}>{t(needle ? 'chNoMatch' : 'chEmpty')}</AppText>
        </Card>
      ) : null}
      {shown.map((visit) => {
        const [, m, d] = visit.date.split('-').map(Number);
        const state = !visit.hasPrescription ? 'chNoRx' : visit.shared ? 'chShared' : 'chPrivate';
        const last = visit.lastMessage?.kind === 'text' ? visit.lastMessage.text : '';
        return (
          <Pressable
            key={visit.id}
            accessibilityRole="button"
            onPress={() => router.push({ pathname: '/care-chat', params: { id: visit.id } })}
            style={({ pressed }) => [styles.row, visit.unread > 0 && styles.rowNew, pressed && styles.pressed]}
          >
            <View style={styles.flex}>
              <AppText style={styles.name}>{visit.patientName[language]}</AppText>
              <AppText style={styles.meta} numberOfLines={1}>
                {[`${nf(d)} ${MONTHS_SHORT[language][m - 1]}`, visit.serial ? `#${nf(visit.serial)}` : '', visit.diagnosis[language]].filter(Boolean).join(' · ')}
              </AppText>
              <View style={[styles.tag, visit.shared && styles.tagOn]}>
                <Ionicons name={visit.shared ? 'lock-open-outline' : 'lock-closed-outline'} size={12} color={visit.shared ? colors.brand : colors.muted} />
                <AppText style={[styles.tagText, visit.shared && styles.tagTextOn]}>{t(state)}</AppText>
              </View>
              {last ? <AppText style={styles.last} numberOfLines={1}>{last}</AppText> : null}
            </View>
            {visit.unread > 0 ? (
              <View style={styles.badge} accessibilityLabel={t('ccNewTag')}><AppText style={styles.badgeText}>{nf(visit.unread)}</AppText></View>
            ) : null}
            <Ionicons name="chevron-forward" size={18} color={colors.muted} />
          </Pressable>
        );
      })}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingTop: 16, gap: 12 },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  empty: { alignItems: 'center', gap: 6, paddingVertical: 22 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 14 },
  rowNew: { borderColor: colors.brand, backgroundColor: colors.mint },
  pressed: { opacity: 0.85 },
  name: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  last: { color: colors.text, fontSize: 13, lineHeight: 19, marginTop: 6 },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', backgroundColor: colors.grey, borderRadius: 20, paddingHorizontal: 9, paddingVertical: 2, marginTop: 6 },
  tagOn: { backgroundColor: colors.mint2 },
  tagText: { color: colors.muted, fontSize: 11, lineHeight: 16, fontWeight: '600' },
  tagTextOn: { color: colors.brand },
  badge: { minWidth: 24, height: 24, borderRadius: 12, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  badgeText: { color: colors.surface, fontSize: 12, lineHeight: 17, fontWeight: '700' },
});

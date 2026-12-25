import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { useLanguage } from '../context/LanguageContext';
import { usePoll } from '../hooks/usePolling';
import { isBackendConfigured, type ApiBedType } from '../services/api';
import { loadHospitalHolds, markHoldArrived, releaseHospitalHold, type BedHold } from '../services/manage';
import { ConfirmButton, EmptyRow, ErrorNote, SmallButton, SuccessNote, kit, manageErrorText } from './manage/kit';
import { AppText, BiText, Card } from './ui';

const POLL_MS = 10_000;
const LABEL: Record<ApiBedType, TranslationKey> = { general: 'bedGeneral', cabin: 'bedCabin', icu: 'bedIcu', ccu: 'bedCcu', nicu: 'bedNicu' };

function clock(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Emergency bed bookings at the signed-in staff member's own hospital (front desk and hospital admin): the
 * patients' 30-minute holds from the "Emergency beds" screen, polled. "Arrived" ends the hold and keeps the bed
 * taken; "Release" (patient not coming) frees the bed again. Needs the backend (nothing is shown in demo mode).
 */
export function EmergencyBedBookings() {
  const { t, L, nf, tf } = useLanguage();
  const [holds, setHolds] = useState<BedHold[] | null>(null);
  // When the list was read: "minutes left" is counted from then.
  const [readAt, setReadAt] = useState(0);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const inFlight = useRef(false);

  const refresh = useCallback(() => {
    if (!isBackendConfigured() || inFlight.current) return;
    inFlight.current = true;
    // A failure keeps the last list (the API client shows the connection banner for network problems).
    loadHospitalHolds()
      .then((rows) => {
        setHolds(rows);
        setReadAt(Date.now());
      })
      .catch(() => undefined)
      .finally(() => {
        inFlight.current = false;
      });
  }, []);
  usePoll(refresh, POLL_MS);
  if (!isBackendConfigured()) return null;

  // Booking references keep their own digits (tf would turn them into Bangla digits).
  const fill = (key: TranslationKey, ref: string) => t(key).replace('{ref}', ref);
  const act = (hold: BedHold, run: (id: string) => Promise<unknown>, done: TranslationKey) => {
    setBusy(hold.id);
    setError('');
    setNotice('');
    run(hold.id)
      .then(() => {
        setHolds((rows) => (rows ?? []).filter((row) => row.id !== hold.id));
        setNotice(fill(done, hold.reference));
      })
      .catch((e) => {
        setError(manageErrorText(e, t));
        refresh();
      })
      .finally(() => setBusy(''));
  };

  return (
    <View style={styles.wrap}>
      <BiText text={L('ebTitle')} style={styles.heading} />
      <AppText style={kit.meta}>{t('ebNote')}</AppText>
      {error ? <ErrorNote text={error} /> : null}
      {notice ? <SuccessNote text={notice} /> : null}
      {holds && holds.length === 0 ? <EmptyRow text={t('ebNone')} /> : null}
      {(holds ?? []).map((hold) => {
        const minutes = Math.max(0, Math.round((new Date(hold.expiresAt).getTime() - readAt) / 60_000));
        return (
          <Card key={hold.id} style={[kit.rowCard, styles.card]}>
            <View style={kit.rowTop}>
              <Ionicons name="bed-outline" size={20} color={colors.danger} />
              <View style={kit.flex}>
                <AppText style={kit.name}>{hold.patientName || t('ebNoName')}</AppText>
                <AppText style={kit.meta}>{[hold.reference, t(LABEL[hold.bedType]), hold.phone ? nf(hold.phone) : ''].filter(Boolean).join(' · ')}</AppText>
                <AppText style={[kit.meta, minutes <= 10 && styles.soon]}>{tf('mgHoldUntil', { time: clock(hold.expiresAt), n: minutes })}</AppText>
              </View>
            </View>
            <View style={kit.actions}>
              <SmallButton label={t('ebArrived')} tone="primary" icon="checkmark" disabled={busy === hold.id}
                onPress={() => act(hold, markHoldArrived, 'ebArrivedDone')} />
              {hold.phone ? (
                <SmallButton label={t('ambulanceDispatchCall')} icon="call-outline"
                  onPress={() => Linking.openURL(`tel:${hold.phone}`).catch(() => undefined)} />
              ) : null}
              <ConfirmButton label={t('mgRelease')} confirmLabel={t('mgReleaseConfirm')} disabled={busy === hold.id}
                onConfirm={() => act(hold, releaseHospitalHold, 'mgHoldReleased')} />
            </View>
          </Card>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  heading: { color: colors.danger, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  card: { borderColor: '#F6C9CF' }, // same as the open ambulance requests
  soon: { color: colors.danger, fontWeight: '600' },
});

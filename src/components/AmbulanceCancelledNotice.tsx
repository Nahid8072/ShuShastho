import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { dismissCancelledBooking, useCancelledBooking } from '../services/ambulances';
import { call999 } from '../utils/emergency';
import { SmallButton } from './manage/kit';
import { AppText, BiText, Card } from './ui';

/**
 * Patient: the hospital cancelled their ambulance, so none is coming. Stays until they close it or book another.
 * `onAmbulanceScreen`: the ambulance screen already has the big 999 button and the list to book from.
 */
export function AmbulanceCancelledNotice({ onAmbulanceScreen = false }: { onAmbulanceScreen?: boolean }) {
  const { t, L } = useLanguage();
  const { session } = useAuth();
  const booking = useCancelledBooking();
  const [callFailed, setCallFailed] = useState(false);
  if (!booking) return null;

  const bookAnother = () => {
    dismissCancelledBooking();
    router.push('/ambulance');
  };

  return (
    <Card style={styles.card}>
      <View style={styles.row} accessibilityRole="alert">
        <Ionicons name="alert-circle" size={24} color={colors.danger} />
        <BiText text={L('ambulanceHospitalCancelled')} style={styles.title} />
      </View>
      {/* The reference keeps its own digits. */}
      <AppText style={styles.text}>{t('ambulanceHospitalCancelledText').replace('{ref}', booking.reference)}</AppText>
      {callFailed ? <AppText style={styles.text}>{t('callUnavailable')}</AppText> : null}
      <View style={styles.actions}>
        {onAmbulanceScreen ? null : (
          <>
            <SmallButton label={t('call999')} icon="call" tone="danger"
              onPress={() => call999(() => setCallFailed(true), { patientName: session?.name.en, phone: session?.phone, source: 'sos' })} />
            <SmallButton label={t('ambulanceBookAnother')} icon="car-outline" tone="primary" onPress={bookAnother} />
          </>
        )}
        <SmallButton label={t('ambulanceNoticeClose')} onPress={dismissCancelledBooking} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: 10, borderColor: colors.danger, backgroundColor: colors.redSoft },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { color: colors.danger, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  text: { color: colors.text, fontSize: 13, lineHeight: 20 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});

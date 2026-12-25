import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import { MASS_TYPE_LABEL, MASS_VICTIMS_LABEL } from '../constants/massEmergency';
import { useLanguage } from '../context/LanguageContext';
import { usePoll } from '../hooks/usePolling';
import { fetchDeskMassIncidents, isBackendConfigured, replyMassIncident, type DeskMassIncident } from '../services/api';
import { mapsUrl } from '../utils/location';
import { ErrorNote, Input, SmallButton, manageErrorText } from './manage/kit';
import { AppText, BiText, Card } from './ui';

function timeOf(iso: string) {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** Front desk: "many victims" reports sent to this hospital, polled every 3 s. Hidden when there are none. */
export function MassEmergencyDesk() {
  const { L } = useLanguage();
  const [incidents, setIncidents] = useState<DeskMassIncident[]>([]);
  const inFlight = useRef(false);
  const refresh = useCallback(() => {
    if (!isBackendConfigured() || inFlight.current) return;
    inFlight.current = true;
    // A failure keeps the last list (the API client shows the connection banner for network problems).
    fetchDeskMassIncidents().then(setIncidents).catch(() => undefined).finally(() => {
      inFlight.current = false;
    });
  }, []);
  usePoll(refresh);
  if (incidents.length === 0) return null;
  return (
    <View style={styles.wrap}>
      <BiText text={L('mdTitle')} style={styles.heading} />
      {incidents.map((incident) => <IncidentCard key={incident.id} incident={incident} onChange={refresh} />)}
    </View>
  );
}

function IncidentCard({ incident, onChange }: { incident: DeskMassIncident; onChange: () => void }) {
  const { t, tf, L, nf } = useLanguage();
  const [beds, setBeds] = useState('');
  const [ambulances, setAmbulances] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { reply, phone } = incident;
  const map = mapsUrl(incident.lat !== null && incident.lng !== null ? { lat: incident.lat, lng: incident.lng } : null, incident.place);
  const cancelled = incident.status === 'cancelled';

  const answer = async () => {
    setBusy(true);
    setError('');
    try {
      await replyMassIncident(incident.id, { beds: Number(beds), ambulances: Number(ambulances || 0) });
    } catch (e) {
      setError(manageErrorText(e, t));
    }
    setBusy(false);
    onChange();
  };

  return (
    <Card style={[styles.card, cancelled ? styles.dim : styles.open]}>
      <View style={styles.row}>
        <Ionicons name="megaphone" size={20} color={colors.danger} />
        <AppText style={styles.title}>{t(MASS_TYPE_LABEL[incident.type])}</AppText>
        <AppText style={styles.meta}>{nf(timeOf(incident.createdAt))}</AppText>
      </View>
      <AppText style={styles.line}>
        {t('mdVictims').replace('{n}', t(MASS_VICTIMS_LABEL[incident.victims]))} · {tf('mdHospitals', { n: incident.hospitalCount })}
      </AppText>
      <AppText style={styles.line}>{incident.place || (map ? '' : t('mdNoPlace'))}</AppText>
      <AppText style={styles.meta}>{t('mdReporter').replace('{name}', incident.reporterName || '—')}{phone ? ` · ${nf(phone)}` : ''}</AppText>
      {cancelled ? <AppText style={styles.cancelled}>{t('mdCancelled')}</AppText> : (
        <>
          <View style={styles.row}>
            {phone ? <SmallButton label={t('callLabel')} icon="call" onPress={() => Linking.openURL(`tel:${phone}`).catch(() => undefined)} /> : null}
            {map ? <SmallButton label={t('mdMap')} icon="map-outline" onPress={() => Linking.openURL(map).catch(() => undefined)} /> : null}
          </View>
          {reply ? <AppText style={styles.sent}>{tf('mdSent', { beds: reply.beds, ambulances: reply.ambulances })}</AppText> : null}
          <View style={styles.inputs}>
            <Input label={L('mdPlaces')} value={beds} onChange={setBeds} placeholder={nf(0)} numeric />
            <Input label={L('mdAmbulances')} value={ambulances} onChange={setAmbulances} placeholder={nf(0)} numeric />
          </View>
          {error ? <ErrorNote text={error} /> : null}
          <View style={styles.row}>
            <SmallButton label={t(reply ? 'mdUpdate' : 'mdSend')} tone="primary" disabled={busy || beds === ''} onPress={() => void answer()} />
          </View>
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  heading: { color: colors.danger, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  card: { gap: 8 },
  open: { borderColor: colors.danger, borderWidth: 2, backgroundColor: colors.redSoft },
  dim: { opacity: 0.6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  inputs: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  title: { flex: 1, color: colors.danger, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  line: { color: colors.text, fontSize: 13, lineHeight: 20, fontWeight: '600' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  sent: { color: colors.success, fontSize: 13, lineHeight: 20, fontWeight: '700' },
  cancelled: { color: colors.muted, fontSize: 13, lineHeight: 20, fontWeight: '700' },
});

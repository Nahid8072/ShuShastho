import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Call999Bar, HoldButton, LocationRow } from '../components/EmergencyKit';
import { Chip, FormField } from '../components/form';
import { ConfirmButton } from '../components/manage/kit';
import { ActionButton, AppScreen, AppText, BiText, Card, Field, KanthaCard, ScreenHeader } from '../components/ui';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { MASS_TYPES, MASS_TYPE_LABEL, MASS_VICTIMS, MASS_VICTIMS_LABEL } from '../constants/massEmergency';
import { useLanguage } from '../context/LanguageContext';
import { useEmergencyLocation, useNearbyHospitals } from '../hooks/useEmergencyLocation';
import {
  ApiError, cancelMassIncident, fetchMassIncident, isBackendConfigured, postMassIncident,
  type MassIncident, type MassType, type MassVictims,
} from '../services/api';
import { conferenceProvider, type CallStatus, type ConferenceCall } from '../services/conference';
import { hospitalContact } from '../services/hospitalContacts';
import type { Hospital } from '../services/mock';
import { AREAS } from '../utils/geo';
import { goBack } from '../utils/navigation';

const MAX_HOSPITALS = 5;
const POLL_MS = 4000;
const DEMO_ANSWER_MS = 2500;

const STATUS: Record<CallStatus, { label: TranslationKey; icon: React.ComponentProps<typeof Ionicons>['name']; fg: string; bg: string }> = {
  dialing: { label: 'meDialing', icon: 'ellipsis-horizontal', fg: colors.muted, bg: colors.grey },
  ringing: { label: 'meRinging', icon: 'call-outline', fg: colors.yellowText, bg: colors.yellow },
  connected: { label: 'meConnected', icon: 'checkmark-circle', fg: colors.brand, bg: colors.mint2 },
  noAnswer: { label: 'meNoAnswer', icon: 'close-circle', fg: colors.danger, bg: colors.redSoft },
  ended: { label: 'meEnded', icon: 'call-outline', fg: colors.muted, bg: colors.grey },
};

type AlertState = 'sending' | 'sent' | 'demo' | 'failed' | 'limit' | 'cancelled';
const ALERT_TEXT: Record<AlertState, TranslationKey> = {
  sending: 'meAlertSending', sent: 'meAlertSent', demo: 'meAlertDemo', failed: 'meAlertFailed', limit: 'meAlertLimit', cancelled: 'meCancelled',
};

type Answer = { beds: number; ambulances: number };
/** Example answer for demo mode, from the hospital's demo bed figures. */
const demoAnswer = (hospital: Hospital): Answer => ({ beds: hospital.beds?.general.available ?? 5, ambulances: 2 });

const clock = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * "Many victims": one report to several nearby hospitals.
 * - The alert is real when a backend is configured: each front desk gets it and answers with places and ambulances.
 * - The group call is SIMULATED (services/conference.ts) and is labelled so for as long as it is on screen.
 * 999 stays in the footer in every phase.
 */
export default function MassEmergencyScreen() {
  const { language, t, tf, L, nf } = useLanguage();
  const location = useEmergencyLocation(true);
  const nearby = useNearbyHospitals(location.coords, MAX_HOSPITALS);
  const [type, setType] = useState<MassType | null>(null);
  const [victims, setVictims] = useState<MassVictims>('unknown');
  const [landmark, setLandmark] = useState('');

  const [phase, setPhase] = useState<'setup' | 'live' | 'ended'>('setup');
  // The hospitals chosen when the alert was sent; a later GPS fix must not swap them during the call.
  const [alerted, setAlerted] = useState<Hospital[]>([]);
  const [calls, setCalls] = useState<Record<string, CallStatus>>({});
  const [seconds, setSeconds] = useState(0);
  const [muted, setMuted] = useState(false);
  const [alertState, setAlertState] = useState<AlertState>('sending');
  const [incident, setIncident] = useState<MassIncident | null>(null);
  const [demoAnswers, setDemoAnswers] = useState<Record<string, Answer>>({});
  const [cancelFailed, setCancelFailed] = useState(false);

  const call = useRef<ConferenceCall | null>(null);
  const answerTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const sentPlace = useRef('');

  const area = location.status === 'area' ? AREAS.find((item) => item.id === location.areaId)?.name.en : undefined;
  // An area's centre is not where the accident is, so only a GPS position is sent as a map point.
  const point = location.status === 'gps' ? location.coords : null;
  const place = [landmark.trim(), area].filter(Boolean).join(', ');
  const placeKey = `${place}|${point?.lat ?? ''}|${point?.lng ?? ''}`;

  const send = useCallback(async (hospitalIds: string[]) => {
    if (!type) return;
    sentPlace.current = placeKey;
    if (!isBackendConfigured()) {
      setAlertState('demo');
      return;
    }
    setAlertState('sending');
    try {
      setIncident(await postMassIncident({ type, victims, place, ...(point ?? {}), hospitalIds }));
      setAlertState('sent');
    } catch (error) {
      setAlertState(error instanceof ApiError && error.status === 429 ? 'limit' : 'failed');
    }
  }, [type, victims, place, point, placeKey]);

  const start = () => {
    const chosen = nearby.map(({ hospital }) => hospital);
    if (!type || chosen.length === 0 || phase !== 'setup') return;
    setAlerted(chosen);
    setPhase('live');
    void send(chosen.map((hospital) => hospital.id));
    call.current = conferenceProvider().start(
      chosen.map((hospital) => {
        const contact = hospitalContact(hospital);
        return { id: hospital.id, phone: contact.kind === 'verified' ? contact.number : null };
      }),
      (id, status) => {
        setCalls((old) => ({ ...old, [id]: status }));
        const hospital = chosen.find((item) => item.id === id);
        if (status !== 'connected' || !hospital || isBackendConfigured()) return;
        answerTimers.current.push(setTimeout(() => setDemoAnswers((old) => ({ ...old, [id]: demoAnswer(hospital) })), DEMO_ANSWER_MS));
      },
    );
  };

  const hangUp = () => {
    call.current?.end();
    call.current = null;
    setPhase('ended');
    setCalls((old) => Object.fromEntries(Object.keys(old).map((id) => [id, 'ended' as const])));
  };

  useEffect(() => () => {
    call.current?.end();
    answerTimers.current.forEach(clearTimeout);
  }, []);

  useEffect(() => {
    if (phase !== 'live') return undefined;
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [phase]);

  // The alert goes out without waiting for GPS; when the place becomes known, the same report is updated.
  useEffect(() => {
    if (alertState !== 'sent' || (location.status !== 'gps' && location.status !== 'area') || sentPlace.current === placeKey) return undefined;
    const timer = setTimeout(() => void send(alerted.map((hospital) => hospital.id)), 0);
    return () => clearTimeout(timer);
  }, [alertState, location.status, placeKey, alerted, send]);

  // The hospitals' answers, also after the call has ended.
  const incidentId = incident?.id;
  useEffect(() => {
    if (!incidentId || alertState !== 'sent') return undefined;
    let active = true;
    const timer = setInterval(() => {
      fetchMassIncident(incidentId).then((next) => {
        if (active) setIncident(next);
      }).catch(() => undefined);
    }, POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [incidentId, alertState]);

  const cancelAlert = async () => {
    if (!incidentId) return;
    setCancelFailed(false);
    try {
      await cancelMassIncident(incidentId);
      setAlertState('cancelled');
      hangUp();
    } catch {
      setCancelFailed(true);
    }
  };

  const demo = alertState === 'demo';
  const answerOf = (id: string): Answer | null => (demo
    ? demoAnswers[id] ?? null
    : incident?.hospitals.find((item) => item.hospitalId === id)?.reply ?? null);
  const answers = alerted.map((hospital) => answerOf(hospital.id)).filter((answer): answer is Answer => answer !== null);
  const total = {
    beds: answers.reduce((sum, answer) => sum + answer.beds, 0),
    ambulances: answers.reduce((sum, answer) => sum + answer.ambulances, 0),
  };
  const connected = Object.values(calls).filter((status) => status === 'connected').length;
  const bad = alertState === 'failed' || alertState === 'limit';

  return (
    <AppScreen
      backgroundColor="#FFF6F7"
      header={<ScreenHeader tone="red" title={L('meTitle')} onBack={() => goBack('/emergency')} />}
      contentStyle={styles.content}
      footer={<Call999Bar />}
    >
      <View style={styles.simulation}>
        <Ionicons name="information-circle" size={18} color={colors.yellowText} />
        <AppText style={styles.simulationText}>{t('meSimulation')}</AppText>
      </View>

      {phase === 'setup' ? (
        <>
          <AppText style={styles.intro}>{t('meIntro')}</AppText>
          <Card style={styles.card}>
            <FormField label={L('meWhat')}>
              <View style={styles.chips}>
                {MASS_TYPES.map((item) => <Chip key={item} label={t(MASS_TYPE_LABEL[item])} active={type === item} onPress={() => setType(item)} />)}
              </View>
            </FormField>
            <FormField label={L('meVictims')}>
              <View style={styles.chips}>
                {MASS_VICTIMS.map((item) => <Chip key={item} label={t(MASS_VICTIMS_LABEL[item])} active={victims === item} onPress={() => setVictims(item)} />)}
              </View>
            </FormField>
            <FormField label={L('meWhere')}>
              <LocationRow location={location} />
              <Field value={landmark} onChangeText={setLandmark} placeholder={t('mePlacePlaceholder')} />
            </FormField>
          </Card>

          <Card style={styles.card}>
            <AppText style={styles.listTitle}>{tf('meHospitals', { n: nearby.length })}</AppText>
            {nearby.length === 0 ? <AppText style={styles.meta}>{t('emNoHospitals')}</AppText> : null}
            {nearby.map(({ hospital, km }) => (
              <View key={hospital.id} style={styles.row}>
                <Ionicons name="medkit-outline" size={16} color={colors.danger} />
                <AppText style={styles.setupName}>{hospital.name[language]}</AppText>
                {km !== null ? <AppText style={styles.meta}>{tf('distanceKm', { km: km.toFixed(1) })}</AppText> : null}
              </View>
            ))}
          </Card>

          <HoldButton label={t('meHold')} holdingLabel={t('meHolding')} onComplete={start} disabled={!type || nearby.length === 0} />
          <AppText style={styles.hint}>{t(type ? 'meHoldHint' : 'mePickWhat')}</AppText>
        </>
      ) : (
        <>
          <View style={[styles.alertBox, bad && styles.alertBad]} accessibilityLiveRegion="polite">
            <Ionicons
              name={bad ? 'alert-circle' : alertState === 'sent' ? 'checkmark-circle' : 'information-circle'}
              size={20}
              color={bad ? colors.danger : colors.brand}
            />
            <View style={styles.flex}>
              <AppText style={[styles.alertText, bad && { color: colors.danger }]}>{t(ALERT_TEXT[alertState])}</AppText>
              {alertState === 'failed' ? (
                <ActionButton label={t('tryAgain')} variant="secondary" onPress={() => void send(alerted.map((hospital) => hospital.id))} />
              ) : null}
            </View>
          </View>
          {alertState !== 'cancelled' && !location.coords ? <LocationRow location={location} /> : null}

          <KanthaCard style={styles.card}>
            <View style={styles.row}>
              <View style={styles.flex}>
                <BiText text={L(phase === 'live' ? 'meCallTitle' : 'meCallEnded')} style={styles.callTitle} />
                {phase === 'live' ? <AppText style={styles.meta}>{tf('meConnectedCount', { n: connected, total: alerted.length })}</AppText> : null}
              </View>
              <AppText style={styles.timer}>{nf(clock(seconds))}</AppText>
            </View>

            {alerted.map((hospital) => {
              const status = STATUS[calls[hospital.id] ?? 'dialing'];
              const answer = answerOf(hospital.id);
              return (
                <View key={hospital.id} style={styles.hospital}>
                  <View style={styles.row}>
                    <AppText style={styles.hospitalName}>{hospital.name[language]}</AppText>
                    <View style={[styles.status, { backgroundColor: status.bg }]}>
                      <Ionicons name={status.icon} size={13} color={status.fg} />
                      <AppText style={[styles.statusText, { color: status.fg }]}>{t(status.label)}</AppText>
                    </View>
                  </View>
                  {answer ? (
                    <AppText style={styles.answer}>
                      {tf(demo ? 'meReplyDemo' : 'meReply', { beds: answer.beds, ambulances: answer.ambulances })}
                    </AppText>
                  ) : alertState === 'sent' ? <AppText style={styles.meta}>{t('meWaiting')}</AppText> : null}
                  {phase === 'live' && calls[hospital.id] === 'noAnswer' ? (
                    <Pressable accessibilityRole="button" accessibilityLabel={`${t('tryAgain')}: ${hospital.name[language]}`} onPress={() => call.current?.retry(hospital.id)} style={styles.retry}>
                      <Ionicons name="refresh" size={15} color={colors.brand} />
                      <AppText style={styles.retryText}>{t('tryAgain')}</AppText>
                    </Pressable>
                  ) : null}
                </View>
              );
            })}

            {answers.length > 0 ? (
              <View style={styles.total}><AppText style={styles.totalText}>{tf(demo ? 'meTotalDemo' : 'meTotal', total)}</AppText></View>
            ) : null}

            {phase === 'live' ? (
              <>
                <AppText style={styles.meta}>{t('meHearYou')}</AppText>
                <View style={styles.row}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: muted }}
                    onPress={() => {
                      call.current?.setMuted(!muted);
                      setMuted(!muted);
                    }}
                    style={styles.mute}
                  >
                    <Ionicons name={muted ? 'mic-off' : 'mic'} size={18} color={colors.brand} />
                    <AppText style={styles.retryText}>{t(muted ? 'meUnmute' : 'meMute')}</AppText>
                  </Pressable>
                  <View style={styles.flex}><ActionButton label={t('meEndCall')} onPress={hangUp} variant="secondary" /></View>
                </View>
              </>
            ) : null}
          </KanthaCard>

          {alertState === 'sent' ? (
            <View style={styles.cancel}>
              <ConfirmButton label={t('meFalseAlarm')} confirmLabel={t('meFalseAlarmConfirm')} onConfirm={() => void cancelAlert()} />
              {cancelFailed ? <AppText style={styles.hint}>{t('meCancelFailed')}</AppText> : null}
            </View>
          ) : null}
        </>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: 6 },
  content: { gap: 14, paddingTop: 14 },
  simulation: { flexDirection: 'row', gap: 8, backgroundColor: colors.yellow, borderRadius: 12, padding: 12 },
  simulationText: { flex: 1, color: colors.yellowText, fontSize: 13, lineHeight: 20, fontWeight: '600' },
  intro: { color: colors.text, fontSize: 14, lineHeight: 22 },
  card: { gap: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  listTitle: { color: colors.text, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  setupName: { flex: 1, color: colors.text, fontSize: 13, lineHeight: 20 },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  hint: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center' },
  alertBox: { flexDirection: 'row', gap: 10, backgroundColor: colors.mint2, borderRadius: 12, padding: 12 },
  alertBad: { backgroundColor: colors.redSoft },
  alertText: { color: colors.brand, fontSize: 13, lineHeight: 20, fontWeight: '600' },
  callTitle: { color: colors.brand, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  timer: { color: colors.brand, fontSize: 20, lineHeight: 28, fontWeight: '700' },
  hospital: { gap: 4, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 },
  hospitalName: { flex: 1, color: colors.text, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  status: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4 },
  statusText: { fontSize: 12, fontWeight: '700' },
  answer: { color: colors.success, fontSize: 13, lineHeight: 20, fontWeight: '600' },
  retry: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 40, paddingHorizontal: 14, borderRadius: 12, backgroundColor: colors.mint2 },
  retryText: { color: colors.brand, fontSize: 13, fontWeight: '700' },
  total: { backgroundColor: colors.mint2, borderRadius: 12, padding: 12 },
  totalText: { color: colors.brand, fontSize: 14, lineHeight: 21, fontWeight: '700', textAlign: 'center' },
  mute: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.border },
  cancel: { alignItems: 'center', gap: 6 },
});

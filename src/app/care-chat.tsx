import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ActionButton, AppScreen, AppText, Card, ErrorRetry, FONT_FAMILIES, KanthaCard, ScreenHeader } from '../components/ui';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { useAuth } from '../context/AuthContext';
import { useJourney } from '../context/JourneyContext';
import { useLanguage } from '../context/LanguageContext';
import { useConsultationChat } from '../hooks/useConsultationChat';
import { catalogDoctor, useCatalog } from '../services/catalog';
import {
  chatErrorText, markChatRead, newMessageId, sendChatMessage, sharePrescription,
  type ChatMessage, type ChatSide, type ConsultationChat,
} from '../services/consultations';
import { call999 } from '../utils/emergency';
import { MONTHS_SHORT, toIsoDate } from '../utils/format';
import { goBack } from '../utils/navigation';

const EVENT_KEYS: Record<Exclude<ChatMessage['kind'], 'text'>, TranslationKey> = {
  shared: 'ccEvShared',
  unshared: 'ccEvUnshared',
  rx_updated: 'ccEvUpdated',
};

/**
 * The live chat between a patient and the doctor of one finished visit (`?id=` = the appointment id). Used by both
 * sides. The patient starts it and decides with one switch whether the doctor can see and update the prescription.
 */
export default function CareChatScreen() {
  const { language, t, tf, L, nf } = useLanguage();
  const { session } = useAuth();
  const { reload } = useJourney();
  useCatalog(); // doctor names
  const { id = '' } = useLocalSearchParams<{ id?: string }>();
  const side: ChatSide = session?.role === 'doctor' ? 'doctor' : 'patient';
  const { chat, setChat, error, retry } = useConsultationChat(id, side);

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [actionError, setActionError] = useState('');
  // Kept until the message is saved: sending the same text again after a lost answer does not post it twice.
  const draft = useRef({ id: '', text: '' });

  // Seen: the other side gets "Seen", the badge goes away.
  const unread = chat?.unread ?? 0;
  const count = chat?.messageCount ?? 0;
  useEffect(() => {
    if (unread > 0) markChatRead(id, side, count).catch(() => undefined);
  }, [id, side, unread, count]);

  // The doctor changed the prescription: Home, Records and the prescription screen show it at once.
  const rxVersion = chat?.prescription?.version;
  useEffect(() => {
    if (side === 'patient' && rxVersion) reload();
  }, [side, rxVersion, reload]);

  const back = () => goBack(side === 'doctor' ? '/history' : '/(tabs)/records');

  if (!chat) {
    return (
      <AppScreen header={<ScreenHeader title={L('ccTitle')} onBack={back} />}>
        {error ? <ErrorRetry message={chatErrorText(error, t)} onRetry={retry} /> : <ActivityIndicator color={colors.brand} />}
      </AppScreen>
    );
  }

  const doctorName = catalogDoctor(chat.doctorId)?.name ?? L('ccTheDoctor');
  const doctor = doctorName[language];
  const other = side === 'doctor' ? chat.patientName[language] : doctor;
  const dayLabel = (iso: string) => {
    const [, m, d] = iso.split('-').map(Number);
    return `${nf(d)} ${MONTHS_SHORT[language][m - 1]}`;
  };
  const canWrite = chat.canChat && (side === 'patient' || chat.open);
  // Number of messages before the first one shown.
  const offset = chat.messageCount - chat.messages.length;
  const mine = chat.messages.map((m, i) => (m.from === side && m.kind === 'text' ? offset + i + 1 : 0));
  const lastSeen = Math.max(0, ...mine.filter((n) => n <= chat.readByOther));

  async function send() {
    const text = input.trim();
    if (!text || sending) return;
    if (draft.current.text !== text) draft.current = { id: newMessageId(), text };
    setSending(true);
    setActionError('');
    try {
      setChat(await sendChatMessage(id, side, draft.current.id, text));
      draft.current = { id: '', text: '' };
      setInput('');
    } catch (e) {
      setActionError(chatErrorText(e, t)); // the text stays in the box
    } finally {
      setSending(false);
    }
  }

  async function share(shared: boolean) {
    if (sharing) return;
    setSharing(true);
    setActionError('');
    try {
      setChat(await sharePrescription(id, shared));
    } catch (e) {
      setActionError(chatErrorText(e, t));
    } finally {
      setSharing(false);
    }
  }

  return (
    <AppScreen
      scroll={false}
      header={
        <ScreenHeader
          title={{ en: side === 'doctor' ? chat.patientName.en : doctorName.en, bn: other }}
          extra={[dayLabel(chat.date), chat.diagnosis[language]].filter(Boolean).join(' · ')}
          onBack={back}
        />
      }
    >
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {/* Outside the scrolling chat: 999 is always one tap away. */}
        {side === 'patient' ? (
          <View style={styles.notice}>
            <AppText style={styles.noticeText}>{t('ccNotEmergency')}</AppText>
            <Pressable accessibilityRole="button" onPress={() => call999()} style={({ pressed }) => [styles.call, pressed && styles.pressed]}>
              <Ionicons name="call" size={15} color={colors.surface} />
              <AppText style={styles.callText}>{t('ccCall999')}</AppText>
            </Pressable>
          </View>
        ) : null}
        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
        >
          <RxPanel chat={chat} side={side} doctor={doctor} sharing={sharing} onShare={(on) => { void share(on); }} />

          {chat.canChat ? (
            <AppText style={styles.privacy}>
              {side === 'doctor' ? tf('ccPrivacyDoctor', { name: other }) : tf('ccPrivacy', { doctor })}
            </AppText>
          ) : null}

          {chat.open || !chat.canChat ? null : (
            <Card style={styles.empty}>
              <Ionicons name="chatbubbles-outline" size={26} color={colors.muted} />
              <AppText style={styles.emptyText}>{t(side === 'doctor' ? 'ccEmptyDoctor' : 'ccEmptyPatient')}</AppText>
            </Card>
          )}

          {chat.messages.map((message, index) => {
            const day = toIsoDate(new Date(message.createdAt));
            const before = chat.messages[index - 1];
            const newDay = !before || toIsoDate(new Date(before.createdAt)) !== day;
            return (
              <React.Fragment key={message.id}>
                {newDay ? <AppText style={styles.day}>{day === toIsoDate(new Date()) ? t('today') : dayLabel(day)}</AppText> : null}
                {message.kind === 'text'
                  ? <Bubble message={message} side={side} seen={lastSeen > 0 && offset + index + 1 === lastSeen} />
                  : (
                    <View style={styles.event}>
                      <Ionicons name={message.kind === 'unshared' ? 'lock-closed-outline' : message.kind === 'shared' ? 'lock-open-outline' : 'create-outline'} size={14} color={colors.brand} />
                      <AppText style={styles.eventText}>{t(EVENT_KEYS[message.kind])}</AppText>
                    </View>
                  )}
              </React.Fragment>
            );
          })}
        </ScrollView>

        <SafeAreaView edges={['bottom']} style={styles.composer}>
          {error ? <AppText style={styles.error}>{chatErrorText(error, t)}</AppText> : null}
          {actionError ? <AppText style={styles.error} accessibilityRole="alert">{actionError}</AppText> : null}
          {canWrite ? (
            <View style={styles.inputRow}>
              <TextInput
                accessibilityLabel={t('ccPlaceholder')}
                value={input}
                onChangeText={setInput}
                placeholder={t('ccPlaceholder')}
                placeholderTextColor={colors.muted}
                multiline
                rows={1}
                maxLength={1000}
                // Web: Enter sends, Shift+Enter starts a new line (not while a Bangla keyboard is composing).
                onKeyPress={(event) => {
                  const key = event.nativeEvent as unknown as { key: string; shiftKey?: boolean; isComposing?: boolean };
                  if (Platform.OS !== 'web' || key.key !== 'Enter' || key.shiftKey || key.isComposing) return;
                  event.preventDefault();
                  void send();
                }}
                style={styles.input}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('send')}
                accessibilityState={{ disabled: sending || !input.trim() }}
                disabled={sending || !input.trim()}
                onPress={() => { void send(); }}
                style={({ pressed }) => [styles.send, (sending || !input.trim()) && styles.sendOff, pressed && styles.pressed]}
              >
                {sending ? <ActivityIndicator color={colors.surface} /> : <Ionicons name="send" size={19} color={colors.surface} />}
              </Pressable>
            </View>
          ) : null}
        </SafeAreaView>
      </KeyboardAvoidingView>
    </AppScreen>
  );
}

/** The visit's prescription: the patient's sharing switch, or what the doctor may see of it. */
function RxPanel({ chat, side, doctor, sharing, onShare }: {
  chat: ConsultationChat;
  side: ChatSide;
  doctor: string;
  sharing: boolean;
  onShare: (shared: boolean) => void;
}) {
  const { language, t, tf, nf } = useLanguage();
  const [open, setOpen] = useState(false);
  const rx = chat.prescription;

  if (!chat.hasPrescription) return <Card><AppText style={styles.meta}>{t('ccNoRx')}</AppText></Card>;
  if (!rx) {
    return (
      <Card style={styles.locked}>
        <Ionicons name="lock-closed" size={20} color={colors.muted} />
        <AppText style={[styles.meta, styles.flex]}>{t(chat.canChat ? 'ccPrivateRx' : 'ccNoAccount')}</AppText>
      </Card>
    );
  }

  return (
    <KanthaCard style={styles.rx}>
      <View style={styles.rxTop}>
        <Ionicons name={chat.shared ? 'lock-open' : 'lock-closed'} size={20} color={chat.shared ? colors.brand : colors.muted} />
        <View style={styles.flex}>
          <AppText style={styles.rxTitle}>{side === 'patient' ? tf('ccShareTitle', { doctor }) : t('ccSharedRx')}</AppText>
          {side === 'patient' ? <AppText style={styles.meta}>{tf(chat.shared ? 'ccShareOn' : 'ccShareOff', { doctor })}</AppText> : null}
        </View>
        {side === 'patient' ? (
          <Switch
            accessibilityLabel={tf('ccShareTitle', { doctor })}
            value={chat.shared}
            onValueChange={onShare}
            disabled={sharing}
            trackColor={{ true: colors.green2, false: colors.border }}
            thumbColor={colors.surface}
          />
        ) : null}
      </View>

      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((v) => !v)} style={styles.toggle}>
        <AppText style={styles.link}>{open ? t('ccHideMedicines') : tf('ccShowMedicines', { n: nf(rx.medicines.length) })}</AppText>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={15} color={colors.brand} />
      </Pressable>
      {open ? (
        <View style={styles.meds}>
          {rx.medicines.map((medicine) => (
            <View key={medicine.id} style={styles.med}>
              <MaterialCommunityIcons name="pill" size={17} color={colors.green2} />
              <View style={styles.flex}>
                <AppText style={styles.medName}>{medicine.name[language]}</AppText>
                <AppText style={styles.meta}>{medicine.schedule[language]}</AppText>
              </View>
            </View>
          ))}
          {rx.tests.length > 0 ? <AppText style={styles.meta}>{t('csTests')}: {rx.tests.join(', ')}</AppText> : null}
        </View>
      ) : null}

      {side === 'doctor'
        ? <ActionButton label={t('ccUpdateRx')} onPress={() => router.push({ pathname: '/revise', params: { id: chat.id } })} />
        : <ActionButton label={t('ccOpenRx')} variant="secondary" onPress={() => router.push({ pathname: '/prescription', params: { id: rx.id } })} />}
    </KanthaCard>
  );
}

function Bubble({ message, side, seen }: { message: ChatMessage; side: ChatSide; seen: boolean }) {
  const { language, t } = useLanguage();
  const own = message.from === side;
  const time = new Date(message.createdAt).toLocaleTimeString(language === 'bn' ? 'bn-BD' : 'en-GB', { hour: 'numeric', minute: '2-digit' });
  return (
    <View style={[styles.row, own && styles.rowOwn]}>
      <View style={[styles.bubble, own ? styles.bubbleOwn : styles.bubbleOther]}>
        <AppText style={[styles.text, own && styles.textOwn]}>{message.text}</AppText>
      </View>
      <AppText style={styles.time}>{seen ? `${time} · ${t('ccSeen')}` : time}</AppText>
      {message.redFlag ? (
        <View style={styles.redFlag}>
          <Ionicons name="warning" size={18} color={colors.danger} />
          <AppText style={styles.redFlagText}>{t(side === 'patient' ? 'ccRedFlag' : 'ccRedFlagDoctor')}</AppText>
          {/* Shown straight away; the press dials with no confirmation step. */}
          {side === 'patient' ? <ActionButton label={t('ccCall999')} variant="danger" onPress={() => call999()} /> : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.8 },
  content: { padding: 16, gap: 10 },
  notice: { marginHorizontal: 16, marginTop: 12, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.yellow, borderRadius: 12, paddingVertical: 8, paddingHorizontal: 12 },
  noticeText: { flex: 1, color: colors.yellowText, fontSize: 12, lineHeight: 18 },
  call: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 40, borderRadius: 12, backgroundColor: colors.danger, paddingHorizontal: 14 },
  callText: { color: colors.surface, fontSize: 13, fontWeight: '700' },
  privacy: { color: colors.muted, fontSize: 11, lineHeight: 17, textAlign: 'center' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  locked: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.grey },
  rx: { gap: 10 },
  rxTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rxTitle: { color: colors.text, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 32 },
  link: { color: colors.brand, fontSize: 13, fontWeight: '600' },
  meds: { gap: 8 },
  med: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  medName: { color: colors.text, fontSize: 14, lineHeight: 20, fontWeight: '600' },
  empty: { alignItems: 'center', gap: 8, paddingVertical: 22 },
  emptyText: { color: colors.muted, fontSize: 13, lineHeight: 20, textAlign: 'center' },
  day: { alignSelf: 'center', color: colors.muted, fontSize: 11, marginTop: 4 },
  event: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'center', backgroundColor: colors.mint2, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 5 },
  eventText: { color: colors.brand, fontSize: 12, lineHeight: 17, fontWeight: '600', flexShrink: 1 },
  row: { alignItems: 'flex-start', gap: 2 },
  rowOwn: { alignItems: 'flex-end' },
  bubble: { maxWidth: '85%', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10 },
  bubbleOwn: { backgroundColor: colors.brand, borderBottomRightRadius: 5 },
  bubbleOther: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderBottomLeftRadius: 5 },
  text: { color: colors.text, fontSize: 15, lineHeight: 23 },
  textOwn: { color: colors.surface },
  time: { color: colors.muted, fontSize: 10, lineHeight: 15, paddingHorizontal: 4 },
  redFlag: { alignSelf: 'stretch', backgroundColor: colors.redSoft, borderRadius: 12, padding: 12, gap: 8 },
  redFlagText: { color: '#A73D47', fontSize: 13, lineHeight: 20, fontWeight: '600' },
  composer: { backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border, paddingHorizontal: 12, paddingVertical: 10, gap: 6 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: {
    flex: 1, minHeight: 48, maxHeight: 120, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.canvas,
    color: colors.text, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 10, fontSize: 16, fontFamily: FONT_FAMILIES.regular,
  },
  send: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center' },
  sendOff: { opacity: 0.45 },
  error: { color: colors.danger, fontSize: 12, lineHeight: 18 },
});

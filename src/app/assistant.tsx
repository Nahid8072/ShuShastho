import { Ionicons } from '@expo/vector-icons';
import { router, type Href } from 'expo-router';
import * as Speech from 'expo-speech';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { AgentCardView, ConfirmCard, type ActionState } from '../components/AgentCards';
import { ActionButton, AppScreen, AppText, BiText, Card, Field, ScreenHeader } from '../components/ui';
import { useAuth, type Role } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useVoiceInput } from '../hooks/useVoiceInput';
import colors from '../constants/colors';
import { ApiError, isBackendConfigured, isDemoMode, RiskLevel, sendSymptomMessage } from '../services/api';
import { cancelAgentAction, confirmAgentAction, sendAgentMessage, type AgentAction, type AgentCard } from '../services/agent';
import { listPastChats, newConversationId, openPastChat, PastChat, removePastChat, saveLocalChat } from '../services/chatHistory';
import { delay, matchDepartment, mockAssistantReply } from '../services/mock';
import { TranslationKey } from '../constants/i18n';
import { apiErrorText } from '../utils/apiError';
import { call999 } from '../utils/emergency';
import { goBack } from '../utils/navigation';

// Assistant messages hold translation keys (demo) or literal text (backend), so a language
// switch re-translates scripted replies instead of leaving stale text.
type Message = {
  id: string;
  role: 'assistant' | 'user';
  text?: string;
  textKey?: TranslationKey;
  risk?: RiskLevel;
  requiresUrgentCare?: boolean;
  specialty?: string;
  specialtyKey?: TranslationKey;
  /** App department id from the backend, for the booking button. */
  department?: string;
  sources?: { title?: string; titleKey?: TranslationKey; url?: string }[];
  /** Agent: tool results shown as cards, and changes waiting for the user's confirmation. */
  cards?: AgentCard[];
  actions?: AgentAction[];
};

type ActionView = { state: ActionState; error?: string };

/** Where "back" goes for each role, and the agent's suggestion chips for that role. */
const ROLE_HOME: Record<Role, Href> = {
  patient: '/(tabs)', doctor: '/(doctor)', receptionist: '/(receptionist)', pharmacist: '/(pharmacist)',
  hospitalAdmin: '/(hospital-admin)', superAdmin: '/(super-admin)',
};
const SUGGESTIONS: Record<Role, TranslationKey[]> = {
  patient: ['agSugPatient1', 'agSugPatient2', 'agSugPatient3', 'agSugPatient4'],
  receptionist: ['agSugDesk1', 'agSugDesk2', 'agSugDesk3', 'agSugDesk4'],
  doctor: ['agSugDoctor1', 'agSugDoctor2', 'agSugDoctor3'],
  pharmacist: ['agSugPharma1', 'agSugPharma2'],
  hospitalAdmin: ['agSugAdmin1', 'agSugAdmin2', 'agSugAdmin3'],
  superAdmin: ['agSugSuper1', 'agSugSuper2', 'agSugAdmin2'],
};

const RISK_KEYS: Record<RiskLevel, TranslationKey> = {
  low: 'riskLow',
  moderate: 'riskModerate',
  high: 'riskHigh',
  emergency: 'riskEmergency',
};

export default function AssistantScreen() {
  const { language, t, L } = useLanguage();
  const { session } = useAuth();
  const owner = session?.phone ?? 'guest';
  const role: Role = session?.role ?? 'patient';
  const [conversationId, setConversationId] = useState(newConversationId);
  const [showHistory, setShowHistory] = useState(false);
  const [pastChats, setPastChats] = useState<PastChat[]>([]);
  const [input, setInput] = useState('');
  const [consentGiven, setConsentGiven] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  // Always ask the backend when one is configured: an earlier failure (the offline flag) never stops the chat.
  const connected = isBackendConfigured();
  // Signed in with a backend: the in-app agent (does the user's tasks after they confirm). It falls back to the
  // symptom chat when the server has AI actions turned off.
  const [agentOff, setAgentOff] = useState(false);
  const useAgent = connected && Boolean(session) && !agentOff;
  const [actionViews, setActionViews] = useState<Record<string, ActionView>>({});
  // In demo mode nothing leaves the device, so consent is only needed with a real backend.
  const consentOk = !connected || consentGiven;
  const onVoiceText = useCallback((text: string) => setInput((current) => (current ? `${current} ${text}` : text)), []);
  const voice = useVoiceInput(language, onVoiceText);

  useEffect(() => {
    scrollRef.current?.scrollToEnd({ animated: true });
  }, [messages, sending, error]);

  // Signed in with a backend: the server keeps every chat under the account, so "Past chats" is the same on
  // every device. Demo mode: chats are kept on this device.
  const onServer = connected && Boolean(session);
  // Laptop / wide screen: past chats stay in a sidebar on the left, like Claude. Phone: behind "Past chats".
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  // The failure itself is kept (not its text) so the message follows the selected language.
  const [historyError, setHistoryError] = useState<unknown>(null);

  const refreshChats = useCallback(async () => {
    try {
      setPastChats(await listPastChats(owner, onServer));
      setHistoryError(null);
    } catch (reason) {
      setHistoryError(reason);
    }
  }, [owner, onServer]);

  useEffect(() => {
    if (!wide) return undefined;
    let active = true;
    listPastChats(owner, onServer)
      .then((list) => {
        if (!active) return;
        setPastChats(list);
        setHistoryError(null);
      })
      .catch((reason: unknown) => { if (active) setHistoryError(reason); });
    return () => { active = false; };
  }, [wide, owner, onServer]);

  useEffect(() => {
    if (onServer) return;
    const first = messages.find((item) => item.role === 'user');
    if (!first?.text) return;
    const title = first.text.length > 60 ? `${first.text.slice(0, 60)}…` : first.text;
    saveLocalChat(owner, { id: conversationId, title, updatedAt: Date.now(), messages })
      .then(() => (wide ? refreshChats() : undefined))
      .catch(() => undefined);
  }, [messages, conversationId, owner, onServer, wide, refreshChats]);

  function startNewChat() {
    if (sending) return;
    Speech.stop();
    setMessages([]);
    setConversationId(newConversationId());
    setInput('');
    setError('');
    setShowHistory(false);
  }

  async function toggleHistory() {
    if (showHistory) {
      setShowHistory(false);
      return;
    }
    await refreshChats();
    setShowHistory(true);
  }

  async function openChat(id: string) {
    setError('');
    try {
      const saved = await openPastChat<Message>(owner, onServer, id, (item, index) => ({
        id: `${id}-${index}`,
        role: item.role,
        text: item.text,
        risk: item.risk,
        requiresUrgentCare: item.requiresUrgentCare,
        specialty: item.specialty,
        department: item.department,
        cards: item.cards,
      }));
      Speech.stop();
      setMessages(saved);
      setConversationId(id);
      setShowHistory(false);
    } catch (reason) {
      setError(apiErrorText(reason, t));
    }
  }

  async function removeChat(id: string) {
    try {
      await removePastChat(owner, onServer, id);
      setPastChats((current) => current.filter((item) => item.id !== id));
      if (id === conversationId) startNewChat();
    } catch (reason) {
      setHistoryError(reason);
    }
  }

  async function sendMessage(override?: string) {
    const message = (override ?? input).trim();
    if (!message || sending || !consentOk) return;
    const userMessageCount = messages.filter((item) => item.role === 'user').length + 1;
    setInput('');
    setError('');
    const userMessageId = `${Date.now()}-user`;
    setMessages((current) => [...current, { id: userMessageId, role: 'user', text: message }]);
    setSending(true);

    try {
      if (useAgent) {
        try {
          const reply = await sendAgentMessage({ conversationId, message, language });
          setConversationId(reply.conversationId);
          setMessages((current) => [...current, {
            id: `${Date.now()}-assistant`, role: 'assistant', text: reply.reply,
            risk: reply.riskLevel === 'emergency' || reply.riskLevel === 'high' ? reply.riskLevel : undefined,
            requiresUrgentCare: reply.requiresUrgentCare, cards: reply.cards, actions: reply.actions,
          }]);
          return;
        } catch (reason) {
          if (!(reason instanceof ApiError && reason.code === 'agent_disabled')) {
            setMessages((current) => current.filter((item) => item.id !== userMessageId));
            setInput(message);
            setError(apiErrorText(reason, t));
            return;
          }
          setAgentOff(true); // AI actions are off on the server: answer with the symptom chat instead
        }
      }
      let live: Awaited<ReturnType<typeof sendSymptomMessage>> | null = null;
      if (connected) {
        try {
          live = await sendSymptomMessage({ conversationId, message, language });
        } catch (reason) {
          // Scripted replies only in demo mode (EXPO_PUBLIC_DEMO_MODE="true"). Otherwise show the error and put
          // the message back in the box so the user can send it again.
          if (!isDemoMode()) {
            setMessages((current) => current.filter((item) => item.id !== userMessageId));
            setInput(message);
            setError(apiErrorText(reason, t));
            return;
          }
        }
      }
      if (!live) {
        await delay(900);
        const reply = mockAssistantReply(message, userMessageCount);
        setMessages((current) => [
          ...current,
          {
            id: `${Date.now()}-assistant`,
            role: 'assistant',
            textKey: reply.textKey,
            risk: reply.risk,
            requiresUrgentCare: reply.requiresUrgentCare,
            specialtyKey: reply.specialtyKey,
            sources: reply.sourceKeys?.map((titleKey) => ({ titleKey })),
          },
        ]);
        return;
      }

      const reply = live;
      setConversationId(reply.conversationId);
      setMessages((current) => [
        ...current,
        {
          id: `${Date.now()}-assistant`,
          role: 'assistant',
          text: reply.reply,
          // Nothing described yet (a greeting, only "I'm pregnant"): no risk badge.
          risk: reply.assessed === false ? undefined : reply.riskLevel,
          requiresUrgentCare: reply.requiresUrgentCare,
          specialty: reply.suggestedSpecialty,
          department: reply.department,
          sources: reply.sources,
        },
      ]);
    } catch (reason) {
      setError(apiErrorText(reason, t));
    } finally {
      setSending(false);
      // The server saved this turn: show the chat (new or moved to the top) in the sidebar.
      if (wide && onServer) void refreshChats();
    }
  }

  // A prepared change runs only when the user taps "Yes"; the server checks it is theirs and still allowed.
  async function confirmAction(action: AgentAction) {
    setActionViews((current) => ({ ...current, [action.id]: { state: 'running' } }));
    try {
      const result = await confirmAgentAction(action.id);
      setActionViews((current) => ({ ...current, [action.id]: { state: 'done' } }));
      setMessages((current) => [...current, {
        id: `${Date.now()}-done`, role: 'assistant', text: result.message?.[language] ?? t('agDone'),
        cards: result.card ? [result.card] : [],
      }]);
    } catch (reason) {
      setActionViews((current) => ({ ...current, [action.id]: { state: 'failed', error: apiErrorText(reason, t) } }));
    }
  }

  async function cancelAction(action: AgentAction) {
    setActionViews((current) => ({ ...current, [action.id]: { state: 'cancelled' } }));
    await cancelAgentAction(action.id).catch(() => undefined);
  }

  const bubbleProps = {
    onSend: (text: string) => { void sendMessage(text); },
    actionViews,
    onConfirm: (action: AgentAction) => { void confirmAction(action); },
    onCancel: (action: AgentAction) => { void cancelAction(action); },
  };
  const staffAgent = useAgent && role !== 'patient';
  const welcomeKey: TranslationKey = !useAgent ? 'assistantWelcome' : staffAgent ? 'agWelcomeStaff' : 'agWelcomePatient';

  const historyPanel = (
    <ChatHistoryPanel
      chats={pastChats}
      currentId={conversationId}
      error={historyError ? apiErrorText(historyError, t) : ''}
      newDisabled={sending}
      onNew={startNewChat}
      onOpen={(id) => { void openChat(id); }}
      onDelete={(id) => { void removeChat(id); }}
    />
  );

  return (
    <AppScreen
      scroll={false}
      header={
        <ScreenHeader title={staffAgent ? L('agTitle') : L('assistantTitle')} onBack={() => goBack(ROLE_HOME[role])}>
          <BiText text={staffAgent ? L('agSubtitle') : L('assistantDescription')} style={styles.headerSubtitle} />
        </ScreenHeader>
      }
    >
      <KeyboardAvoidingView
        style={styles.keyboard}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={12}
      >
        <View style={styles.body}>
        {wide ? <View style={styles.sidebar}>{historyPanel}</View> : null}
        <View style={styles.main}>
        <View style={styles.titleWrap}>
          <Card style={styles.disclaimer}>
            <View style={styles.disclaimerRow}>
              <Ionicons name="information-circle-outline" size={16} color={colors.yellowText} />
              <AppText style={styles.disclaimerText}>{t('aiDisclaimer')}</AppText>
            </View>
          </Card>
          {!wide ? (
          <View style={styles.chatActions}>
            <Pressable accessibilityRole="button" onPress={startNewChat} disabled={sending} style={styles.chatAction}>
              <Ionicons name="add-circle-outline" size={18} color={colors.brand} />
              <AppText style={styles.chatActionText}>{t('newChat')}</AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showHistory }}
              onPress={() => { void toggleHistory(); }}
              style={[styles.chatAction, showHistory && styles.chatActionActive]}
            >
              <Ionicons name="time-outline" size={18} color={colors.brand} />
              <AppText style={styles.chatActionText}>{t('pastChats')}</AppText>
            </Pressable>
          </View>
          ) : null}
        </View>
        {!wide && showHistory ? (
          <View style={styles.chat}>{historyPanel}</View>
        ) : (
        <ScrollView
          ref={scrollRef}
          style={styles.chat}
          contentContainerStyle={styles.messageList}
          keyboardShouldPersistTaps="handled"
        >
          {/* Derived from t() at render so it follows the selected language. */}
          <ChatBubble message={{ id: 'welcome', role: 'assistant', textKey: welcomeKey }} {...bubbleProps} />
          {useAgent && messages.length === 0 ? (
            <View style={styles.suggestions}>
              {SUGGESTIONS[role].map((key) => (
                <Pressable
                  key={key}
                  accessibilityRole="button"
                  disabled={sending || !consentOk}
                  onPress={() => { void sendMessage(t(key)); }}
                  style={[styles.suggestion, !consentOk && styles.suggestionOff]}
                >
                  <AppText style={styles.suggestionText}>{t(key)}</AppText>
                </Pressable>
              ))}
            </View>
          ) : null}
          {messages.map((message) => <ChatBubble key={message.id} message={message} {...bubbleProps} />)}
          {sending && (
            <View style={styles.loadingRow}>
              <ActivityIndicator color={colors.brand} />
              <AppText style={styles.loadingText}>{t('secureResponse')}</AppText>
            </View>
          )}
          {error ? <Card style={styles.errorCard}><AppText style={styles.errorText}>{error}</AppText></Card> : null}
        </ScrollView>
        )}
        <View style={styles.composer}>
          {voice.state !== 'idle' && (
            <View style={styles.voiceStatus}>
              <PulseDot />
              {voice.state === 'listening'
                ? <BiText text={L('listening')} style={styles.voiceStatusText} />
                : <AppText style={styles.voiceStatusText}>{t('transcribing')}</AppText>}
            </View>
          )}
          {voice.error ? (
            voice.error === 'permission'
              ? <AppText style={styles.voiceError}>{t('micPermission')}</AppText>
              : <BiText text={L('micRetry')} style={styles.voiceError} />
          ) : null}
          <View style={styles.inputRow}>
            <View style={styles.inputFlex}>
              <Field value={input} onChangeText={setInput} placeholder={t(staffAgent ? 'agPlaceholder' : 'messagePlaceholder')} />
            </View>
            {voice.supported && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={voice.state === 'listening' ? t('micStop') : t('micStart')}
                onPress={() => { void voice.toggle(); }}
                disabled={voice.state === 'transcribing'}
                style={[styles.micButton, voice.state === 'listening' && styles.micButtonActive]}
              >
                <Ionicons
                  name={voice.state === 'listening' ? 'stop' : 'mic'}
                  size={22}
                  color={voice.state === 'listening' ? colors.surface : colors.brand}
                />
              </Pressable>
            )}
          </View>
          {connected && (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: consentGiven }}
              onPress={() => setConsentGiven((current) => !current)}
              style={styles.consentRow}
            >
              <View style={[styles.checkbox, consentGiven && styles.checkboxChecked]}>
                {consentGiven ? <Ionicons name="checkmark" size={13} color={colors.surface} /> : null}
              </View>
              <AppText style={styles.consentText}>{t('aiConsent')}</AppText>
            </Pressable>
          )}
          <ActionButton label={sending ? '…' : t('send')} onPress={() => { void sendMessage(); }} disabled={sending || !input.trim() || !consentOk} />
        </View>
        </View>
        </View>
      </KeyboardAvoidingView>
    </AppScreen>
  );
}

function ChatHistoryPanel({ chats, currentId, error, newDisabled, onNew, onOpen, onDelete }: {
  chats: PastChat[];
  currentId: string;
  error: string;
  newDisabled: boolean;
  onNew: () => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const { language, t } = useLanguage();
  return (
    <View style={styles.panel}>
      <Pressable accessibilityRole="button" onPress={onNew} disabled={newDisabled} style={styles.panelNew}>
        <Ionicons name="add" size={18} color={colors.surface} />
        <AppText style={styles.panelNewText}>{t('newChat')}</AppText>
      </Pressable>
      <AppText style={styles.panelLabel}>{t('recentChats')}</AppText>
      {error ? <AppText style={styles.errorText}>{error}</AppText> : null}
      <ScrollView style={styles.panelList} contentContainerStyle={styles.panelListContent}>
        {chats.length === 0 && !error ? <AppText style={styles.loadingText}>{t('noPastChats')}</AppText> : null}
        {chats.map((chat) => {
          const active = chat.id === currentId;
          return (
            <View key={chat.id} style={[styles.panelItem, active && styles.panelItemActive]}>
              <Pressable accessibilityRole="button" onPress={() => onOpen(chat.id)} style={styles.panelOpen}>
                <AppText style={[styles.panelTitle, active && styles.panelTitleActive]} numberOfLines={1}>{chat.title}</AppText>
                <AppText style={styles.panelDate}>
                  {new Date(chat.updatedAt).toLocaleString(language === 'bn' ? 'bn-BD' : 'en-GB', {
                    day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
                  })}
                </AppText>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={t('deleteChat')} onPress={() => onDelete(chat.id)} hitSlop={8}>
                <Ionicons name="trash-outline" size={16} color={colors.muted} />
              </Pressable>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

function PulseDot() {
  const [pulse] = useState(() => new Animated.Value(0.3));
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 600, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0.3, duration: 600, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  return <Animated.View style={[styles.pulseDot, { opacity: pulse }]} />;
}

function SpeakButton({ text }: { text: string }) {
  const { language, t } = useLanguage();
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => () => { Speech.stop(); }, []);

  function toggle() {
    if (speaking) {
      Speech.stop();
      setSpeaking(false);
      return;
    }
    Speech.stop();
    setSpeaking(true);
    Speech.speak(text, {
      language: language === 'bn' ? 'bn-BD' : 'en-US',
      onDone: () => setSpeaking(false),
      onStopped: () => setSpeaking(false),
      onError: () => setSpeaking(false),
    });
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={speaking ? t('stopSpeaking') : t('speakReply')}
      onPress={toggle}
      style={styles.speakButton}
    >
      <Ionicons name={speaking ? 'stop-circle-outline' : 'volume-high-outline'} size={18} color={colors.brand} />
      <AppText style={styles.speakText}>{speaking ? t('stopSpeaking') : t('speakReply')}</AppText>
    </Pressable>
  );
}

function ChatBubble({ message, onSend, actionViews, onConfirm, onCancel }: {
  message: Message;
  onSend: (text: string) => void;
  actionViews: Record<string, ActionView>;
  onConfirm: (action: AgentAction) => void;
  onCancel: (action: AgentAction) => void;
}) {
  const { t } = useLanguage();
  const isAssistant = message.role === 'assistant';
  const text = message.textKey ? t(message.textKey) : message.text;
  const isEmergency = message.risk === 'emergency' || message.requiresUrgentCare;
  const specialty = message.specialtyKey ? t(message.specialtyKey) : message.specialty;
  // Demo replies name a specialty key; backend replies a specialty and/or a department id.
  const showBooking = Boolean(message.specialtyKey || message.specialty || message.department) && !isEmergency;
  const bookingDepartment = message.department ?? matchDepartment(specialty) ?? '';

  return (
    <View style={[styles.messageRow, !isAssistant && styles.userRow]}>
      <View style={[styles.bubble, isAssistant ? styles.assistantBubble : styles.userBubble]}>
        {!isAssistant && <AppText style={styles.youLabel}>{t('you')}</AppText>}
        {message.risk ? (
          <AppText style={[styles.riskLabel, isEmergency && styles.riskEmergency]}>{t(RISK_KEYS[message.risk])}</AppText>
        ) : null}
        <AppText style={[styles.messageText, !isAssistant && styles.userMessageText]}>{text}</AppText>
        {isEmergency || message.risk === 'high' ? (
          <View style={styles.urgentBox}><AppText style={styles.urgentText}>{t('urgentGuidance')}</AppText></View>
        ) : null}
        {isEmergency ? (
          // Shown straight away on a red flag; the press dials with no confirmation step.
          <ActionButton label={t('call999')} onPress={() => call999()} variant="danger" />
        ) : null}
        {specialty ? <AppText style={styles.specialty}>{t('specialistRecommendation')}: {specialty}</AppText> : null}
        {message.sources?.length ? (
          <View style={styles.sources}>
            <AppText style={styles.sourcesTitle}>{t('sources')}</AppText>
            {message.sources.map((source, index) => (
              <AppText key={`${source.titleKey ?? source.title}-${index}`} style={styles.source}>
                {source.titleKey ? t(source.titleKey) : source.title}
              </AppText>
            ))}
          </View>
        ) : null}
        {message.cards?.map((card, index) => <AgentCardView key={`card-${index}`} card={card} onSend={onSend} />)}
        {message.actions?.map((action) => {
          const view = actionViews[action.id] ?? { state: 'pending' as const };
          return (
            <ConfirmCard
              key={action.id}
              action={action}
              state={view.state}
              error={view.error}
              onConfirm={() => onConfirm(action)}
              onCancel={() => onCancel(action)}
            />
          );
        })}
        {showBooking ? (
          <ActionButton
            label={message.specialtyKey ? t('bookSpecialist') : t('bookDoctor')}
            onPress={() => router.push({ pathname: '/booking', params: { department: bookingDepartment } })}
            variant="secondary"
          />
        ) : null}
        {isAssistant && text ? <SpeakButton text={text} /> : null}
        {isAssistant && message.id !== 'welcome' ? (
          <AppText style={styles.notSubstitute}>{t('notSubstitute')}</AppText>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  keyboard: { flex: 1 },
  headerSubtitle: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  titleWrap: { paddingHorizontal: 16, paddingTop: 12, gap: 10, paddingBottom: 12 },
  chatActions: { flexDirection: 'row', gap: 8 },
  chatAction: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 7, paddingHorizontal: 12, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  chatActionActive: { backgroundColor: colors.mint2, borderColor: colors.brand },
  chatActionText: { color: colors.brand, fontSize: 13, fontWeight: '600' },
  body: { flex: 1, flexDirection: 'row' },
  main: { flex: 1 },
  sidebar: { width: 280, borderRightWidth: 1, borderRightColor: colors.border, backgroundColor: colors.mint },
  panel: { flex: 1, padding: 12, gap: 10 },
  panelNew: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: colors.brand, borderRadius: 12, paddingVertical: 10 },
  panelNewText: { color: colors.surface, fontSize: 14, fontWeight: '600' },
  panelLabel: { color: colors.muted, fontSize: 12, fontWeight: '600', marginTop: 4 },
  panelList: { flex: 1 },
  panelListContent: { gap: 2, paddingBottom: 12 },
  panelItem: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 10 },
  panelItemActive: { backgroundColor: colors.mint2 },
  panelOpen: { flex: 1, gap: 2 },
  panelTitle: { color: colors.text, fontSize: 13.5, lineHeight: 20 },
  panelTitleActive: { color: colors.brand, fontWeight: '600' },
  panelDate: { color: colors.muted, fontSize: 11 },
  disclaimer: { paddingVertical: 10, paddingHorizontal: 12, backgroundColor: colors.yellow, borderColor: colors.yellow },
  disclaimerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  disclaimerText: { color: colors.yellowText, fontSize: 12, lineHeight: 18, flexShrink: 1 },
  chat: { flex: 1, paddingHorizontal: 16 },
  messageList: { gap: 14, paddingVertical: 8 },
  messageRow: { alignItems: 'flex-start' },
  userRow: { alignItems: 'flex-end' },
  bubble: { maxWidth: '90%', borderRadius: 16, padding: 14, gap: 8 },
  assistantBubble: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderTopLeftRadius: 5 },
  userBubble: { backgroundColor: colors.brand, borderTopRightRadius: 5 },
  messageText: { color: colors.text, fontSize: 14, lineHeight: 23 },
  userMessageText: { color: colors.surface },
  youLabel: { color: '#C6E8D9', fontSize: 10, letterSpacing: 1, fontWeight: '700' },
  riskLabel: { color: colors.yellowText, backgroundColor: colors.yellow, alignSelf: 'flex-start', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 2, fontSize: 12, fontWeight: '700', overflow: 'hidden' },
  riskEmergency: { color: colors.danger, backgroundColor: colors.redSoft },
  urgentBox: { backgroundColor: colors.redSoft, borderRadius: 10, padding: 10 },
  urgentText: { color: '#A73D47', fontSize: 12, lineHeight: 19, fontWeight: '600' },
  sources: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8, gap: 4 },
  sourcesTitle: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  source: { color: colors.brand, fontSize: 12, lineHeight: 18 },
  specialty: { color: colors.brand, fontSize: 13, lineHeight: 20, fontWeight: '600' },
  notSubstitute: { color: colors.muted, fontSize: 10, lineHeight: 15 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 8 },
  loadingText: { color: colors.muted, fontSize: 12 },
  errorCard: { backgroundColor: colors.yellow, borderColor: colors.yellow, padding: 11 },
  errorText: { color: colors.yellowText, fontSize: 12, lineHeight: 18 },
  composer: { paddingHorizontal: 16, paddingVertical: 12, gap: 8, backgroundColor: colors.canvas },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  inputFlex: { flex: 1 },
  micButton: { width: 46, height: 46, borderRadius: 23, borderWidth: 1.5, borderColor: colors.brand, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  micButtonActive: { backgroundColor: colors.danger, borderColor: colors.danger },
  voiceStatus: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  voiceStatusText: { color: colors.danger, fontSize: 13, fontWeight: '600' },
  voiceError: { color: colors.yellowText, fontSize: 12, lineHeight: 18 },
  pulseDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.danger },
  speakButton: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', paddingVertical: 2 },
  speakText: { color: colors.brand, fontSize: 12 },
  suggestions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  suggestion: { borderRadius: 20, borderWidth: 1, borderColor: colors.brand, backgroundColor: colors.mint, paddingVertical: 8, paddingHorizontal: 13 },
  suggestionOff: { opacity: 0.5 },
  suggestionText: { color: colors.brand, fontSize: 13 },
  consentRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  checkbox: { width: 20, height: 20, borderRadius: 5, borderWidth: 1, borderColor: colors.muted, alignItems: 'center', justifyContent: 'center' },
  checkboxChecked: { backgroundColor: colors.brand, borderColor: colors.brand },
  consentText: { color: colors.muted, fontSize: 11, lineHeight: 16, flex: 1 },
});

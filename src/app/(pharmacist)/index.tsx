import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { QuickActions, RoleWelcome } from '../../components/RoleDashboard';
import { StaffFooter } from '../../components/StaffFooter';
import { ActionButton, AppScreen, AppText, BiText, Card, KanthaCard, ScreenHeader } from '../../components/ui';
import colors from '../../constants/colors';
import type { TranslationKey } from '../../constants/i18n';
import { useLanguage } from '../../context/LanguageContext';
import { usePoll } from '../../hooks/usePolling';
import { isBackendConfigured } from '../../services/api';
import {
  fetchPharmacyInbox,
  markOrderReady,
  respondOrder,
  subscribeCare,
  type OrderStatus,
  type PharmacyInbox,
  type PharmacyOrder,
} from '../../services/care';
import { apiErrorText } from '../../utils/apiError';
import { formatTaka } from '../../utils/format';

const STATUS_STYLE: Record<OrderStatus, { label: TranslationKey; bg: string; fg: string }> = {
  requested: { label: 'phStatusRequested', bg: colors.yellow, fg: colors.yellowText },
  accepted: { label: 'phStatusAccepted', bg: colors.blue, fg: colors.blueText },
  partial: { label: 'phStatusPartial', bg: colors.yellow, fg: colors.yellowText },
  rejected: { label: 'phStatusRejected', bg: colors.redSoft, fg: colors.danger },
  ready: { label: 'phStatusReady', bg: colors.mint2, fg: colors.brand },
};

const POLL_MS = 5000;

type Filter = 'all' | 'new' | 'preparing' | 'ready';

const FILTERS: Record<Filter, (o: PharmacyOrder) => boolean> = {
  all: () => true,
  new: (o) => o.status === 'requested',
  preparing: (o) => o.status === 'accepted' || o.status === 'partial',
  ready: (o) => o.status === 'ready',
};

/**
 * Pharmacist home: pickup reservations for this pharmacist's own pharmacy (GET /v1/pharmacy/orders), newest
 * first, with accept / partial / reject and then "Mark ready". Prices come from the pharmacy's stock list,
 * never from AI.
 */
export default function PharmacyRequestsScreen() {
  const { t, L, language } = useLanguage();
  const [inbox, setInbox] = useState<PharmacyInbox | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [loadError, setLoadError] = useState('');
  const inFlight = useRef(false);

  const load = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    fetchPharmacyInbox()
      .then((next) => {
        setInbox(next);
        setLoadError('');
      })
      .catch((error) => setLoadError(apiErrorText(error, t)))
      .finally(() => {
        inFlight.current = false;
      });
  }, [t]);
  usePoll(load, POLL_MS);
  useEffect(() => subscribeCare(load), [load]);

  const pharmacyName = inbox?.pharmacy?.name[language];
  const notLinked = isBackendConfigured() && inbox !== null && inbox.pharmacy === null;
  const orders = inbox?.orders ?? [];
  const shown = orders.filter(FILTERS[filter]);
  const count = (f: Filter) => orders.filter(FILTERS[f]).length;
  // Tapping the active filter again shows every order.
  const pick = (next: Filter) => setFilter((current) => (current === next ? 'all' : next));

  return (
    <AppScreen
      header={<ScreenHeader title={L('destPharmacist')} extra={pharmacyName} />}
      contentStyle={styles.content}
      footer={<StaffFooter />}
    >
      <RoleWelcome workplace={pharmacyName} />
      <QuickActions
        actions={[
          { key: 'new', icon: 'notifications-outline', label: t('phFilterNew'), onPress: () => pick('new'), count: count('new'), active: filter === 'new', alert: true },
          { key: 'preparing', icon: 'flask-outline', label: t('phFilterPreparing'), onPress: () => pick('preparing'), count: count('preparing'), active: filter === 'preparing' },
          { key: 'ready', icon: 'bag-check-outline', label: t('phFilterReady'), onPress: () => pick('ready'), count: count('ready'), active: filter === 'ready' },
          { key: 'profile', icon: 'person-circle-outline', label: t('myProfile'), onPress: () => router.push('/my-profile') },
        ]}
      />

      <View style={styles.listHead}>
        <BiText text={L('pharmacyReservations')} style={styles.heading} />
        {filter !== 'all' ? (
          <Pressable accessibilityRole="button" onPress={() => setFilter('all')} hitSlop={8}>
            <AppText style={styles.showAll}>{t('qaAll')}</AppText>
          </Pressable>
        ) : null}
      </View>

      {loadError ? <Card style={styles.warn}><AppText style={styles.warnText}>{loadError}</AppText></Card> : null}
      {notLinked ? <Card style={styles.warn}><AppText style={styles.warnText}>{t('phNotLinked')}</AppText></Card> : null}
      {inbox === null && !loadError ? <ActivityIndicator color={colors.brand} /> : null}

      {inbox && orders.length > 0 && shown.length === 0 ? (
        <Card style={styles.empty}><AppText style={styles.meta}>{t('qaNothingHere')}</AppText></Card>
      ) : null}

      {inbox && inbox.orders.length === 0 && !notLinked ? (
        <Card style={styles.empty}>
          <Ionicons name="medkit-outline" size={26} color={colors.muted} />
          <AppText style={styles.meta}>{t('pharmacyNoReservations')}</AppText>
        </Card>
      ) : null}

      {shown.map((order) => <OrderCard key={order.id} order={order} />)}
    </AppScreen>
  );
}

function OrderCard({ order }: { order: PharmacyOrder }) {
  const { t, tf, nf, language } = useLanguage();
  const [partialMode, setPartialMode] = useState(false);
  const [available, setAvailable] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const badge = STATUS_STYLE[order.status];
  const medicines = order.medicines;

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
      setPartialMode(false);
    } catch (e) {
      setError(apiErrorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  const startPartial = () => {
    setAvailable(medicines.map((m) => m.id).filter((id) => !order.unavailableMedicineIds.includes(id)));
    setPartialMode(true);
  };
  const confirmPartial = () => {
    const unavailable = medicines.map((m) => m.id).filter((id) => !available.includes(id));
    run(() => respondOrder(order.id, 'partial', unavailable));
  };
  const toggle = (id: string) => setAvailable((list) => (list.includes(id) ? list.filter((v) => v !== id) : [...list, id]));
  const missingNames = medicines.filter((m) => order.unavailableMedicineIds.includes(m.id)).map((m) => m.name[language]);

  return (
    <KanthaCard style={styles.card}>
      <View style={styles.top}>
        <View style={styles.flex}>
          <AppText style={styles.title}>{tf('pharmacyReadyFor', { name: order.patientName[language] })}</AppText>
          <AppText style={styles.meta}>{[order.phone ? nf(order.phone) : '', order.pharmacyName[language]].filter(Boolean).join(' · ')}</AppText>
        </View>
        <View style={[styles.chip, { backgroundColor: badge.bg }]}>
          <AppText style={[styles.chipText, { color: badge.fg }]}>{t(badge.label)}</AppText>
        </View>
      </View>

      {partialMode ? <AppText style={styles.hint}>{t('phPartialHint')}</AppText> : null}

      <View style={styles.meds}>
        {medicines.map((medicine) => {
          const missing = order.unavailableMedicineIds.includes(medicine.id);
          return partialMode ? (
            <Pressable
              key={medicine.id}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: available.includes(medicine.id) }}
              onPress={() => toggle(medicine.id)}
              style={styles.medRow}
            >
              <Ionicons name={available.includes(medicine.id) ? 'checkbox' : 'square-outline'} size={22} color={available.includes(medicine.id) ? colors.brand : colors.muted} />
              <AppText style={styles.medName}>{medicine.name[language]}</AppText>
            </Pressable>
          ) : (
            <View key={medicine.id} style={styles.medRow}>
              <MaterialCommunityIcons name="pill" size={18} color={missing ? colors.danger : colors.green2} />
              <AppText style={[styles.medName, missing && styles.missing]}>{medicine.name[language]}</AppText>
            </View>
          );
        })}
      </View>

      {missingNames.length > 0 && order.status !== 'rejected' ? (
        <AppText style={styles.missingNote}>{t('phMissing').replace('{names}', missingNames.join(', '))}</AppText>
      ) : null}

      <View style={styles.totalRow}>
        <AppText style={styles.meta}>{t('phTotal')}</AppText>
        <AppText style={styles.price}>{nf(formatTaka(order.price))}</AppText>
      </View>

      {error ? <AppText style={styles.missingNote}>{error}</AppText> : null}

      {order.status === 'requested' && !partialMode ? (
        <View style={styles.actions}>
          <View style={styles.flex}><ActionButton label={t('phAcceptAll')} onPress={() => run(() => respondOrder(order.id, 'accepted'))} disabled={busy} /></View>
          <View style={styles.flex}><ActionButton label={t('phPartial')} onPress={startPartial} variant="secondary" disabled={busy} /></View>
          <View style={styles.flex}><ActionButton label={t('phReject')} onPress={() => run(() => respondOrder(order.id, 'rejected'))} variant="danger" disabled={busy} /></View>
        </View>
      ) : null}
      {partialMode ? <ActionButton label={t('phConfirmPartial')} onPress={confirmPartial} disabled={busy} /> : null}
      {order.status === 'accepted' || order.status === 'partial' ? (
        <ActionButton label={t('phMarkReady')} onPress={() => run(() => markOrderReady(order.id))} disabled={busy} />
      ) : null}
    </KanthaCard>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingTop: 16, gap: 14 },
  heading: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  showAll: { color: colors.brand, fontSize: 13, fontWeight: '700' },
  card: { gap: 12 },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  title: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  hint: { color: colors.yellowText, fontSize: 12, lineHeight: 18, backgroundColor: colors.yellow, borderRadius: 10, padding: 8 },
  chip: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 20 },
  chipText: { fontSize: 11, fontWeight: '600' },
  meds: { gap: 8 },
  medRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 32 },
  medName: { flex: 1, color: colors.text, fontSize: 14, lineHeight: 20 },
  missing: { color: colors.danger, textDecorationLine: 'line-through' },
  missingNote: { color: colors.danger, fontSize: 12, lineHeight: 18 },
  totalRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 },
  price: { color: colors.brand, fontSize: 18, fontWeight: '700' },
  actions: { flexDirection: 'row', gap: 8 },
  empty: { alignItems: 'center', gap: 6, paddingVertical: 22 },
  warn: { backgroundColor: colors.yellow, borderColor: colors.yellow },
  warnText: { color: colors.yellowText, fontSize: 13, lineHeight: 19 },
});

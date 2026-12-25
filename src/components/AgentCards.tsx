import { Ionicons } from '@expo/vector-icons';
import { router, type Href } from 'expo-router';
import type { ComponentProps } from 'react';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { useLanguage } from '../context/LanguageContext';
import type { AgentAction, AgentCard } from '../services/agent';
import { formatTaka } from '../utils/format';
import { AppText } from './ui';

type IconName = ComponentProps<typeof Ionicons>['name'];
type Chip = { label: string; send?: string; href?: Href; tone?: 'free' | 'taken' | 'alert' };
type View_ = { icon: IconName; title: string; lines: string[]; chips?: Chip[]; route?: Href; tone?: 'alert' };

// ---- loose readers for card data (cards come from the server as JSON) ----
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v) || 0);

type Tools = {
  loc: (v: unknown) => string;
  nf: (v: string | number) => string;
  t: (key: TranslationKey) => string;
  tf: (key: TranslationKey, vars: Record<string, string | number>) => string;
};

function describe(card: AgentCard, x: Tools): View_ | null {
  const { loc, nf, t, tf } = x;
  const route = typeof card.route === 'string' ? (card.route as Href) : undefined;
  const doc = (d: unknown) => {
    const r = rec(d);
    return 'name' in r ? loc(r.name) : loc(d);
  };
  const money = (v: unknown) => nf(formatTaka(num(v)));
  switch (card.type) {
    case 'doctors':
      return {
        icon: 'medkit-outline', title: t('agDoctors'), route,
        lines: arr(card.items).map((d) => {
          const r = rec(d);
          return `${loc(r.name)} · ${loc(r.specialty)} · ${loc(r.hospital)} · ${t('agFee')} ${money(r.fee)}`;
        }),
        chips: arr(card.items).slice(0, 4).map((d) => {
          const r = rec(d);
          return { label: `${t('agBook')}: ${loc(r.name)}`, href: { pathname: '/booking', params: { doctorId: String(r.doctorId) } } };
        }),
      };
    case 'slots':
      return {
        icon: 'time-outline', title: `${doc(card.doctor)} · ${nf(String(card.date))}`,
        lines: arr(card.slots).length ? [] : [t('agNoSlots')],
        chips: arr(card.slots).map((s) => {
          const r = rec(s);
          const time = nf(String(r.time));
          return r.available
            ? { label: time, send: tf('agSlotSend', { time: String(r.time) }), tone: 'free' as const }
            : { label: time, tone: 'taken' as const };
        }),
      };
    case 'booking':
      return { icon: 'calendar-outline', title: doc(card.doctor),
        lines: [`${nf(String(card.date))} · ${nf(String(card.time))}`, `${loc(rec(card.doctor).hospital)} · ${t('agFee')} ${money(rec(card.doctor).fee)}`] };
    case 'serial':
      return { icon: 'ticket-outline', title: `${t('agSerial')} #${nf(String(card.serial))}`, route,
        lines: [[doc(card.doctor), loc(card.name)].filter(Boolean).join(' · '),
          [card.date ? nf(String(card.date)) : '', card.time ? nf(String(card.time)) : '', card.status ? String(card.status) : ''].filter(Boolean).join(' · ')].filter(Boolean) };
    case 'serials':
      return { icon: 'list-outline', title: t('agSerials'), route,
        lines: arr(card.items).map((s) => {
          const r = rec(s);
          return `#${nf(String(r.serial))} · ${loc(r.doctor)} · ${nf(String(r.date))} ${r.time ? nf(String(r.time)) : ''} · ${String(r.status)}`;
        }) };
    case 'queue_position':
      return { icon: 'people-outline', title: `${t('agSerial')} #${nf(String(card.serial))} · ${loc(card.doctor)}`, route,
        lines: card.notStarted ? [t('agNotStarted')] : [
          `${t('agNowServing')} #${nf(String(card.nowServing))}`,
          tf('agQueuePos', { n: num(card.ahead), m: num(card.estimatedMinutes) })] };
    case 'beds':
      return { icon: 'bed-outline', title: t('agFreeBeds'), route,
        lines: arr(card.items).map((h) => {
          const r = rec(h);
          const free = Object.entries(rec(r.free)).filter(([, n]) => num(n) > 0).map(([k, n]) => `${k.toUpperCase()} ${nf(num(n))}`);
          return `${loc(r.name)} — ${free.join(', ') || '0'}`;
        }) };
    case 'bed_hold':
      return { icon: 'bed-outline', title: `${String(card.bedType ?? '').toUpperCase()} · ${loc(card.hospital)}`, route,
        lines: [card.reference ? `${t('agRef')} ${String(card.reference)}` : '', card.free !== undefined ? `${t('agFree')}: ${nf(num(card.free))}` : ''].filter(Boolean) };
    case 'ambulances':
      return { icon: 'car-outline', title: t('agAmbulances'), route,
        lines: arr(card.items).map((a) => {
          const r = rec(a);
          return `${loc(r.name)} · ${String(r.type).toUpperCase()} · ${t('agFree')} ${nf(num(r.available))} · ${money(r.baseFare)}+`;
        }) };
    case 'ambulance_booking':
      return { icon: 'car-outline', title: loc(card.name), route,
        lines: [String(card.pickup ?? ''), card.etaMinutes ? tf('agEta', { m: num(card.etaMinutes) }) : '',
          card.driverPhone ? `${t('agDriver')}: ${nf(String(card.driverPhone))}` : '',
          card.reference ? `${t('agRef')} ${String(card.reference)}` : ''].filter(Boolean) };
    case 'prescriptions':
      return { icon: 'document-text-outline', title: t('agPrescriptions'), route,
        lines: arr(card.items).slice(0, 2).flatMap((p) => {
          const r = rec(p);
          return [`${nf(String(r.date))} · ${loc(r.doctor)} · ${loc(r.diagnosis)}`,
            ...arr(r.medicines).map((m) => `• ${loc(rec(m).name)} — ${loc(rec(m).schedule)}`)];
        }) };
    case 'records':
      return { icon: 'folder-open-outline', title: t('agRecords'), route,
        lines: arr(card.reports).slice(0, 2).flatMap((rep) => {
          const r = rec(rep);
          return [`${loc(r.title)} · ${nf(String(r.date))}`,
            ...arr(r.rows).map((row) => `• ${loc(rec(row).test)}: ${loc(rec(row).result)} (${String(rec(row).status)})`)];
        }) };
    case 'pharmacies':
      return { icon: 'storefront-outline', title: t('agPharmacies'), route,
        lines: arr(card.pharmacies).map((p) => {
          const r = rec(p);
          return `${loc(r.name)} · ${tf('agInStock', { a: num(r.inStock), b: num(r.total) })} · ${money(r.price)}`;
        }) };
    case 'pharmacy_choice': {
      const p = rec(card.pharmacy);
      return { icon: 'storefront-outline', title: loc(p.name), lines: [tf('agInStock', { a: num(p.inStock), b: num(p.total) }), money(p.price)] };
    }
    case 'order':
      return { icon: 'bag-check-outline', title: [loc(card.pharmacyName), loc(card.patientName)].filter(Boolean).join(' · ') || t('agOrder'),
        route, lines: [String(card.status ?? ''), card.price !== undefined ? money(card.price) : ''].filter(Boolean) };
    case 'orders':
      return { icon: 'receipt-outline', title: t('agOrders'), route,
        lines: arr(card.items).length ? arr(card.items).map((o) => {
          const r = rec(o);
          return `${loc(r.patientName)} · ${String(r.status)} · ${arr(r.medicines).map((m) => loc(rec(m).name)).join(', ')}`;
        }) : [t('agNothing')] };
    case 'checkin':
      return { icon: 'thermometer-outline', title: t('agSaved'), route, tone: card.redFlag ? 'alert' : undefined,
        lines: [`${String(card.mood)} · ${nf(String(card.tempF))}°F`, card.redFlag ? t('agRedFlag') : ''].filter(Boolean) };
    case 'report_shared':
      return { icon: 'share-outline', title: t('agShared'), route, lines: [loc(card.title)] };
    case 'profile':
      return { icon: 'person-circle-outline', title: t('agProfile'), route,
        lines: Object.entries(rec(card.changes)).map(([k, v]) => `${k}: ${String(v)}`) };
    case 'schedule':
      return { icon: 'calendar-outline', title: t('agSaved'), route, lines: [] };
    case 'queue_list':
      return { icon: 'people-outline', title: t('agQueue'), route,
        lines: arr(card.queues).flatMap((q) => {
          const r = rec(q);
          return [`${loc(r.doctor)} · ${t('agNowServing')} #${nf(num(r.nowServing))}`,
            ...arr(r.patients).slice(0, 12).map((p) => {
              const s = rec(p);
              const flags = [s.urgent ? t('agStatUrgent') : '', s.walkIn ? t('agStatWalkIns') : ''].filter(Boolean).join(', ');
              return `#${nf(num(s.serial))} ${loc(s.patientName)} · ${String(s.status)}${flags ? ` · ${flags}` : ''}`;
            })];
        }) };
    case 'queue_row': {
      const s = rec(card.row);
      return { icon: 'person-outline', title: s.serial !== undefined ? `#${nf(num(s.serial))} ${loc(s.patientName)}` : t('agQueue'), route,
        lines: [card.doctor ? loc(card.doctor) : '', s.status ? String(s.status) : '',
          card.nowServing !== undefined ? `${t('agNowServing')} #${nf(num(card.nowServing))}` : ''].filter(Boolean) };
    }
    case 'walk_in':
      return { icon: 'person-add-outline', title: String(card.name ?? ''), lines: [loc(card.doctor)] };
    case 'daily_report': {
      const tot = rec(card.totals);
      return { icon: 'stats-chart-outline', title: `${t('agReport')} · ${nf(String(card.date))}`, route,
        lines: [
          `${t('agStatBooked')} ${nf(num(tot.booked))} · ${t('agStatWaiting')} ${nf(num(tot.waiting))} · ${t('agStatSeen')} ${nf(num(tot.seen))}`,
          `${t('agStatNoShow')} ${nf(num(tot.noShow))} · ${t('agStatUrgent')} ${nf(num(tot.urgent))} · ${t('agStatWalkIns')} ${nf(num(tot.walkIns))}`,
          `${t('agOpenAlerts')}: ${nf(num(card.openAlerts))}`,
          ...arr(card.doctors).slice(0, 6).map((d) => {
            const r = rec(d);
            return `${loc(r.doctorName)}: ${nf(num(r.booked))} / ${nf(num(r.seen))}`;
          })] };
    }
    case 'alerts':
      return { icon: 'warning-outline', title: t('agAlerts'), tone: arr(card.items).length ? 'alert' : undefined,
        lines: arr(card.items).length ? arr(card.items).map((a) => {
          const r = rec(a);
          return `${String(r.patientName)} · ${r.phone ? nf(String(r.phone)) : ''} · ${String(r.message).slice(0, 60)} · ${String(r.status)}`;
        }) : [t('agNothing')] };
    case 'patient':
      return { icon: 'person-outline', title: `#${nf(num(card.serial))} ${loc(card.patientName)}`,
        route: { pathname: '/(doctor)/consult', params: { serial: String(card.serial) } } as Href,
        lines: [loc(card.reason), card.urgent ? t('agStatUrgent') : '',
          ...arr(card.previousPrescriptions).map((p) => [
            `${t('agPrevRx')}: ${nf(String(rec(p).date))}`, loc(rec(p).diagnosis),
            rec(p).sharedByPatient ? arr(rec(p).medicines).map(loc).join(', ') : t('ccNotShared'),
          ].filter(Boolean).join(' · ')),
          ...arr(card.sharedReports).map((rep) => `${loc(rec(rep).title)}: ${arr(rec(rep).notNormal).map((n) => `${loc(rec(n).test)} ${String(rec(n).status)}`).join(', ')}`),
        ].filter(Boolean) };
    case 'rx_draft': {
      const p = rec(card.patient);
      return { icon: 'create-outline', title: `℞ #${nf(num(p.serial))} ${loc(p.patientName)}`,
        lines: [
          card.diagnosis ? `${t('agDiagnosis')}: ${String(card.diagnosis)}` : '',
          ...arr(card.medicines).map((m) => {
            const r = rec(m);
            const d = rec(r.dose);
            const dose = r.dose ? `${nf(num(d.morning))}+${nf(num(d.noon))}+${nf(num(d.night))}` : '';
            return `• ${loc(r.name)} ${dose}${num(r.days) ? ` · ${tf('agDays', { n: num(r.days) })}` : ''}${r.note ? ` · ${String(r.note)}` : ''}`;
          }),
          arr(card.tests).length ? `${t('agTests')}: ${arr(card.tests).map(String).join(', ')}` : '',
          card.followUpDays ? tf('agFollowUp', { n: num(card.followUpDays) }) : '',
          arr(card.notAdded).length ? `${t('agNotAdded')}: ${arr(card.notAdded).map(String).join(', ')}` : '',
        ].filter(Boolean) };
    }
    case 'rx_sent':
      return { icon: 'checkmark-done-outline', title: t('agSent'), route, lines: [loc(card.patientName)] };
    case 'staff':
      return { icon: 'id-card-outline', title: t('agStaff'),
        lines: arr(card.items).length ? arr(card.items).map((s) => {
          const r = rec(s);
          return `${String(r.name)} · ${String(r.role)} · ${loc(r.hospitalName)}${r.approval ? ` · ${String(r.approval)}` : ''}`;
        }) : [t('agNothing')] };
    case 'beds_mine':
      return { icon: 'bed-outline', title: loc(card.hospital),
        lines: Object.entries(rec(card.beds)).filter(([, b]) => num(rec(b).total) > 0)
          .map(([k, b]) => `${k.toUpperCase()}: ${t('agFree')} ${nf(num(rec(b).available))} / ${nf(num(rec(b).total))}`) };
    case 'system': {
      const tot = rec(card.totals);
      return { icon: 'globe-outline', title: t('agSystem'), route,
        lines: [`${t('agHospitals')} ${nf(num(tot.hospitals))} · ${t('agDoctors')} ${nf(num(tot.doctors))} · ${t('agPatients')} ${nf(num(tot.patients))} · ${t('agAiChats')} ${nf(num(tot.aiChatsToday))}`,
          ...arr(card.hospitals).map((h) => `${loc(rec(h).name)}: ${nf(num(rec(h).patientsToday))}${rec(h).approved === false ? ` · ${t('agPending')}` : ''}`)] };
    }
    case 'approvals':
      return { icon: 'checkmark-circle-outline', title: t('agApprovals'), route,
        lines: [...arr(card.hospitals).map((h) => `${t('agHospitals')}: ${loc(rec(h).name)}`),
          ...arr(card.staff).map((s) => `${String(rec(s).name)} · ${String(rec(s).role)}`)].concat(
          arr(card.hospitals).length + arr(card.staff).length ? [] : [t('agNothing')]) };
    case 'screen':
      return { icon: 'open-outline', title: loc(card.label), lines: [], route };
    case 'manage':
      return { icon: 'construct-outline', title: loc(card.title), route,
        lines: arr(card.lines).length ? arr(card.lines).map((line) => nf(String(line))) : [t('agNothing')] };
    default:
      return null;
  }
}

function useTools(): Tools {
  const { language, nf, t, tf } = useLanguage();
  const loc = (v: unknown): string => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const r = v as Record<string, unknown>;
      return String(r[language] ?? r.en ?? '');
    }
    return v === undefined || v === null ? '' : String(v);
  };
  return { loc, nf, t, tf };
}

/** One tool result as a card. `onSend` lets a chip (e.g. a free time) send a follow-up message. */
export function AgentCardView({ card, onSend, plain = false }: { card: AgentCard; onSend?: (text: string) => void; plain?: boolean }) {
  const tools = useTools();
  const view = describe(card, tools);
  if (!view) return null;
  return (
    <View style={[plain ? null : styles.card, view.tone === 'alert' && styles.alert]}>
      <View style={styles.head}>
        <Ionicons name={view.icon} size={18} color={view.tone === 'alert' ? colors.danger : colors.brand} />
        <AppText style={styles.title}>{view.title}</AppText>
      </View>
      {view.lines.map((line, index) => <AppText key={index} style={styles.line}>{line}</AppText>)}
      {view.chips?.length ? (
        <View style={styles.chips}>
          {view.chips.map((chip, index) => (
            <Pressable
              key={index}
              accessibilityRole="button"
              disabled={chip.tone === 'taken' || (!chip.send && !chip.href)}
              onPress={() => {
                if (chip.send && onSend) onSend(chip.send);
                else if (chip.href) router.push(chip.href);
              }}
              style={[styles.chip, chip.tone === 'free' && styles.chipFree, chip.tone === 'taken' && styles.chipTaken]}
            >
              <AppText style={[styles.chipText, chip.tone === 'taken' && styles.chipTakenText]}>{chip.label}</AppText>
            </Pressable>
          ))}
        </View>
      ) : null}
      {view.route ? (
        <Pressable accessibilityRole="link" onPress={() => router.push(view.route as Href)} style={styles.link}>
          <Ionicons name="open-outline" size={14} color={colors.brand} />
          <AppText style={styles.linkText}>{tools.t('agOpenScreen')}</AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

export type ActionState = 'pending' | 'running' | 'done' | 'cancelled' | 'failed';

/** A prepared change: summary + [হ্যাঁ, করো] [বাতিল]. Nothing changes until "Yes" is tapped. */
export function ConfirmCard({ action, state, error, onConfirm, onCancel }: {
  action: AgentAction;
  state: ActionState;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { language, t } = useLanguage();
  // The server refuses an expired action anyway; this only hides the buttons when the 5 minutes are over.
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setTimedOut(true), Math.max(0, new Date(action.expiresAt).getTime() - Date.now()));
    return () => clearTimeout(id);
  }, [action.expiresAt]);
  const expired = state === 'pending' && timedOut;
  return (
    <View style={styles.confirm}>
      <View style={styles.head}>
        <Ionicons name="shield-checkmark-outline" size={18} color={colors.yellowText} />
        <AppText style={styles.confirmLabel}>{t('agNeedsConfirm')}</AppText>
      </View>
      <AppText style={styles.summary}>{action.summary[language]}</AppText>
      {action.card ? <AgentCardView card={action.card} plain /> : null}
      {state === 'pending' && !expired ? (
        <View style={styles.buttons}>
          <Pressable accessibilityRole="button" onPress={onConfirm} style={[styles.button, styles.yes]}>
            <AppText style={styles.yesText}>{t('agConfirm')}</AppText>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={onCancel} style={[styles.button, styles.no]}>
            <AppText style={styles.noText}>{t('agCancel')}</AppText>
          </Pressable>
        </View>
      ) : null}
      {state === 'running' ? <ActivityIndicator color={colors.brand} /> : null}
      {expired ? <AppText style={styles.status}>{t('agExpired')}</AppText> : null}
      {state === 'done' ? <AppText style={[styles.status, styles.done]}>✓ {t('agDone')}</AppText> : null}
      {state === 'cancelled' ? <AppText style={styles.status}>{t('agCancelled')}</AppText> : null}
      {state === 'failed' && error ? <AppText style={[styles.status, styles.failed]}>{error}</AppText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.green2, borderRadius: 14, padding: 12, gap: 5, backgroundColor: colors.surface },
  alert: { borderColor: colors.danger, backgroundColor: colors.redSoft },
  head: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  title: { color: colors.text, fontSize: 14, fontWeight: '600', flexShrink: 1 },
  line: { color: colors.text, fontSize: 13, lineHeight: 20 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  chip: { borderRadius: 20, borderWidth: 1, borderColor: colors.brand, paddingVertical: 5, paddingHorizontal: 11, backgroundColor: colors.surface },
  chipFree: { backgroundColor: colors.mint2 },
  chipTaken: { borderColor: colors.border, backgroundColor: colors.grey },
  chipText: { color: colors.brand, fontSize: 12.5 },
  chipTakenText: { color: colors.muted, textDecorationLine: 'line-through' },
  link: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', marginTop: 4 },
  linkText: { color: colors.brand, fontSize: 12.5, fontWeight: '600' },
  confirm: { borderRadius: 14, padding: 12, gap: 8, backgroundColor: colors.yellow, borderWidth: 1, borderColor: '#F1DDA0' },
  confirmLabel: { color: colors.yellowText, fontSize: 12, fontWeight: '700' },
  summary: { color: colors.text, fontSize: 14, lineHeight: 22 },
  buttons: { flexDirection: 'row', gap: 8 },
  button: { flex: 1, borderRadius: 12, paddingVertical: 11, alignItems: 'center' },
  yes: { backgroundColor: colors.brand },
  yesText: { color: colors.surface, fontSize: 14, fontWeight: '700' },
  no: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  noText: { color: colors.text, fontSize: 14 },
  status: { color: colors.muted, fontSize: 13 },
  done: { color: colors.brand, fontWeight: '700' },
  failed: { color: colors.danger },
});

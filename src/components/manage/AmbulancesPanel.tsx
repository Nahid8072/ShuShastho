import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useCallback, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import colors from '../../constants/colors';
import type { TranslationKey } from '../../constants/i18n';
import { useLanguage } from '../../context/LanguageContext';
import { usePoll } from '../../hooks/usePolling';
import type { ApiAmbulanceRequest, ApiAmbulanceType } from '../../services/api';
import {
  addVehicle, assignVehicle, cancelRequest, editVehicle, finishRequest, loadFleet,
  type Fleet, type Vehicle, type VehicleInput, type VehicleStatus,
} from '../../services/manage';
import { toAsciiDigits } from '../../utils/format';
import { mapsUrl } from '../../utils/location';
import { Chip } from '../form';
import { AppText, Card, KanthaCard } from '../ui';
import { ChipRow, ConfirmButton, EmptyRow, ErrorNote, Input, PanelHead, SmallButton, StatusChip, SuccessNote, kit, manageErrorText } from './kit';

const TYPES: ApiAmbulanceType[] = ['ac', 'basic', 'icu'];
const TYPE_LABEL: Record<ApiAmbulanceType, TranslationKey> = { basic: 'ambulanceTypeBasic', ac: 'ambulanceTypeAc', icu: 'ambulanceTypeIcu' };
const STATUSES: VehicleStatus[] = ['available', 'busy', 'off'];
const STATUS_LABEL: Record<VehicleStatus, TranslationKey> = { available: 'mgVehAvailable', busy: 'mgVehBusy', off: 'mgVehOff' };
const STATUS_TONE = { available: 'green', busy: 'yellow', off: 'grey' } as const;
const REQUEST_LABEL: Record<ApiAmbulanceRequest['status'], TranslationKey> = {
  booked: 'mgReqWaiting', assigned: 'mgReqAssigned', completed: 'ambulanceStatusCompleted', cancelled: 'ambulanceStatusCancelled',
};
const EMPTY: VehicleInput = { type: 'ac', plate: '', driverName: '', driverPhone: '', status: 'available' };

function clock(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The hospital's ambulance vehicles, and its ambulance requests: accept by assigning a vehicle, mark done, cancel. */
export function AmbulancesPanel() {
  const { t, L } = useLanguage();
  // Plates and request references keep their own digits (tf would turn them into Bangla digits).
  const fill = (key: TranslationKey, vars: Record<string, string>) =>
    Object.entries(vars).reduce((text, [name, value]) => text.replace(`{${name}}`, value), t(key));
  const [fleet, setFleet] = useState<Fleet | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<Vehicle | 'new' | null>(null);
  const [busy, setBusy] = useState('');

  const load = useCallback(() => {
    loadFleet().then((next) => { setFleet(next); setError(''); }).catch((e) => setError(manageErrorText(e, t)));
  }, [t]);
  usePoll(load, 10_000);

  const run = async (key: string, job: () => Promise<string>) => {
    setBusy(key);
    setError('');
    setNotice('');
    try {
      setNotice(await job());
    } catch (e) {
      setError(manageErrorText(e, t));
    } finally {
      setBusy('');
      load();
    }
  };

  const vehicles = fleet?.vehicles ?? [];
  const requests = fleet?.requests ?? [];
  const open = requests.filter((r) => r.status === 'booked' || r.status === 'assigned');
  const closed = requests.filter((r) => r.status !== 'booked' && r.status !== 'assigned').slice(0, 5);

  return (
    <View style={kit.form}>
      <PanelHead title={L('mgRequests')} count={open.length} />
      <AppText style={kit.meta}>{t('mgRequestsNote')}</AppText>
      <ErrorNote text={error} />
      <SuccessNote text={notice} />
      {fleet && open.length === 0 ? <EmptyRow text={t('ambulanceDispatchNone')} /> : null}
      {open.map((r) => (
        <RequestCard
          key={r.id}
          request={r}
          vehicles={vehicles}
          busy={busy === r.id}
          onAssign={(v) => run(r.id, async () => { await assignVehicle(r.id, v.id); return fill('mgAssigned', { ref: r.reference, plate: v.plate }); })}
          onDone={() => run(r.id, async () => { await finishRequest(r.id); return fill('mgFinished', { ref: r.reference }); })}
          onCancel={() => run(r.id, async () => { await cancelRequest(r.id); return fill('mgCancelled', { ref: r.reference }); })}
        />
      ))}
      {closed.map((r) => <RequestCard key={r.id} request={r} vehicles={vehicles} busy={false} />)}

      <PanelHead
        title={L('mgVehicles')}
        count={vehicles.length}
        action={editing ? null : <SmallButton label={t('mgAddVehicle')} onPress={() => setEditing('new')} tone="primary" icon="add" />}
      />
      <AppText style={kit.meta}>{t('mgVehiclesNote')}</AppText>
      {editing ? (
        <VehicleForm
          vehicle={editing === 'new' ? null : editing}
          onCancel={() => setEditing(null)}
          onSaved={(v) => { setEditing(null); setNotice(fill('mgSaved', { name: v.plate })); load(); }}
        />
      ) : null}
      {fleet && vehicles.length === 0 ? <EmptyRow text={t('mgNoVehicles')} /> : null}
      {vehicles.map((v) => (
        <Card key={v.id} style={[kit.rowCard, v.status === 'off' && kit.dim]}>
          <View style={kit.rowTop}>
            <MaterialCommunityIcons name="ambulance" size={22} color={colors.danger} />
            <View style={kit.flex}>
              <AppText style={kit.name}>{v.plate}</AppText>
              <AppText style={kit.meta}>{[t(TYPE_LABEL[v.type]), v.driverName, v.driverPhone].join(' · ')}</AppText>
            </View>
            <StatusChip label={t(v.currentRequestId ? 'mgVehOnTrip' : STATUS_LABEL[v.status])} tone={v.currentRequestId ? 'red' : STATUS_TONE[v.status]} />
          </View>
          <View style={kit.actions}>
            {v.currentRequestId ? null : STATUSES.filter((s) => s !== v.status).map((s) => (
              <SmallButton key={s} label={t(STATUS_LABEL[s])} disabled={busy === v.id}
                onPress={() => run(v.id, async () => { await editVehicle(v.id, { status: s }); return fill('mgSaved', { name: v.plate }); })} />
            ))}
            <SmallButton label={t('mgEdit')} icon="create-outline" onPress={() => setEditing(v)} disabled={busy === v.id} />
          </View>
        </Card>
      ))}
    </View>
  );
}

function RequestCard({ request: r, vehicles, busy, onAssign, onDone, onCancel }: {
  request: ApiAmbulanceRequest; vehicles: Vehicle[]; busy: boolean;
  onAssign?: (v: Vehicle) => void; onDone?: () => void; onCancel?: () => void;
}) {
  const { t, nf, language } = useLanguage();
  const free = vehicles.filter((v) => v.type === r.type && v.status === 'available' && !v.currentRequestId);
  const [chosen, setChosen] = useState<string>('');
  const pick = free.find((v) => v.id === chosen) ?? free[0];
  const waiting = r.status === 'booked';
  const active = waiting || r.status === 'assigned';
  const point = r.pickupLat != null && r.pickupLng != null ? { lat: r.pickupLat, lng: r.pickupLng } : null;
  const link = mapsUrl(point, r.pickup);

  return (
    <Card style={[kit.rowCard, waiting && styles.waiting, !active && kit.dim]}>
      <View style={kit.rowTop}>
        <View style={kit.flex}>
          <AppText style={kit.name}>{r.patientName || (r.phone ? nf(r.phone) : '—')}</AppText>
          <AppText style={kit.meta}>{[r.reference, t(TYPE_LABEL[r.type]), r.ambulanceName[language], nf(clock(r.createdAt))].join(' · ')}</AppText>
        </View>
        <StatusChip label={t(REQUEST_LABEL[r.status])} tone={waiting ? 'red' : r.status === 'assigned' ? 'blue' : 'grey'} />
      </View>
      <View style={styles.place}>
        <Ionicons name="location" size={16} color={colors.brand} />
        <AppText style={[kit.flex, styles.placeText]}>{r.pickup || t('ambulanceDispatchNoPlace')}</AppText>
      </View>
      {r.status === 'assigned' && r.plate ? (
        <AppText style={kit.meta}>{t('mgVehicle')}: {r.plate} · {r.driverName} · {r.driverPhone}</AppText>
      ) : null}
      {active ? (
        <View style={kit.form}>
          {waiting ? (
            free.length ? (
              <View style={styles.chips}>
                {free.map((v) => <Chip key={v.id} label={`${v.plate} · ${v.driverName}`} active={pick?.id === v.id} onPress={() => setChosen(v.id)} />)}
              </View>
            ) : <AppText style={styles.warn}>{t('mgNoFreeVehicle')}</AppText>
          ) : null}
          <View style={kit.actions}>
            {waiting && pick && onAssign ? (
              <SmallButton label={busy ? '…' : t('mgAcceptAssign')} tone="primary" icon="checkmark" disabled={busy} onPress={() => onAssign(pick)} />
            ) : null}
            {r.status === 'assigned' && onDone ? (
              <SmallButton label={t('mgMarkDone')} tone="primary" icon="flag-outline" disabled={busy} onPress={onDone} />
            ) : null}
            {link ? <SmallButton label={t('ambulanceDispatchMap')} icon="map-outline" onPress={() => Linking.openURL(link).catch(() => undefined)} /> : null}
            {r.phone ? <SmallButton label={t('ambulanceDispatchCall')} icon="call-outline" onPress={() => Linking.openURL(`tel:${r.phone}`).catch(() => undefined)} /> : null}
            {onCancel ? <ConfirmButton label={t('mgCancelRequest')} confirmLabel={t('mgCancelConfirm')} disabled={busy} onConfirm={onCancel} /> : null}
          </View>
        </View>
      ) : null}
    </Card>
  );
}

function VehicleForm({ vehicle, onSaved, onCancel }: { vehicle: Vehicle | null; onSaved: (v: Vehicle) => void; onCancel: () => void }) {
  const { t, L } = useLanguage();
  const [form, setForm] = useState<VehicleInput>(vehicle
    ? { type: vehicle.type, plate: vehicle.plate, driverName: vehicle.driverName, driverPhone: vehicle.driverPhone, status: vehicle.status }
    : EMPTY);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof VehicleInput>(key: K) => (value: VehicleInput[K]) => { setForm((f) => ({ ...f, [key]: value })); setError(''); };
  const onTrip = Boolean(vehicle?.currentRequestId);

  const save = async () => {
    if (!form.plate.trim() || !form.driverName.trim() || !form.driverPhone.trim()) return setError(t('mgFillRequired'));
    const input = { ...form, plate: form.plate.trim(), driverName: form.driverName.trim(), driverPhone: toAsciiDigits(form.driverPhone).trim() };
    setBusy(true);
    try {
      if (vehicle) {
        const { type, status, ...details } = input;
        onSaved(await editVehicle(vehicle.id, onTrip ? details : { ...details, type, status }));
      } else {
        onSaved(await addVehicle(input));
      }
    } catch (e) {
      setError(manageErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KanthaCard style={kit.form}>
      <AppText style={kit.formTitle}>{vehicle ? vehicle.plate : t('mgAddVehicle')}</AppText>
      {onTrip ? null : (
        <>
          <ChipRow label={L('mgVehicleType')} options={TYPES.map((x) => ({ value: x, label: t(TYPE_LABEL[x]) }))} value={form.type} onChange={set('type')} />
          <ChipRow label={L('mgVehicleStatus')} options={STATUSES.map((x) => ({ value: x, label: t(STATUS_LABEL[x]) }))} value={form.status} onChange={set('status')} />
        </>
      )}
      <View style={kit.grid}>
        <Input label={L('mgPlate')} value={form.plate} onChange={set('plate')} placeholder="Dhaka Metro-Chha 71-0000" autoCapitalize="words" wide />
        <Input label={L('mgDriverName')} value={form.driverName} onChange={set('driverName')} autoCapitalize="words" />
        <Input label={L('mgDriverPhone')} value={form.driverPhone} onChange={set('driverPhone')} numeric placeholder="01XXXXXXXXX" />
      </View>
      <ErrorNote text={error} />
      <View style={kit.actions}>
        <SmallButton label={busy ? '…' : t('mgSave')} tone="primary" icon="checkmark" onPress={save} disabled={busy} />
        <SmallButton label={t('mgCancel')} onPress={onCancel} disabled={busy} />
      </View>
    </KanthaCard>
  );
}

const styles = StyleSheet.create({
  waiting: { borderColor: '#F6C9CF' },
  place: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, backgroundColor: colors.mint, borderRadius: 12, padding: 10 },
  placeText: { color: colors.text, fontSize: 13, lineHeight: 20 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  warn: { color: colors.yellowText, fontSize: 12, lineHeight: 18 },
});

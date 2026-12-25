import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useLanguage } from '../../context/LanguageContext';
import { usePoll } from '../../hooks/usePolling';
import { useCatalog } from '../../services/catalog';
import {
  addDoctor, createDoctorLogin, editDoctor, listManagedDoctors, newTempPassword, setDoctorActive,
  type DoctorInput, type ManagedDoctor,
} from '../../services/manage';
import { formatTaka, toAsciiDigits } from '../../utils/format';
import { Card, KanthaCard, AppText } from '../ui';
import {
  ChipRow, ConfirmButton, DayPicker, EmptyRow, ErrorNote, Input, PanelHead, SmallButton, StatusChip, SuccessNote,
  TempPasswordCard, dayName, kit, manageErrorText,
} from './kit';

type Temp = { name: string; phone: string; password: string };
type Form = Record<'name' | 'nameBn' | 'departmentId' | 'bmdc' | 'degrees' | 'fee' | 'room' | 'startTime' | 'slotsPerDay'
  | 'slotMinutes' | 'phone' | 'email', string> & { weekdays: number[] };

const EMPTY: Form = {
  name: '', nameBn: '', departmentId: '', bmdc: '', degrees: '', fee: '', room: '', startTime: '', slotsPerDay: '',
  slotMinutes: '15', phone: '', email: '', weekdays: [6, 0, 1, 2, 3, 4],
};

function formOf(d: ManagedDoctor): Form {
  return {
    name: d.name.en, nameBn: d.name.bn === d.name.en ? '' : d.name.bn, departmentId: d.departmentId, bmdc: d.bmdc,
    degrees: d.degrees, fee: String(d.fee), room: d.room, startTime: d.startTime, slotsPerDay: String(d.slotsPerDay),
    slotMinutes: String(d.slotMinutes), phone: '', email: '', weekdays: d.weekdays,
  };
}

/** "16:00" from "4:00", "1600" or "১৬:০০". */
function cleanTime(text: string): string {
  const digits = toAsciiDigits(text).replace(/[^\d:]/g, '');
  const m = digits.match(/^(\d{1,2}):?(\d{2})$/);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : digits;
}

/** Doctors of the admin's hospital: add (with their login), edit, deactivate / reactivate, logins and passwords. */
export function DoctorsPanel() {
  const { t, L, nf, tf, language } = useLanguage();
  const catalog = useCatalog();
  const [items, setItems] = useState<ManagedDoctor[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<ManagedDoctor | 'new' | null>(null);
  const [loginFor, setLoginFor] = useState<string | null>(null);
  const [temp, setTemp] = useState<Temp | null>(null);
  const [busy, setBusy] = useState('');

  const load = useCallback(() => {
    listManagedDoctors().then((next) => { setItems(next); setError(''); }).catch((e) => setError(manageErrorText(e, t)));
  }, [t]);
  usePoll(load, 30_000);

  const replace = (doctor: ManagedDoctor) =>
    setItems((list) => (list ?? []).some((d) => d.id === doctor.id) ? (list ?? []).map((d) => (d.id === doctor.id ? doctor : d)) : [...(list ?? []), doctor]);

  const run = async (key: string, job: () => Promise<void>) => {
    setBusy(key);
    setError('');
    setNotice('');
    try {
      await job();
    } catch (e) {
      setError(manageErrorText(e, t));
    } finally {
      setBusy('');
    }
  };

  const toggle = (d: ManagedDoctor) => run(d.id, async () => {
    const updated = await setDoctorActive(d.id, !d.active);
    replace(updated);
    setNotice(tf(updated.active ? 'mgReactivated' : 'mgDeactivated', { name: updated.name[language] }));
  });

  const resetPassword = (d: ManagedDoctor) => run(d.id, async () => {
    if (!d.account) return;
    const out = await newTempPassword(d.account.phone);
    setTemp({ name: d.name[language], phone: out.phone, password: out.tempPassword });
    load();
  });

  const departments = catalog.departments.map((d) => ({ value: d.id, label: d.name[language] }));

  return (
    <View style={kit.form}>
      <PanelHead
        title={L('mgDoctors')}
        count={items?.length}
        action={editing ? null : <SmallButton label={t('mgAddDoctor')} onPress={() => { setEditing('new'); setTemp(null); }} tone="primary" icon="add" />}
      />
      {temp ? <TempPasswordCard {...temp} onDone={() => setTemp(null)} /> : null}
      <ErrorNote text={error} />
      <SuccessNote text={notice} />
      {editing ? (
        <DoctorForm
          doctor={editing === 'new' ? null : editing}
          departments={departments}
          onCancel={() => setEditing(null)}
          onSaved={(doctor, password) => {
            replace(doctor);
            setEditing(null);
            if (password && doctor.account) setTemp({ name: doctor.name[language], phone: doctor.account.phone, password });
            else setNotice(tf('mgSaved', { name: doctor.name[language] }));
          }}
        />
      ) : null}

      {items !== null && items.length === 0 ? <EmptyRow text={t('mgNoDoctors')} /> : null}
      {(items ?? []).map((d) => {
        const times = d.slotTimes.length ? `${nf(d.slotTimes[0])}–${nf(d.slotTimes[d.slotTimes.length - 1])}` : '';
        const days = d.weekdays.length === 7 ? t('mgEveryDay') : [6, 0, 1, 2, 3, 4, 5].filter((x) => d.weekdays.includes(x)).map((x) => dayName(x, t)).join(', ');
        return (
          <Card key={d.id} style={[kit.rowCard, !d.active && kit.dim]}>
            <View style={kit.rowTop}>
              <View style={kit.flex}>
                <AppText style={kit.name}>{d.name[language]}</AppText>
                <AppText style={kit.meta}>
                  {[d.specialty?.[language], nf(formatTaka(d.fee)), d.room ? (/^\d/.test(d.room) ? `${t('mgRoom')} ${nf(d.room)}` : nf(d.room)) : '', d.bmdc ? `BMDC ${d.bmdc}` : '']
                    .filter(Boolean).join(' · ')}
                </AppText>
                <AppText style={kit.meta}>{[days, times, tf('mgSerialsPerDay', { n: d.slotsPerDay })].filter(Boolean).join(' · ')}</AppText>
                <AppText style={kit.meta}>
                  {d.account ? `${t('mgLogin')}: ${nf(d.account.phone)}${d.account.email ? ` · ${d.account.email}` : ''}` : t('mgNoLogin')}
                </AppText>
              </View>
              <View style={{ gap: 4, alignItems: 'flex-end' }}>
                <StatusChip label={t(d.active ? 'mgActive' : 'mgInactive')} tone={d.active ? 'green' : 'grey'} />
                {d.account?.mustChangePassword ? <StatusChip label={t('mgMustChange')} tone="yellow" /> : null}
              </View>
            </View>
            {loginFor === d.id ? (
              <LoginForm
                doctor={d}
                onCancel={() => setLoginFor(null)}
                onSaved={(doctor, password) => {
                  replace(doctor);
                  setLoginFor(null);
                  if (doctor.account) setTemp({ name: doctor.name[language], phone: doctor.account.phone, password });
                }}
              />
            ) : (
              <View style={kit.actions}>
                <SmallButton label={t('mgEdit')} icon="create-outline" onPress={() => { setEditing(d); setTemp(null); }} disabled={busy === d.id} />
                {d.account ? (
                  <ConfirmButton label={t('mgNewTemp')} confirmLabel={t('mgNewTempConfirm')} tone="secondary" icon="key-outline"
                    onConfirm={() => resetPassword(d)} disabled={busy === d.id} />
                ) : (
                  <SmallButton label={t('mgCreateLogin')} icon="person-add-outline" onPress={() => setLoginFor(d.id)} disabled={busy === d.id} />
                )}
                {d.active ? (
                  <ConfirmButton label={t('mgDeactivate')} confirmLabel={t('mgDeactivateConfirm')} onConfirm={() => toggle(d)} disabled={busy === d.id} />
                ) : (
                  <SmallButton label={t('mgReactivate')} tone="primary" onPress={() => toggle(d)} disabled={busy === d.id} />
                )}
              </View>
            )}
          </Card>
        );
      })}
    </View>
  );
}

function DoctorForm({ doctor, departments, onSaved, onCancel }: {
  doctor: ManagedDoctor | null;
  departments: { value: string; label: string }[];
  onSaved: (doctor: ManagedDoctor, tempPassword?: string) => void;
  onCancel: () => void;
}) {
  const { t, L, tf } = useLanguage();
  const [form, setForm] = useState<Form>(doctor ? formOf(doctor) : EMPTY);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (key: keyof Form) => (value: string) => { setForm((f) => ({ ...f, [key]: value })); setError(''); };

  const save = async () => {
    const required: (keyof Form)[] = ['name', 'departmentId', 'fee', 'startTime', 'slotsPerDay', ...(doctor ? [] : ['phone'] as (keyof Form)[])];
    if (required.some((k) => !String(form[k]).trim()) || form.weekdays.length === 0) return setError(t('mgFillRequired'));
    const input: DoctorInput = {
      name: form.name.trim(), nameBn: form.nameBn.trim(), departmentId: form.departmentId, bmdc: form.bmdc.trim(),
      degrees: form.degrees.trim(), fee: Number(form.fee), room: form.room.trim(), weekdays: form.weekdays,
      startTime: cleanTime(form.startTime), slotsPerDay: Number(form.slotsPerDay), slotMinutes: Number(form.slotMinutes || 15),
      phone: toAsciiDigits(form.phone).trim(), email: form.email.trim(),
    };
    setBusy(true);
    try {
      if (doctor) {
        const { phone: _phone, email: _email, ...patch } = input;
        onSaved(await editDoctor(doctor.id, patch));
      } else {
        const out = await addDoctor(input);
        onSaved(out.doctor, out.tempPassword);
      }
    } catch (e) {
      setError(manageErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KanthaCard style={kit.form}>
      <AppText style={kit.formTitle}>{doctor ? tf('mgEditTitle', { name: doctor.name.en }) : t('mgAddDoctor')}</AppText>
      <View style={kit.grid}>
        <Input label={L('mgNameEn')} value={form.name} onChange={set('name')} placeholder="Dr. Rina Akter" autoCapitalize="words" />
        <Input label={L('mgNameBn')} value={form.nameBn} onChange={set('nameBn')} placeholder="ডা. রিনা আক্তার" />
      </View>
      <ChipRow label={L('mgDepartment')} options={departments} value={form.departmentId} onChange={set('departmentId')} />
      <View style={kit.grid}>
        <Input label={L('mgBmdc')} value={form.bmdc} onChange={set('bmdc')} placeholder="A-12345" autoCapitalize="characters" />
        <Input label={L('mgDegrees')} value={form.degrees} onChange={set('degrees')} placeholder="MBBS, FCPS" />
        <Input label={L('mgFee')} value={form.fee} onChange={set('fee')} numeric placeholder="800" />
        <Input label={L('mgRoom')} value={form.room} onChange={set('room')} placeholder="Room 210" />
      </View>
      <DayPicker value={form.weekdays} onChange={(weekdays) => setForm((f) => ({ ...f, weekdays }))} />
      <View style={kit.grid}>
        <Input label={L('mgStartTime')} value={form.startTime} onChange={set('startTime')} placeholder="16:00" />
        <Input label={L('mgSlotsPerDay')} value={form.slotsPerDay} onChange={set('slotsPerDay')} numeric placeholder="12" />
        <Input label={L('mgSlotMinutes')} value={form.slotMinutes} onChange={set('slotMinutes')} numeric placeholder="15" />
      </View>
      {doctor ? null : (
        <>
          <AppText style={kit.meta}>{t('mgLoginExplain')}</AppText>
          <View style={kit.grid}>
            <Input label={L('mgPhone')} value={form.phone} onChange={set('phone')} numeric placeholder="01XXXXXXXXX" />
            <Input label={L('mgEmail')} value={form.email} onChange={set('email')} placeholder="name@example.com" autoCapitalize="none" />
          </View>
        </>
      )}
      <ErrorNote text={error} />
      <View style={kit.actions}>
        <SmallButton label={busy ? '…' : t(doctor ? 'mgSave' : 'mgAddAndCreate')} tone="primary" icon="checkmark" onPress={save} disabled={busy} />
        <SmallButton label={t('mgCancel')} onPress={onCancel} disabled={busy} />
      </View>
    </KanthaCard>
  );
}

function LoginForm({ doctor, onSaved, onCancel }: {
  doctor: ManagedDoctor; onSaved: (doctor: ManagedDoctor, tempPassword: string) => void; onCancel: () => void;
}) {
  const { t, L } = useLanguage();
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!phone.trim()) return setError(t('mgFillRequired'));
    setBusy(true);
    try {
      const out = await createDoctorLogin(doctor.id, phone.trim(), email.trim());
      onSaved(out.doctor, out.tempPassword);
    } catch (e) {
      setError(manageErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={kit.form}>
      <View style={kit.grid}>
        <Input label={L('mgPhone')} value={phone} onChange={(v) => { setPhone(v); setError(''); }} numeric placeholder="01XXXXXXXXX" />
        <Input label={L('mgEmail')} value={email} onChange={(v) => { setEmail(v); setError(''); }} autoCapitalize="none" />
      </View>
      <ErrorNote text={error} />
      <View style={kit.actions}>
        <SmallButton label={busy ? '…' : t('mgCreateLogin')} tone="primary" onPress={save} disabled={busy} />
        <SmallButton label={t('mgCancel')} onPress={onCancel} disabled={busy} />
      </View>
    </View>
  );
}

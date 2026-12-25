import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useLanguage } from '../../context/LanguageContext';
import { usePoll } from '../../hooks/usePolling';
import { addStaff, editStaff, listStaff, newTempPassword, setStaffActive, type ManagedStaff, type StaffInput } from '../../services/manage';
import { toAsciiDigits } from '../../utils/format';
import { AppText, Card, KanthaCard } from '../ui';
import {
  ConfirmButton, EmptyRow, ErrorNote, Input, PanelHead, SmallButton, StatusChip, SuccessNote, TempPasswordCard, kit,
  manageErrorText,
} from './kit';

type Temp = { name: string; phone: string; password: string };
const EMPTY: StaffInput = { name: '', phone: '', email: '', staffId: '', designation: '' };

/** Front desk (receptionist) logins of the admin's hospital: add, edit, deactivate / reactivate, new password. */
export function StaffPanel() {
  const { t, L, nf, tf } = useLanguage();
  const [items, setItems] = useState<ManagedStaff[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<ManagedStaff | 'new' | null>(null);
  const [temp, setTemp] = useState<Temp | null>(null);
  const [busy, setBusy] = useState('');

  const load = useCallback(() => {
    listStaff().then((next) => { setItems(next); setError(''); }).catch((e) => setError(manageErrorText(e, t)));
  }, [t]);
  usePoll(load, 30_000);

  const replace = (row: ManagedStaff) =>
    setItems((list) => (list ?? []).some((s) => s.phone === row.phone) ? (list ?? []).map((s) => (s.phone === row.phone ? row : s)) : [...(list ?? []), row]);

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

  return (
    <View style={kit.form}>
      <PanelHead
        title={L('mgStaff')}
        count={items?.length}
        action={editing ? null : <SmallButton label={t('mgAddStaff')} onPress={() => { setEditing('new'); setTemp(null); }} tone="primary" icon="add" />}
      />
      <AppText style={kit.meta}>{t('mgStaffNote')}</AppText>
      {temp ? <TempPasswordCard {...temp} onDone={() => setTemp(null)} /> : null}
      <ErrorNote text={error} />
      <SuccessNote text={notice} />
      {editing ? (
        <StaffForm
          row={editing === 'new' ? null : editing}
          onCancel={() => setEditing(null)}
          onSaved={(row, password) => {
            replace(row);
            setEditing(null);
            if (password) setTemp({ name: row.name, phone: row.phone, password });
            else setNotice(tf('mgSaved', { name: row.name }));
          }}
        />
      ) : null}
      {items !== null && items.length === 0 ? <EmptyRow text={t('mgNoStaff')} /> : null}
      {(items ?? []).map((s) => (
        <Card key={s.phone} style={[kit.rowCard, !s.active && kit.dim]}>
          <View style={kit.rowTop}>
            <View style={kit.flex}>
              <AppText style={kit.name}>{s.name}</AppText>
              <AppText style={kit.meta}>{[nf(s.phone), s.email, s.staffId, s.designation].filter(Boolean).join(' · ')}</AppText>
            </View>
            <View style={{ gap: 4, alignItems: 'flex-end' }}>
              <StatusChip label={t(s.active ? 'mgActive' : 'mgInactive')} tone={s.active ? 'green' : 'grey'} />
              {s.approval !== 'approved' ? <StatusChip label={t('mgPendingApproval')} tone="blue" /> : null}
              {s.mustChangePassword ? <StatusChip label={t('mgMustChange')} tone="yellow" /> : null}
            </View>
          </View>
          <View style={kit.actions}>
            <SmallButton label={t('mgEdit')} icon="create-outline" onPress={() => { setEditing(s); setTemp(null); }} disabled={busy === s.phone} />
            <ConfirmButton label={t('mgNewTemp')} confirmLabel={t('mgNewTempConfirm')} tone="secondary" icon="key-outline" disabled={busy === s.phone}
              onConfirm={() => run(s.phone, async () => {
                const out = await newTempPassword(s.phone);
                setTemp({ name: s.name, phone: s.phone, password: out.tempPassword });
                load();
              })} />
            {s.active ? (
              <ConfirmButton label={t('mgDeactivate')} confirmLabel={t('mgDeactivateConfirm')} disabled={busy === s.phone}
                onConfirm={() => run(s.phone, async () => {
                  replace(await setStaffActive(s.phone, false));
                  setNotice(tf('mgDeactivated', { name: s.name }));
                })} />
            ) : (
              <SmallButton label={t('mgReactivate')} tone="primary" disabled={busy === s.phone}
                onPress={() => run(s.phone, async () => {
                  replace(await setStaffActive(s.phone, true));
                  setNotice(tf('mgReactivated', { name: s.name }));
                })} />
            )}
          </View>
        </Card>
      ))}
    </View>
  );
}

function StaffForm({ row, onSaved, onCancel }: {
  row: ManagedStaff | null; onSaved: (row: ManagedStaff, tempPassword?: string) => void; onCancel: () => void;
}) {
  const { t, L, tf } = useLanguage();
  const [form, setForm] = useState<StaffInput>(row ? { name: row.name, phone: row.phone, email: row.email, staffId: row.staffId, designation: row.designation } : EMPTY);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (key: keyof StaffInput) => (value: string) => { setForm((f) => ({ ...f, [key]: value })); setError(''); };

  const save = async () => {
    if (!form.name.trim() || (!row && !form.phone.trim())) return setError(t('mgFillRequired'));
    setBusy(true);
    try {
      if (row) {
        onSaved(await editStaff(row.phone, { name: form.name.trim(), email: form.email.trim(), staffId: form.staffId.trim(), designation: form.designation.trim() }));
      } else {
        const out = await addStaff({ ...form, name: form.name.trim(), phone: toAsciiDigits(form.phone).trim(), email: form.email.trim() });
        onSaved(out.staff, out.tempPassword);
      }
    } catch (e) {
      setError(manageErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KanthaCard style={kit.form}>
      <AppText style={kit.formTitle}>{row ? tf('mgEditTitle', { name: row.name }) : t('mgAddStaff')}</AppText>
      <View style={kit.grid}>
        <Input label={L('mgFullName')} value={form.name} onChange={set('name')} autoCapitalize="words" />
        {row ? null : <Input label={L('mgPhone')} value={form.phone} onChange={set('phone')} numeric placeholder="01XXXXXXXXX" />}
        <Input label={L('mgEmail')} value={form.email} onChange={set('email')} autoCapitalize="none" />
        <Input label={L('mgStaffId')} value={form.staffId} onChange={set('staffId')} placeholder="DMH-R-020" />
        <Input label={L('mgDesignation')} value={form.designation} onChange={set('designation')} />
      </View>
      {row ? null : <AppText style={kit.meta}>{t('mgLoginExplain')}</AppText>}
      <ErrorNote text={error} />
      <View style={kit.actions}>
        <SmallButton label={busy ? '…' : t(row ? 'mgSave' : 'mgAddAndCreate')} tone="primary" icon="checkmark" onPress={save} disabled={busy} />
        <SmallButton label={t('mgCancel')} onPress={onCancel} disabled={busy} />
      </View>
    </KanthaCard>
  );
}

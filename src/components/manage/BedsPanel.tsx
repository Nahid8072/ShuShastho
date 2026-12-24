import React, { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import colors from '../../constants/colors';
import type { TranslationKey } from '../../constants/i18n';
import { useLanguage } from '../../context/LanguageContext';
import { usePoll } from '../../hooks/usePolling';
import type { ApiBedType } from '../../services/api';
import { loadBedOverview, releaseBedHold, saveBedFigures, type BedOverview } from '../../services/manage';
import { AppText, Card } from '../ui';
import { ConfirmButton, EmptyRow, ErrorNote, Input, PanelHead, SmallButton, SuccessNote, kit, manageErrorText } from './kit';

/** General bed, ICU and NICU first (what most emergencies ask for), then cabin and CCU. */
const ORDER: ApiBedType[] = ['general', 'icu', 'nicu', 'cabin', 'ccu'];
const LABEL: Record<ApiBedType, TranslationKey> = { general: 'bedGeneral', cabin: 'bedCabin', icu: 'bedIcu', ccu: 'bedCcu', nicu: 'bedNicu' };

function clock(iso: string) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Bed figures of the admin's hospital (the patient "Emergency beds" screen shows these same numbers) and its holds. */
export function BedsPanel() {
  const { t, L, nf, tf } = useLanguage();
  const [data, setData] = useState<BedOverview | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  // When the list was read: "minutes left" is counted from then (refreshed every 15 s).
  const [readAt, setReadAt] = useState(0);

  const load = useCallback(() => {
    loadBedOverview().then((next) => { setData(next); setReadAt(Date.now()); setError(''); }).catch((e) => setError(manageErrorText(e, t)));
  }, [t]);
  usePoll(load, 15_000);

  const release = (holdId: string, reference: string) => {
    setBusy(holdId);
    setNotice('');
    releaseBedHold(holdId)
      .then((next) => {
        setData(next);
        setReadAt(Date.now());
        setNotice(tf('mgHoldReleased', { ref: reference }));
      })
      .catch((e) => {
        setError(manageErrorText(e, t));
        load();
      })
      .finally(() => setBusy(''));
  };

  return (
    <View style={kit.form}>
      <PanelHead title={L('mgBeds')} />
      <AppText style={kit.meta}>{t('mgBedsNote')}</AppText>
      <ErrorNote text={error} />
      <SuccessNote text={notice} />
      {data ? (
        <View style={styles.grid}>
          {ORDER.map((type) => (
            <BedRow
              key={type}
              type={type}
              figures={data.hospital.beds[type] ?? { total: 0, available: 0 }}
              onSaved={(hospital) => { setData((d) => (d ? { ...d, hospital } : d)); setNotice(tf('mgBedsSaved', { type: t(LABEL[type]) })); }}
            />
          ))}
        </View>
      ) : null}

      <PanelHead title={L('mgHolds')} count={data?.holds.length} />
      <AppText style={kit.meta}>{t('mgHoldsNote')}</AppText>
      {data && data.holds.length === 0 ? <EmptyRow text={t('mgNoHolds')} /> : null}
      {(data?.holds ?? []).map((hold) => {
        const minutes = Math.max(0, Math.round((new Date(hold.expiresAt).getTime() - readAt) / 60_000));
        return (
          <Card key={hold.id} style={kit.rowCard}>
            <View style={kit.rowTop}>
              <View style={kit.flex}>
                <AppText style={kit.name}>{hold.reference} · {t(LABEL[hold.bedType])}</AppText>
                <AppText style={kit.meta}>{[hold.patientName || '—', hold.phone ? nf(hold.phone) : ''].filter(Boolean).join(' · ')}</AppText>
                <AppText style={kit.meta}>{tf('mgHoldUntil', { time: clock(hold.expiresAt), n: minutes })}</AppText>
              </View>
              <ConfirmButton label={t('mgRelease')} confirmLabel={t('mgReleaseConfirm')} disabled={busy === hold.id}
                onConfirm={() => release(hold.id, hold.reference)} />
            </View>
          </Card>
        );
      })}
    </View>
  );
}

function BedRow({ type, figures, onSaved }: {
  type: ApiBedType; figures: { total: number; available: number };
  onSaved: (hospital: BedOverview['hospital']) => void;
}) {
  const { t, L, nf } = useLanguage();
  // What the admin typed; null = show the live numbers (they follow patient holds and expiries).
  const [draft, setDraft] = useState<{ total: string; free: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const total = draft?.total ?? String(figures.total);
  const free = draft?.free ?? String(figures.available);
  const dirty = draft !== null && (total !== String(figures.total) || free !== String(figures.available));
  const setTotal = (value: string) => setDraft({ total: value, free });
  const setFree = (value: string) => setDraft({ total, free: value });

  const save = async () => {
    const tot = Number(total || 0);
    const av = Number(free || 0);
    if (av > tot) return setError(t('mgErrBedsOver'));
    setBusy(true);
    try {
      onSaved(await saveBedFigures(type, tot, av));
      setDraft(null);
      setError('');
    } catch (e) {
      setError(manageErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card style={styles.bed}>
      <AppText style={kit.name}>{t(LABEL[type])}</AppText>
      <AppText style={styles.big}>{nf(figures.available)} <AppText style={kit.meta}>/ {nf(figures.total)}</AppText></AppText>
      <View style={kit.grid}>
        <Input label={L('mgTotal')} value={total} onChange={(v) => { setTotal(v); setError(''); }} numeric />
        <Input label={L('mgFree')} value={free} onChange={(v) => { setFree(v); setError(''); }} numeric />
      </View>
      <ErrorNote text={error} />
      <SmallButton label={busy ? '…' : t('mgSave')} tone={dirty ? 'primary' : 'secondary'} onPress={save} disabled={busy || !dirty} />
    </Card>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  bed: { flexGrow: 1, flexBasis: 260, gap: 8 },
  big: { color: colors.brand, fontSize: 26, lineHeight: 34, fontWeight: '700' },
});

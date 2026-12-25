import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { DoseTimes } from '../components/DoseTimes';
import { ActionButton, AppScreen, AppText, BiText, Card, ErrorRetry, KanthaCard, ScreenHeader } from '../components/ui';
import { useJourney } from '../context/JourneyContext';
import { useLanguage } from '../context/LanguageContext';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { fetchRxPharmacies, reservePharmacy, type OrderStatus, type PharmacyOption } from '../services/care';
import { catalogDoctor, useCatalog } from '../services/catalog';
import type { Localized } from '../services/mock';
import { apiErrorText } from '../utils/apiError';
import { doseCode, MEAL_LABEL } from '../utils/dose';
import { formatTaka, MONTHS_SHORT, toBanglaDigits, toIsoDate } from '../utils/format';
import { goBack } from '../utils/navigation';

const ORDER_STYLE: Record<OrderStatus, { key: TranslationKey; bg: string; fg: string }> = {
  requested: { key: 'phStatusRequested', bg: colors.yellow, fg: colors.yellowText },
  accepted: { key: 'phStatusAccepted', bg: colors.blue, fg: colors.blueText },
  partial: { key: 'phStatusPartial', bg: colors.yellow, fg: colors.yellowText },
  rejected: { key: 'phStatusRejected', bg: colors.redSoft, fg: colors.danger },
  ready: { key: 'phStatusReady', bg: colors.mint2, fg: colors.brand },
};

/** "12 Nov" / "১২ নভে" from YYYY-MM-DD. */
function dayLabel(iso: string): Localized {
  const [, m, d] = iso.split('-').map(Number);
  return { en: `${d} ${MONTHS_SHORT.en[m - 1]}`, bn: `${toBanglaDigits(d)} ${MONTHS_SHORT.bn[m - 1]}` };
}

/**
 * The patient's prescription (from the doctor's "Send & finish"), with stock and price at each pharmacy from the
 * pharmacies' own stock lists, and "Reserve for pickup". `?id=` opens an older prescription.
 */
export default function PrescriptionScreen() {
  const { language, t, tf, L, nf } = useLanguage();
  const journey = useJourney();
  useCatalog();
  const params = useLocalSearchParams<{ id?: string }>();
  const rx = (params.id ? journey.records.prescriptions.find((p) => p.id === params.id) : null) ?? journey.rx;
  const order = rx ? journey.records.orders.find((o) => o.prescriptionId === rx.id) ?? null : null;
  const locked = order !== null && ['accepted', 'partial', 'ready'].includes(order.status);

  const [options, setOptions] = useState<PharmacyOption[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  const [loadTry, setLoadTry] = useState(0);
  useEffect(() => {
    if (!rx) return;
    let active = true;
    fetchRxPharmacies(rx)
      .then((list) => {
        if (!active) return;
        setOptions(list);
        setLoadError('');
      })
      .catch((error) => active && setLoadError(apiErrorText(error, t)));
    return () => {
      active = false;
    };
  }, [rx, t, loadTry]);

  const selected = picked ?? order?.pharmacyId ?? options?.[0]?.id ?? null;

  async function reserve() {
    if (!rx || !selected || locked) return;
    setSaving(true);
    setSaveError('');
    try {
      await reservePharmacy(rx, selected);
      router.navigate('/(tabs)/records');
    } catch (error) {
      setSaveError(apiErrorText(error, t));
    } finally {
      setSaving(false);
    }
  }

  const back = () => goBack('/(tabs)/records');

  if (!rx) {
    return (
      <AppScreen header={<ScreenHeader title={L('rxTitle')} onBack={back} />}>
        {journey.status === 'loading' ? (
          <ActivityIndicator color={colors.brand} />
        ) : (
          <Card style={styles.empty}>
            <MaterialCommunityIcons name="file-document-outline" size={28} color={colors.muted} />
            <AppText style={styles.emptyTitle}>{t(journey.status === 'error' ? 'connectionError' : 'rxNone')}</AppText>
            {journey.status !== 'error' ? <AppText style={styles.note}>{t('rxNoneHint')}</AppText> : null}
          </Card>
        )}
      </AppScreen>
    );
  }

  const doctor = catalogDoctor(rx.doctorId);
  const total = rx.medicines.length;
  const diagnosis = rx.diagnosis[language].trim();
  const orderStyle = order ? ORDER_STYLE[order.status] : null;

  return (
    <AppScreen
      header={
        <ScreenHeader
          title={L('rxTitle')}
          extra={[doctor?.name[language], dayLabel(rx.date)[language]].filter(Boolean).join(' · ')}
          onBack={back}
        />
      }
      footer={
        total > 0 ? (
          <View style={styles.flex}>
            <ActionButton
              label={saving ? t('pleaseWait') : t('reserveForPickup')}
              onPress={reserve}
              disabled={saving || locked || !selected}
            />
          </View>
        ) : undefined
      }
    >

      <KanthaCard style={styles.rxCard}>
        <View style={styles.rxTop}>
          <AppText style={styles.rxMark}>Rx</AppText>
          {rx.id === journey.rx?.id ? (
            <View style={styles.newTag}><AppText style={styles.newTagText}>{L('rxNew')[language]}{language === 'bn' ? ' · New' : ''}</AppText></View>
          ) : null}
        </View>
        {diagnosis ? (
          rx.diagnosis.en === rx.diagnosis.bn
            ? <AppText style={styles.diagnosis}>{diagnosis}</AppText>
            : <BiText text={rx.diagnosis} style={styles.diagnosis} />
        ) : null}

        {rx.updatedAt ? (
          <View style={styles.updated}>
            <AppText style={styles.updatedText}>{L('ccUpdatedOn', { date: dayLabel(toIsoDate(new Date(rx.updatedAt))) })[language]}</AppText>
            {order ? null : <AppText style={styles.updatedText}>{t('ccReserveAgain')}</AppText>}
          </View>
        ) : null}
        {total === 0 ? <AppText style={styles.note}>{t('rxNoMedicines')}</AppText> : null}
        {total > 0 ? <AppText style={styles.sectionSub}>{t('rxHowToTake')}</AppText> : null}
        {rx.medicines.map((medicine) => {
          const dose = medicine.dose ?? null;
          const note = medicine.note?.[language]?.trim();
          // Older prescriptions have no dose/note: their one-line schedule says it all.
          const structured = medicine.dose !== undefined || medicine.note !== undefined;
          return (
            <View key={medicine.id} style={styles.med}>
              <View style={styles.medRow}>
                <MaterialCommunityIcons name="pill" size={20} color={colors.green2} />
                <View style={styles.flex}>
                  <AppText style={styles.medName}>{medicine.name[language]}</AppText>
                  {medicine.id.startsWith('custom-') ? <AppText style={styles.medSchedule}>{t('rxNotInList')}</AppText> : null}
                </View>
                {dose ? <AppText style={styles.code}>{doseCode(dose)[language]}</AppText> : null}
              </View>
              {structured ? (
                <>
                  {dose ? <DoseTimes dose={dose} /> : null}
                  <View style={styles.chips}>
                    {dose && dose.meal !== 'any' ? (
                      <View style={[styles.chip, { backgroundColor: colors.mint2 }]}>
                        <MaterialCommunityIcons name="silverware-fork-knife" size={14} color={colors.brand} />
                        <AppText style={[styles.chipText, { color: colors.brand }]}>{MEAL_LABEL[dose.meal][language]}</AppText>
                      </View>
                    ) : null}
                    {medicine.days > 0 ? (
                      <View style={[styles.chip, { backgroundColor: colors.grey }]}>
                        <Ionicons name="time-outline" size={14} color={colors.text} />
                        <AppText style={[styles.chipText, { color: colors.text }]}>{tf('rxTakeDays', { n: nf(medicine.days) })}</AppText>
                      </View>
                    ) : null}
                  </View>
                  {note ? <AppText style={styles.medNote}>{note}</AppText> : null}
                </>
              ) : (
                <AppText style={styles.medSchedule}>{medicine.schedule[language]}</AppText>
              )}
            </View>
          );
        })}

        <View style={styles.chips}>
          {rx.tests.map((test) => (
            <View key={test} style={[styles.chip, { backgroundColor: colors.blue }]}>
              <MaterialCommunityIcons name="flask-outline" size={14} color={colors.blueText} />
              <AppText style={[styles.chipText, { color: colors.blueText }]}>{test}</AppText>
            </View>
          ))}
          {rx.followUpDate ? (
            <View style={[styles.chip, { backgroundColor: colors.yellow }]}>
              <Ionicons name="calendar-outline" size={14} color={colors.yellowText} />
              <AppText style={[styles.chipText, { color: colors.yellowText }]}>
                {L('rxFollowUp', { date: dayLabel(rx.followUpDate) })[language]}
              </AppText>
            </View>
          ) : null}
        </View>
      </KanthaCard>

      <Card style={styles.chatCard}>
        <AppText style={styles.pharmacyName}>{t('ccNotWorking')}</AppText>
        <AppText style={styles.pharmacyDetail}>{tf('ccNotWorkingHint', { doctor: doctor?.name[language] ?? t('ccTheDoctor') })}</AppText>
        <ActionButton
          label={t('ccMessageDoctor')}
          variant="secondary"
          onPress={() => router.push({ pathname: '/care-chat', params: { id: rx.appointmentId } })}
        />
      </Card>

      {order && orderStyle ? (
        <Card style={styles.orderCard}>
          <View style={styles.flex}>
            <AppText style={styles.pharmacyName}>{tf('rxReservedAt', { pharmacy: order.pharmacyName[language] })}</AppText>
            {locked ? <AppText style={styles.note}>{t('rxInProgress')}</AppText> : null}
          </View>
          <View style={[styles.stock, { backgroundColor: orderStyle.bg, marginTop: 0 }]}>
            <AppText style={[styles.stockText, { color: orderStyle.fg }]}>{t(orderStyle.key)}</AppText>
          </View>
        </Card>
      ) : null}

      {total > 0 && !locked ? (
        <>
          <View style={styles.titleBlock}>
            <BiText text={L('rxWhereTitle')} style={styles.sectionTitle} />
            <AppText style={styles.sectionSub}>{L('rxWhereSubtitle', { n: total })[language]}</AppText>
          </View>

          {loadError ? (
            <ErrorRetry message={`${t('rxPharmaciesError')} ${loadError}`} onRetry={() => setLoadTry((n) => n + 1)} />
          ) : null}
          {!options && !loadError ? <ActivityIndicator color={colors.brand} /> : null}

          {(options ?? []).map((pharmacy) => {
            const active = pharmacy.id === selected;
            const full = pharmacy.inStock === pharmacy.total;
            return (
              <Pressable
                key={pharmacy.id}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                onPress={() => setPicked(pharmacy.id)}
                style={[styles.pharmacy, active && styles.pharmacyActive]}
              >
                <Ionicons name={active ? 'radio-button-on' : 'radio-button-off'} size={26} color={active ? colors.brand : colors.border} />
                <View style={styles.flex}>
                  <AppText style={styles.pharmacyName}>{pharmacy.name[language]}</AppText>
                  <AppText style={styles.pharmacyDetail}>{pharmacy.detail[language]}</AppText>
                  <View style={[styles.stock, full ? styles.stockFull : styles.stockPartial]}>
                    <AppText style={[styles.stockText, { color: full ? colors.success : colors.yellowText }]}>
                      {L(full ? 'stockFull' : 'stockPartial', { a: pharmacy.inStock, b: pharmacy.total })[language]}
                    </AppText>
                  </View>
                  {pharmacy.missing.length > 0 ? (
                    <AppText style={styles.pharmacyDetail}>
                      {t('phMissing').replace('{names}', rx.medicines.filter((m) => pharmacy.missing.includes(m.id)).map((m) => m.name[language]).join(', '))}
                    </AppText>
                  ) : null}
                </View>
                <AppText style={styles.price}>{nf(formatTaka(pharmacy.price))}</AppText>
              </Pressable>
            );
          })}
          {saveError ? <AppText style={styles.errorInline}>{saveError}</AppText> : null}
          <AppText style={styles.note}>{t('pharmacyReserveNote')}</AppText>
        </>
      ) : null}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  rxCard: { gap: 12 },
  rxTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  rxMark: { color: colors.brand, fontSize: 22, fontWeight: '700' },
  newTag: { backgroundColor: colors.mint2, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4 },
  newTagText: { color: colors.brand, fontSize: 12, fontWeight: '600' },
  diagnosis: { color: colors.text, fontSize: 15, lineHeight: 23, fontWeight: '600' },
  med: { gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border },
  medRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  code: { color: colors.brand, fontSize: 16, fontWeight: '700' },
  medNote: { color: colors.yellowText, backgroundColor: colors.yellow, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6, fontSize: 12, lineHeight: 18 },
  medName: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '600' },
  medSchedule: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 20, paddingHorizontal: 11, paddingVertical: 6 },
  chipText: { fontSize: 12, fontWeight: '600' },
  titleBlock: { gap: 2 },
  sectionTitle: { color: colors.text, fontSize: 16, lineHeight: 24, fontWeight: '700' },
  sectionSub: { color: colors.muted, fontSize: 12 },
  pharmacy: {
    flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.surface,
    borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 14,
  },
  pharmacyActive: { borderColor: colors.brand, borderWidth: 2, backgroundColor: colors.mint },
  pharmacyName: { color: colors.text, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  pharmacyDetail: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  stock: { alignSelf: 'flex-start', borderRadius: 20, paddingHorizontal: 10, paddingVertical: 3, marginTop: 6 },
  stockFull: { backgroundColor: colors.mint2 },
  stockPartial: { backgroundColor: colors.yellow },
  stockText: { fontSize: 12, fontWeight: '600' },
  price: { color: colors.brand, fontSize: 20, fontWeight: '700' },
  note: { color: colors.muted, fontSize: 11, lineHeight: 16, textAlign: 'center' },
  chatCard: { gap: 8 },
  updated: { backgroundColor: colors.mint2, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 },
  updatedText: { color: colors.brand, fontSize: 12, lineHeight: 18, fontWeight: '600' },
  orderCard: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  empty: { alignItems: 'center', gap: 8, paddingVertical: 28 },
  emptyTitle: { color: colors.text, fontSize: 15, fontWeight: '700', textAlign: 'center' },
  errorCard: { backgroundColor: colors.yellow, borderColor: colors.yellow },
  errorText: { color: colors.yellowText, fontSize: 13, lineHeight: 19 },
  errorInline: { color: colors.danger, fontSize: 12, lineHeight: 18, textAlign: 'center' },
});

import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { ActionButton, AppScreen, AppText, BiText, Card, DemoNotice, KanthaCard, ScreenHeader } from '../components/ui';
import { useJourney } from '../context/JourneyContext';
import { useLanguage } from '../context/LanguageContext';
import colors from '../constants/colors';
import type { TranslationKey } from '../constants/i18n';
import { markReportViewed, shareReport, type LabReport } from '../services/care';
import type { ReportStatus } from '../services/mock';
import { apiErrorText } from '../utils/apiError';
import { goBack } from '../utils/navigation';

const STATUS: Record<ReportStatus, { key: TranslationKey; bg: string; fg: string }> = {
  low: { key: 'statusLow', bg: colors.redSoft, fg: colors.danger },
  high: { key: 'statusHigh', bg: colors.redSoft, fg: colors.danger },
  normal: { key: 'statusNormal', bg: colors.mint2, fg: colors.brand },
  positive: { key: 'statusPositive', bg: colors.redSoft, fg: colors.danger },
  negative: { key: 'statusNormal', bg: colors.mint2, fg: colors.brand },
};

/** A first numeric result that an older report also has: shown as "compared with your last report". */
function comparison(report: LabReport, all: LabReport[]) {
  const older = all.filter((r) => r.date < report.date);
  for (const row of report.rows) {
    if (row.result === null) continue;
    const before = older.map((r) => ({ report: r, row: r.rows.find((x) => x.id === row.id && x.result !== null) })).find((x) => x.row);
    if (before?.row && before.row.result !== null) {
      return { test: row.test, older: { date: before.report.date, value: before.row.result }, latest: { date: report.date, value: row.result } };
    }
  }
  return null;
}

/**
 * A lab report of the signed-in patient (`?id=`, default: the latest): plain-language summary, results with
 * Low/Normal, comparison with the last report that has the same test, and "Share with doctor".
 */
export default function ReportScreen() {
  const { language, t, tf, L, nf } = useLanguage();
  const journey = useJourney();
  const params = useLocalSearchParams<{ id?: string }>();
  const report = (params.id ? journey.records.reports.find((r) => r.id === params.id) : null) ?? journey.report;
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState('');

  const reportId = report?.id;
  const viewed = report?.viewed ?? true;
  useEffect(() => {
    if (reportId && !viewed) markReportViewed(reportId).catch(() => undefined); // only the "New" tag depends on it
  }, [reportId, viewed]);

  const back = () => goBack('/(tabs)/records');

  if (!report) {
    return (
      <AppScreen header={<ScreenHeader title={L('reportTitle')} onBack={back} />}>
        {journey.status === 'loading' ? (
          <ActivityIndicator color={colors.brand} />
        ) : (
          <Card style={styles.empty}>
            <MaterialCommunityIcons name="flask-outline" size={28} color={colors.muted} />
            <AppText style={styles.emptyTitle}>{t(journey.status === 'error' ? 'connectionError' : 'reportNone')}</AppText>
            {journey.status !== 'error' ? <AppText style={styles.emptyHint}>{t('reportNoneHint')}</AppText> : null}
          </Card>
        )}
      </AppScreen>
    );
  }

  const shared = Boolean(report.sharedWithDoctorId);
  async function share() {
    if (!report || shared) return;
    setSharing(true);
    setShareError('');
    try {
      await shareReport(report.id);
    } catch (error) {
      setShareError(apiErrorText(error, t));
    } finally {
      setSharing(false);
    }
  }

  const compare = comparison(report, journey.records.reports);
  const max = compare ? Math.max(compare.older.value, compare.latest.value) : 1;
  const dropPercent = compare ? Math.round(((compare.older.value - compare.latest.value) / compare.older.value) * 100) : 0;
  // Indian (lakh) digit grouping: 1,80,000.
  const lakh = (value: number) => nf(value.toLocaleString('en-IN'));
  const monthLabel = (iso: string) => {
    const date = new Date(`${iso}T12:00:00`);
    return date.toLocaleDateString(language === 'bn' ? 'bn-BD' : 'en-GB', { month: 'short', year: 'numeric' });
  };

  return (
    <AppScreen
      header={<ScreenHeader title={report.title} extra={report.lab} onBack={back} />}
      footer={
        <View style={styles.flex}>
          <ActionButton
            label={shared ? t('sharedWithDoctor') : sharing ? t('pleaseWait') : t('shareWithDoctor')}
            onPress={share}
            disabled={shared || sharing}
          />
        </View>
      }
    >
      <DemoNotice compact />
      {shareError ? <Card style={styles.errorCard}><AppText style={styles.errorText}>{shareError}</AppText></Card> : null}

      {report.summary ? (
        <KanthaCard style={styles.summary}>
          <View style={styles.summaryHead}>
            <MaterialCommunityIcons name="creation" size={16} color={colors.brand} />
            <AppText style={styles.summaryLabel}>
              {t('aiSummary')}{language === 'bn' ? ' · AI summary' : ''}
            </AppText>
          </View>
          <BiText text={report.summary} style={styles.summaryMain} subStyle={styles.summarySub} />
          <BiText text={L('notSubstitute')} hideSub style={styles.disclaimer} />
        </KanthaCard>
      ) : null}

      <Card style={styles.table}>
        <View style={styles.tableRow}>
          {(['colTest', 'colResult', 'colNormal', 'colStatus'] as const).map((key, index) => (
            <AppText key={key} style={[styles.th, COLS[index]]}>{t(key)}</AppText>
          ))}
        </View>
        {report.rows.map((row) => {
          const status = STATUS[row.status] ?? STATUS.normal;
          return (
            <View key={row.id} style={[styles.tableRow, styles.bodyRow]}>
              <AppText style={[styles.testName, COLS[0]]}>{row.test[language]}</AppText>
              <AppText style={[styles.cell, COLS[1]]}>
                {row.resultText ? row.resultText[language] : row.result !== null ? nf(row.result.toLocaleString('en-IN')) : '—'}
              </AppText>
              <AppText style={[styles.cell, styles.normal, COLS[2]]}>{row.normal[language]}</AppText>
              <View style={COLS[3]}>
                <View style={[styles.statusPill, { backgroundColor: status.bg }]}>
                  <AppText style={[styles.statusText, { color: status.fg }]}>{t(status.key)}</AppText>
                </View>
              </View>
            </View>
          );
        })}
      </Card>

      {compare ? (
        <Card style={styles.compare}>
          <BiText text={L('compareTitle')} style={styles.compareTitle} />
          {[compare.older, compare.latest].map((point, index) => {
            const isLatest = index === 1;
            const worse = isLatest && dropPercent > 0;
            return (
              <View key={point.date} style={styles.barRow}>
                <AppText style={styles.barLabel}>{monthLabel(point.date)}</AppText>
                <View style={styles.barTrack}>
                  <View style={[styles.barFill, { width: `${(point.value / max) * 100}%`, backgroundColor: worse ? colors.danger : colors.green2 }]} />
                </View>
                <AppText style={[styles.barValue, { color: worse ? colors.danger : colors.brand }]}>{lakh(point.value)}</AppText>
              </View>
            );
          })}
          {dropPercent > 0 ? (
            <View style={styles.alert}>
              <Ionicons name="warning-outline" size={20} color={colors.danger} />
              <View style={styles.flex}>
                <AppText style={styles.alertText}>{tf('compareDrop', { test: compare.test[language], p: nf(dropPercent) })}</AppText>
              </View>
            </View>
          ) : null}
        </Card>
      ) : null}
    </AppScreen>
  );
}

// Column widths for the results table (flex ratios).
const COLS = [{ flex: 1.15 }, { flex: 1 }, { flex: 1.2 }, { flex: 0.9 }] as const;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  summary: { gap: 8 },
  summaryHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  summaryLabel: { color: colors.brand, fontSize: 13, fontWeight: '700' },
  summaryMain: { color: colors.text, fontSize: 15, lineHeight: 24, fontWeight: '600' },
  summarySub: { fontSize: 12, lineHeight: 18 },
  disclaimer: { color: colors.muted, fontSize: 11, lineHeight: 17 },
  table: { padding: 0, overflow: 'hidden' },
  tableRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 10 },
  bodyRow: { borderTopWidth: 1, borderTopColor: colors.border },
  th: { color: colors.muted, fontSize: 11 },
  testName: { color: colors.text, fontSize: 13, fontWeight: '700' },
  cell: { color: colors.text, fontSize: 12 },
  normal: { color: colors.muted, fontSize: 11 },
  statusPill: { alignSelf: 'flex-start', borderRadius: 20, paddingHorizontal: 9, paddingVertical: 3 },
  statusText: { fontSize: 11, fontWeight: '700' },
  compare: { gap: 12 },
  compareTitle: { color: colors.text, fontSize: 15, lineHeight: 23, fontWeight: '700' },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  barLabel: { width: 78, color: colors.text, fontSize: 12 },
  barTrack: { flex: 1, height: 12, borderRadius: 6, backgroundColor: colors.grey, overflow: 'hidden' },
  barFill: { height: 12, borderRadius: 6 },
  barValue: { width: 64, textAlign: 'right', fontSize: 13, fontWeight: '700' },
  alert: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.redSoft, borderRadius: 12, padding: 12 },
  alertText: { color: colors.danger, fontSize: 13, lineHeight: 20, fontWeight: '600' },
  empty: { alignItems: 'center', gap: 8, paddingVertical: 28 },
  emptyTitle: { color: colors.text, fontSize: 15, fontWeight: '700', textAlign: 'center' },
  emptyHint: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center' },
  errorCard: { backgroundColor: colors.yellow, borderColor: colors.yellow },
  errorText: { color: colors.yellowText, fontSize: 13, lineHeight: 19 },
});

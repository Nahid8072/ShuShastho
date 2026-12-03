import React from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import colors from '../constants/colors';
import { useLanguage } from '../context/LanguageContext';
import { useQueue } from '../context/QueueContext';
import { isBackendConfigured } from '../services/api';
import { catalogDoctor, catalogHospital, useCatalog } from '../services/catalog';
import { DEMO } from '../services/mock';
import { AppText, Card } from './ui';

/** Name of the staff member's hospital: from the server (workplace / their doctor); the demo hospital without one. */
export function useWorkplaceName(): string {
  const { language } = useLanguage();
  const queue = useQueue();
  useCatalog();
  if (!isBackendConfigured()) return DEMO.hospital[language];
  const hospitalId = queue.staffHospitalId ?? catalogDoctor(queue.doctorId)?.hospitalId;
  return catalogHospital(hospitalId)?.name[language] ?? '';
}

/**
 * Front desk / hospital admin: choose which of the hospital's doctors' queue to show (one chip per doctor).
 * Shows a hint when the account is not linked to any doctor yet. Hidden for a single doctor.
 */
export function StaffDoctorPicker() {
  const { language, t } = useLanguage();
  const queue = useQueue();
  useCatalog();
  if (!isBackendConfigured()) return null;
  if (queue.staffDoctorIds.length === 0) {
    return queue.doctorId ? null : (
      <Card style={styles.hint}><AppText style={styles.hintText}>{t('staffNoDoctors')}</AppText></Card>
    );
  }
  if (queue.staffDoctorIds.length === 1) return null;
  return (
    <View style={styles.wrap}>
      <AppText style={styles.label}>{t('staffPickDoctor')}</AppText>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {queue.staffDoctorIds.map((id) => {
          const active = id === queue.doctorId;
          return (
            <Pressable
              key={id}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => queue.selectDoctor(id)}
              style={[styles.chip, active && styles.chipActive]}
            >
              <AppText style={[styles.chipText, active && styles.chipTextActive]}>
                {catalogDoctor(id)?.name[language] ?? id}
              </AppText>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  label: { color: colors.muted, fontSize: 12, fontWeight: '700' },
  row: { gap: 8 },
  chip: { borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, paddingHorizontal: 12, paddingVertical: 6 },
  chipActive: { backgroundColor: colors.brand, borderColor: colors.brand },
  chipText: { color: colors.text, fontSize: 13 },
  chipTextActive: { color: colors.surface, fontWeight: '700' },
  hint: { backgroundColor: colors.yellow, borderColor: colors.yellow },
  hintText: { color: colors.yellowText, fontSize: 13, lineHeight: 20 },
});

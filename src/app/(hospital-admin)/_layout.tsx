import { Stack } from 'expo-router';
import React from 'react';
import colors from '../../constants/colors';

export default function HospitalAdminLayout() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.canvas } }} />;
}

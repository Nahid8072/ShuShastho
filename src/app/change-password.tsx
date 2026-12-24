import React from 'react';
import { StyleSheet } from 'react-native';
import { ChangePasswordForm } from '../components/ChangePasswordForm';
import { AppScreen, ScreenHeader } from '../components/ui';
import { useLanguage } from '../context/LanguageContext';
import { goBack } from '../utils/navigation';

/** Change password (every role): current password, then the new one twice. */
export default function ChangePasswordScreen() {
  const { L } = useLanguage();
  return (
    <AppScreen header={<ScreenHeader title={L('changePassword')} onBack={() => goBack('/')} />} contentStyle={styles.content}>
      <ChangePasswordForm onDone={() => goBack('/')} />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 16 },
});

import { router } from 'expo-router';
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { AgentFab } from './AgentFab';
import { ActionButton } from './ui';

/** Sticky footer for staff screens: my profile, jump to another demo role, or log out. Approved staff also get the
 * floating "Ask AI" button above it (the agent); the pending screen passes assistant={false}. */
export function StaffFooter({ assistant = true }: { assistant?: boolean }) {
  const { t } = useLanguage();
  const { openSwitcher, signOut } = useAuth();
  return (
    <>
      {assistant ? <AgentFab /> : null}
      <View style={styles.flex}><ActionButton label={t('profile')} onPress={() => router.push('/my-profile')} variant="secondary" /></View>
      <View style={styles.flex}><ActionButton label={t('switchRoleAction')} onPress={openSwitcher} variant="secondary" /></View>
      <View style={styles.flex}><ActionButton label={t('logOut')} onPress={signOut} variant="secondary" /></View>
    </>
  );
}

const styles = StyleSheet.create({ flex: { flex: 1 } });

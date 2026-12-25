import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { ChangePasswordForm } from '../../components/ChangePasswordForm';
import { AppScreen, AppText, BiText, Card, ScreenHeader } from '../../components/ui';
import colors from '../../constants/colors';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';

/**
 * First login of an account the hospital admin created: the one-time temporary password must be replaced before
 * anything else opens (the server refuses every other route with password_change_required until then).
 */
export default function FirstLoginScreen() {
  const { t, L } = useLanguage();
  const { profile, signOut } = useAuth();
  return (
    <AppScreen header={<ScreenHeader title={L('flTitle')} />} contentStyle={styles.content}>
      <Card style={styles.note}>
        <Ionicons name="key-outline" size={20} color={colors.blueText} />
        <View style={styles.flex}>
          <BiText text={L('flHello')} style={styles.hello} />
          <AppText style={styles.noteText}>{t('flExplain')}</AppText>
          {profile?.name ? <AppText style={styles.meta}>{profile.name} · {profile.phone}</AppText> : null}
        </View>
      </Card>
      <ChangePasswordForm firstLogin onDone={() => undefined} />
      <Pressable accessibilityRole="button" onPress={signOut} style={styles.signOut} hitSlop={8}>
        <AppText style={styles.signOutText}>{t('logOut')}</AppText>
      </Pressable>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 16, width: '100%', maxWidth: 520, alignSelf: 'center' },
  flex: { flex: 1, gap: 4 },
  note: { flexDirection: 'row', gap: 10, backgroundColor: colors.blue, borderColor: colors.blue },
  hello: { color: colors.blueText, fontSize: 15, lineHeight: 22, fontWeight: '700' },
  noteText: { color: colors.blueText, fontSize: 13, lineHeight: 20 },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  signOut: { alignSelf: 'center', padding: 8 },
  signOutText: { color: colors.muted, fontSize: 13, textDecorationLine: 'underline' },
});

import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React from 'react';
import { OfflineBadge } from '../components/OfflineBadge';
import { RoleSwitcher } from '../components/RoleSwitcher';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { DeskProvider } from '../context/DeskContext';
import { LanguageProvider, useLanguage } from '../context/LanguageContext';
import { JourneyProvider } from '../context/JourneyContext';
import { QueueProvider } from '../context/QueueContext';
import colors from '../constants/colors';
import { initDemoAuth, warmUpBackend } from '../services/api';

// Use the backend's demo-login token for every API request.
initDemoAuth();
// Wake the backend (Vercel cold start + MongoDB connection) while the app is still loading fonts and the session.
warmUpBackend();

function AppStack() {
  const { ready } = useLanguage();
  const { ready: authReady, session } = useAuth();
  // Hold the first render until the saved language and session are known (no flashes).
  if (!ready || !authReady) return null;

  const role = session?.role;
  const signedOut = !session;
  const patient = role === 'patient';

  return (
    <>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.canvas } }}>
        <Stack.Protected guard={signedOut}>
          <Stack.Screen name="splash" />
          <Stack.Screen name="login" />
          <Stack.Screen name="otp" />
          <Stack.Screen name="signup" />
          <Stack.Screen name="forgot-password" />
        </Stack.Protected>
        <Stack.Protected guard={!signedOut}>
          <Stack.Screen name="my-profile" />
          <Stack.Screen name="edit-profile" />
          <Stack.Screen name="change-password" />
        </Stack.Protected>
        <Stack.Protected guard={patient} redirectTo="/splash">
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="assistant" />
          <Stack.Screen name="booking" />
          <Stack.Screen name="new-serial" />
          <Stack.Screen name="emergency" />
          <Stack.Screen name="prescription" />
          <Stack.Screen name="report" />
          <Stack.Screen name="checkin" />
        </Stack.Protected>
        <Stack.Protected guard={role === 'doctor'} redirectTo="/splash">
          <Stack.Screen name="(doctor)" />
        </Stack.Protected>
        <Stack.Protected guard={role === 'receptionist'} redirectTo="/splash">
          <Stack.Screen name="(receptionist)" />
        </Stack.Protected>
        <Stack.Protected guard={role === 'pharmacist'} redirectTo="/splash">
          <Stack.Screen name="(pharmacist)" />
        </Stack.Protected>
        <Stack.Protected guard={role === 'hospitalAdmin'} redirectTo="/splash">
          <Stack.Screen name="(hospital-admin)" />
        </Stack.Protected>
        <Stack.Protected guard={role === 'superAdmin'} redirectTo="/splash">
          <Stack.Screen name="(super-admin)" />
        </Stack.Protected>
      </Stack>
      <RoleSwitcher />
      <OfflineBadge />
    </>
  );
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    HindSiliguri_400Regular: require('../../assets/fonts/HindSiliguri_400Regular.ttf'),
    HindSiliguri_500Medium: require('../../assets/fonts/HindSiliguri_500Medium.ttf'),
    HindSiliguri_600SemiBold: require('../../assets/fonts/HindSiliguri_600SemiBold.ttf'),
    HindSiliguri_700Bold: require('../../assets/fonts/HindSiliguri_700Bold.ttf'),
  });

  if (!fontsLoaded) return null;

  return (
    <LanguageProvider>
      <AuthProvider>
        <SessionProviders>
          <AppStack />
        </SessionProviders>
      </AuthProvider>
    </LanguageProvider>
  );
}

/**
 * Queue, front desk and journey state belong to one signed-in user: the key re-creates them on every login,
 * logout and role switch, so nobody sees the previous user's serial, queue or prescription.
 */
function SessionProviders({ children }: React.PropsWithChildren) {
  const { session } = useAuth();
  const key = session ? `${session.role}:${session.phone}` : 'signed-out';
  return (
    <QueueProvider key={key} role={session?.role}>
      <DeskProvider>
        <JourneyProvider role={session?.role}>{children}</JourneyProvider>
      </DeskProvider>
    </QueueProvider>
  );
}

import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React from 'react';
import { OfflineBadge } from '../components/OfflineBadge';
import { AuthProvider, awaitingApproval, mustSetPassword, useAuth } from '../context/AuthContext';
import { DeskProvider } from '../context/DeskContext';
import { LanguageProvider, useLanguage } from '../context/LanguageContext';
import { JourneyProvider } from '../context/JourneyContext';
import { NotificationProvider } from '../context/NotificationContext';
import { QueueProvider } from '../context/QueueContext';
import colors from '../constants/colors';
import { initDemoAuth, warmUpBackend } from '../services/api';

// Use the backend's demo-login token for every API request.
initDemoAuth();
// Wake the backend (Vercel cold start + MongoDB connection) while the app is still loading fonts and the session.
warmUpBackend();

function AppStack() {
  const { ready } = useLanguage();
  const { ready: authReady, session, profile } = useAuth();
  // Hold the first render until the saved language and session are known (no flashes).
  if (!ready || !authReady) return null;

  const signedOut = !session;
  // Self-registered staff waiting for an admin only get the pending screen (no queue, patients or orders).
  const pending = !signedOut && awaitingApproval(profile);
  // A login the hospital admin created must replace its one-time password before anything else opens.
  const firstLogin = !signedOut && !pending && mustSetPassword(profile);
  const role = pending || firstLogin ? undefined : session?.role;
  const patient = role === 'patient';

  return (
    <>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.canvas } }}>
        <Stack.Protected guard={signedOut}>
          <Stack.Screen name="splash" />
          <Stack.Screen name="login" />
          <Stack.Screen name="signup" />
          <Stack.Screen name="forgot-password" />
        </Stack.Protected>
        <Stack.Protected guard={!signedOut}>
          <Stack.Screen name="my-profile" />
          <Stack.Screen name="edit-profile" />
          <Stack.Screen name="change-password" />
        </Stack.Protected>
        <Stack.Protected guard={pending} redirectTo="/splash">
          <Stack.Screen name="(pending)" />
        </Stack.Protected>
        <Stack.Protected guard={firstLogin} redirectTo="/splash">
          <Stack.Screen name="(first-login)" />
        </Stack.Protected>
        {/* The AI agent works for every approved role (it only offers that role's own tasks). Fades in: the Home AI
            banner grows to full screen and dissolves into the chat. */}
        <Stack.Protected guard={Boolean(role)} redirectTo="/splash">
          <Stack.Screen name="assistant" options={{ animation: 'fade' }} />
          <Stack.Screen name="notifications" />
        </Stack.Protected>
        {/* The chat about a finished visit: only that patient and that doctor. */}
        <Stack.Protected guard={patient || role === 'doctor'} redirectTo="/splash">
          <Stack.Screen name="care-chat" />
        </Stack.Protected>
        <Stack.Protected guard={patient} redirectTo="/splash">
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="booking" />
          <Stack.Screen name="new-serial" />
          <Stack.Screen name="emergency" />
          <Stack.Screen name="mass-emergency" />
          <Stack.Screen name="beds" />
          <Stack.Screen name="ambulance" />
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
        <Stack.Protected guard={role === 'hospitalAdmin'} redirectTo="/splash">
          <Stack.Screen name="(hospital-admin)" />
        </Stack.Protected>
        <Stack.Protected guard={role === 'superAdmin'} redirectTo="/splash">
          <Stack.Screen name="(super-admin)" />
        </Stack.Protected>
      </Stack>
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
 * Queue, front desk, journey and notification state belong to one signed-in user: the key re-creates them on every login,
 * logout and role switch, so nobody sees the previous user's serial, queue or prescription.
 */
function SessionProviders({ children }: React.PropsWithChildren) {
  const { session, profile } = useAuth();
  // A pending staff account gets no role here (nothing is fetched); approval re-creates the providers.
  const pending = awaitingApproval(profile);
  const firstLogin = mustSetPassword(profile);
  const role = pending || firstLogin ? undefined : session?.role;
  const state = pending ? 'pending' : firstLogin ? 'first-login' : 'ok';
  const key = session ? `${session.role}:${session.phone}:${state}` : 'signed-out';
  return (
    <QueueProvider key={key} role={role}>
      <DeskProvider>
        <JourneyProvider role={role}>
          <NotificationProvider role={role} phone={session?.phone}>{children}</NotificationProvider>
        </JourneyProvider>
      </DeskProvider>
    </QueueProvider>
  );
}

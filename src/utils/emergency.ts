import { Linking } from 'react-native';
import { isBackendConfigured, postEmergencyAlert } from '../services/api';

type AlertInfo = Parameters<typeof postEmergencyAlert>[0];

/**
 * Opens the dialer for 999 immediately. Nothing may delay this call, so it must be
 * invoked straight from the press handler (no confirmation dialog).
 * When `alert` is given, the emergency alert is POSTed to the backend afterwards, in the background:
 * it never blocks or delays the call, and a failure is ignored (the API client shows the connection banner).
 */
export function call999(onUnavailable?: () => void, alert?: AlertInfo) {
  Linking.openURL('tel:999').catch(() => onUnavailable?.());
  if (alert && isBackendConfigured()) {
    postEmergencyAlert(alert).catch(() => undefined);
  }
}

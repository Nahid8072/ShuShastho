import type { TranslationKey } from '../constants/i18n';
import { ApiError } from '../services/api';

/** A message for the user from a failed API call: network/timeout/5xx in their language, a 4xx as the server said it. */
export function apiErrorText(error: unknown, t: (key: TranslationKey) => string): string {
  if (!(error instanceof ApiError)) return t('connectionError');
  switch (error.kind) {
    case 'timeout':
      return t('requestTimedOut');
    case 'http':
      // The AI's own "unavailable" message is already in the user's language.
      if (error.code === 'ai_unavailable') return error.message;
      return (error.status ?? 0) >= 500
        ? t('serverError').replace('{status}', String(error.status))
        : error.message;
    case 'unauthorized':
      return t('sessionExpired');
    case 'network':
    case 'not_configured':
    case 'invalid_response':
    default:
      return t('connectionError');
  }
}

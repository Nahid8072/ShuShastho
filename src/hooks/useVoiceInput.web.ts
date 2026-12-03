// Web: browser SpeechRecognition (bn-BD / en-US). The button is hidden when unsupported.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Language } from '../constants/i18n';
import type { VoiceError, VoiceState } from './useVoiceInput';

type RecognitionResultEvent = { results: ArrayLike<ArrayLike<{ transcript: string }>> };
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type RecognitionCtor = new () => Recognition;

function getCtor(): RecognitionCtor | undefined {
  const scope = globalThis as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

/** Longest a recording may run; a stop that the browser never finishes is forced after STOP_GRACE_MS. */
const MAX_LISTEN_MS = 15_000;
const STOP_GRACE_MS = 2_500;

export function useVoiceInput(language: Language, onText: (text: string) => void) {
  const [state, setState] = useState<VoiceState>('idle');
  const [error, setError] = useState<VoiceError>(null);
  const recognition = useRef<Recognition | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const supported = Boolean(getCtor());

  const clearTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };

  // Ask the browser to finish (it then delivers the text). Some browsers never end a Bangla session, so after
  // a short grace period the session is aborted and the button always returns to idle.
  const finish = useCallback((rec: Recognition) => {
    try {
      rec.stop();
    } catch {
      // already stopped
    }
    timers.current.push(setTimeout(() => {
      if (recognition.current !== rec) return;
      try {
        rec.abort();
      } catch {
        // ignore
      }
      recognition.current = null;
      setState('idle');
    }, STOP_GRACE_MS));
  }, []);

  const toggle = useCallback(async () => {
    if (recognition.current) {
      finish(recognition.current);
      return;
    }
    const Ctor = getCtor();
    if (!Ctor) return;
    setError(null);
    const rec = new Ctor();
    rec.lang = language === 'bn' ? 'bn-BD' : 'en-US';
    rec.interimResults = false;
    rec.continuous = false;
    let heard = false;
    rec.onresult = (event) => {
      const text = Array.from(event.results).map((result) => result[0]?.transcript ?? '').join(' ').trim();
      if (text) {
        heard = true;
        onText(text);
      }
    };
    rec.onerror = (event) => {
      if (event.error === 'aborted') return;
      setError(event.error === 'not-allowed' || event.error === 'service-not-allowed' ? 'permission' : 'failed');
    };
    rec.onend = () => {
      if (recognition.current !== rec) return;
      clearTimers();
      recognition.current = null;
      setState('idle');
      // Ended without any words (nothing heard, or the language is not available): say so instead of nothing.
      if (!heard) setError((current) => current ?? 'failed');
    };
    recognition.current = rec;
    try {
      rec.start();
      setState('listening');
      timers.current.push(setTimeout(() => {
        if (recognition.current === rec) finish(rec);
      }, MAX_LISTEN_MS));
    } catch {
      recognition.current = null;
      setError('failed');
    }
  }, [language, onText, finish]);

  useEffect(() => () => {
    clearTimers();
    recognition.current?.abort();
  }, []);

  return { supported, state, error, toggle };
}

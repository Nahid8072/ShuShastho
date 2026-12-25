/**
 * Group phone call to several hospitals ("Many victims").
 *
 * PROTOTYPE: only the simulated provider exists. It changes statuses on a timer; it never dials, never opens the
 * microphone and never contacts a hospital. The screens must say "simulation" while `provider.simulated` is true.
 *
 * To make it real, write another ConferenceProvider (a mobile operator's conference API, a telecom provider or a
 * hospital hotline system, normally started by our server) and return it from conferenceProvider(). The screens use
 * only this interface, so they do not change. Real calls also need hospital numbers that were verified first.
 */
export type CallStatus = 'dialing' | 'ringing' | 'connected' | 'noAnswer' | 'ended';

/** `phone` is only ever a verified number; the simulation does not need one. */
export type Participant = { id: string; phone: string | null };

export interface ConferenceCall {
  /** Ring one hospital again after "no answer". */
  retry: (id: string) => void;
  setMuted: (muted: boolean) => void;
  /** Hangs up for everyone and stops all updates. */
  end: () => void;
}

export interface ConferenceProvider {
  readonly simulated: boolean;
  start: (participants: Participant[], onStatus: (id: string, status: CallStatus) => void) => ConferenceCall;
}

/** In the demo this (fictional) hospital misses the first ring, to show "No answer" and "Try again". */
const MISSES_FIRST_RING = 'niramoy';

const simulatedProvider: ConferenceProvider = {
  simulated: true,
  start(participants, onStatus) {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number, run: () => void) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        run();
      }, ms);
      timers.add(timer);
    };
    const ring = (id: string, delay: number, answers: boolean) => {
      onStatus(id, 'dialing');
      later(delay + 700, () => onStatus(id, 'ringing'));
      later(delay + (answers ? 2600 : 6000), () => onStatus(id, answers ? 'connected' : 'noAnswer'));
    };
    participants.forEach(({ id }, index) => ring(id, index * 900, id !== MISSES_FIRST_RING));
    return {
      retry: (id) => ring(id, 0, true),
      setMuted: () => undefined,
      end: () => {
        timers.forEach(clearTimeout);
        timers.clear();
      },
    };
  },
};

export function conferenceProvider(): ConferenceProvider {
  return simulatedProvider;
}

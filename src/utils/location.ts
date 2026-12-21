import * as Location from 'expo-location';
import { Platform } from 'react-native';
import type { Coords } from './geo';

const LOCATION_TIMEOUT_MS = 10000;
const ADDRESS_TIMEOUT_MS = 5000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (reason) => { clearTimeout(timer); reject(reason); },
    );
  });
}

export type DeviceLocation =
  | { ok: true; coords: Coords }
  /** denied = the user (or the browser) refused; unavailable = no GPS / no fix in time / not supported. */
  | { ok: false; reason: 'denied' | 'unavailable' };

/**
 * The phone's (or browser's) precise location right now. Asks for permission when needed. Never rejects:
 * denied / unavailable come back as a reason so the screen can say what to do instead.
 */
export async function getDeviceLocation(): Promise<DeviceLocation> {
  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (permission.status !== 'granted') return { ok: false, reason: 'denied' };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
  try {
    const position = await withTimeout(
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      LOCATION_TIMEOUT_MS,
    );
    return { ok: true, coords: { lat: position.coords.latitude, lng: position.coords.longitude } };
  } catch {
    // A slow or failed fix: a recent known position is still good enough to send an ambulance to.
    try {
      const last = await Location.getLastKnownPositionAsync({ maxAge: 5 * 60_000 });
      if (last) return { ok: true, coords: { lat: last.coords.latitude, lng: last.coords.longitude } };
    } catch {
      // fall through
    }
    return { ok: false, reason: 'unavailable' };
  }
}

/**
 * A readable street address for a map point ("Road 7, Dhanmondi, Dhaka"), or '' when the phone cannot tell
 * (no network, or the web, where expo-location has no reverse geocoding). Never rejects.
 */
export async function readableAddress(coords: Coords): Promise<string> {
  if (Platform.OS === 'web') return '';
  try {
    const [place] = await withTimeout(
      Location.reverseGeocodeAsync({ latitude: coords.lat, longitude: coords.lng }),
      ADDRESS_TIMEOUT_MS,
    );
    if (!place) return '';
    const street = [place.streetNumber, place.street].filter(Boolean).join(' ') || place.name || '';
    const parts = [street, place.district, place.city ?? place.subregion].filter(
      (part): part is string => Boolean(part && part.trim()),
    );
    // Drop repeats ("Dhaka, Dhaka").
    return parts.filter((part, index) => parts.indexOf(part) === index).join(', ');
  } catch {
    return '';
  }
}

/** Short "23.74430, 90.37620" text for a point (5 decimals ≈ 1 m). */
export function coordsText(coords: Coords): string {
  return `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`;
}

/** Google Maps link: the exact pin when the point is known, else a search for the address text. */
export function mapsUrl(point: Coords | null, address = ''): string | null {
  if (point) return `https://www.google.com/maps/search/?api=1&query=${point.lat},${point.lng}`;
  const text = address.trim();
  return text ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(text)}` : null;
}

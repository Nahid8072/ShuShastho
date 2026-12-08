import { useEffect, useState } from 'react';
import { fetchIpLocation, isBackendConfigured, type IpLocation } from '../services/api';
import { distanceKm, type Coords } from '../utils/geo';

export type ApproxLocation = { coords: Coords; city: string };

let pending: Promise<ApproxLocation | null> | null = null;

/**
 * Approximate location from the internet connection (city level, no permission prompt). Asked once per app
 * session and shared. Null when there is no backend, the lookup fails, or the place is outside Bangladesh (a VPN or
 * roaming): distances to Dhaka hospitals would mean nothing then.
 */
export function getApproxLocation(): Promise<ApproxLocation | null> {
  if (!isBackendConfigured()) return Promise.resolve(null);
  if (!pending) {
    pending = fetchIpLocation()
      .then((place: IpLocation) => (place.countryCode === 'BD'
        ? { coords: { lat: place.lat, lng: place.lng }, city: place.city || place.region }
        : null))
      .catch(() => {
        pending = null; // try again next time
        return null;
      });
  }
  return pending;
}

/** The approximate location, or null while loading / unavailable. */
export function useApproxLocation(): ApproxLocation | null {
  const [location, setLocation] = useState<ApproxLocation | null>(null);
  useEffect(() => {
    let active = true;
    getApproxLocation().then((found) => {
      if (active) setLocation(found);
    });
    return () => {
      active = false;
    };
  }, []);
  return location;
}

/** Items sorted by distance from `origin`, each with its distance in km. */
export function byDistance<T>(items: T[], origin: Coords, coordsOf: (item: T) => Coords | undefined) {
  return items
    .map((item) => {
      const at = coordsOf(item);
      return { item, km: at ? distanceKm(origin, at) : Number.POSITIVE_INFINITY };
    })
    .sort((a, b) => a.km - b.km);
}

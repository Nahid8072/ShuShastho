import * as Location from 'expo-location';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useCatalog } from '../services/catalog';
import type { Hospital } from '../services/mock';
import { AREAS, distanceKm, type Coords } from '../utils/geo';
import { getDeviceLocation } from '../utils/location';

export type EmergencyLocation = {
  status: 'idle' | 'locating' | 'gps' | 'area' | 'denied' | 'unavailable';
  /** The device's position, or the centre of the chosen area. */
  coords: Coords | null;
  areaId: string | null;
  /** Finds the device; asks for permission when needed. */
  locate: () => void;
  setArea: (id: string) => void;
};

/**
 * Where the emergency is. Starts by itself when location is already allowed. `ask` also shows the permission prompt
 * straight away: only for screens opened after a choice, because a prompt must never cover the first Emergency
 * button. The screen never waits for this: hospitals and 999 work without a location.
 */
export function useEmergencyLocation(ask: boolean): EmergencyLocation {
  const [state, setState] = useState<Pick<EmergencyLocation, 'status' | 'coords' | 'areaId'>>(
    { status: ask ? 'locating' : 'idle', coords: null, areaId: null },
  );
  // A newer choice (an area, or leaving the screen) wins over a slow GPS fix.
  const attempt = useRef(0);

  const find = useCallback(async () => {
    const mine = ++attempt.current;
    const found = await getDeviceLocation();
    if (attempt.current !== mine) return;
    setState(found.ok
      ? { status: 'gps', coords: found.coords, areaId: null }
      : (old) => ({ ...old, status: found.reason }));
  }, []);

  const locate = useCallback(() => {
    setState((old) => ({ ...old, status: 'locating' }));
    void find();
  }, [find]);

  useEffect(() => {
    if (ask) void find();
    else {
      const mine = attempt.current;
      Location.getForegroundPermissionsAsync()
        .then((permission) => {
          if (permission.granted && attempt.current === mine) locate();
        })
        .catch(() => undefined);
    }
    return () => {
      attempt.current += 1;
    };
  }, [ask, find, locate]);

  const setArea = useCallback((id: string) => {
    attempt.current += 1;
    setState({ status: 'area', coords: AREAS.find((area) => area.id === id)?.coords ?? null, areaId: id });
  }, []);

  return { ...state, locate, setArea };
}

/** Up to `limit` hospitals, nearest first when `from` is known (km is null otherwise). */
export function useNearbyHospitals(from: Coords | null, limit: number): { hospital: Hospital; km: number | null }[] {
  const { hospitals } = useCatalog();
  return hospitals
    .map((hospital) => ({ hospital, km: from ? distanceKm(from, { lat: hospital.lat, lng: hospital.lng }) : null }))
    .sort((a, b) => (a.km ?? 0) - (b.km ?? 0))
    .slice(0, limit);
}

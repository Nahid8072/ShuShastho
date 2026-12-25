import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { isBackendConfigured } from '../services/api';
import { catalogDoctor } from '../services/catalog';
import { subscribeRetry } from '../services/connection';
import { subscribeAppointments } from '../services/data';
import {
  addLocal, fetchMyNotifications, markAllNotificationsRead, subscribeLocalNotifications, type AppNotification,
} from '../services/notifications';
import type { Role } from './AuthContext';
import { useQueue } from './QueueContext';

const POLL_MS = 15_000;

type NotificationContextValue = {
  /** False when signed out (or staff still waiting for approval): no bell. */
  enabled: boolean;
  /** Null until the first load. */
  items: AppNotification[] | null;
  unread: number;
  /** Unread when the open list first showed them: they stay marked "New" until it is closed. */
  fresh: ReadonlySet<string>;
  error: unknown;
  refresh: () => void;
  /** The list is on screen: everything in it counts as read. */
  markSeen: () => void;
  closeList: () => void;
};

const NONE: ReadonlySet<string> = new Set();
const OFF: NotificationContextValue = {
  enabled: false, items: null, unread: 0, fresh: NONE, error: null,
  refresh: () => undefined, markSeen: () => undefined, closeList: () => undefined,
};
const NotificationContext = createContext<NotificationContextValue>(OFF);

/**
 * The signed-in user's own notifications, checked every 15 s while the app is open. The provider is re-created on
 * every login and logout (see SessionProviders), so one user's list never shows to the next one on the same device.
 */
export function NotificationProvider({ role, phone = '', children }: React.PropsWithChildren<{ role?: Role; phone?: string }>) {
  const enabled = Boolean(role && phone);
  const [items, setItems] = useState<AppNotification[] | null>(null);
  const [unread, setUnread] = useState(0);
  const [fresh, setFresh] = useState(NONE);
  const [error, setError] = useState<unknown>(null);
  const inFlight = useRef(false);
  const again = useRef(false);

  const refresh = useCallback(() => {
    if (!enabled) return;
    if (inFlight.current) {
      again.current = true; // something changed while loading: load once more
      return;
    }
    const load = () => {
      inFlight.current = true;
      fetchMyNotifications(phone)
        .then((list) => {
          setItems(list.items);
          setUnread(list.unread);
          setError(null);
        })
        .catch(setError) // the last list stays
        .finally(() => {
          inFlight.current = false;
          if (again.current) {
            again.current = false;
            load();
          }
        });
    };
    load();
  }, [enabled, phone]);

  useEffect(() => {
    if (!enabled) return;
    refresh();
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') refresh();
    }, POLL_MS);
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    const stop = [subscribeRetry(refresh), subscribeAppointments(refresh), subscribeLocalNotifications(refresh)];
    return () => {
      clearInterval(timer);
      appState.remove();
      stop.forEach((unsubscribe) => unsubscribe());
    };
  }, [enabled, refresh]);

  // Demo mode: the queue moves on this device, so "you are next" and "your turn" come from here, not the server.
  const { doctorId, serial, date, ahead, isMyTurn, notStarted } = useQueue();
  useEffect(() => {
    if (isBackendConfigured() || role !== 'patient' || !serial || notStarted || (ahead > 0 && !isMyTurn)) return;
    addLocal([phone], isMyTurn ? 'serial_called' : 'serial_next',
      { doctorId, doctorName: catalogDoctor(doctorId)?.name, date, serial }, `${doctorId}|${date}|${serial}`);
  }, [role, phone, doctorId, serial, date, ahead, isMyTurn, notStarted]);

  const markSeen = useCallback(() => {
    const ids = (items ?? []).filter((n) => !n.read).map((n) => n.id);
    markAllNotificationsRead(phone)
      .then(() => {
        setFresh((old) => new Set([...old, ...ids]));
        setUnread(0);
      })
      .catch(() => undefined); // the badge stays; opening the list again retries
  }, [items, phone]);
  const closeList = useCallback(() => setFresh(NONE), []);

  const value = useMemo<NotificationContextValue>(
    () => (enabled ? { enabled, items, unread, fresh, error, refresh, markSeen, closeList } : OFF),
    [enabled, items, unread, fresh, error, refresh, markSeen, closeList],
  );
  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

export function useNotifications() {
  return useContext(NotificationContext);
}

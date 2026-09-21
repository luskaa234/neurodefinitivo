'use client';

import { useEffect } from 'react';

export default function RegisterSW() {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!('serviceWorker' in navigator)) return;

    if (process.env.NODE_ENV !== 'production') {
      const unregisterDevServiceWorkers = async () => {
        try {
          const registrations = await navigator.serviceWorker.getRegistrations();
          await Promise.all(registrations.map((registration) => registration.unregister()));
        } catch (err) {
          console.warn('[SW] dev cleanup failed:', err);
        }
      };

      void unregisterDevServiceWorkers();
      return;
    }

    const isSecure =
      window.location.protocol === 'https:' ||
      window.location.hostname === 'localhost';
    if (!isSecure) return;

    const register = async () => {
      try {
        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        reg.addEventListener('updatefound', () => {
          const newSW = reg.installing;
          if (!newSW) return;
          newSW.addEventListener('statechange', () => {
            if (newSW.state === 'installed') {
              // Update installed and will be used by the next navigation.
            }
          });
        });
      } catch (err) {
        console.error('[SW] register failed:', err);
      }
    };

    void register();
  }, []);

  return null;
}

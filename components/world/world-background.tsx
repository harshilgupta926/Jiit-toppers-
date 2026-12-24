'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { festivalOn, istYmd } from '@/lib/calendar/festivals.mjs';
import { JIIT_NOIDA, moonPosition, phaseFor, solarAzimuth, solarElevation, type Weather } from '@/lib/world/sky.mjs';
import { stationFor } from '@/lib/world/stations';
import { fetchCampusWeather, readWorldPrefs, subscribeWorldPrefs } from '@/lib/world/world-prefs';
import type { FortWorld, SkyState } from './fort-world';

/**
 * What the sky should show now: by default the sun is placed where it really
 * is over JIIT Noida (morning, noon, evening, night) with the live campus
 * weather and today's festival. Fort world settings can pin any of them.
 */
function skyNow(liveWeather: Weather | null): SkyState {
  const now = Date.now();
  const prefs = readWorldPrefs();
  const mode = prefs.sky;
  const festival = prefs.festival === 'auto' ? (festivalOn(istYmd(now))?.look ?? null) : prefs.festival === 'none' ? null : prefs.festival;
  return {
    mode,
    elevation: solarElevation(now, JIIT_NOIDA.lat, JIIT_NOIDA.lon),
    azimuth: solarAzimuth(now, JIIT_NOIDA.lat, JIIT_NOIDA.lon),
    moon: moonPosition(now, JIIT_NOIDA.lat, JIIT_NOIDA.lon),
    weather: prefs.weather === 'live' ? (liveWeather ?? 'clear') : prefs.weather,
    festival,
  };
}

/**
 * Tells the page how dark the sky behind it is (day, twilight or night), so
 * the light theme can lay a stronger veil over a night sky and keep text readable.
 */
function markSky(sky: SkyState) {
  const phase = sky.mode === 'day' ? 'day' : sky.mode === 'night' ? 'night' : phaseFor(sky.elevation);
  if (document.documentElement.dataset.sky !== phase) document.documentElement.dataset.sky = phase;
}

/**
 * The 3D fort behind every page. three.js and the scene code are fetched
 * only after the page is interactive and idle, so they never delay the first
 * paint. Without WebGL (or with Save-Data on) the painted sky stays instead.
 */
export function WorldBackground() {
  const pathname = usePathname() ?? '/';
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const worldRef = useRef<FortWorld | null>(null);
  const stationRef = useRef(stationFor(pathname));
  const [ready, setReady] = useState(false);
  const station = stationFor(pathname);

  useEffect(() => {
    stationRef.current = station;
    worldRef.current?.setStation(station);
  }, [station]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (connection?.saveData || document.documentElement.classList.contains('lite')) return;
    const probe = document.createElement('canvas');
    if (!probe.getContext('webgl2') && !probe.getContext('webgl')) return;

    let cancelled = false;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let liveWeather: Weather | null = null;
    const refresh = () => { const sky = skyNow(liveWeather); markSky(sky); worldRef.current?.setSky(sky); };
    markSky(skyNow(liveWeather));
    const loadWeather = () => {
      if (readWorldPrefs().weather !== 'live' || document.hidden) return;
      void fetchCampusWeather().then(data => {
        if (cancelled || !data) return;
        liveWeather = data.weather;
        refresh();
      });
    };
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
    const lowPower = (navigator.hardwareConcurrency ?? 8) <= 4 || memory <= 4 || window.matchMedia('(max-width: 720px)').matches;

    const start = async () => {
      const { createFortWorld } = await import('./fort-world');
      if (cancelled) return;
      try {
        worldRef.current = createFortWorld({ canvas, sky: skyNow(liveWeather), still: motion.matches, station: stationRef.current, lowPower, life: readWorldPrefs().life === 'on' });
        setReady(true);
        loadWeather();
      } catch {
        worldRef.current = null;
      }
    };
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 300));
    const cancelIdle = window.cancelIdleCallback ?? window.clearTimeout;
    const handle = idle(() => { void start(); }, { timeout: 2500 });

    const themeObserver = new MutationObserver(refresh);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const onMotion = () => worldRef.current?.setStill(motion.matches);
    motion.addEventListener('change', onMotion);
    const unsubscribe = subscribeWorldPrefs(() => {
      worldRef.current?.setLife(readWorldPrefs().life === 'on');
      refresh();
      loadWeather();
    });
    // Pause periodic work in background tabs; refresh once when the tab returns.
    const onVisibility = () => {
      if (document.hidden) return;
      refresh();
      loadWeather();
    };
    window.addEventListener('jt-theme-change', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    const minute = window.setInterval(() => { if (!document.hidden) refresh(); }, 60000);
    const quarter = window.setInterval(loadWeather, 15 * 60000);

    return () => {
      unsubscribe();
      window.removeEventListener('jt-theme-change', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(minute);
      window.clearInterval(quarter);
      cancelled = true;
      cancelIdle(handle);
      themeObserver.disconnect();
      motion.removeEventListener('change', onMotion);
      worldRef.current?.dispose();
      worldRef.current = null;
    };
  }, []);

  return (
    <div className="world" data-ready={ready || undefined} data-station={station} aria-hidden="true">
      <canvas ref={canvasRef} className="world-canvas" />
      <div className="world-veil" />
    </div>
  );
}

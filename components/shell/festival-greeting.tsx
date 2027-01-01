'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { CalendarHeart, PartyPopper, X } from 'lucide-react';
import { eventDate } from '@/components/events/event-text';
import { eventForFestival, nextDate, upcomingEvent, type EventDate, type EventPage } from '@/lib/calendar/events.mjs';
import { comingFestival, festivalWish, istYmd, previewedFestival, type Festival } from '@/lib/calendar/festivals.mjs';
import { daysBetween } from '@/lib/calendar/jiit-calendar.mjs';
import { readWorldPrefs, useActiveFestival, useWorldPrefs } from '@/lib/world/world-prefs';
import '@/components/world/festival-stage.css';

const SEEN_KEY = 'jiit-toppers:festival-greeted:v1';
/** Where the card floats over the page (wide screens) it leaves by itself after this long. */
const STAY_MS = 12000;

function seen(): string[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(SEEN_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

type Card = { id: string; festival: string | null; slug: string | null; name: string; title: string; body: string; note?: string; soon: boolean };

/** "Diwali is in 4 days", with the date under it. */
function soonCard(id: string, festival: string | null, event: EventPage, date: EventDate, today: string, note = ''): Card {
  const days = daysBetween(today, date.from);
  const when = days <= 0 ? (date.from === date.to ? 'today' : 'on now') : days === 1 ? 'tomorrow' : `in ${days} days`;
  return { id, festival, slug: event.slug, name: event.name, title: `${event.name} is ${when}`, body: `${eventDate(date)}.`, note, soon: true };
}

/** What to say today: the festival's wish, a big festival on its way, or simply the next event. */
function cardFor(festival: Festival | null, today: string, firstName: string | null): Card | null {
  if (festival) {
    const page = eventForFestival(festival.key);
    const preview = previewedFestival(readWorldPrefs(), today) !== null;
    if (!preview && page && comingFestival(today)?.festival.key === festival.key) {
      const date = nextDate(page, today);
      if (date) return soonCard(`soon:${page.slug}:${date.from}`, festival.key, page, date, today, ' The site is dressed up early for it.');
    }
    // Annual festivals share a key every year, so remember the year as well.
    const id = preview ? `preview:${festival.key}:${today}` : `${festival.key}:${today.slice(0, 4)}`;
    return { id, festival: festival.key, slug: page?.slug ?? null, name: page?.name ?? festival.name, soon: false, ...festivalWish(festival, firstName) };
  }
  const next = upcomingEvent(today);
  return next?.date ? soonCard(`soon:${next.event.slug}:${next.date.from}`, null, next.event, next.date, today) : null;
}

/**
 * On a festival day (by the JIIT and government holiday lists in
 * lib/calendar/festivals.mjs) a card wishes the student, once per festival
 * per year on this device, while the page behind is decorated. A preview from
 * Settings shows its card too. With no festival on, the same card
 * names the next event, once per event. Turning festival effects off hides both.
 */
export function FestivalGreeting({ firstName }: { firstName: string | null }) {
  const festival = useActiveFestival();
  const off = useWorldPrefs()[0].festival === 'none';
  const signingIn = /^\/(sign-in|auth)(\/|$)/.test(usePathname() ?? '/');
  const [card, setCard] = useState<Card | null>(null);

  /** The student is pointing at it or has moved into it, so it stays. */
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (off || signingIn) return;
    const next = cardFor(festival, istYmd(), firstName);
    if (!next || seen().includes(next.id)) return;
    // After the intro screen has gone.
    const wait = document.documentElement.classList.contains('intro-done') ? 2600 : 3800;
    const timer = window.setTimeout(() => setCard(next), next.id.startsWith('preview:') ? 300 : wait);
    return () => window.clearTimeout(timer);
  }, [festival, firstName, off, signingIn]);

  const id = card?.id;
  const close = useCallback(() => {
    if (id) try { window.localStorage.setItem(SEEN_KEY, JSON.stringify([...seen().slice(-20), id])); } catch { /* storage blocked */ }
    setCard(null);
  }, [id]);
  useEffect(() => {
    if (!id || held) return;
    const timer = window.setTimeout(close, STAY_MS);
    return () => window.clearTimeout(timer);
  }, [id, held, close]);

  if (!card || off || signingIn || card.festival !== (festival?.key ?? null)) return null;
  const Icon = card.soon ? CalendarHeart : PartyPopper;
  return (
    <section className={`festival-greeting${card.soon ? ' is-soon' : ''}`} role="status" aria-live="polite" aria-label={card.title}
      onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <Icon size={22} aria-hidden="true" className="festival-greeting-icon" />
      <div>
        <h2>{card.title}</h2>
        <p>{card.body}{card.note && <span className="festival-greeting-note">{card.note}</span>}</p>
        {card.slug && <p><Link href={`/events/${card.slug}`} onClick={close}>About {card.name}</Link></p>}
      </div>
      <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="Close" onClick={close}>
        <X size={14} aria-hidden="true" />
      </button>
    </section>
  );
}

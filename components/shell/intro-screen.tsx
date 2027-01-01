'use client';

import { useEffect, useRef, useState } from 'react';
import { BrandCrest } from './brand-crest';
import './intro-screen.css';

const TITLE = ['JIIT', 'Toppers'];

/**
 * The opening screen, once per visit. The camera moves up to a lantern-lit
 * castle gate, the doors swing back, we pass through and the name appears over
 * the fort at dawn, then the page itself. Any key or tap skips it.
 *
 * The movement is all CSS, so it plays on time even while the page is still
 * starting. It waits for its pictures (lib/site/intro-script.ts), which
 * scripts/render-intro.mjs makes.
 */
export function IntroScreen() {
  const [gone, setGone] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const screen = ref.current;
    if (!screen) return;
    const finish = () => setGone(true);
    // It may have ended, or been turned off, before React arrived.
    const style = getComputedStyle(screen);
    const early = style.visibility === 'hidden' || style.display === 'none' ? window.setTimeout(finish, 0) : undefined;
    const onEnd = (event: AnimationEvent) => { if (event.animationName === 'intro-out') finish(); };
    screen.addEventListener('animationend', onEnd);
    window.addEventListener('keydown', finish, { once: true });
    window.addEventListener('pointerup', finish, { once: true });
    return () => {
      window.clearTimeout(early);
      screen.removeEventListener('animationend', onEnd);
      window.removeEventListener('keydown', finish);
      window.removeEventListener('pointerup', finish);
    };
  }, []);

  if (gone) return null;

  let letter = 0;
  return (
    <div className="intro-screen" ref={ref} aria-hidden="true">
      <div className="intro-dawn" />
      <div className="intro-stage">
        <div className="intro-camera">
          <div className="intro-door intro-door-l" />
          <div className="intro-door intro-door-r" />
          <div className="intro-wall" />
        </div>
      </div>
      <div className="intro-flare" />
      <div className="intro-words">
        <span className="intro-crest"><BrandCrest size={76} /></span>
        <p className="intro-title">
          {TITLE.map(word => (
            <span key={word} className="intro-word">
              {[...word].map(char => <span key={letter} style={{ animationDelay: `${1.65 + letter++ * 0.0275}s` }}>{char}</span>)}
            </span>
          ))}
        </p>
        <span className="intro-rule" />
        <p className="intro-sub">Your college day, in one place</p>
      </div>
      <span className="intro-bar" />
      <span className="intro-bar intro-bar-end" />
      <span className="intro-skip">Tap to skip</span>
    </div>
  );
}

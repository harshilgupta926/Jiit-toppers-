'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { primaryNav } from '@/lib/site/nav';
import { OWNER, OWNER_LINKS, PROJECT_LINKS } from '@/lib/site/owner';
import { OwnerIcon } from './owner-icon';
import { FeedbackLinks } from './feedback-links';

export function SiteFooter() {
  const year = new Date().getFullYear();
  const footerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 720px)');
    const sync = () => footerRef.current?.querySelectorAll<HTMLDetailsElement>('.footer-section').forEach(section => { section.open = !media.matches; });
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  return (
    <footer className="site-footer" ref={footerRef}>
      <div className="container">
        <div className="footer-grid">
          <div className="stack stack-sm footer-about">
            <Link href="/" className="brand"><span className="brand-mark" aria-hidden="true">JT</span> JIIT Toppers</Link>
            <p className="muted small" style={{ maxWidth: '42ch' }}>
              A student-built academic workspace for JIIT Noida (Sector 62 &amp; Sector 128). Not an official university portal.
              Official information is always linked to its JIIT source.
            </p>
            <p className="small" style={{ margin: 0 }}>Built by <Link href="/contact">{OWNER.name}</Link></p>
            <div className="footer-social">
              {OWNER_LINKS.map(link => (
                <a key={link.key} href={link.href} aria-label={`${link.label}: ${link.value}`} title={link.label} {...(link.key === 'email' ? {} : { target: '_blank', rel: 'noopener noreferrer' })}>
                  <OwnerIcon name={link.key} size={17} />
                </a>
              ))}
            </div>
          </div>
          <details className="footer-workspace footer-section" open>
            <summary className="footer-title">Workspace</summary>
            <ul className="footer-links">
              <li><Link href="/dashboard">Dashboard</Link></li>
              {primaryNav.slice(0, 4).map(item => <li key={item.href}><Link href={item.href}>{item.label}</Link></li>)}
            </ul>
          </details>
          <details className="footer-campus footer-section" open>
            <summary className="footer-title">Campus life</summary>
            <ul className="footer-links">
              {primaryNav.slice(4).map(item => <li key={item.href}><Link href={item.href}>{item.label}</Link></li>)}
              <li><Link href="/settings">Settings</Link></li>
              <li><Link href="/contact">Contact</Link></li>
              <li><Link href="/privacy">Privacy</Link></li>
              <li><Link href="/changelog">What&apos;s new</Link></li>
              <li><Link href="/status">Status</Link></li>
            </ul>
          </details>
          <details className="footer-more footer-section" open>
            <summary className="footer-title">More</summary>
            <ul className="footer-links">
              <FeedbackLinks />
              {PROJECT_LINKS.map(link => (
                <li key={link.key}><a href={link.href} target="_blank" rel="noopener noreferrer">JIIT Toppers on {link.label} ↗</a></li>
              ))}
              <li><a href={OWNER.portfolio} target="_blank" rel="noopener noreferrer">Builder&apos;s portfolio ↗</a></li>
            </ul>
          </details>
        </div>
        <div className="footer-bottom">
          <span>© {year} JIIT Toppers. Student-led and independent.</span>
          <span>Community content is moderated and labelled. Your portal password is never stored.</span>
        </div>
      </div>
    </footer>
  );
}

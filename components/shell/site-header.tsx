'use client';

import { AnimatePresence, motion } from 'motion/react';
import { Bell, LayoutDashboard, LifeBuoy, LogIn, LogOut, Menu as MenuIcon, Search, Settings, Shield, ShieldCheck, UserRound, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { ShellViewer } from '@/lib/auth/viewer';
import { dashboardNav, primaryNav, navGroups } from '@/lib/site/nav';
import { Menu } from '@/components/ui/interactive';
import { initials } from '@/components/ui/display';
import dynamic from 'next/dynamic';
import { NavGroups } from '@/components/shell/nav-groups';
import { NavIcon } from './nav-icon';
import { ThemeSelector, ThemeToggle } from './theme';
import { HeaderGetApp } from './app-install';

// The command palette is opened by few visitors, so its code loads on intent
// (hovering or focusing Search) instead of with every page.
const loadPalette = () => import('./command-palette').then(mod => mod.CommandPalette);
const CommandPalette = dynamic(loadPalette);

function isActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function useUnreadCount(enabled: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const response = await fetch('/api/notifications?countOnly=1', { cache: 'no-store' });
        if (!response.ok) return;
        const data = (await response.json()) as { unread?: number };
        if (alive && typeof data.unread === 'number') setCount(data.unread);
      } catch {
        // Offline or database unavailable: keep the last known count.
      }
    };
    void load();
    const timer = window.setInterval(load, 60_000);
    const onRead = () => void load();
    window.addEventListener('jt-notifications-changed', onRead);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener('jt-notifications-changed', onRead);
    };
  }, [enabled]);
  return count;
}

export function SiteHeader({ viewer }: { viewer: ShellViewer }) {
  const pathname = usePathname() ?? '/';
  const [scrolled, setScrolled] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteUsed, setPaletteUsed] = useState(false);
  const drawerRef = useRef<HTMLElement | null>(null);
  if (paletteOpen && !paletteUsed) setPaletteUsed(true);
  const signedIn = viewer.state === 'signed-in';
  const unread = useUnreadCount(signedIn && Boolean(viewer.userId));

  // Close the drawer whenever the route changes.
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setDrawerOpen(false);
  }

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    const overflow = document.body.style.overflow;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = 'hidden';
    const drawer = drawerRef.current;
    const focusable = () => Array.from(drawer?.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])') ?? []);
    focusable()[0]?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDrawerOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', onKey);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [drawerOpen]);

  const accountLabel = viewer.name || viewer.email || 'Account';

  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <header className="site-header" data-scrolled={scrolled}>
        <div className="container site-header-inner">
          <Link href="/" className="brand" aria-label="JIIT Toppers home">
            <span className="brand-mark" aria-hidden="true">JT</span>
            <span className="brand-name">JIIT Toppers<small>Student workspace</small></span>
          </Link>

          <NavGroups pathname={pathname} />

          <div className="header-actions">
            <button type="button" className="search-trigger" onClick={() => setPaletteOpen(true)} onPointerEnter={() => void loadPalette()} onFocus={() => void loadPalette()} aria-label="Search pages and actions" title="Search">
              <Search size={16} aria-hidden="true" />
              <span className="search-label">Search</span>
            </button>
            <HeaderGetApp />
            <Link href="/contact" className="icon-btn header-support" aria-label="Report a problem or get help" title="Report a problem">
              <LifeBuoy size={17} aria-hidden="true" />
            </Link>
            <ThemeToggle />
            {signedIn ? (
              <>
                <Link href="/notifications" className="icon-btn" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}>
                  <Bell size={17} aria-hidden="true" />
                  {unread > 0 && <span className="icon-btn-dot" aria-hidden="true">{unread > 9 ? '9+' : unread}</span>}
                </Link>
                <Menu label="Account menu" trigger={<span className="avatar avatar-sm" aria-hidden="true">{initials(accountLabel)}</span>}>
                  <div className="menu-label truncate">{viewer.email ?? 'Signed in'}</div>
                  {viewer.college && <div className="menu-label"><span className="badge badge-accent"><ShieldCheck size={12} aria-hidden="true" /> JIIT verified</span></div>}
                  <Link role="menuitem" className="menu-item" href="/dashboard"><LayoutDashboard size={16} aria-hidden="true" /> Dashboard</Link>
                  <Link role="menuitem" className="menu-item" href="/account"><UserRound size={16} aria-hidden="true" /> Profile</Link>
                  <Link role="menuitem" className="menu-item" href="/settings"><Settings size={16} aria-hidden="true" /> Settings</Link>
                  {viewer.role === 'ADMIN' || viewer.role === 'MODERATOR' ? (
                    <Link role="menuitem" className="menu-item" href="/admin"><Shield size={16} aria-hidden="true" /> Moderation</Link>
                  ) : null}
                  <div className="menu-sep" />
                  <form action="/auth/sign-out" method="post">
                    <button role="menuitem" type="submit" className="menu-item is-danger"><LogOut size={16} aria-hidden="true" /> Sign out</button>
                  </form>
                </Menu>
              </>
            ) : (
              <Link href="/sign-in" className="btn btn-primary btn-sm">
                <LogIn size={15} aria-hidden="true" />
                <span className="header-account-label">Sign in</span>
              </Link>
            )}
            <button
              type="button"
              className="icon-btn mobile-toggle"
              aria-label="Open navigation menu"
              aria-expanded={drawerOpen}
              aria-controls="mobile-drawer"
              onClick={() => setDrawerOpen(true)}
            >
              <MenuIcon size={18} />
            </button>
          </div>
        </div>
      </header>

      <AnimatePresence>
        {drawerOpen && (
          <>
            <motion.div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
            <motion.aside
              id="mobile-drawer"
              className="drawer"
              ref={drawerRef}
              role="dialog"
              aria-modal="true"
              aria-label="Navigation"
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', stiffness: 360, damping: 38 }}
            >
              <div className="drawer-head">
                <span className="brand"><span className="brand-mark" aria-hidden="true">JT</span> JIIT Toppers</span>
                <button type="button" className="icon-btn" onClick={() => setDrawerOpen(false)} aria-label="Close navigation menu" autoFocus>
                  <X size={18} />
                </button>
              </div>
              <nav className="drawer-nav" aria-label="Mobile">
                {[{ id: 'today', label: 'Today', items: [dashboardNav] }, ...navGroups].map((group, g) => (
                  <div key={group.id} className="drawer-group">
                    <p className="drawer-group-label">{group.label}</p>
                    {group.items.map((item, index) => (
                      <motion.div key={item.href} initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.03 * (g * 3 + index) + 0.05 }}>
                        <Link href={item.href} className="drawer-link" aria-current={isActive(pathname, item.href) ? 'page' : undefined}>
                          <span className="drawer-link-icon"><NavIcon name={item.icon} size={18} /></span>
                          <span>{item.label}<small>{item.description}</small></span>
                        </Link>
                      </motion.div>
                    ))}
                  </div>
                ))}
                <div className="drawer-group">
                  <p className="drawer-group-label">Help</p>
                  <Link href="/contact" className="drawer-link" aria-current={isActive(pathname, '/contact') ? 'page' : undefined}>
                    <span className="drawer-link-icon"><LifeBuoy size={18} aria-hidden="true" /></span>
                    <span>Contact<small>Report a problem, send feedback or ask for help</small></span>
                  </Link>
                </div>
                {signedIn && (
                  <div className="drawer-group">
                    <p className="drawer-group-label">Your account</p>
                    <Link href="/account" className="drawer-link" aria-current={isActive(pathname, '/account') ? 'page' : undefined}>
                      <span className="drawer-link-icon"><UserRound size={18} aria-hidden="true" /></span>
                      <span>Profile<small>Your student details</small></span>
                    </Link>
                    <Link href="/notifications" className="drawer-link" aria-current={isActive(pathname, '/notifications') ? 'page' : undefined}>
                      <span className="drawer-link-icon"><Bell size={18} aria-hidden="true" /></span>
                      <span>Notifications<small>{unread ? `${unread} unread` : 'Your updates'}</small></span>
                    </Link>
                  </div>
                )}
              </nav>
              <div className="drawer-preferences">
                <span className="drawer-group-label">Appearance</span>
                <ThemeSelector />
              </div>
              <div className="drawer-foot">
                {signedIn ? (
                  <>
                    <Link className="btn btn-secondary btn-block" href="/settings"><Settings size={16} aria-hidden="true" /> Settings</Link>
                    <form action="/auth/sign-out" method="post"><button className="btn btn-ghost btn-block" type="submit"><LogOut size={16} aria-hidden="true" /> Sign out</button></form>
                  </>
                ) : (
                  <Link className="btn btn-brand btn-block" href="/sign-in"><LogIn size={16} aria-hidden="true" /> Sign in</Link>
                )}
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      <nav className="tabbar" aria-label="Quick navigation">
        {[dashboardNav, ...primaryNav.filter(item => ['/portal', '/timetable', '/mess'].includes(item.href))].map(item => {
          const active = isActive(pathname, item.href);
          return (
            <Link key={item.href} href={item.href} aria-current={active ? 'page' : undefined}>
              {active && <motion.span layoutId="tabbar-indicator" className="tabbar-indicator" transition={{ type: 'spring', stiffness: 420, damping: 36 }} />}
              <NavIcon name={item.icon} size={19} />
              <span>{item.label === 'Mess menu' ? 'Mess' : item.label === 'Study Vault' ? 'Vault' : item.label}</span>
            </Link>
          );
        })}
        <a href="#mobile-drawer" onClick={event => { event.preventDefault(); setDrawerOpen(true); }} aria-label="More sections">
          <MenuIcon size={19} aria-hidden="true" />
          <span>More</span>
        </a>
      </nav>

      {paletteUsed && <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />}
    </>
  );
}

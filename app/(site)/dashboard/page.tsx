import type { Metadata } from 'next';
import { AcademicSnapshot, AttendanceRisk } from '@/components/dashboard/live-snapshot';
import Link from 'next/link';
import type { ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  BriefcaseBusiness,
  CalendarClock,
  GraduationCap,
  ListTodo,
  Megaphone,
  MessagesSquare,
  Sparkles,
} from 'lucide-react';
import { CustomizeDashboard, type WidgetMeta } from '@/components/dashboard/customize-dashboard';
import { LocalExamsWidget, LocalTasksWidget } from '@/components/dashboard/local-widgets';
import { ViewerGate } from '@/components/shell/viewer-gate';
import { TodayBoard } from '@/components/today/today-board';
import { GetAndroidApp } from '@/components/shell/app-install';
import { loadMessMenus } from '@/lib/server/mess';
import { weekStartOf } from '@/lib/mess/mess.mjs';
import { DailyBrief } from '@/components/automation/daily-brief';
import { WeeklySummaryCard } from '@/components/automation/weekly-summary-card';
import { ClassroomPanel } from '@/components/classroom/classroom-panel';
import { classroomConfig } from '@/lib/server/classroom';
import { ProgressRing, Stat, formatDate, timeAgo } from '@/components/ui/display';
import { Reveal } from '@/components/ui/motion';
import { getViewer } from '@/lib/auth/viewer';
import { isDatabaseConfigured, prisma } from '@/lib/prisma';
import { loadAcademicSummary } from '@/lib/server/academics';
import { quickActions } from '@/lib/site/nav';
import { DASHBOARD_WIDGETS } from '@/lib/validation/platform.mjs';

export const metadata: Metadata = { title: 'Dashboard' };
export const dynamic = 'force-dynamic';

type WidgetId = (typeof DASHBOARD_WIDGETS)[number];

const WIDGETS: (WidgetMeta & { id: WidgetId })[] = [
  { id: 'academics', label: 'Academic snapshot', description: 'CGPA, latest SGPA and trend' },
  { id: 'attendance', label: 'Attendance risk', description: 'Subjects below the 75% target' },
  { id: 'exams', label: 'Upcoming exams', description: 'Countdowns from your exam planner' },
  { id: 'tasks', label: 'Study tasks', description: 'Progress on your revision plan' },
  { id: 'applications', label: 'Applications', description: 'Your placement pipeline' },
  { id: 'community', label: 'Community', description: 'Your threads and unread notifications' },
  { id: 'announcements', label: 'Announcements', description: 'Latest verified campus notices' },
  { id: 'quick-links', label: 'Quick actions', description: 'Shortcuts to common tasks' },
];
const DEFAULT_LAYOUT: WidgetId[] = WIDGETS.map(widget => widget.id);

function greeting() {
  const hour = Number(new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

async function safe<T>(query: () => Promise<T>, fallback: T): Promise<T> {
  if (!isDatabaseConfigured()) return fallback;
  try {
    return await query();
  } catch {
    return fallback;
  }
}

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ classroom?: string }> }) {
  const [viewer, { classroom }, menus] = await Promise.all([getViewer(), searchParams, loadMessMenus(weekStartOf())]);
  const user = viewer.user;

  const [preference, summary, applicationStatusCounts, nextDeadline, myThreads, unread, announcements] = user
    ? await Promise.all([
      safe(() => prisma.userPreference.findUnique({ where: { userId: user.id }, select: { dashboardWidgets: true } }), null),
      loadAcademicSummary(user.id),
      safe(() => prisma.jobApplication.groupBy({ by: ['status'], where: { userId: user.id }, _count: { _all: true } }), []),
      safe(() => prisma.jobApplication.findFirst({
        where: {
          userId: user.id,
          deadline: { gte: new Date() },
          status: { notIn: ['REJECTED', 'WITHDRAWN', 'OFFER'] },
        },
        orderBy: { deadline: 'asc' },
        select: { company: true, role: true, deadline: true },
      }), null),
      safe(() => prisma.discussion.findMany({ where: { authorId: user.id }, orderBy: { lastActivityAt: 'desc' }, take: 3, select: { id: true, title: true, lastActivityAt: true, _count: { select: { replies: true } }, acceptedReplyId: true } }), []),
      safe(() => prisma.notification.count({ where: { userId: user.id, readAt: null } }), 0),
      safe(() => prisma.announcement.findMany({ where: { status: 'PUBLISHED' }, orderBy: { publishedAt: 'desc' }, take: 3, select: { id: true, title: true, publishedAt: true, trust: true } }), []),
    ])
    : [null, null, [], null, [], 0, await safe(() => prisma.announcement.findMany({ where: { status: 'PUBLISHED' }, orderBy: { publishedAt: 'desc' }, take: 3, select: { id: true, title: true, publishedAt: true, trust: true } }), [])];

  const saved = (preference?.dashboardWidgets ?? []).filter((id): id is WidgetId => (DASHBOARD_WIDGETS as readonly string[]).includes(id));
  const SIGNED_OUT_LAYOUT: WidgetId[] = ['exams', 'tasks', 'announcements', 'quick-links'];
  const layout = !user ? SIGNED_OUT_LAYOUT : saved.length ? saved : DEFAULT_LAYOUT;
  const firstName = user?.name?.split(' ')[0];

  const countForStatus = (status: string) => applicationStatusCounts.find(item => item.status === status)?._count._all ?? 0;
  const totalApplications = applicationStatusCounts.reduce((total, item) => total + item._count._all, 0);
  const open = totalApplications - countForStatus('REJECTED') - countForStatus('WITHDRAWN') - countForStatus('OFFER');
  const offers = countForStatus('OFFER');
  const interviews = countForStatus('INTERVIEW') + countForStatus('ONLINE_ASSESSMENT');

  const widgets: Record<WidgetId, { span: string; node: ReactNode }> = {
    academics: {
      span: 'w-6',
      node: (
        <Widget title="Academic snapshot" icon={<GraduationCap size={18} />} href="/academics" cta="Open academics">
          <AcademicSnapshot fallback={!user ? <SignedOutHint /> : !summary ? <p className="muted small">Records are temporarily unavailable.</p> : summary.terms.length === 0 ? (
            <div className="stack stack-sm"><p className="muted small">Add your first semester to see your CGPA and trend.</p><Link className="btn btn-soft btn-sm" style={{ justifySelf: 'start' }} href="/academics?tab=records">Add a semester</Link></div>
          ) : (
            <div className="grid grid-2">
              <Stat label="CGPA" value={summary.cgpa?.toFixed(2) ?? '—'} hint={`${summary.gradedCredits} credits`} />
              <Stat label={`SGPA · ${summary.latestTerm?.label}`} value={summary.latestTerm?.sgpa?.toFixed(2) ?? '—'} hint={<Link href="/academics?tab=forecast">Forecast next SGPA →</Link>} />
            </div>
          )} />
        </Widget>
      ),
    },
    attendance: {
      span: 'w-6',
      node: (
        <Widget title="Attendance risk" icon={<AlertTriangle size={18} />} href="/timetable#leave" cta="Plan a day off">
          <AttendanceRisk fallback={!user ? <SignedOutHint /> : !summary?.latestTerm ? <p className="muted small">Save attendance snapshots to track your 75% target.</p> : (
            <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
              <ProgressRing value={summary.latestTerm.attendancePercent ?? 0} size={76} stroke={8} label="Overall attendance">
                <strong>{summary.latestTerm.attendancePercent !== null ? `${Math.round(summary.latestTerm.attendancePercent)}%` : '—'}</strong>
              </ProgressRing>
              {summary.atRisk.length ? (
                <ul className="list" style={{ flex: 1 }}>
                  {summary.atRisk.slice(0, 4).map(subject => (
                    <li key={subject.id} className="list-item">
                      <div className="list-item-body"><div className="list-item-title">{subject.code}</div><div className="list-item-meta truncate">{subject.name}</div></div>
                      <span className="badge badge-warm">{subject.attendancePercent?.toFixed(1)}%</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="small" style={{ flex: 1 }}><strong className="text-success">All subjects on track.</strong> <span className="muted">Every subject with a snapshot meets its target.</span></p>}
            </div>
          )} />
        </Widget>
      ),
    },
    exams: {
      span: 'w-6',
      node: <Widget title="Upcoming exams" icon={<CalendarClock size={18} />} href="/exams" cta="Open exam planner"><LocalExamsWidget /></Widget>,
    },
    tasks: {
      span: 'w-6',
      node: <Widget title="Study tasks" icon={<ListTodo size={18} />} href="/exams?tab=study" cta="Open study plan"><LocalTasksWidget /></Widget>,
    },
    applications: {
      span: 'w-6',
      node: (
        <Widget title="Applications" icon={<BriefcaseBusiness size={18} />} href="/careers?tab=applications" cta="Open tracker">
          {!user ? <SignedOutHint /> : totalApplications === 0 ? (
            <div className="stack stack-sm"><p className="muted small">Track internships and jobs from wishlist to offer.</p><Link className="btn btn-soft btn-sm" style={{ justifySelf: 'start' }} href="/careers?tab=applications">Add an application</Link></div>
          ) : (
            <div className="stack stack-sm">
              <div className="grid grid-3">
                <Stat label="Active" value={open} />
                <Stat label="Interviews" value={interviews} />
                <Stat label="Offers" value={offers} />
              </div>
              {nextDeadline && <p className="small"><span className="badge badge-warm">Next deadline</span> {nextDeadline.company}, {nextDeadline.role} · {formatDate(nextDeadline.deadline)}</p>}
            </div>
          )}
        </Widget>
      ),
    },
    community: {
      span: 'w-6',
      node: (
        <Widget title="Community" icon={<MessagesSquare size={18} />} href="/community" cta="Browse discussions">
          {!user ? <SignedOutHint /> : (
            <div className="stack stack-sm">
              <Link href="/notifications" className="row small" style={{ textDecoration: 'none' }}><Bell size={15} aria-hidden="true" /> {unread ? <><strong>{unread}</strong> unread notification{unread === 1 ? '' : 's'}</> : 'No unread notifications'}</Link>
              {myThreads.length ? (
                <ul className="list">
                  {myThreads.map(thread => (
                    <li key={thread.id} className="list-item">
                      <div className="list-item-body">
                        <Link href={`/community/${thread.id}`} className="list-item-title truncate" style={{ display: 'block' }}>{thread.title}</Link>
                        <div className="list-item-meta">{thread._count.replies} repl{thread._count.replies === 1 ? 'y' : 'ies'} · active {timeAgo(thread.lastActivityAt)}{thread.acceptedReplyId ? ' · answered' : ''}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <p className="muted small">You haven&apos;t started a thread yet. <Link href="/community/new">Ask a question</Link></p>}
            </div>
          )}
        </Widget>
      ),
    },
    announcements: {
      span: 'w-6',
      node: (
        <Widget title="Announcements" icon={<Megaphone size={18} />} href="/campus" cta="All campus updates">
          {announcements.length ? (
            <ul className="list">
              {announcements.map(item => (
                <li key={item.id} className="list-item">
                  <div className="list-item-body">
                    <Link href={`/campus#announcement-${item.id}`} className="list-item-title truncate" style={{ display: 'block' }}>{item.title}</Link>
                    <div className="list-item-meta">{item.publishedAt ? formatDate(item.publishedAt) : 'Draft'}</div>
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className="muted small">No announcements have been published yet. Official notices are always on <a href="https://www.jiit.ac.in/latest-announcements" target="_blank" rel="noopener noreferrer">jiit.ac.in</a>.</p>}
        </Widget>
      ),
    },
    'quick-links': {
      span: 'w-6',
      node: (
        <Widget title="Quick actions" icon={<Sparkles size={18} />}>
          <div className="row dashboard-quick-actions" style={{ gap: 8 }}>
            {quickActions.slice(0, 8).map(action => <Link key={action.label} href={action.href} className="chip">{action.label}</Link>)}
          </div>
        </Widget>
      ),
    },
  };

  return (
    <div className="container stack stack-lg">
      <div className="tb-hello">
        <p className="tb-hello-text"><span className="muted">{greeting()},</span> <strong>{firstName ?? 'there'}</strong></p>
        <div className="row tb-hello-actions" style={{ gap: 8 }}>
          <GetAndroidApp compact />
          {user && <CustomizeDashboard widgets={WIDGETS} active={layout} />}
        </div>
      </div>

      <TodayBoard menus={menus} />

      <DailyBrief />
      <WeeklySummaryCard />

      {!user && <ViewerGate viewer={viewer} next="/dashboard" feature="dashboard widgets" />}

      {user && (!user.branch || !user.currentSemester) && (
        <div className="notice" role="status">
          <div className="row" style={{ justifyContent: 'space-between', gap: 12, width: '100%' }}>
            <p className="small" style={{ margin: 0 }}><strong>Add your branch and semester</strong> so Study Vault, Exams and Topper open on your own subjects.</p>
            <Link href="/account" className="btn btn-soft btn-sm">Add them</Link>
          </div>
        </div>
      )}

      {user && classroomConfig() && <ClassroomPanel notice={classroom} compact />}

      <div className="dash-grid">
        {layout.map((id, index) => (
          <Reveal key={id} className={widgets[id].span} delay={Math.min(index, 6) * 0.04}>{widgets[id].node}</Reveal>
        ))}
      </div>
    </div>
  );
}

function Widget({ title, icon, href, cta, children }: { title: string; icon: ReactNode; href?: string; cta?: string; children: ReactNode }) {
  return (
    <section className="card stack" style={{ height: '100%' }} aria-label={title}>
      <div className="widget-head">
        <h2><span aria-hidden="true" style={{ display: 'inline-flex' }}>{icon}</span>{title}</h2>
        {href && cta && <Link href={href} className="link-arrow small">{cta} <ArrowRight size={14} aria-hidden="true" /></Link>}
      </div>
      {children}
    </section>
  );
}

function SignedOutHint() {
  return <p className="muted small"><Link href="/sign-in?next=/dashboard">Sign in</Link> to see this widget.</p>;
}

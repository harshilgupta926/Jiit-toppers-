'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useConfirm } from '@/components/ui/confirm';
import { Dialog } from '@/components/ui/dialog';
import { Pagination, usePaged } from '@/components/ui/interactive';
import { toDrivePreviewUrl } from '@/lib/drive-preview.mjs';
import { STUDY_CATALOG } from '@/lib/study/catalog.mjs';
import { useLocalStorageState } from '@/lib/use-local-storage';
import { messageFor, request } from '@/lib/client/request';

/** Resources the student saved for later, kept on the device and synced with their account. */
const SAVED_KEY = 'jiit-toppers:vault-saved:v1';
const isIdList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 500 && v.every(x => typeof x === 'string');

type ResourceStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'REMOVED';
type ResourceLinkInput = { title: string; url: string };
type ResourceFile = {
  id: string;
  title: string;
  originalName: string | null;
  status: ResourceStatus;
  duplicateFlag: boolean;
  rejectionNote: string | null;
  sourceUrl: string | null;
  reports?: { id: string; reason: string; reporter: { name: string | null } | null }[];
};
type Submission = {
  id: string;
  subjectName: string;
  semester: number;
  category: string;
  createdAt: string;
  uploader: { name: string | null };
  resources: ResourceFile[];
};
type Snapshot = { submissions: Submission[]; isAdmin: boolean; pendingReports: number };

const CATEGORIES = [
  ['NOTE', 'Notes'], ['PYQ', 'Previous-year papers'], ['ASSIGNMENT', 'Assignments'],
  ['LAB', 'Lab files'], ['TUTORIAL', 'Tutorials'], ['BOOK', 'Books'],
  ['CHEAT_SHEET', 'Cheat sheets'], ['OTHER', 'Other'],
];

function isGoogleDriveUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && ['drive.google.com', 'docs.google.com'].includes(url.hostname.toLowerCase())
      && !url.username && !url.password && (!url.port || url.port === '443');
  } catch {
    return false;
  }
}

/** view="browse" lists approved resources (and admin queues); view="submit" shows the submission form. */
export function ResourceLibrary({ view = 'browse', initialCategory = 'ALL', initialQuery = '' }: { view?: 'browse' | 'submit'; initialCategory?: string; initialQuery?: string }) {
  const confirm = useConfirm();
  const [snapshot, setSnapshot] = useState<Snapshot>({ submissions: [], isAdmin: false, pendingReports: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [links, setLinks] = useState<ResourceLinkInput[]>([{ title: '', url: '' }]);
  const [semester, setSemester] = useState('1');
  const [subjectName, setSubjectName] = useState('');
  const [category, setCategory] = useState(initialCategory === 'ALL' ? 'NOTE' : initialCategory);
  const [submitting, setSubmitting] = useState(false);
  const [tab, setTab] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'REPORTS'>('PENDING');
  const [reportingId, setReportingId] = useState('');
  const [reportReason, setReportReason] = useState('');
  const [resourceQuery, setResourceQuery] = useState(initialQuery);
  const [semesterFilter, setSemesterFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState(initialCategory);
  const [preview, setPreview] = useState<{ title: string; src: string; href: string } | null>(null);
  const [saved, setSaved] = useLocalStorageState<string[]>(SAVED_KEY, [], isIdList);
  const [savedOnly, setSavedOnly] = useState(false);
  const toggleSaved = (id: string) => setSaved(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [id, ...prev].slice(0, 500)));

  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/resources', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error === 'AUTH_REQUIRED' ? 'Sign in to access the resource library.' : data.error || 'Could not load resources.');
      setSnapshot(data as Snapshot);
      setError('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load resources.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => refresh());
  }, [refresh]);

  const visibleSubmissions = useMemo(() => {
    const query = resourceQuery.trim().toLowerCase();
    return snapshot.submissions
      .filter(group => (semesterFilter === 'ALL' || String(group.semester) === semesterFilter)
        && (categoryFilter === 'ALL' || group.category === categoryFilter)
        && (!query || group.subjectName.toLowerCase().includes(query)
          || group.resources.some(resource => resource.title.toLowerCase().includes(query))))
      .map(group => ({
        ...group,
        resources: group.resources.filter(resource =>
          snapshot.isAdmin && tab === 'REPORTS'
            ? Boolean(resource.reports?.length)
            : resource.status === (snapshot.isAdmin ? tab : 'APPROVED'))
          .filter(resource => !savedOnly || saved.includes(resource.id)),
      }))
      .filter(group => group.resources.length > 0);
  }, [snapshot.submissions, snapshot.isAdmin, tab, resourceQuery, semesterFilter, categoryFilter, savedOnly, saved]);

  const paged = usePaged(visibleSubmissions, 8, [tab, resourceQuery, semesterFilter, categoryFilter].join('|'));

  function showNotice(message: string) {
    setNotice(message);
    window.setTimeout(() => setNotice(current => current === message ? '' : current), 4000);
  }

  function updateLink(index: number, field: keyof ResourceLinkInput, value: string) {
    setLinks(current => current.map((link, linkIndex) => linkIndex === index ? { ...link, [field]: value } : link));
  }

  function addLink() {
    if (links.length < 30) setLinks(current => [...current, { title: '', url: '' }]);
  }

  function removeLink(index: number) {
    setLinks(current => current.length === 1 ? [{ title: '', url: '' }] : current.filter((_, linkIndex) => linkIndex !== index));
  }

  async function submitLinks(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!subjectName.trim() || !links.length) return;
    const invalidLink = links.find(link => !link.title.trim() || !isGoogleDriveUrl(link.url.trim()));
    if (invalidLink) {
      setError('Add a title and a valid HTTPS Google Drive or Google Docs link for every resource.');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const response = await fetch('/api/resources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          semester: Number(semester),
          subjectName: subjectName.trim(),
          category,
          links: links.map(link => ({ title: link.title.trim(), url: link.url.trim() })),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Submission failed.');
      setLinks([{ title: '', url: '' }]);
      setSubjectName('');
      showNotice('Google Drive links submitted. They will appear after admin approval.');
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Submission failed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function moderate(resourceId: string, action: 'APPROVE' | 'REJECT' | 'REMOVE') {
    let rejectionNote = '';
    if (action === 'REJECT' || action === 'REMOVE') {
      const answer = await confirm({
        title: action === 'REJECT' ? 'Reject this submission?' : 'Remove this resource?',
        description: action === 'REJECT' ? 'The student will see that it was not approved.' : 'It will no longer be visible in the vault.',
        confirmLabel: action === 'REJECT' ? 'Reject' : 'Remove',
        tone: 'danger',
        requireReason: action === 'REJECT' ? { label: 'Reason (optional)', optional: true, maxLength: 500 } : undefined,
      });
      if (!answer.confirmed) return;
      rejectionNote = answer.reason;
    }
    const response = await request('/api/resources/' + encodeURIComponent(resourceId), { method: 'PATCH', body: { action, rejectionNote } });
    if (!response.ok) { setError(response.message ?? messageFor(response)); return; }
    showNotice(action === 'APPROVE' ? 'Resource approved.' : action === 'REJECT' ? 'Resource rejected.' : 'Resource removed.');
    await refresh();
  }

  async function editTitle(resource: ResourceFile) {
    const answer = await confirm({ title: 'Edit resource title', confirmLabel: 'Save title', requireReason: { label: 'Title', initialValue: resource.title, maxLength: 160 } });
    const title = answer.reason.trim();
    if (!answer.confirmed || !title || title === resource.title) return;
    const response = await request('/api/resources/' + encodeURIComponent(resource.id), { method: 'PATCH', body: { action: 'UPDATE_TITLE', title } });
    if (!response.ok) { setError(response.status ? 'Could not update resource title.' : messageFor(response)); return; }
    showNotice('Resource title updated.');
    await refresh();
  }

  async function deleteResource(resource: ResourceFile) {
    const answer = await confirm({ title: 'Delete this resource link?', description: 'This permanently removes it from the vault. This cannot be undone.', confirmLabel: 'Delete', tone: 'danger' });
    if (!answer.confirmed) return;
    const response = await request('/api/resources/' + encodeURIComponent(resource.id), { method: 'DELETE' });
    if (!response.ok) { setError(response.status ? 'Could not delete resource.' : messageFor(response)); return; }
    showNotice('Resource deleted.');
    await refresh();
  }

  async function reportResource(resourceId: string) {
    const response = await request('/api/resources/' + encodeURIComponent(resourceId) + '/report', { method: 'POST', body: { reason: reportReason } });
    if (!response.ok) { setError(response.message ?? messageFor(response)); return; }
    setReportingId('');
    setReportReason('');
    showNotice('Report sent to admins.');
    await refresh();
  }

  async function resolveReport(resourceId: string, reportId: string) {
    const response = await request('/api/resources/' + encodeURIComponent(resourceId), { method: 'PATCH', body: { action: 'RESOLVE_REPORT', reportId } });
    if (!response.ok) { setError(response.status ? 'Could not resolve report.' : messageFor(response)); return; }
    showNotice('Report marked as reviewed.');
    await refresh();
  }

  if (error === 'Sign in to access the resource library.') {
    return <section className="jt-source-panel"><h2>Sign in to access Study Vault</h2><p>Sign in to browse, submit and report academic resources.</p><Link className="jt-primary jt-link-button" href="/sign-in">Sign in</Link></section>;
  }

  return <section className="jt-resource-library" aria-labelledby="resource-library-title" aria-busy={loading}>
    <div className="jt-source-heading">
      <div><span className="jt-kicker">COMMUNITY STUDY VAULT</span><h2 id="resource-library-title">Academic resources</h2></div>
      <p>Share Google Drive resources with classmates. Every link is checked by an admin before students can access it.</p>
    </div>

    {view === 'submit' && <form className="jt-card jt-resource-upload" onSubmit={submitLinks}>
      <h3>Submit resources</h3>
      <div className="jt-resource-form-grid">
        <label>Semester<select value={semester} onChange={event => setSemester(event.target.value)}>{Array.from({ length: 8 }, (_, index) => <option key={index + 1} value={index + 1}>Semester {index + 1}</option>)}</select></label>
        <label>Subject<input value={subjectName} onChange={event => setSubjectName(event.target.value)} maxLength={100} placeholder="Subject name or code" list="study-subjects" required /></label>
        <datalist id="study-subjects">{STUDY_CATALOG.filter(s => String(s.semester) === semester).map(s => <option key={s.code} value={s.name}>{s.code}</option>)}</datalist>
        <label>Category<select value={category} onChange={event => setCategory(event.target.value)}>{CATEGORIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      </div>

      <p className="jt-lead">Paste Google Drive or Google Docs links. Set sharing access to “Anyone with the link – Viewer” so classmates can open approved resources.</p>
      {links.map((link, index) => <div className="jt-resource-link-entry" key={index}>
        <div className="jt-resource-form-grid">
          <label>Resource title<input value={link.title} onChange={event => updateLink(index, 'title', event.target.value)} maxLength={180} placeholder="e.g. Unit 1 notes" required /></label>
          <label>Google Drive link<input type="url" value={link.url} onChange={event => updateLink(index, 'url', event.target.value)} maxLength={2048} placeholder="https://drive.google.com/..." required /></label>
        </div>
        {links.length > 1 && <button type="button" onClick={() => removeLink(index)}>Remove link</button>}
      </div>)}
      <p className="jt-resource-credit">Once a moderator approves it, everyone sees it under its semester and subject with your name from your <Link href="/account">profile</Link> as credit.</p>
      <div className="jt-resource-actions">
        <button type="button" onClick={addLink} disabled={links.length >= 30}>Add another link</button>
        <button className="jt-primary" type="submit" disabled={submitting || !subjectName.trim() || links.some(link => !link.title.trim() || !link.url.trim())}>{submitting ? 'Submitting…' : 'Submit for approval'}</button>
      </div>
    </form>}

    {view === 'submit' && notice && <p className="jt-resource-notice" role="status">{notice}</p>}
    {view === 'submit' && error && <p className="jt-resource-error" role="alert">{error}</p>}
    {view === 'browse' && <>
    <div className="jt-resource-filters">
      <input aria-label="Search resources" value={resourceQuery} onChange={event => setResourceQuery(event.target.value)} placeholder="Search subject or resource title" />
      <select aria-label="Filter by semester" value={semesterFilter} onChange={event => setSemesterFilter(event.target.value)}><option value="ALL">All semesters</option>{Array.from({ length: 8 }, (_, index) => <option key={index + 1} value={index + 1}>Semester {index + 1}</option>)}</select>
      <select aria-label="Filter by category" value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)}><option value="ALL">All categories</option>{CATEGORIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
      {!snapshot.isAdmin && <button type="button" aria-pressed={savedOnly} onClick={() => setSavedOnly(v => !v)}>{savedOnly ? 'Showing saved' : `Saved (${saved.length})`}</button>}
    </div>

    {snapshot.isAdmin && <div className="jt-resource-admin">
      <div className="jt-resource-tabs" role="tablist" aria-label="Admin resource filters">
        {(['PENDING', 'APPROVED', 'REJECTED', 'REPORTS'] as const).map(value => <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? 'active' : ''} onClick={() => setTab(value)}>{value === 'REPORTS' ? 'Reports (' + snapshot.pendingReports + ')' : value === 'PENDING' ? 'Pending (' + snapshot.submissions.reduce((count, group) => count + group.resources.filter(resource => resource.status === 'PENDING').length, 0) + ')' : value[0] + value.slice(1).toLowerCase()}</button>)}
      </div>
    </div>}

    {notice && <p className="jt-resource-notice" role="status">{notice}</p>}
    {error && <p className="jt-resource-error" role="alert">{error}</p>}
    {loading ? <div className="jt-resource-skeleton-list" role="status" aria-label="Loading resources"><span className="sr-only">Loading resources…</span>{[0, 1, 2].map(item => <div className="jt-card jt-resource-skeleton" key={item}><span /><span /><span /></div>)}</div> : visibleSubmissions.length === 0
      ? <div className="jt-card"><h3>{snapshot.isAdmin ? 'Nothing in this section yet' : 'No approved resources yet'}</h3><p>{snapshot.isAdmin ? 'New student submissions will appear here for review.' : 'Be the first to contribute useful study material.'}</p></div>
      : <div className="jt-resource-submissions">{paged.pageItems.map(group => <article className="jt-card jt-resource-submission" key={group.id}>
        <div className="jt-resource-group-head">
          <div><span className="jt-kicker">SEMESTER {group.semester} · {group.category.replace('_', ' ')}</span><h3>{group.subjectName}</h3></div>
          <span className="jt-pill">Uploaded by {group.uploader.name || 'JIIT Student'}</span>
        </div>
        <div className="jt-resource-file-list">{group.resources.map(resource => <div className="jt-resource-file" key={resource.id}>
          <div className="jt-resource-file-info">
            <strong>{resource.title}</strong>
            <span>{resource.status.toLowerCase()}{resource.duplicateFlag ? ' · possible duplicate' : ''}</span>
            {resource.rejectionNote && <small>{resource.rejectionNote}</small>}
            {resource.duplicateFlag && snapshot.isAdmin && <small className="jt-resource-warning">Possible duplicate — review before approval.</small>}
          </div>
          <div className="jt-resource-actions">
            {resource.sourceUrl && (resource.status === 'APPROVED' || snapshot.isAdmin) && <PreviewLinks title={resource.title} url={resource.sourceUrl} onPreview={setPreview} />}
            {snapshot.isAdmin && resource.status === 'PENDING' && <><button type="button" onClick={() => void moderate(resource.id, 'APPROVE')}>Approve</button><button type="button" onClick={() => void moderate(resource.id, 'REJECT')}>Reject</button></>}
            {snapshot.isAdmin && <><button type="button" onClick={() => void editTitle(resource)}>Edit title</button><button type="button" onClick={() => void deleteResource(resource)}>Delete</button></>}
            {!snapshot.isAdmin && resource.status === 'PENDING' && <button type="button" onClick={() => void deleteResource(resource)}>Delete</button>}
            {!snapshot.isAdmin && resource.status === 'APPROVED' && <button type="button" aria-pressed={saved.includes(resource.id)} onClick={() => toggleSaved(resource.id)}>{saved.includes(resource.id) ? 'Saved' : 'Save'}</button>}
            {!snapshot.isAdmin && resource.status === 'APPROVED' && <button type="button" onClick={() => { setReportingId(resource.id); setReportReason(''); }}>Report</button>}
          </div>
          {reportingId === resource.id && <div className="jt-resource-report-form"><label>Why are you reporting this resource?<textarea value={reportReason} onChange={event => setReportReason(event.target.value)} maxLength={300} placeholder="Incorrect content, duplicate, inappropriate link…" /></label><button type="button" disabled={reportReason.trim().length < 3} onClick={() => void reportResource(resource.id)}>Send report</button><button type="button" onClick={() => setReportingId('')}>Cancel</button></div>}
          {snapshot.isAdmin && resource.reports?.map(report => <div className="jt-resource-report" key={report.id}><span>Report by {report.reporter?.name || 'Student'}: {report.reason}</span><button type="button" onClick={() => void resolveReport(resource.id, report.id)}>Mark reviewed</button></div>)}
        </div>)}</div>
      </article>)}</div>}
    <Pagination page={paged.page} pageCount={paged.pageCount} onChange={paged.setPage} label="Resource pages" />
    </>}
    <Dialog open={Boolean(preview)} onClose={() => setPreview(null)} title={preview?.title ?? 'Preview'} size="lg" footer={preview ? <a className="btn btn-secondary" href={preview.href} target="_blank" rel="noopener noreferrer">Open in Google Drive</a> : null}>
      {preview && <iframe className="drive-frame" src={preview.src} title={'Preview of ' + preview.title} loading="lazy" sandbox="allow-scripts allow-same-origin allow-popups" referrerPolicy="no-referrer" />}
      <p className="tiny muted">If the preview is blank, the owner may not have shared it as “Anyone with the link”.</p>
    </Dialog>
  </section>;
}

function PreviewLinks({ title, url, onPreview }: { title: string; url: string; onPreview: (value: { title: string; src: string; href: string }) => void }) {
  const src = toDrivePreviewUrl(url);
  return <>
    {src && <button type="button" onClick={() => onPreview({ title, src, href: url })}>Preview</button>}
    <a href={url} target="_blank" rel="noopener noreferrer">Open in Drive</a>
  </>;
}

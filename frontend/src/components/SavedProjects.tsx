import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/authContext';
import { API_BASE_URL } from '../config';

export type ProjectRole = 'OWNER' | 'EDITOR' | 'VIEWER';
type MemberRole = Exclude<ProjectRole, 'OWNER'>;
type ProjectSummary = { id: string; label: string; source: string; createdAt: string; shareToken?: string | null; role: ProjectRole; ownerEmail?: string };
type Member = { id: string; email: string; role: MemberRole };
const shareUrl = (token: string) => `${window.location.origin}/shared/project/${token}`;
const roleLabel = (role: ProjectRole) => role === 'EDITOR' ? 'Editor' : role === 'VIEWER' ? 'Viewer' : 'Owner';
export type ProjectSnapshot = {
  id: string;
  files: { path: string; name: string; content: string; language: string; version?: number }[];
  metadata: { owner?: string; repo?: string; branch?: string; name?: string; totalFiles: number; returnedFiles: number; truncated: boolean; warning?: string };
  chat?: unknown;
  role?: ProjectRole;
};

function Collaborators({ projectId }: { projectId: string }) {
  const { apiFetch } = useAuth();
  const [members, setMembers] = useState<Member[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<MemberRole>('VIEWER');
  const [error, setError] = useState('');
  const [upgrade, setUpgrade] = useState(false);
  const [busy, setBusy] = useState(false);
  const call = useCallback(async (path = '', init?: RequestInit) => {
    const response = await apiFetch(`${API_BASE_URL}/api/projects/${projectId}/members${path}`, init);
    const data = await response.json();
    if (!response.ok) {
      setUpgrade(response.status === 402);
      throw new Error(data.error || 'Unable to update collaborators.');
    }
    return data;
  }, [apiFetch, projectId]);
  useEffect(() => {
    call().then(data => setMembers(data.members)).catch(failure => setError(failure instanceof Error ? failure.message : 'Unable to load collaborators.'));
  }, [call]);
  const run = async (path: string, init: RequestInit) => {
    setBusy(true);
    setError('');
    setUpgrade(false);
    try {
      await call(path, init);
      setMembers((await call()).members);
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to update collaborators.');
      return false;
    } finally { setBusy(false); }
  };
  const json = (method: string, body: object): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const roleSelect = (value: MemberRole, onChange: (next: MemberRole) => void, label: string) => (
    <select className="input" value={value} disabled={busy} aria-label={label} onChange={event => onChange(event.target.value as MemberRole)}>
      <option value="VIEWER">Viewer</option>
      <option value="EDITOR">Editor</option>
    </select>
  );
  return <div className="collaborators">
    <h3>Collaborators</h3>
    {members.length === 0 && <p className="muted">No collaborators yet.</p>}
    {members.map(member => <div className="status-row" key={member.id}>
      <div className="status-main">{member.email}</div>
      <div className="status-actions">
        {roleSelect(member.role, next => void run(`/${member.id}`, json('PATCH', { role: next })), `Role for ${member.email}`)}
        <button className="btn btn-ghost btn-sm" type="button" disabled={busy} onClick={() => void run(`/${member.id}`, { method: 'DELETE' })}>Remove</button>
      </div>
    </div>)}
    <form className="status-row" onSubmit={async event => {
      event.preventDefault();
      if (await run('', json('POST', { email, role }))) setEmail('');
    }}>
      <input className="input" type="email" required placeholder="teammate@example.com" aria-label="Collaborator email" value={email} onChange={event => setEmail(event.target.value)} />
      <div className="status-actions">
        {roleSelect(role, setRole, 'Role for new collaborator')}
        <button className="btn btn-primary btn-sm" type="submit" disabled={busy}>Invite</button>
      </div>
    </form>
    {error && <div className="error-banner" role="alert">{error}{upgrade && <Link className="btn btn-primary" to="/billing">View plans</Link>}</div>}
  </div>;
}

export default function SavedProjects({ revision, onOpen }: { revision: number; onOpen: (project: ProjectSnapshot) => void }) {
  const { apiFetch } = useAuth();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [managing, setManaging] = useState<string | null>(null);
  const load = useCallback(async (signal?: AbortSignal) => {
    const response = await apiFetch(`${API_BASE_URL}/api/projects`, { signal });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Unable to load projects.');
    setProjects(data.projects);
  }, [apiFetch]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch(failure => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Unable to load projects.');
    });
    return () => controller.abort();
  }, [load, revision]);
  const act = async (project: ProjectSummary, action: 'open' | 'delete' | 'share' | 'revoke') => {
    if (action === 'delete' && !window.confirm(`Remove saved project "${project.label}"? This frees a project slot.`)) return;
    setBusy(project.id);
    setError('');
    try {
      const sharing = action === 'share' || action === 'revoke';
      const response = await apiFetch(`${API_BASE_URL}/api/projects/${project.id}${sharing ? '/share' : ''}`, {
        method: action === 'open' ? 'GET' : action === 'share' ? 'POST' : 'DELETE',
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Unable to access project.');
      if (action === 'open') onOpen(data.project);
      else await load();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Unable to access project.'); }
    finally { setBusy(null); }
  };
  const owned = projects.filter(project => project.role === 'OWNER');
  const shared = projects.filter(project => project.role !== 'OWNER');
  const openButton = (project: ProjectSummary) =>
    <button className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void act(project, 'open')}>Open</button>;
  return <section className="card">
    <h2>Saved projects</h2><p className="muted">Repository and ZIP imports are saved to your account. Removing a project frees a slot.</p>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {shared.length > 0 && <h3>Owned</h3>}
    {owned.length === 0 && !error && <p className="muted">No saved projects yet.</p>}
    <div className="status-list">{owned.map(project => <div key={project.id}><div className="status-row">
      <div className="status-main"><div>{project.label}</div><span className="muted">{new Date(project.createdAt).toLocaleString()}</span>
        {project.shareToken && <span className="muted">{shareUrl(project.shareToken)}</span>}</div>
      <div className="status-actions">
        {openButton(project)}
        <button className="btn btn-ghost btn-sm" aria-expanded={managing === project.id} onClick={() => setManaging(managing === project.id ? null : project.id)}>Collaborators</button>
        {project.shareToken ? <>
          <button className="btn btn-ghost btn-sm" onClick={() => navigator.clipboard.writeText(shareUrl(project.shareToken ?? '')).catch(() => setError('Unable to copy link.'))}>Copy link</button>
          <button className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act(project, 'revoke')}>Revoke</button>
        </> : <button className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act(project, 'share')}>Share</button>}
        <button className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act(project, 'delete')}>{busy === project.id ? 'Working...' : 'Remove'}</button>
      </div>
    </div>{managing === project.id && <Collaborators projectId={project.id} />}</div>)}</div>
    {shared.length > 0 && <>
      <h3>Shared with me</h3>
      <div className="status-list">{shared.map(project => <div className="status-row" key={project.id}>
        <div className="status-main"><div>{project.label} <span className="pill">{roleLabel(project.role)}</span></div>
          <span className="muted">Owned by {project.ownerEmail}</span></div>
        <div className="status-actions">{openButton(project)}</div>
      </div>)}</div>
    </>}
  </section>;
}

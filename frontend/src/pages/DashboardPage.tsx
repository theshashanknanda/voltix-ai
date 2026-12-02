import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { DragEvent, ChangeEvent, MouseEvent as ReactMouseEvent } from 'react';
import Markdown from '../components/Markdown';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/authContext';
import { API_BASE_URL } from '../config';
import CodeViewer from '../components/CodeViewer';
import FileTree from '../components/FileTree';
import { findLocalImports } from '../localImports';
import SavedProjects from '../components/SavedProjects';
import type { ProjectRole, ProjectSnapshot } from '../components/SavedProjects';
import ChatPanel, { rememberOpenProject, OPEN_PROJECT_KEY } from '../components/ChatPanel';
import type { ConflictFile } from '../components/ChatPanel';
import {
  commentsForFile,
  filterComments,
  isValidLineRange,
  lineCount,
  sortComments,
} from '../fileComments';

const API_URL = `${API_BASE_URL}/api/explain`;
const EXPLAIN_FUNCTION_URL = `${API_BASE_URL}/api/explain-function`;
const EXPLAIN_CONTEXT_URL = `${API_BASE_URL}/api/explain-context`;
const DOCUMENT_URL = `${API_BASE_URL}/api/document`;
const REVIEW_URL = `${API_BASE_URL}/api/maintainability`;
const IMPORT_URL = `${API_BASE_URL}/api/upload-repo`;
const ZIP_IMPORT_URL = `${API_BASE_URL}/api/upload-zip`;
// Labels match the backend's SOURCE_LANGUAGES.
const UPLOAD_LANGUAGES: Record<string, string> = {
  '.js': 'javascript', '.ts': 'typescript', '.tsx': 'tsx', '.jsx': 'jsx',
  '.py': 'python', '.java': 'java', '.go': 'go',
};
const UPLOAD_EXTENSIONS = Object.keys(UPLOAD_LANGUAGES);
const UPLOAD_ACCEPT = [...UPLOAD_EXTENSIONS, '.zip'].join(',');

type Status = 'idle' | 'loading' | 'success' | 'error';
type ImportStatus = 'idle' | 'loading' | 'success' | 'error';

type ImportedFile = {
  path: string;
  name: string;
  content: string;
  language: string;
  version?: number;
};

type FileComment = {
  id: string;
  filePath: string;
  startLine: number;
  endLine: number;
  authorId: string;
  body: string;
  resolvedAt: string | null;
  createdAt: string;
  author: { email: string; name: string | null };
};

type ProjectActivityItem = {
  id: string;
  action: string;
  filePath: string | null;
  summary: string;
  createdAt: string;
  actor: { email: string; name: string | null };
};

type RightTab = 'analysis' | 'comments' | 'activity';

// GitHub imports set owner/repo/branch; ZIP imports set name instead.
type ImportMeta = {
  owner?: string;
  repo?: string;
  branch?: string;
  name?: string;
  totalFiles: number;
  returnedFiles: number;
  truncated: boolean;
  warning?: string;
};

const importLabel = (meta: ImportMeta) => meta.name ?? `${meta.owner}/${meta.repo}`;

type AnalysisSummary = {
  id: string;
  repositoryUrl: string;
  createdAt: string;
};

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

type Smell = {
  category: string;
  severity: 'low' | 'medium' | 'high';
  title: string;
  detail: string;
  why: string;
  bestPractice: string;
  startLine: number;
  endLine: number;
};

type LineRange = { start: number; end: number };

const actorLabel = (actor: { email: string; name: string | null }) => actor.name?.trim() || actor.email;
const rangeLabel = (start: number, end: number) => (start === end ? `Line ${start}` : `Lines ${start}–${end}`);

function CommentsPanel({
  projectId,
  filePath,
  content,
  role,
  userEmail,
  apiFetch,
  highlight,
  onJump,
}: {
  projectId: string;
  filePath: string;
  content: string;
  role: ProjectRole;
  userEmail: string | null | undefined;
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>;
  highlight: LineRange | null;
  onJump: (range: LineRange) => void;
}) {
  const [comments, setComments] = useState<FileComment[]>([]);
  const [showResolved, setShowResolved] = useState(false);
  const [startLine, setStartLine] = useState('1');
  const [endLine, setEndLine] = useState('1');
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lines = lineCount(content);

  const load = useCallback(async () => {
    const res = await apiFetch(`${API_BASE_URL}/api/projects/${projectId}/comments?filePath=${encodeURIComponent(filePath)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unable to load comments.');
    setComments(Array.isArray(data.comments) ? data.comments : []);
  }, [apiFetch, projectId, filePath]);

  useEffect(() => {
    setError('');
    setBody('');
    setStartLine('1');
    setEndLine('1');
    load().catch((err: unknown) => setError(err instanceof Error ? err.message : 'Unable to load comments.'));
  }, [load]);

  const visible = filterComments(sortComments(commentsForFile(comments, filePath)), showResolved);

  const post = async () => {
    const start = Number(startLine);
    const end = Number(endLine);
    if (!isValidLineRange(start, end, lines)) {
      setError('Enter a valid 1-based line range for this file.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch(`${API_BASE_URL}/api/projects/${projectId}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath, startLine: start, endLine: end, body }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to post comment.');
      setBody('');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to post comment.');
    } finally {
      setBusy(false);
    }
  };

  const setResolved = async (comment: FileComment, resolved: boolean) => {
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch(`${API_BASE_URL}/api/projects/${projectId}/comments/${comment.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolved }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to update comment.');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to update comment.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (comment: FileComment) => {
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch(`${API_BASE_URL}/api/projects/${projectId}/comments/${comment.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to delete comment.');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to delete comment.');
    } finally {
      setBusy(false);
    }
  };

  const canModerate = (comment: FileComment) =>
    role === 'OWNER' || role === 'EDITOR' || comment.author.email === userEmail;

  return (
    <div className="side-panel-section">
      <form
        className="comment-form"
        onSubmit={(e) => {
          e.preventDefault();
          void post();
        }}
      >
        <div className="comment-range-row">
          <label>
            Start
            <input className="input" type="number" min={1} value={startLine} onChange={(e) => setStartLine(e.target.value)} />
          </label>
          <label>
            End
            <input className="input" type="number" min={1} value={endLine} onChange={(e) => setEndLine(e.target.value)} />
          </label>
        </div>
        <textarea
          className="input"
          rows={3}
          maxLength={2000}
          placeholder="Discuss these lines…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <button className="btn btn-primary btn-sm" type="submit" disabled={busy || !body.trim()}>Post</button>
      </form>
      <label className="comment-toggle">
        <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
        Show resolved
      </label>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {visible.length === 0 ? (
        <p className="muted">No comments on this file yet.</p>
      ) : (
        <ul className="comment-list">
          {visible.map((comment) => (
            <li key={comment.id} className={`comment-item${comment.resolvedAt ? ' resolved' : ''}`}>
              <div className="comment-meta">
                <strong>{actorLabel(comment.author)}</strong>
                <span className="muted">{rangeLabel(comment.startLine, comment.endLine)}</span>
                {comment.resolvedAt && <span className="pill">Resolved</span>}
              </div>
              <div className="markdown"><Markdown>{comment.body}</Markdown></div>
              <div className="comment-actions">
                <button
                  className="btn btn-ghost btn-sm"
                  type="button"
                  aria-pressed={highlight?.start === comment.startLine && highlight?.end === comment.endLine}
                  onClick={() => onJump({ start: comment.startLine, end: comment.endLine })}
                >
                  Jump to lines
                </button>
                {canModerate(comment) && (
                  <button
                    className="btn btn-ghost btn-sm"
                    type="button"
                    disabled={busy}
                    onClick={() => void setResolved(comment, !comment.resolvedAt)}
                  >
                    {comment.resolvedAt ? 'Reopen' : 'Resolve'}
                  </button>
                )}
                {canModerate(comment) && (
                  <button className="btn btn-ghost btn-sm" type="button" disabled={busy} onClick={() => void remove(comment)}>
                    Delete
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ActivityPanel({
  projectId,
  apiFetch,
  onOpenFile,
}: {
  projectId: string;
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onOpenFile: (path: string) => void;
}) {
  const [activities, setActivities] = useState<ProjectActivityItem[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    const controller = new AbortController();
    void apiFetch(`${API_BASE_URL}/api/projects/${projectId}/activity`, { signal: controller.signal })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Unable to load activity.');
        setActivities(Array.isArray(data.activities) ? data.activities : []);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Unable to load activity.');
      });
    return () => controller.abort();
  }, [apiFetch, projectId]);

  return (
    <div className="side-panel-section">
      {error && <div className="error-banner" role="alert">{error}</div>}
      {activities.length === 0 && !error ? (
        <p className="muted">No project activity yet.</p>
      ) : (
        <ul className="activity-list">
          {activities.map((item) => {
            const clickable = Boolean(item.filePath);
            const body = (
              <>
                <div className="activity-main">
                  <strong>{actorLabel(item.actor)}</strong>
                  <span>{item.summary}</span>
                </div>
                <span className="muted">{new Date(item.createdAt).toLocaleString()}</span>
              </>
            );
            return (
              <li key={item.id} className="activity-item">
                {clickable ? (
                  <button className="activity-button" type="button" onClick={() => onOpenFile(item.filePath!)}>
                    {body}
                  </button>
                ) : body}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function MaintainabilityPanel({
  status,
  score,
  summary,
  smells,
  error,
  highlight,
  onSelect,
}: {
  status: Status;
  score: number | null;
  summary: string;
  smells: Smell[];
  error: string;
  highlight: LineRange | null;
  onSelect: (range: LineRange) => void;
}) {
  if (status === 'idle') return null;
  return (
    <div className="maintainability-panel">
      <h3>Maintainability</h3>
      {status === 'loading' && <p className="muted" role="status">Reviewing this file and preparing explanations…</p>}
      {status === 'error' && error && <div className="error-banner" role="alert">{error}</div>}
      {status === 'success' && (
        <>
          <p className="maintainability-score">{score}<span> / 100</span></p>
          <p>{summary}</p>
          {smells.length > 0 && (
            <p className="finding-hint">{smells.length} {smells.length === 1 ? 'finding' : 'findings'} · Dig deeper for the reason and a practical fix.</p>
          )}
          {smells.length === 0 ? (
            <p className="muted">No findings.</p>
          ) : (
            <ul className="finding-list">
              {smells.map((smell, index) => (
                <li key={`${smell.category}-${smell.title}-${index}`} className="finding">
                  <div className="finding-body">
                    <div className="finding-heading">
                      <span className={`severity severity-${smell.severity}`}>{smell.severity}</span>
                      <p className="finding-title">{smell.title}</p>
                      <button
                        className="btn btn-ghost btn-sm"
                        type="button"
                        aria-pressed={highlight?.start === smell.startLine && highlight?.end === smell.endLine}
                        onClick={() => onSelect({ start: smell.startLine, end: smell.endLine })}
                      >
                        {smell.startLine === smell.endLine ? `Line ${smell.startLine}` : `Lines ${smell.startLine}-${smell.endLine}`}
                      </button>
                    </div>
                    <p className="finding-category">{smell.category}</p>
                    <div className="finding-detail markdown"><Markdown>{smell.detail}</Markdown></div>
                    <details className="finding-explanation">
                      <summary aria-label={`Dig deeper: ${smell.title}`}>Dig deeper</summary>
                      <div className="markdown finding-explanation-content">
                        <h4>What is wrong?</h4>
                        <Markdown>{smell.detail}</Markdown>
                        <h4>Why does it matter?</h4>
                        <Markdown>{smell.why}</Markdown>
                        <h4>What should I do?</h4>
                        <Markdown>{smell.bestPractice}</Markdown>
                      </div>
                    </details>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export default function DashboardPage() {
  const { email, logout, apiFetch } = useAuth();
  const [projectRevision, setProjectRevision] = useState(0);
  const [importQuotaExceeded, setImportQuotaExceeded] = useState(false);
  const [explanation, setExp] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [errorMsg, setError] = useState('');
  const [analyses, setAnalyses] = useState<AnalysisSummary[]>([]);
  const [analysesError, setAnalysesError] = useState('');
  const [analysesLoading, setAnalysesLoading] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState('');
  const [latestAnalysisId, setLatestAnalysisId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const [githubUrl, setGithubUrl] = useState('');
  const [importStatus, setImportStatus] = useState<ImportStatus>('idle');
  const [importError, setImportError] = useState('');
  const [importWarning, setImportWarning] = useState('');
  const [importedFiles, setImportedFiles] = useState<ImportedFile[]>([]);
  const [importMeta, setImportMeta] = useState<ImportMeta | null>(null);
  const [selectedFile, setSelectedFile] = useState<ImportedFile | null>(null);
  const [openTabPaths, setOpenTabPaths] = useState<string[]>([]);
  const [treeWidth, setTreeWidth] = useState(180);
  const [savedProjectId, setSavedProjectId] = useState<string | null>(null);
  const [projectRole, setProjectRole] = useState<ProjectRole>('OWNER');
  const projectEpoch = useRef(0);
  const restoredProject = useRef(false);
  const openProjectRef = useRef<(project: ProjectSnapshot) => void>(() => {});
  const [reviewStatus, setReviewStatus] = useState<Status>('idle');
  const [score, setScore] = useState<number | null>(null);
  const [summary, setSummary] = useState('');
  const [smells, setSmells] = useState<Smell[]>([]);
  const [reviewError, setReviewError] = useState('');
  const reviewRequestId = useRef(0);
  const explainRequestId = useRef(0);
  const [highlight, setHighlight] = useState<LineRange | null>(null);
  const [docStatus, setDocStatus] = useState<Status>('idle');
  const [docError, setDocError] = useState('');
  const [rightTab, setRightTab] = useState<RightTab>('analysis');
  const [fileConflict, setFileConflict] = useState<ConflictFile | null>(null);

  // A response for a previous file (or an unmounted dashboard) must not appear
  // beside the current file. Opening finding details itself makes no requests.
  useEffect(() => () => {
    reviewRequestId.current += 1;
    explainRequestId.current += 1;
  }, []);

  const clearReview = useCallback(() => {
    reviewRequestId.current += 1;
    setReviewStatus('idle');
    setScore(null);
    setSummary('');
    setSmells([]);
    setReviewError('');
    setHighlight(null);
  }, []);

  useEffect(() => {
    const fetchAnalyses = async () => {
      setAnalysesLoading(true);
      setAnalysesError('');
      setDeleteError('');
      try {
        const res = await apiFetch(`${API_BASE_URL}/api/analyses`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to fetch analyses');
        setAnalyses(Array.isArray(data.analyses) ? data.analyses : []);
      } catch (err: unknown) {
        setAnalysesError(err instanceof Error ? err.message : 'Failed to fetch analyses');
      } finally {
        setAnalysesLoading(false);
      }
    };

    fetchAnalyses();
  }, [apiFetch]);

  const deleteAnalysis = async (analysisId: string) => {
    setDeletingId(analysisId);
    setDeleteError('');
    try {
      const res = await apiFetch(`${API_BASE_URL}/api/analyses/${analysisId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete analysis');
      setAnalyses((prev) => prev.filter((analysis) => analysis.id !== analysisId));
    } catch (err: unknown) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete analysis');
    } finally {
      setDeletingId(null);
    }
  };

  const runImport = async (send: () => Promise<Response>, fallbackError: string) => {
    setImportStatus('loading');
    setImportQuotaExceeded(false);
    explainRequestId.current += 1;
    setExp('');
    setStatus('idle');
    setDocStatus('idle');
    setImportError('');
    setImportWarning('');
    projectEpoch.current += 1;
    setSavedProjectId(null);
    rememberOpenProject(null);
    setImportedFiles([]);
    setImportMeta(null);
    setSelectedFile(null);
    clearReview();

    try {
      const res = await send();
      const data = await res.json();

      if (!res.ok) {
        if (res.status === 402) setImportQuotaExceeded(true);
        throw new Error(data.error || 'Import failed');
      }

      const files: ImportedFile[] = data.files || [];
      setImportedFiles(files);
      setImportMeta(data.meta || null);
      setImportStatus('success');
      const nextProjectId = typeof data.projectId === 'string' ? data.projectId : null;
      setSavedProjectId(nextProjectId);
      setProjectRole('OWNER');
      rememberOpenProject(nextProjectId);
      setProjectRevision(revision => revision + 1);
      if (files[0]) {
        setOpenTabPaths([files[0].path]);
        setSelectedFile(files[0]);
      }

      if (data.meta?.warning) {
        setImportWarning(data.meta.warning);
      }
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : fallbackError);
      setImportStatus('error');
    }
  };

  const importGithub = () => {
    const trimmed = githubUrl.trim();
    if (!trimmed) {
      setImportError('Please enter a GitHub repository URL.');
      return;
    }
    return runImport(() => apiFetch(IMPORT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: trimmed }),
    }), 'GitHub import failed.');
  };

  const importZip = (f: File) => {
    const body = new FormData();
    body.append('file', f);
    return runImport(() => apiFetch(ZIP_IMPORT_URL, {
      method: 'POST',
      body,
    }), 'ZIP import failed.');
  };

  const clearImport = () => {
    setGithubUrl('');
    setImportStatus('idle');
    setImportError('');
    setImportWarning('');
    projectEpoch.current += 1;
    setSavedProjectId(null);
    rememberOpenProject(null);
    setImportedFiles([]);
    setImportMeta(null);
    setSelectedFile(null);
    setOpenTabPaths([]);
    setExp('');
    setStatus('idle');
    setRightTab('analysis');
    setFileConflict(null);
    setProjectRole('OWNER');
    clearReview();
  };

  const explainSelectedFile = async (url: string, extra?: Record<string, unknown>) => {
    if (!selectedFile) return;
    const requestId = ++explainRequestId.current;
    setStatus('loading');
    setExp('');
    setError('');
    setSaveState('idle');
    setSaveError('');
    setLatestAnalysisId(null);
    setDocStatus('idle');
    setDocError('');

    try {
      const res = await apiFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: selectedFile.content,
          filename: selectedFile.name,
          language: selectedFile.language,
          ...extra,
        }),
      });
      const data = await res.json();
      if (requestId !== explainRequestId.current) return;
      if (!res.ok) throw new Error(data.error || 'Unknown error');
      setExp(data.explanation);
      setStatus('success');
    } catch (err: unknown) {
      if (requestId !== explainRequestId.current) return;
      setError(err instanceof Error ? err.message : 'Analysis failed');
      setStatus('error');
    }
  };

  const explainWithContext = () => {
    if (!selectedFile) return;
    const matched = findLocalImports(selectedFile, importedFiles);
    explainSelectedFile(EXPLAIN_CONTEXT_URL, {
      neighbors: matched.slice(0, 3).map(({ path, content }) => ({ path, content })),
      omittedPaths: matched.slice(3).map(f => f.path),
    });
  };

  const readReview = async (res: Response, requestId: number) => {
    const data = await res.json();
    if (requestId !== reviewRequestId.current) return;
    if (!res.ok) throw new Error(data.error || 'Code review failed');
    if (!Array.isArray(data.smells) || data.smells.some((smell: Smell | null) =>
      !smell || [smell.title, smell.detail, smell.why, smell.bestPractice].some(
        value => typeof value !== 'string' || !value.trim(),
      ),
    )) {
      throw new Error('The review returned incomplete explanations. Please try Code review again.');
    }
    setScore(typeof data.score === 'number' ? data.score : null);
    setSummary(typeof data.summary === 'string' ? data.summary : '');
    setSmells(Array.isArray(data.smells) ? data.smells : []);
    setReviewStatus('success');
  };

  const reviewSelectedFile = async () => {
    if (!selectedFile) return;
    const requestId = ++reviewRequestId.current;
    setReviewStatus('loading');
    setReviewError('');
    setScore(null);
    setSummary('');
    setSmells([]);
    setHighlight(null);
    try {
      const res = await apiFetch(REVIEW_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: selectedFile.content,
          filename: selectedFile.name,
          language: selectedFile.language,
        }),
      });
      await readReview(res, requestId);
    } catch (err: unknown) {
      if (requestId !== reviewRequestId.current) return;
      setReviewError(err instanceof Error ? err.message : 'Code review failed');
      setReviewStatus('error');
    }
  };

  const documentSelectedFile = async () => {
    if (!selectedFile) return;
    const { path } = selectedFile;
    setDocStatus('loading');
    setDocError('');
    try {
      const res = await apiFetch(DOCUMENT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: selectedFile.content,
          filename: selectedFile.name,
          language: selectedFile.language,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Documentation failed');
      if (typeof data.code !== 'string' || !data.code.trim()) throw new Error('Documentation failed');
      // Only touch the viewer if the user is still on the file that was sent.
      setSelectedFile((cur) => (cur?.path === path ? { ...cur, content: data.code } : cur));
      setExp('');
      setStatus('idle');
      setSaveState('idle');
      setSaveError('');
      setLatestAnalysisId(null);
      clearReview();
      setDocStatus('success');
    } catch (err: unknown) {
      setDocError(err instanceof Error ? err.message : 'Documentation failed');
      setDocStatus('error');
    }
  };

  const clearAnalysisPanel = useCallback(() => {
    explainRequestId.current += 1;
    setExp('');
    setStatus('idle');
    setError('');
    setSaveState('idle');
    setSaveError('');
    setLatestAnalysisId(null);
    setDocStatus('idle');
    setDocError('');
    clearReview();
  }, [clearReview]);

  const handleFileSelect = useCallback((f: ImportedFile) => {
    setOpenTabPaths((prev) => (prev.includes(f.path) ? prev : [...prev, f.path]));
    if (selectedFile?.path === f.path) return;
    setSelectedFile(f);
    clearAnalysisPanel();
  }, [clearAnalysisPanel, selectedFile?.path]);

  const closeTab = useCallback((path: string) => {
    const idx = openTabPaths.indexOf(path);
    if (idx < 0) return;
    const next = openTabPaths.filter((p) => p !== path);
    setOpenTabPaths(next);
    if (selectedFile?.path !== path) return;
    const fallbackPath = next[Math.min(idx, next.length - 1)] ?? null;
    const file = fallbackPath ? importedFiles.find((f) => f.path === fallbackPath) : null;
    setSelectedFile(file ?? null);
    clearAnalysisPanel();
  }, [openTabPaths, selectedFile?.path, importedFiles, clearAnalysisPanel]);

  const onTreeResizeStart = useCallback((e: ReactMouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = treeWidth;
    const onMove = (ev: globalThis.MouseEvent) => {
      setTreeWidth(Math.min(480, Math.max(140, startW + ev.clientX - startX)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('file-tree-resizing');
    };
    document.body.classList.add('file-tree-resizing');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, [treeWidth]);

  const pick = async (f: File) => {
    clearReview();
    if (f.name.toLowerCase().endsWith('.zip')) {
      setError('');
      return importZip(f);
    }
    const ext = UPLOAD_EXTENSIONS.find((e) => f.name.toLowerCase().endsWith(e));
    if (!ext) {
      setError(`Only ${UPLOAD_EXTENSIONS.join(', ')} or .zip files are accepted.`);
      return;
    }
    const entry: ImportedFile = { path: f.name, name: f.name, content: await f.text(), language: UPLOAD_LANGUAGES[ext] };
    setImportStatus('idle');
    setImportError('');
    setImportWarning('');
    projectEpoch.current += 1;
    setSavedProjectId(null);
    rememberOpenProject(null);
    setImportMeta(null);
    setImportedFiles([entry]);
    handleFileSelect(entry);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files[0];
    if (f) pick(f);
  };

  const onFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) pick(f);
  };

  const saveAnalysis = async (text: string) => {
    if (!text || !selectedFile) return;

    const repositoryLabel = importMeta
      ? `${importLabel(importMeta)}:${selectedFile.path}`
      : selectedFile.path;

    setSaveState('saving');
    setSaveError('');
    try {
      const res = await apiFetch(`${API_BASE_URL}/api/analyses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repositoryUrl: repositoryLabel,
          explanation: text,
          // Analyses linked to a project expose its files, so only link projects you own.
          projectId: projectRole === 'OWNER' ? savedProjectId : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save analysis');
      const saved = data.analysis as AnalysisSummary | undefined;
      if (saved?.id) {
        setLatestAnalysisId(saved.id);
      }
      setSaveState('saved');

      const refreshed = await apiFetch(`${API_BASE_URL}/api/analyses`);
      const refreshedData = await refreshed.json();
      if (refreshed.ok) {
        setAnalyses(Array.isArray(refreshedData.analyses) ? refreshedData.analyses : []);
      }
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save analysis');
      setSaveState('error');
    }
  };

  const clearAnalysis = () => {
    setExp('');
    setStatus('idle');
    setSaveState('idle');
    setSaveError('');
    setLatestAnalysisId(null);
    setDocStatus('idle');
    setDocError('');
  };

  const openProject = (project: ProjectSnapshot) => {
    clearImport();
    explainRequestId.current += 1;
    setDocStatus('idle');
    setDocError('');
    setFileConflict(null);
    setRightTab('analysis');
    setImportedFiles(project.files.map((file) => ({ ...file, version: file.version ?? 1 })));
    setImportMeta(project.metadata);
    setImportStatus('success');
    setImportWarning(project.metadata.warning ?? '');
    setSavedProjectId(project.id);
    setProjectRole(project.role ?? 'OWNER');
    rememberOpenProject(project.id);
    if (project.files[0]) {
      const first = { ...project.files[0], version: project.files[0].version ?? 1 };
      setOpenTabPaths([first.path]);
      setSelectedFile(first);
    }
  };
  const applySavedFile = (path: string, content: string, version: number) => {
    setFileConflict(null);
    setImportedFiles(current => current.map(file => file.path === path ? { ...file, content, version } : file));
    setSelectedFile(current => current?.path === path ? { ...current, content, version } : current);
  };
  const reloadConflictFile = () => {
    if (!fileConflict) return;
    applySavedFile(fileConflict.path, fileConflict.content, fileConflict.version);
    const next = {
      path: fileConflict.path,
      name: fileConflict.name ?? fileConflict.path.split('/').pop() ?? fileConflict.path,
      content: fileConflict.content,
      language: fileConflict.language ?? 'text',
      version: fileConflict.version,
    };
    setOpenTabPaths((prev) => (prev.includes(next.path) ? prev : [...prev, next.path]));
    setSelectedFile(next);
    setHighlight(null);
  };
  const openActivityFile = (path: string) => {
    const file = importedFiles.find((entry) => entry.path === path);
    if (!file) return;
    handleFileSelect(file);
    setRightTab('analysis');
  };
  openProjectRef.current = openProject;

  useEffect(() => {
    if (restoredProject.current) return;
    restoredProject.current = true;
    let id: string | null = null;
    try { id = sessionStorage.getItem(OPEN_PROJECT_KEY); } catch { return; }
    if (!id) return;
    const epoch = projectEpoch.current;
    const controller = new AbortController();
    (async () => {
      try {
        const res = await apiFetch(`${API_BASE_URL}/api/projects/${id}`, { signal: controller.signal });
        const data = await res.json();
        if (controller.signal.aborted || epoch !== projectEpoch.current) return;
        if (!res.ok || !data.project?.id) {
          rememberOpenProject(null);
          return;
        }
        openProjectRef.current(data.project);
      } catch { /* aborted, or the project will still be there on the next visit */ }
    })();
    return () => controller.abort();
  }, [apiFetch]);

  // Saved analyses link here as /dashboard?project=<id> to reopen the stored files.
  const [searchParams] = useSearchParams();
  const linkedProject = searchParams.get('project');
  const openLinkedProject = useEffectEvent(openProject);
  useEffect(() => {
    if (!linkedProject) return;
    const controller = new AbortController();
    void apiFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(linkedProject)}`, { signal: controller.signal })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Unable to open project.');
        openLinkedProject(data.project);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setImportError(err instanceof Error ? err.message : 'Unable to open project.');
      });
    return () => controller.abort();
  }, [linkedProject, apiFetch]);

  const showCodeViewerLayout = importedFiles.length > 0;
  // Chat stores history and applies edits on the project, so viewers do not get it.
  const showChat = Boolean(savedProjectId) && projectRole !== 'VIEWER';
  const aiBusy = status === 'loading' || reviewStatus === 'loading' || docStatus === 'loading';
  const openTabs = openTabPaths
    .map((path) => (selectedFile?.path === path ? selectedFile : importedFiles.find((f) => f.path === path)))
    .filter((f): f is ImportedFile => !!f);

  const saveActions = (text: string) => (
    <>
      <div className="analysis-actions">
        <button
          className="btn btn-primary"
          type="button"
          onClick={() => saveAnalysis(text)}
          disabled={saveState === 'saving' || saveState === 'saved'}
        >
          {saveState === 'saving' ? 'Saving...' : saveState === 'saved' ? 'Saved' : 'Save analysis'}
        </button>
        <button className="btn btn-ghost" type="button" onClick={clearAnalysis}>
          Clear
        </button>
        {latestAnalysisId && (
          <Link className="btn btn-ghost" to={`/dashboard/repo/${latestAnalysisId}`}>
            View saved
          </Link>
        )}
      </div>
      {saveError && <div className="error-banner">{saveError}</div>}
    </>
  );

  return (
    <div className="page dashboard-page">
      <header className="nav">
        <div className="logo">
          <span className="logo-badge" />
          <Link to="/dashboard">Voltix AI</Link>
        </div>
        <div className="nav-actions">
          <Link className="btn btn-ghost" to="/">Landing</Link>
          <Link className="btn btn-ghost" to="/auth">Auth</Link>
          <Link className="btn btn-ghost" to="/billing">Billing</Link>
          <span className="eyebrow">Upload Workspace</span>
          <span className="pill">Signed in as {email || 'user'}</span>
          <button className="btn btn-ghost" type="button" onClick={logout}>Logout</button>
        </div>
      </header>

      <main className="container">
        <div className="breadcrumb">Landing Page <span>&gt;</span> Upload Workspace</div>

        {!showCodeViewerLayout && (
          <section className="workspace-grid simple">
            <div className="card upload-card">
              <h2>Upload a file</h2>
              <p className="muted">Drop a source file ({UPLOAD_EXTENSIONS.join(', ')}) to get an explanation, or a .zip of a project to browse it.</p>
              <div
                className={`dropzone ${dragging ? 'active' : ''}`}
                onClick={() => inputRef.current?.click()}
                onDragOver={e => { e.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
              >
                <div className="drop-icon" />
                <p>Drop a source file or .zip here</p>
                <span>or browse local files</span>
                <input ref={inputRef} type="file" accept={UPLOAD_ACCEPT} onChange={onFileChange} />
              </div>

              <div className="github-import-section">
                <div className="github-import-divider">
                  <span className="divider-line" />
                  <span className="divider-text">or import from GitHub</span>
                  <span className="divider-line" />
                </div>

                <div className="github-import-row">
                  <div className="github-input-wrapper">
                    <svg className="github-icon" viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                      <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
                    </svg>
                    <input
                      id="github-url-input"
                      type="url"
                      className="input github-url-input"
                      placeholder="https://github.com/owner/repo"
                      value={githubUrl}
                      onChange={e => setGithubUrl(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter' && githubUrl.trim()) importGithub(); }}
                      disabled={importStatus === 'loading'}
                    />
                  </div>
                  <button
                    id="github-import-btn"
                    className="btn btn-github"
                    type="button"
                    disabled={!githubUrl.trim() || importStatus === 'loading'}
                    onClick={importGithub}
                  >
                    {importStatus === 'loading' ? (
                      <>
                        <span className="spinner-sm" />
                        Importing…
                      </>
                    ) : (
                      <>
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                          <polyline points="7 10 12 15 17 10" />
                          <line x1="12" y1="15" x2="12" y2="3" />
                        </svg>
                        Import
                      </>
                    )}
                  </button>
                </div>

                {importStatus === 'loading' && (
                  <div className="github-loading-bar">
                    <div className="github-loading-track">
                      <div className="github-loading-fill" />
                    </div>
                    <span className="muted">Fetching repository tree and downloading files…</span>
                  </div>
                )}

                {importError && (
                  <div className="error-banner github-error">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" />
                      <line x1="15" y1="9" x2="9" y2="15" />
                      <line x1="9" y1="9" x2="15" y2="15" />
                    </svg>
                    {importError}
                    {importQuotaExceeded && <Link className="btn btn-primary" to="/billing">View plans</Link>}
                  </div>
                )}

                {importWarning && (
                  <div className="warning-banner">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                      <line x1="12" y1="9" x2="12" y2="13" />
                      <line x1="12" y1="17" x2="12.01" y2="17" />
                    </svg>
                    {importWarning}
                  </div>
                )}

                {importStatus === 'success' && importedFiles.length > 0 && (
                  <div className="github-import-result">
                    <div className="github-result-header">
                      <div className="github-result-meta">
                        {importMeta && <span className="accent">{importLabel(importMeta)}</span>}
                        {importMeta?.branch && <span className="pill">{importMeta.branch}</span>}
                        <span className="pill">{importedFiles.length} files</span>
                      </div>
                      <button className="btn btn-ghost btn-sm" type="button" onClick={clearImport}>Clear</button>
                    </div>
                    <div className="github-file-list">
                      {importedFiles.map((f) => (
                        <div
                          key={f.path}
                          className="github-file-item clickable"
                          onClick={() => handleFileSelect(f)}
                        >
                          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
                            <polyline points="14 2 14 8 20 8" />
                          </svg>
                          <span className="github-file-path">{f.path}</span>
                          <span className="github-file-lang">{f.language}</span>
                        </div>
                      ))}
                    </div>
                    <div className="github-file-hint">
                      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="9 18 15 12 9 6" />
                      </svg>
                      Click a file to open the code viewer
                    </div>
                  </div>
                )}
              </div>

              {errorMsg && <div className="error-banner">{errorMsg}</div>}
              <div className="upload-footer">
                <span className="muted">Repository and ZIP imports are saved to your account. Single files stay in this workspace.</span>
              </div>
            </div>
          </section>
        )}

        {showCodeViewerLayout && (
          <>
            <div className="code-layout-header">
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                onClick={clearImport}
              >
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
                Back to upload
              </button>
              {importMeta && (
                <div className="code-layout-meta">
                  <span className="accent">{importLabel(importMeta)}</span>
                  {importMeta.branch && <span className="pill">{importMeta.branch}</span>}
                  <span className="pill">{importedFiles.length} files</span>
                  {savedProjectId && projectRole !== 'OWNER' && <span className="pill">{projectRole === 'EDITOR' ? 'Editor' : 'Viewer'}</span>}
                </div>
              )}
            </div>

            <section className={`code-layout${showChat ? ' with-chat' : ''}`}>
              <div
                className="code-layout-left"
                style={{ ['--file-tree-width' as string]: `${treeWidth}px` }}
              >
                <div className="file-tree-sidebar">
                  <div className="file-tree-title">
                    <span>Explorer</span>
                    <span className="file-tree-count">{importedFiles.length}</span>
                  </div>
                  <div className="file-tree-list">
                    <FileTree
                      files={importedFiles}
                      selectedFilePath={selectedFile?.path}
                      onFileSelect={handleFileSelect}
                    />
                  </div>
                </div>

                <div
                  className="file-tree-resize-handle"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize file tree"
                  onMouseDown={onTreeResizeStart}
                />

                <div className="card code-viewer-card">
                  {fileConflict && (
                    <div className="error-banner file-conflict-banner" role="alert">
                      <span>{fileConflict.path} changed elsewhere. Reload before retrying your edit.</span>
                      <button className="btn btn-primary btn-sm" type="button" onClick={reloadConflictFile}>
                        Reload latest file
                      </button>
                    </div>
                  )}
                  {openTabs.length > 0 && (
                    <div className="file-tabs" role="tablist">
                      {openTabs.map((tab) => (
                        <div
                          key={tab.path}
                          className={`file-tab ${selectedFile?.path === tab.path ? 'active' : ''}`}
                          role="tab"
                          aria-selected={selectedFile?.path === tab.path}
                          onClick={() => handleFileSelect(tab)}
                        >
                          <span className="file-tab-path" title={tab.path}>{tab.path}</span>
                          <button
                            className="file-tab-close"
                            type="button"
                            aria-label={`Close ${tab.path}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              closeTab(tab.path);
                            }}
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {selectedFile ? (
                    <CodeViewer
                      key={selectedFile.path}
                      filename={selectedFile.name}
                      content={selectedFile.content}
                      language={selectedFile.language}
                      onAnalyze={() => explainSelectedFile(API_URL)}
                      analyzing={status === 'loading'}
                      onReview={reviewSelectedFile}
                      reviewing={reviewStatus === 'loading'}
                      onDocument={documentSelectedFile}
                      documenting={docStatus === 'loading'}
                      onExplainFunction={functionName => explainSelectedFile(EXPLAIN_FUNCTION_URL, { functionName })}
                      onExplainContext={explainWithContext}
                      busy={aiBusy}
                      highlight={highlight}
                    />
                  ) : (
                    <div className="code-viewer-empty">
                      <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                      </svg>
                      <p>Select a file from the tree to open it</p>
                    </div>
                  )}
                </div>
              </div>

              <div className="card output-card code-layout-right">
                {savedProjectId ? (
                  <div className="tab-row" role="tablist" aria-label="Project side panel">
                    {([
                      ['analysis', status === 'success' ? 'AI Analysis' : 'Analysis'],
                      ['comments', 'Comments'],
                      ['activity', 'Activity'],
                    ] as const).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        role="tab"
                        className={`tab${rightTab === id ? ' active' : ''}`}
                        aria-selected={rightTab === id}
                        onClick={() => setRightTab(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <h2>{status === 'success' ? 'AI Analysis' : 'Analysis'}</h2>
                )}

                {rightTab === 'analysis' && (
                  <>
                    {!selectedFile && status === 'idle' && reviewStatus === 'idle' && docStatus === 'idle' && (
                      <div className="analysis-placeholder">
                        <p>Open a file to run Analyze or Code review.</p>
                      </div>
                    )}

                    {selectedFile && docStatus === 'loading' && (
                      <div className="loading-state">
                        <div className="spinner" />
                        <div>
                          <p>Writing comments…</p>
                          <span className="muted">Adding documentation to <strong>{selectedFile.name}</strong>.</span>
                        </div>
                      </div>
                    )}

                    {docStatus === 'error' && docError && (
                      <div className="error-banner" role="alert">{docError}</div>
                    )}

                    {selectedFile && docStatus === 'success' && (
                      <div className="markdown">
                        <p>Comments added to <strong>{selectedFile.name}</strong> in the code viewer. Save to keep this version.</p>
                        {saveActions('```' + selectedFile.language + '\n' + selectedFile.content + '\n```')}
                      </div>
                    )}

                    {selectedFile && status === 'loading' && (
                      <div className="loading-state">
                        <div className="spinner" />
                        <div>
                          <p>Analysis underway…</p>
                          <span className="muted">Sending <strong>{selectedFile.name}</strong> to the model.</span>
                        </div>
                      </div>
                    )}

                    {status === 'error' && errorMsg && (
                      <div className="error-banner">{errorMsg}</div>
                    )}

                    {status === 'success' && (
                      <div className="markdown">
                        <Markdown>{explanation}</Markdown>
                        {saveActions(explanation)}
                      </div>
                    )}

                    {selectedFile && status === 'idle' && reviewStatus === 'idle' && docStatus === 'idle' && (
                      <div className="analysis-placeholder">
                        <svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                          <circle cx="12" cy="12" r="3" />
                          <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
                        </svg>
                        <p>Click <strong>"Analyze with AI"</strong> to get a detailed explanation of this file, pick a function to explain just that one, or click <strong>"Document"</strong> to add comments to the code.</p>
                      </div>
                    )}
                    <MaintainabilityPanel
                      status={reviewStatus}
                      score={score}
                      summary={summary}
                      smells={smells}
                      error={reviewError}
                      highlight={highlight}
                      onSelect={setHighlight}
                    />
                  </>
                )}

                {rightTab === 'comments' && savedProjectId && selectedFile && (
                  <CommentsPanel
                    key={`${savedProjectId}:${selectedFile.path}`}
                    projectId={savedProjectId}
                    filePath={selectedFile.path}
                    content={selectedFile.content}
                    role={projectRole}
                    userEmail={email}
                    apiFetch={apiFetch}
                    highlight={highlight}
                    onJump={setHighlight}
                  />
                )}
                {rightTab === 'comments' && savedProjectId && !selectedFile && (
                  <p className="muted">Open a file to leave line comments.</p>
                )}

                {rightTab === 'activity' && savedProjectId && (
                  <ActivityPanel
                    key={savedProjectId}
                    projectId={savedProjectId}
                    apiFetch={apiFetch}
                    onOpenFile={openActivityFile}
                  />
                )}
              </div>
              {showChat && savedProjectId && (
                <ChatPanel
                  key={savedProjectId}
                  projectId={savedProjectId}
                  files={importedFiles}
                  selectedFile={selectedFile}
                  apiFetch={apiFetch}
                  onFileApplied={applySavedFile}
                  onFileConflict={setFileConflict}
                />
              )}
            </section>
          </>
        )}

        <SavedProjects revision={projectRevision} onOpen={openProject} />

        <section className="card">
          <h2>Saved analyses</h2>
          {analysesLoading && <p className="muted">Loading saved analyses...</p>}
          {analysesError && <div className="error-banner">{analysesError}</div>}
          {deleteError && <div className="error-banner">{deleteError}</div>}
          {!analysesLoading && !analysesError && analyses.length === 0 && (
            <p className="muted">No saved analyses yet.</p>
          )}
          {!analysesLoading && analyses.length > 0 && (
            <div className="status-list">
              {analyses.map((analysis) => (
                <div key={analysis.id} className="status-row">
                  <Link className="status-main" to={`/dashboard/repo/${analysis.id}`}>
                    <div>
                      <div>{analysis.repositoryUrl}</div>
                      <span className="muted">{new Date(analysis.createdAt).toLocaleString()}</span>
                    </div>
                  </Link>
                  <div className="status-actions">
                    <Link className="pill" to={`/dashboard/repo/${analysis.id}`}>
                      View
                    </Link>
                    <button
                      className="btn btn-ghost"
                      type="button"
                      onClick={() => deleteAnalysis(analysis.id)}
                      disabled={deletingId === analysis.id}
                    >
                      {deletingId === analysis.id ? 'Removing...' : 'Remove'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

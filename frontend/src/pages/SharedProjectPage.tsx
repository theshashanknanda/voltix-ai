import { useCallback, useEffect, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth/authContext';
import { API_BASE_URL } from '../config';
import CodeViewer from '../components/CodeViewer';
import FileTree from '../components/FileTree';
import Markdown from '../components/Markdown';
import { savedSource } from '../markdown';

type SharedFile = { path: string; name: string; content: string; language: string };
type SharedProject = {
  label: string;
  source: string;
  createdAt: string;
  files: SharedFile[];
  analyses: { id: string; repositoryUrl: string; explanation: string; createdAt: string }[];
};

export default function SharedProjectPage() {
  const { token } = useParams();
  const [project, setProject] = useState<SharedProject | null>(null);
  const [error, setError] = useState('');
  const [selectedFile, setSelectedFile] = useState<SharedFile | null>(null);
  const [openTabPaths, setOpenTabPaths] = useState<string[]>([]);
  const [treeWidth, setTreeWidth] = useState(180);
  const { isAuthenticated, apiFetch } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [copying, setCopying] = useState(false);
  const [copyError, setCopyError] = useState('');
  const [copyUpgrade, setCopyUpgrade] = useState(false);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    fetch(`${API_BASE_URL}/api/shared/projects/${encodeURIComponent(token)}`, { signal: controller.signal })
      .then(async (res) => {
        if (res.status === 404) throw new Error('This shared project is unavailable.');
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load project');
        const loaded = data.project as SharedProject;
        setProject(loaded);
        const first = loaded.files[0] ?? null;
        setSelectedFile(first);
        setOpenTabPaths(first ? [first.path] : []);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Failed to load project');
      });
    return () => controller.abort();
  }, [token]);

  const saveCopy = async () => {
    setCopying(true);
    setCopyError('');
    setCopyUpgrade(false);
    try {
      const res = await apiFetch(`${API_BASE_URL}/api/shared/projects/${encodeURIComponent(token ?? '')}/fork`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setCopyUpgrade(res.status === 402);
        throw new Error(data.error || 'Unable to save a copy.');
      }
      navigate(`/dashboard?project=${encodeURIComponent(data.projectId)}`);
    } catch (err: unknown) {
      setCopyError(err instanceof Error ? err.message : 'Unable to save a copy.');
      setCopying(false);
    }
  };

  const handleFileSelect = useCallback((f: SharedFile) => {
    setOpenTabPaths((prev) => (prev.includes(f.path) ? prev : [...prev, f.path]));
    setSelectedFile(f);
  }, []);

  const closeTab = (path: string) => {
    const idx = openTabPaths.indexOf(path);
    if (idx < 0) return;
    const next = openTabPaths.filter((p) => p !== path);
    setOpenTabPaths(next);
    if (selectedFile?.path !== path) return;
    const fallbackPath = next[Math.min(idx, next.length - 1)] ?? null;
    setSelectedFile(project?.files.find((f) => f.path === fallbackPath) ?? null);
  };

  const onTreeResizeStart = (e: ReactMouseEvent) => {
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
  };

  const openTabs = openTabPaths
    .map((path) => project?.files.find((f) => f.path === path))
    .filter((f): f is SharedFile => !!f);

  return (
    <div className="page dashboard-page">
      <header className="nav">
        <div className="logo">
          <span className="logo-badge" />
          <Link to="/">Voltix AI</Link>
        </div>
      </header>

      <main className="container">
        <div className="breadcrumb">Shared <span>&gt;</span> Project</div>
        {error && <p className="error-banner">{error}</p>}
        {!error && !project && <p className="muted">Loading project...</p>}

        {project && (
          <>
            <div className="code-layout-header">
              <div className="code-layout-meta">
                <span className="accent">{project.label}</span>
                <span className="pill">{project.files.length} files</span>
                <span className="muted">Created {new Date(project.createdAt).toLocaleString()}</span>
              </div>
              {isAuthenticated ? (
                <button className="btn btn-primary" type="button" disabled={copying} onClick={() => void saveCopy()}>
                  {copying ? 'Saving copy...' : 'Save copy to my projects'}
                </button>
              ) : (
                <Link className="btn btn-primary" to={`/auth?returnTo=${encodeURIComponent(location.pathname)}`}>Sign in to save a copy</Link>
              )}
            </div>
            {copyError && (
              <div className="error-banner" role="alert">
                {copyError}
                {copyUpgrade && <Link className="btn btn-primary" to="/billing">View plans</Link>}
              </div>
            )}

            <section className="code-layout">
              <div
                className="code-layout-left"
                style={{ ['--file-tree-width' as string]: `${treeWidth}px` }}
              >
                <div className="file-tree-sidebar">
                  <div className="file-tree-title">
                    <span>Explorer</span>
                    <span className="file-tree-count">{project.files.length}</span>
                  </div>
                  <div className="file-tree-list">
                    <FileTree
                      files={project.files}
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
                    />
                  ) : (
                    <div className="code-viewer-empty">
                      <p>Select a file from the tree to open it</p>
                    </div>
                  )}
                </div>
              </div>

              <div className="card output-card code-layout-right">
                <h2>Saved analyses</h2>
                {project.analyses.length === 0 && <p className="muted">No saved analyses for this project.</p>}
                {project.analyses.map((analysis) => {
                  const source = savedSource(analysis.explanation);
                  return (
                    <div key={analysis.id}>
                      <h3 className="section-title">{analysis.repositoryUrl}</h3>
                      <p className="muted">Created {new Date(analysis.createdAt).toLocaleString()}</p>
                      {source ? (
                        <div className="code-viewer-card">
                          <CodeViewer
                            filename={analysis.repositoryUrl.split(/[:/]/).pop() || analysis.repositoryUrl}
                            content={source[2]}
                            language={source[1]}
                          />
                        </div>
                      ) : (
                        <div className="markdown">
                          <Markdown>{analysis.explanation}</Markdown>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}

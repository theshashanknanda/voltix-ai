import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import Markdown from '../components/Markdown';
import { useAuth } from '../auth/authContext';
import { API_BASE_URL } from '../config';
import CodeViewer from '../components/CodeViewer';
import { savedSource } from '../markdown';

type Analysis = {
  id: string;
  repositoryUrl: string;
  explanation: string;
  createdAt: string;
  projectId?: string | null;
  shareToken?: string | null;
};

type FileEntry = { path: string };

type TreeNode = {
  name: string;
  path: string;
  type: 'file' | 'folder';
  children?: TreeNode[];
};

const buildTree = (paths: string[]): TreeNode[] => {
  const root: TreeNode = { name: '', path: '', type: 'folder', children: [] };

  for (const filePath of paths) {
    const parts = filePath.split('/').filter(Boolean);
    let current = root;

    parts.forEach((part, index) => {
      const isFile = index === parts.length - 1;
      const existing = current.children?.find((child) => child.name === part);

      if (existing) {
        current = existing;
        return;
      }

      const nextNode: TreeNode = {
        name: part,
        path: current.path ? `${current.path}/${part}` : part,
        type: isFile ? 'file' : 'folder',
        children: isFile ? undefined : [],
      };

      current.children?.push(nextNode);
      current = nextNode;
    });
  }

  const sortTree = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    nodes.forEach((node) => node.children && sortTree(node.children));
  };

  if (root.children) {
    sortTree(root.children);
  }

  return root.children || [];
};

const TreeView = ({ nodes }: { nodes: TreeNode[] }) => {
  if (nodes.length === 0) {
    return <p className="muted">No files available.</p>;
  }

  return (
    <ul className="tree">
      {nodes.map((node) => (
        <li key={node.path}>
          <span className={`tree-item ${node.type}`}>{node.name}</span>
          {node.children && node.children.length > 0 && <TreeView nodes={node.children} />}
        </li>
      ))}
    </ul>
  );
};

export default function RepoAnalysisPage() {
  const { id, token } = useParams();
  const { logout, email, apiFetch } = useAuth();
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filesError, setFilesError] = useState('');
  const [shareToken, setShareToken] = useState<string | null>(null);
  const [shareError, setShareError] = useState('');
  const home = token ? '/' : '/dashboard';

  useEffect(() => {
    const fetchAnalysis = async () => {
      if (!id && !token) return;
      setLoading(true);
      setError('');
      try {
        const res = token
          ? await fetch(`${API_BASE_URL}/api/shared/analyses/${encodeURIComponent(token)}`)
          : await apiFetch(`${API_BASE_URL}/api/analyses/${id}`);
        if (token && res.status === 404) throw new Error('This shared analysis is unavailable.');
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load analysis');
        setAnalysis(data.analysis as Analysis);
        setShareToken(data.analysis.shareToken ?? null);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Failed to load analysis');
      } finally {
        setLoading(false);
      }
    };

    fetchAnalysis();
  }, [id, token, apiFetch]);

  const updateShare = async (method: 'POST' | 'DELETE') => {
    if (!analysis) return;
    setShareError('');
    try {
      const res = await apiFetch(`${API_BASE_URL}/api/analyses/${analysis.id}/share`, { method });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to update share link.');
      setShareToken(data.shareToken ?? null);
    } catch (err: unknown) {
      setShareError(err instanceof Error ? err.message : 'Unable to update share link.');
    }
  };

  useEffect(() => {
    const fetchFiles = async () => {
      if (!analysis?.projectId) return;

      setFilesError('');
      try {
        const res = await apiFetch(`${API_BASE_URL}/api/analyses/${analysis.id}/files`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load file tree');
        setFiles(Array.isArray(data.files) ? data.files : []);
      } catch (err: unknown) {
        setFilesError(err instanceof Error ? err.message : 'Failed to load file tree');
      }
    };

    fetchFiles();
  }, [analysis, apiFetch]);

  const tree = useMemo(() => buildTree(files.map((file) => file.path)), [files]);

  if (loading) {
    return (
      <div className="page">
        <header className="nav">
          <div className="logo">
            <span className="logo-badge" />
            <Link to={home}>Voltix AI</Link>
          </div>
        </header>
        <main className="container">
          <p className="muted">Loading analysis...</p>
        </main>
      </div>
    );
  }

  if (error) {
    return (
      <div className="page">
        <header className="nav">
          <div className="logo">
            <span className="logo-badge" />
            <Link to={home}>Voltix AI</Link>
          </div>
        </header>
        <main className="container">
          <p className="error-banner">{error}</p>
          {!token && <Link className="btn btn-ghost" to="/dashboard">Back to dashboard</Link>}
        </main>
      </div>
    );
  }

  if (!analysis) {
    return null;
  }

  const source = savedSource(analysis.explanation);
  const shareUrl = `${window.location.origin}/shared/analysis/${shareToken}`;

  return (
    <div className="page dashboard-page">
      <header className="nav">
        <div className="logo">
          <span className="logo-badge" />
          <Link to={home}>Voltix AI</Link>
        </div>
        {!token && (
          <div className="nav-actions">
            <Link className="btn btn-ghost" to="/">Landing</Link>
            <Link className="btn btn-ghost" to="/dashboard">Dashboard</Link>
            <span className="pill">Signed in as {email || 'user'}</span>
            <button className="btn btn-ghost" type="button" onClick={logout}>Logout</button>
          </div>
        )}
      </header>

      <main className="container">
        <div className="breadcrumb">{token ? 'Shared' : 'Dashboard'} <span>&gt;</span> Repository Analysis</div>

        <section className="workspace-grid">
          <div className="card">
            <h2>Repository</h2>
            <p className="muted">{analysis.repositoryUrl}</p>
            <div className="status-list">
              <p className="muted">Created {new Date(analysis.createdAt).toLocaleString()}</p>
            </div>
            {!token && (
              <>
                <h3 className="section-title">Share</h3>
                {shareToken ? (
                  <>
                    <p className="muted">{shareUrl}</p>
                    <div className="analysis-actions">
                      <button
                        className="btn btn-ghost"
                        type="button"
                        onClick={() => navigator.clipboard.writeText(shareUrl).catch(() => setShareError('Unable to copy link.'))}
                      >
                        Copy link
                      </button>
                      <button className="btn btn-ghost" type="button" onClick={() => void updateShare('DELETE')}>Revoke share link</button>
                    </div>
                  </>
                ) : (
                  <button className="btn btn-ghost" type="button" onClick={() => void updateShare('POST')}>Share</button>
                )}
                {shareError && <div className="error-banner">{shareError}</div>}
                <h3 className="section-title">File Tree</h3>
                {filesError && <div className="error-banner">{filesError}</div>}
                {!filesError && !analysis.projectId && (
                  <p className="muted">No saved project files for this analysis.</p>
                )}
                {!filesError && analysis.projectId && (
                  <>
                    <div className="file-tree">
                      <TreeView nodes={tree} />
                    </div>
                    <Link className="btn btn-ghost" to={`/dashboard?project=${analysis.projectId}`}>Open project</Link>
                  </>
                )}
              </>
            )}
          </div>

          <div className="card output-card">
            <h2>Saved Analysis</h2>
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
        </section>
      </main>
    </div>
  );
}

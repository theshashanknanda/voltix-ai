import { Link } from 'react-router-dom';
import CodeViewer from '../components/CodeViewer';
import Nav from '../components/Nav';

const SAMPLE = `export async function loadOrders(userId) {
  const user = await db.users.find(userId);
  const orders = [];
  for (const id of user.orderIds) {
    orders.push(await db.orders.find(id));
  }
  return orders;
}`;
const SAMPLE_LINES = { start: 4, end: 6 };

const FEATURES = [
  ['Explain a file or one function', 'Open a file for a plain-language walkthrough, or name a single function and get just that.'],
  ['Maintainability score', 'A score out of 100 with findings pinned to line ranges. Each one says why it matters and what to do.'],
  ['Document', 'Add comments to a file in place, then save the documented version.'],
  ['Project chat', 'Ask about the project you have open. Apply a suggested edit to the file or dismiss it.'],
  ['Comments and sharing', 'Comment on line ranges, invite collaborators as viewers or editors, or send a read-only link.'],
];

export default function LandingPage() {
  return (
    <div className="page">
      <Nav />

      <main className="container">
        <section className="hero">
          <div>
            <p className="eyebrow">JavaScript · TypeScript · Python · Java · Go</p>
            <h1>Read unfamiliar code with the explanation beside it.</h1>
            <p className="lead">
              Import a GitHub repository or a ZIP, open any file, and Voltix explains it, scores its maintainability,
              and points at the lines worth fixing.
            </p>
            <div className="hero-actions">
              <Link className="btn btn-primary" to="/auth">Get started</Link>
            </div>
          </div>
          <div className="hero-demo">
            <CodeViewer filename="orders.js" content={SAMPLE} language="javascript" highlight={SAMPLE_LINES} />
            <div className="finding">
              <div className="finding-body">
                <div className="finding-heading">
                  <span className="severity severity-medium">medium</span>
                  <p className="finding-title">Sequential awaits in a loop</p>
                  <span className="pill">Lines 4-6</span>
                </div>
                <p className="finding-category">Example finding · performance</p>
                <p className="finding-detail">
                  Each order waits for the one before it. Start the lookups together with Promise.all, or fetch every
                  id in one query.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section>
          <h2 className="section-title">What it does</h2>
          <div className="feature-grid">
            {FEATURES.map(([title, body]) => (
              <article className="card" key={title}>
                <h3>{title}</h3>
                <p className="muted">{body}</p>
              </article>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}

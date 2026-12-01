import Dashboard from '../Dashboard';

export const dynamic = 'force-dynamic';

export default function AppPage() {
  return (
    <div className="wrap">
      <header className="masthead">
        <div>
          <h1>Basil &amp; Brass</h1>
          <p>Every guest accounted for.</p>
        </div>
        <a className="heroCtaQuiet heroCta" href="/">
          Back to overview
        </a>
      </header>
      <Dashboard />
    </div>
  );
}

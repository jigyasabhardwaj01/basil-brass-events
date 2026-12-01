import Dashboard from '../Dashboard';

export const dynamic = 'force-dynamic';

export default function AppPage() {
  return (
    <div className="wrap">
      <header className="masthead">
        <h1>Basil &amp; Brass Events</h1>
        <p>Guest list in, defensible headcount out. The system never guesses.</p>
      </header>
      <Dashboard />
    </div>
  );
}

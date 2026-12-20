import { useRoute } from '@/lib/router';
import { useTheme } from '@/lib/theme';

export function App() {
  const route = useRoute();
  const { preference, cycleTheme } = useTheme();

  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl flex-col gap-6 px-4 py-10">
      <header className="flex items-center justify-between border-b border-border pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-text">
            db-study
          </h1>
          <p className="text-sm text-text-muted">
            MySQL (InnoDB) &amp; PostgreSQL Internals
          </p>
        </div>
        <button
          type="button"
          onClick={cycleTheme}
          className="rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text hover:bg-surface-2"
        >
          Theme: {preference}
        </button>
      </header>
      <section className="rounded-lg border border-border bg-surface p-6">
        <p className="text-sm text-text-muted">
          Scaffold ready. Current route:{' '}
          <code className="font-mono text-text">{route.page}</code>
        </p>
      </section>
    </main>
  );
}

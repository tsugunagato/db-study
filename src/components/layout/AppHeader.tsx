import { Database, Monitor, Moon, Sun } from 'lucide-react';
import type { ResolvedTheme, ThemePreference } from '@/lib/theme';

export interface AppHeaderProps {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  onCycleTheme: () => void;
}

const THEME_LABEL: Record<ThemePreference, string> = {
  system: '自動',
  light: 'ライト',
  dark: 'ダーク',
};

export function AppHeader({
  preference,
  resolved,
  onCycleTheme,
}: AppHeaderProps) {
  const Icon =
    preference === 'system' ? Monitor : resolved === 'dark' ? Moon : Sun;

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-surface/90 backdrop-blur">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-2.5">
        <a
          href="#/"
          className="flex min-w-0 items-center gap-2.5 text-text no-underline transition-opacity hover:opacity-85"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">
            <Database className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-base font-bold tracking-tight text-text">
              db-study
            </div>
            <div className="truncate text-[11px] leading-tight text-text-muted">
              MySQL &amp; PostgreSQL 内部構造・大量データ帳
            </div>
          </div>
        </a>

        <button
          type="button"
          onClick={onCycleTheme}
          aria-label={`テーマを切替（現在: ${THEME_LABEL[preference]}）`}
          title={`テーマ: ${THEME_LABEL[preference]}`}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-2 hover:text-text"
        >
          <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Loader2, TrendingUp, Users } from 'lucide-react';

type CatalogEntry = { name: string; count: number; users: number; lastSeen: string | null };
type Point = { date: string; label: string; count: number; users: number };
type Trend = { event: string; days: number; total: number; uniqueUsers: number; points: Point[] };

const WINDOWS = [7, 30, 90];

export default function TrendsView() {
  const [projectId, setProjectId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [event, setEvent] = useState<string>('');
  const [days, setDays] = useState(30);
  const [trend, setTrend] = useState<Trend | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Resolve the workspace + its event catalog once.
  useEffect(() => {
    (async () => {
      try {
        const p = await fetch('/api/projects', { cache: 'no-store' }).then((r) => r.json());
        const id = Array.isArray(p?.projects) ? p.projects[0]?.id : null;
        setProjectId(id);
        if (!id) {
          setLoading(false);
          return;
        }
        const c = await fetch(`/api/v1/insights/catalog?projectId=${encodeURIComponent(id)}&days=90`, { cache: 'no-store' }).then((r) => r.json());
        const events: CatalogEntry[] = Array.isArray(c?.events) ? c.events : [];
        setCatalog(events);
        setEvent((prev) => prev || events[0]?.name || '');
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load event catalog');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const loadTrend = useCallback(async () => {
    if (!projectId || !event) return;
    setLoading(true);
    try {
      const r = await fetch(`/api/v1/insights/trends?projectId=${encodeURIComponent(projectId)}&event=${encodeURIComponent(event)}&days=${days}`, { cache: 'no-store' });
      const d = await r.json();
      setTrend(d?.trend ?? null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load trend');
    } finally {
      setLoading(false);
    }
  }, [projectId, event, days]);

  useEffect(() => {
    void loadTrend();
  }, [loadTrend]);

  const maxCount = useMemo(() => Math.max(...(trend?.points.map((p) => p.count) ?? [0]), 1), [trend]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <span className="eyebrow">Insights</span>
          <h1 className="mt-2 text-[28px] font-medium leading-tight tracking-[-0.025em] text-ink">Trends</h1>
          <p className="mt-1 max-w-2xl text-[13px] text-ink-soft">
            Track any event over time. Pick one and a window — no query language, no config.
          </p>
        </div>
        <div className="flex items-center gap-1.5 self-start sm:self-auto">
          {WINDOWS.map((w) => (
            <button
              key={w}
              onClick={() => setDays(w)}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                days === w ? 'bg-accent text-white' : 'border border-line bg-white text-ink-soft hover:text-accent'
              }`}
            >
              {w}d
            </button>
          ))}
        </div>
      </div>

      {catalog.length > 0 && (
        <div className="flex flex-wrap gap-1.5 rounded-card border border-line bg-white p-4">
          {catalog.map((c) => (
            <button
              key={c.name}
              onClick={() => setEvent(c.name)}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                event === c.name ? 'bg-accent text-white' : 'border border-line bg-paper text-ink-soft hover:text-accent'
              }`}
            >
              {c.name.replace(/_/g, ' ')} ({c.count})
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="rounded-card border border-danger/40 bg-danger-tint p-4 text-sm text-danger">{error}</div>
      )}

      {loading && !trend && (
        <div className="flex items-center justify-center gap-2 py-20 text-xs text-ink-soft">
          <Loader2 size={14} className="animate-spin text-accent" /> Loading trend…
        </div>
      )}

      {!loading && catalog.length === 0 && (
        <div className="rounded-card border border-line bg-white p-12 text-center">
          <BarChart3 size={30} className="mx-auto mb-3 text-ink-faint" />
          <h3 className="text-[14px] font-medium text-ink">No events yet</h3>
          <p className="mx-auto mt-1 max-w-md text-xs text-ink-soft">
            Install the SDK and send events — they show up here within seconds. You can also click “Simulate Events” on the Live Events page.
          </p>
        </div>
      )}

      {trend && (
        <div className="space-y-5">
          <div className="grid gap-px overflow-hidden rounded-card border border-line bg-line sm:grid-cols-3">
            <Stat label="Total events" value={trend.total} icon={<BarChart3 size={13} />} />
            <Stat label="Unique users" value={trend.uniqueUsers} icon={<Users size={13} />} />
            <Stat label="Window" value={`${trend.days} days`} icon={<TrendingUp size={13} />} />
          </div>

          <div className="rounded-card border border-line bg-white p-5">
            <div className="flex h-56 items-end gap-1">
              {trend.points.map((p) => (
                <div key={p.date} className="group relative flex flex-1 flex-col items-center justify-end" title={`${p.label}: ${p.count}`}>
                  <div
                    className="w-full rounded-t bg-accent/80 transition-colors group-hover:bg-accent"
                    style={{ height: `${Math.max(2, (p.count / maxCount) * 200)}px` }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-3 flex justify-between font-mono text-[10px] text-ink-faint">
              <span>{trend.points[0]?.label}</span>
              <span>{trend.points[trend.points.length - 1]?.label}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, icon }: { label: string; value: number | string; icon: React.ReactNode }) {
  return (
    <div className="bg-white px-4 py-3">
      <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-ink-faint">
        {icon}
        {label}
      </p>
      <p className="mt-1 text-[20px] font-medium tabular-nums text-ink">{value}</p>
    </div>
  );
}

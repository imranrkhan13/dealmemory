'use client';

import { useCallback, useEffect, useState } from 'react';
import { Filter, Loader2, Plus, X } from 'lucide-react';

type CatalogEntry = { name: string; count: number };
type FunnelStep = { event: string; label: string; count: number; conversionFromStart: number; conversionFromPrev: number };
type FunnelResult = { steps: FunnelStep[]; entered: number; completed: number; conversionRate: number; days: number };

const DEFAULT_FUNNEL = ['trial_started', 'integration_connected', 'first_value_reached', 'payment_completed'];
const WINDOWS = [7, 30, 90];

export default function FunnelsView() {
  const [projectId, setProjectId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [steps, setSteps] = useState<string[]>(DEFAULT_FUNNEL);
  const [days, setDays] = useState(30);
  const [result, setResult] = useState<FunnelResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const p = await fetch('/api/projects', { cache: 'no-store' }).then((r) => r.json());
        const id = Array.isArray(p?.projects) ? p.projects[0]?.id : null;
        setProjectId(id);
        if (!id) return;
        const c = await fetch(`/api/v1/insights/catalog?projectId=${encodeURIComponent(id)}&days=90`, { cache: 'no-store' }).then((r) => r.json());
        setCatalog(Array.isArray(c?.events) ? c.events : []);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load event catalog');
      }
    })();
  }, []);

  const loadFunnel = useCallback(async () => {
    if (!projectId || steps.filter(Boolean).length === 0) return;
    setLoading(true);
    try {
      const r = await fetch(`/api/v1/insights/funnel?projectId=${encodeURIComponent(projectId)}&steps=${encodeURIComponent(steps.join(','))}&days=${days}`, { cache: 'no-store' });
      const d = await r.json();
      setResult(d?.funnel ?? null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load funnel');
    } finally {
      setLoading(false);
    }
  }, [projectId, steps, days]);

  useEffect(() => {
    void loadFunnel();
  }, [loadFunnel]);

  const setStepAt = (i: number, value: string) => setSteps((prev) => prev.map((s, idx) => (idx === i ? value : s)));
  const addStep = () => setSteps((prev) => (prev.length >= 8 ? prev : [...prev, '']));
  const removeStep = (i: number) => setSteps((prev) => (prev.length <= 1 ? prev : prev.filter((_, idx) => idx !== i)));

  const maxCount = Math.max(...(result?.steps.map((s) => s.count) ?? [0]), 1);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <span className="eyebrow">Insights</span>
          <h1 className="mt-2 text-[28px] font-medium leading-tight tracking-[-0.025em] text-ink">Funnels</h1>
          <p className="mt-1 max-w-2xl text-[13px] text-ink-soft">
            Ordered conversion path across events. Pick steps from your catalog and see where users drop off.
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

      {/* Step builder */}
      <div className="space-y-3 rounded-card border border-line bg-white p-4">
        <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-ink-faint">
          <Filter size={12} /> Steps
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {steps.map((s, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <span className="grid h-5 w-5 place-items-center rounded-full bg-accent-tint font-mono text-[10px] font-semibold text-accent">
                {i + 1}
              </span>
              <select
                value={s}
                onChange={(e) => setStepAt(i, e.target.value)}
                className="rounded-lg border border-line bg-paper px-2 py-1.5 text-xs text-ink focus:border-accent"
              >
                <option value="">Select event…</option>
                {catalog.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
                {s && !catalog.some((c) => c.name === s) && <option value={s}>{s}</option>}
              </select>
              {steps.length > 1 && (
                <button onClick={() => removeStep(i)} className="text-ink-faint hover:text-danger" aria-label="Remove step">
                  <X size={13} />
                </button>
              )}
              {i < steps.length - 1 && <span className="text-ink-faint">→</span>}
            </div>
          ))}
          {steps.length < 8 && (
            <button onClick={addStep} className="inline-flex items-center gap-1 rounded-lg border border-line px-2 py-1.5 text-xs text-ink-soft hover:text-accent">
              <Plus size={12} /> Add step
            </button>
          )}
        </div>
      </div>

      {error && <div className="rounded-card border border-danger/40 bg-danger-tint p-4 text-sm text-danger">{error}</div>}

      {loading && !result && (
        <div className="flex items-center justify-center gap-2 py-20 text-xs text-ink-soft">
          <Loader2 size={14} className="animate-spin text-accent" /> Computing funnel…
        </div>
      )}

      {result && result.steps.length > 0 && (
        <div className="space-y-5">
          <div className="grid gap-px overflow-hidden rounded-card border border-line bg-line sm:grid-cols-3">
            <Stat label="Entered" value={result.entered} />
            <Stat label="Completed" value={result.completed} />
            <Stat label="Conversion" value={`${result.conversionRate}%`} />
          </div>

          <div className="space-y-2 rounded-card border border-line bg-white p-5">
            {result.steps.map((s) => (
              <div key={s.event} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium capitalize text-ink">{s.label}</span>
                  <span className="font-mono tabular-nums text-ink-soft">
                    {s.count} · {s.conversionFromStart}% of start · {s.conversionFromPrev}% of prev
                  </span>
                </div>
                <div className="h-6 overflow-hidden rounded-md bg-paper">
                  <div className="h-full rounded-md bg-accent/80" style={{ width: `${Math.max(1, (s.count / maxCount) * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>

          {result.entered === 0 && (
            <p className="text-xs text-ink-soft">
              No users entered this funnel in the last {result.days} days. Try different events, or send events from the SDK.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="bg-white px-4 py-3">
      <p className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">{label}</p>
      <p className="mt-1 text-[20px] font-medium tabular-nums text-ink">{value}</p>
    </div>
  );
}

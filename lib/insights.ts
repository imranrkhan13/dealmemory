import { prisma, ensureDatabaseSchema } from './db';

/**
 * Self-serve product analytics over raw events — the "PostHog basics" layer.
 * Kept DB-backed and dependency-free so the console can offer trends and funnels
 * without any new setup surface.
 */

export const DEFAULT_WINDOW_DAYS = 30;
export const MAX_WINDOW_DAYS = 90;

export type CatalogEntry = {
  name: string;
  count: number;
  lastSeen: string | null;
  users: number;
};

/** Distinct event names with volume, last-seen, and distinct-user counts. */
export async function eventCatalog(projectId: string, days = DEFAULT_WINDOW_DAYS): Promise<CatalogEntry[]> {
  if (!projectId) return [];
  await ensureDatabaseSchema();
  const since = new Date(Date.now() - clampDays(days) * 86400000);

  const [rows, grouped] = await Promise.all([
    prisma.activationEvent.findMany({
      where: { projectId, occurredAt: { gte: since } },
      select: { name: true, occurredAt: true, trialUserId: true },
    }),
    prisma.activationEvent.groupBy({
      by: ['name'],
      where: { projectId, occurredAt: { gte: since } },
      _count: { _all: true },
    }),
  ]);

  const users = new Map<string, Set<string>>();
  const lastSeen = new Map<string, number>();
  for (const r of rows) {
    if (!users.has(r.name)) users.set(r.name, new Set());
    users.get(r.name)!.add(r.trialUserId);
    const t = r.occurredAt.getTime();
    if (!lastSeen.has(r.name) || t > lastSeen.get(r.name)!) lastSeen.set(r.name, t);
  }

  return grouped
    .map((g) => ({
      name: g.name,
      count: g._count._all,
      users: users.get(g.name)?.size ?? 0,
      lastSeen: lastSeen.has(g.name) ? new Date(lastSeen.get(g.name)!).toISOString() : null,
    }))
    .sort((a, b) => b.count - a.count);
}

export type TrendPoint = { date: string; label: string; count: number; users: number };
export type TrendResult = {
  event: string;
  days: number;
  total: number;
  uniqueUsers: number;
  points: TrendPoint[];
};

/** Daily time series of one event over a window. */
export async function trends(projectId: string, event: string, days = DEFAULT_WINDOW_DAYS): Promise<TrendResult> {
  const window = clampDays(days);
  const empty: TrendResult = { event, days: window, total: 0, uniqueUsers: 0, points: buildEmptyPoints(window) };
  if (!projectId || !event) return empty;
  await ensureDatabaseSchema();

  const since = startOfDay(new Date(Date.now() - (window - 1) * 86400000));
  const rows = await prisma.activationEvent.findMany({
    where: { projectId, name: event, occurredAt: { gte: since } },
    select: { occurredAt: true, trialUserId: true },
  });

  const byDay = new Map<string, { count: number; users: Set<string> }>();
  for (const p of empty.points) byDay.set(p.date, { count: 0, users: new Set() });
  const allUsers = new Set<string>();

  for (const r of rows) {
    const key = r.occurredAt.toISOString().slice(0, 10);
    const bucket = byDay.get(key);
    if (!bucket) continue;
    bucket.count += 1;
    bucket.users.add(r.trialUserId);
    allUsers.add(r.trialUserId);
  }

  const points = empty.points.map((p) => ({
    ...p,
    count: byDay.get(p.date)!.count,
    users: byDay.get(p.date)!.users.size,
  }));

  return {
    event,
    days: window,
    total: points.reduce((sum, p) => sum + p.count, 0),
    uniqueUsers: allUsers.size,
    points,
  };
}

export type FunnelStep = { event: string; label: string; count: number; conversionFromStart: number; conversionFromPrev: number };
export type FunnelResult = { steps: FunnelStep[]; entered: number; completed: number; conversionRate: number; days: number };

/**
 * Ordered, per-user funnel. A user advances only if they perform step N after
 * step N-1 within the window — the standard ordered funnel definition.
 */
export async function funnel(
  projectId: string,
  stepEvents: string[],
  days = DEFAULT_WINDOW_DAYS
): Promise<FunnelResult> {
  const window = clampDays(days);
  const steps = stepEvents.filter(Boolean).slice(0, 8);
  if (!projectId || steps.length === 0) {
    return { steps: [], entered: 0, completed: 0, conversionRate: 0, days: window };
  }
  await ensureDatabaseSchema();

  const since = new Date(Date.now() - window * 86400000);
  const rows = await prisma.activationEvent.findMany({
    where: { projectId, name: { in: steps }, occurredAt: { gte: since } },
    select: { name: true, occurredAt: true, trialUserId: true },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
  });

  // Per user, ordered list of (name, time)
  const perUser = new Map<string, { name: string; t: number }[]>();
  for (const r of rows) {
    if (!perUser.has(r.trialUserId)) perUser.set(r.trialUserId, []);
    perUser.get(r.trialUserId)!.push({ name: r.name, t: r.occurredAt.getTime() });
  }

  const stepIndex = new Map<string, number>(steps.map((s, i) => [s, i] as [string, number]));
  const counts = new Array(steps.length).fill(0);

  for (const events of Array.from(perUser.values())) {
    let cursor = 0; // next step required
    for (const e of events) {
      const idx = stepIndex.get(e.name);
      if (idx === cursor) {
        counts[cursor] += 1;
        cursor += 1;
        if (cursor === steps.length) break;
      }
    }
  }

  const entered = counts[0] ?? 0;
  const completed = counts[counts.length - 1] ?? 0;
  const funnelSteps: FunnelStep[] = steps.map((event, i) => ({
    event,
    label: event.replace(/_/g, ' '),
    count: counts[i],
    conversionFromStart: entered ? round2((counts[i] / entered) * 100) : 0,
    conversionFromPrev: i === 0 ? 100 : counts[i - 1] ? round2((counts[i] / counts[i - 1]) * 100) : 0,
  }));

  return {
    steps: funnelSteps,
    entered,
    completed,
    conversionRate: entered ? round2((completed / entered) * 100) : 0,
    days: window,
  };
}

/** Curated default funnel: the trial → activation → payment path. */
export const DEFAULT_FUNNEL = ['trial_started', 'integration_connected', 'first_value_reached', 'payment_completed'];

function clampDays(days: number): number {
  const n = Math.floor(Number(days));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_WINDOW_DAYS;
  return Math.min(n, MAX_WINDOW_DAYS);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function startOfDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function buildEmptyPoints(days: number): TrendPoint[] {
  const points: TrendPoint[] = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = startOfDay(new Date(now.getTime() - i * 86400000));
    points.push({
      date: d.toISOString().slice(0, 10),
      label: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
      count: 0,
      users: 0,
    });
  }
  return points;
}

import { journeys } from './intelligence';
import type { Journey } from './intelligence';
import { diagnoseOnboarding, getReadableEventName, classifyEvent } from './customer-memory';
import type { ActivationEvent } from '@/packages/shared/src/events';

/**
 * Predictive analytics for deal / activation intelligence.
 *
 * Everything runs off a SINGLE project snapshot (`ProjectModel`) so scoring N users is
 * O(N · features) instead of N full re-queries. All predictors are async and share the
 * same model, so the API layer fetches the project exactly once.
 *
 * The conversion model is a real (if small) logistic regression trained at request time on
 * the project's own labelled users — converted (paid / activated) vs not — using behavioural
 * features. It falls back to a transparent prior when a project has too little labelled data,
 * so the numbers degrade gracefully instead of guessing.
 */

// ── Public types ────────────────────────────────────────────────────────────

export type ConversionFactors = { positive: string[]; negative: string[] };

export type ConversionPrediction = {
  probability: number;
  factors: ConversionFactors;
  confidence: 'high' | 'medium' | 'low';
};

export type AtRiskUser = {
  userId: string;
  probability: number;
  lastAction: string;
  lastActionTime: string;
  inactiveHours: number;
  progressPercent: number;
  recommendation: string;
  factors: ConversionFactors;
};

export type DiscoveredFunnel = {
  path: string[];
  readablePath: string[];
  count: number;
  conversionRate: number;
  dropOff: { atStep: string; dropped: number; dropRate: number } | null;
  label: string;
};

export type NextActionPrediction = {
  nextAction: string;
  nextActionName: string;
  probability: number;
  similarUsers: number;
  rationale: string;
};

export type BehavioralCluster = {
  name: string;
  users: string[];
  size: number;
  centroid: {
    eventCount: number;
    activeDays: number;
    weekendRatio: number;
    frictionRatio: number;
    milestoneRatio: number;
    recencyDays: number;
  };
  profile: string;
  recommendation: string;
};

export type PredictionSummary = {
  userId: string;
  conversionProbability: number;
  atRisk: boolean;
  nextLikelyAction: string;
  behavioralArchetype: string;
  funnelStep: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ACTIVATION_EVENTS = ['first_map_generated', 'activation_completed', 'first_value_reached'];
const DEFAULT_VALUE_EVENTS = ['payment_completed', 'subscribed', 'purchase'];

// ── Feature model ───────────────────────────────────────────────────────────

const FEATURE_NAMES = [
  'bias',
  'log_events',
  'active_days_norm',
  'friction_ratio',
  'milestone_ratio',
  'activated',
  'checkout',
  'recency_norm',
  'weekend_ratio',
  'velocity_norm',
] as const;

function getProps(e: ActivationEvent): Record<string, unknown> {
  return (e.properties ?? {}) as Record<string, unknown>;
}

/** Sorted (ascending) copy of an event list by occurrence time. */
function sortByTime(items: ActivationEvent[]): ActivationEvent[] {
  return [...items].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
}

/** Unique event names in first-appearance order — a stable "fundamental sequence". */
function dedupeConsecutive(names: string[]): string[] {
  const out: string[] = [];
  for (const n of names) if (out.length === 0 || out[out.length - 1] !== n) out.push(n);
  return out;
}

function userPrefix(j: Journey): string[] {
  return dedupeConsecutive(sortByTime(j.events).map((e) => e.name));
}

function isWeekend(d: Date): boolean {
  const day = d.getUTCDay();
  return day === 0 || day === 6;
}

/** Immutable per-user snapshot shared by every predictor. Computed once per request. */
export interface UserFeatures {
  userId: string;
  eventCount: number;
  daysActive: number;
  frictionRatio: number;
  milestoneRatio: number;
  activated: number;
  checkout: number;
  recencyDays: number;
  weekendRatio: number;
  velocity: number;
  prefix: string[];
}

/** Project-wide training snapshot derived from a single `journeys()` load. */
export interface ProjectModel {
  projectId: string;
  journeys: Journey[];
  users: UserFeatures[];
  convertedIds: Set<string>;
  nextEventDist: Map<string, Map<string, number>>;
  activationEvents: Set<string>;
  referenceNow: number;
}

function isConverted(j: Journey, activationEvents: Set<string>): boolean {
  return j.events.some((e) => DEFAULT_VALUE_EVENTS.includes(e.name) || activationEvents.has(e.name));
}

export function buildProjectModel(
  projectId: string,
  allJourneys: Journey[],
  opts: { activationEvents?: string[]; now?: number } = {}
): ProjectModel {
  const referenceNow = opts.now ?? Date.now();
  const activationEvents = new Set(opts.activationEvents ?? DEFAULT_ACTIVATION_EVENTS);

  const users: UserFeatures[] = [];
  const convertedIds = new Set<string>();
  const nextEventDist = new Map<string, Map<string, number>>();

  for (const j of allJourneys) {
    const events = j.events;
    if (!events.length) continue;

    const sorted = sortByTime(events);
    const first = new Date(sorted[0].occurredAt).getTime();
    const last = new Date(sorted[sorted.length - 1].occurredAt).getTime();

    let friction = 0;
    let milestone = 0;
    let weekend = 0;
    let activated = 0;
    let checkout = 0;
    const days = new Set<number>();

    for (const e of sorted) {
      const cls = classifyEvent(e);
      if (cls.isFailure) friction++;
      if (cls.isMilestone) milestone++;
      const d = new Date(e.occurredAt);
      if (isWeekend(d)) weekend++;
      if (activationEvents.has(e.name)) activated++;
      if (e.name === 'checkout_started' || getProps(e).stage === 'checkout') checkout++;
      const day = new Date(d);
      day.setHours(0, 0, 0, 0);
      days.add(day.getTime());
    }

    users.push({
      userId: j.userId,
      eventCount: sorted.length,
      daysActive: days.size,
      frictionRatio: friction / sorted.length,
      milestoneRatio: milestone / sorted.length,
      activated: activated > 0 ? 1 : 0,
      checkout: checkout > 0 ? 1 : 0,
      recencyDays: Math.max(0, Math.round((referenceNow - last) / DAY_MS)),
      weekendRatio: weekend / sorted.length,
      velocity: sorted.length / Math.max(1, (last - first) / DAY_MS || 1),
      prefix: dedupeConsecutive(sorted.map((e) => e.name)),
    });

    if (isConverted(j, activationEvents)) convertedIds.add(j.userId);

    const seq = users[users.length - 1].prefix;
    for (let i = 0; i + 1 < seq.length; i++) {
      const dist = nextEventDist.get(seq[i]) ?? new Map<string, number>();
      dist.set(seq[i + 1], (dist.get(seq[i + 1]) ?? 0) + 1);
      nextEventDist.set(seq[i], dist);
    }
  }

  return { projectId, journeys: allJourneys, users, convertedIds, nextEventDist, activationEvents, referenceNow };
}

function normalizeFeature(name: string, raw: number): number {
  switch (name) {
    case 'log_events':
      return Math.min(1, Math.log1p(raw) / Math.log1p(50));
    case 'velocity_norm':
      return Math.min(1, raw / 5);
    case 'recency_norm':
      return Math.min(1, raw / 30);
    case 'active_days_norm':
      return Math.min(1, raw / 30);
    default:
      return raw;
  }
}

function featureVector(f: UserFeatures): number[] {
  const raw: Record<string, number> = {
    bias: 1,
    log_events: f.eventCount,
    active_days_norm: f.daysActive,
    friction_ratio: f.frictionRatio,
    milestone_ratio: f.milestoneRatio,
    activated: f.activated,
    checkout: f.checkout,
    recency_norm: f.recencyDays,
    weekend_ratio: f.weekendRatio,
    velocity_norm: f.velocity,
  };
  return FEATURE_NAMES.map((name) => normalizeFeature(name, raw[name] ?? 0));
}

// ── Logistic regression (trained on the project's own labels) ───────────────

const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function trainLogistic(X: number[][], y: number[], opts: { epochs?: number; lr?: number; l2?: number } = {}): number[] {
  const epochs = opts.epochs ?? 350;
  const lr = opts.lr ?? 0.5;
  const l2 = opts.l2 ?? 0.01;
  const d = X[0]?.length ?? 0;
  const w = new Array(d).fill(0);
  if (!X.length || d === 0) return w;

  for (let epoch = 0; epoch < epochs; epoch++) {
    const grad = new Array(d).fill(0);
    for (let i = 0; i < X.length; i++) {
      const err = sigmoid(dot(w, X[i])) - y[i];
      for (let j = 0; j < d; j++) grad[j] += err * X[i][j];
    }
    for (let j = 0; j < d; j++) {
      // Bias term is not regularized.
      w[j] -= lr * (grad[j] / X.length + (j === 0 ? 0 : l2 * w[j]));
    }
  }
  return w;
}

interface TrainedModel {
  weights: number[] | null; // null → transparent fallback
  support: number;
  baseRate: number;
}

/** Fit a conversion classifier. Falls back to a base-rate blend when labels are too sparse. */
function trainConversionModel(model: ProjectModel): TrainedModel {
  const X: number[][] = [];
  const y: number[] = [];
  for (const f of model.users) {
    X.push(featureVector(f));
    y.push(model.convertedIds.has(f.userId) ? 1 : 0);
  }
  const positives = y.reduce((a, b) => a + b, 0);
  const baseRate = y.length ? positives / y.length : 0.5;

  if (X.length >= 10 && positives >= 3 && y.length - positives >= 3) {
    return { weights: trainLogistic(X, y), support: X.length, baseRate };
  }
  return { weights: null, support: X.length, baseRate };
}

function predictProbability(f: UserFeatures, trained: TrainedModel): number {
  if (trained.weights) return sigmoid(dot(trained.weights, featureVector(f)));
  let p = trained.baseRate;
  if (f.activated) p += 0.25;
  if (f.checkout) p += 0.15;
  p += Math.min(0.15, f.milestoneRatio * 0.5);
  p -= Math.min(0.3, f.frictionRatio * 0.6);
  if (f.recencyDays > 7 && !f.activated) p -= 0.15;
  return Math.max(0, Math.min(1, p));
}

function buildFactors(f: UserFeatures): ConversionFactors {
  const positive: string[] = [];
  const negative: string[] = [];

  if (f.activated) positive.push('Reached a core activation milestone');
  if (f.checkout) positive.push('Started checkout — high intent');
  if (f.milestoneRatio > 0.25) positive.push(`${(f.milestoneRatio * 100).toFixed(0)}% of actions are conversion milestones`);
  if (f.velocity >= 1) positive.push(`Active cadence of ${f.velocity.toFixed(1)} events/day`);
  if (f.frictionRatio < 0.1 && f.eventCount >= 5) positive.push('Low friction — few errors encountered');

  if (f.recencyDays >= 7 && !f.activated) negative.push(`No activity for ${f.recencyDays} days`);
  if (f.frictionRatio > 0.35) negative.push(`High friction (${(f.frictionRatio * 100).toFixed(0)}% of actions are errors)`);
  if (!f.activated && f.eventCount >= 5) negative.push('Has not reached an activation milestone yet');
  if (f.eventCount < 3) negative.push('Very little behavioural signal to learn from');

  return { positive, negative };
}

function confidenceFor(f: UserFeatures, trained: TrainedModel): 'high' | 'medium' | 'low' {
  if (trained.support < 10) return 'low';
  if (f.eventCount >= 20 && trained.support >= 30) return 'high';
  if (f.eventCount >= 8) return 'medium';
  return 'low';
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

// ── Predictors ──────────────────────────────────────────────────────────────

/** Conversion probability for a single user (0.0 – 1.0), with driving factors and confidence. */
export async function predictConversionProbability(userId: string, projectId: string): Promise<ConversionPrediction> {
  const model = buildProjectModel(projectId, await journeys(projectId));
  const f = model.users.find((u) => u.userId === userId);
  if (!f) {
    return { probability: 0, factors: { positive: [], negative: ['No journey data for this user'] }, confidence: 'low' };
  }
  const trained = trainConversionModel(model);
  return { probability: round3(predictProbability(f, trained)), factors: buildFactors(f), confidence: confidenceFor(f, trained) };
}

/**
 * Discover the highest-converting ordered event sequences, with per-step cumulative
 * conversion and the biggest drop-off. Works on real event streams, not just canonical funnels.
 */
export async function discoverFunnels(projectId: string, minSupport = 5): Promise<{
  funnels: DiscoveredFunnel[];
  topFunnel: DiscoveredFunnel | null;
  totalUsers: number;
}> {
  const allJourneys = await journeys(projectId);
  const totalUsers = allJourneys.length;
  if (totalUsers < minSupport) return { funnels: [], topFunnel: null, totalUsers };

  const sequences = allJourneys.map((j) => userPrefix(j)).filter((seq) => seq.length >= 3);

  const tripleCounts = new Map<string, number>();
  for (const seq of sequences) {
    for (let i = 0; i + 2 < seq.length; i++) {
      const triple = `${seq[i]}\u0000${seq[i + 1]}\u0000${seq[i + 2]}`;
      tripleCounts.set(triple, (tripleCounts.get(triple) ?? 0) + 1);
    }
  }

  const funnels: DiscoveredFunnel[] = Array.from(tripleCounts.entries())
    .filter(([, count]) => count >= minSupport)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([key, count]) => {
      const path = key.split('\u0000');
      return {
        path,
        readablePath: path.map((s) => getReadableEventName(s)),
        count,
        conversionRate: round3(count / totalUsers),
        dropOff: computeFunnelDropOff(sequences, path),
        label: path.map((s) => getReadableEventName(s)).join(' → '),
      };
    });

  return { funnels, topFunnel: funnels[0] ?? null, totalUsers };
}

function computeFunnelDropOff(sequences: string[][], path: string[]) {
  const [a, b, c] = path;
  const reachedA = sequences.filter((s) => s.includes(a)).length;
  const reachedAB = sequences.filter((s) => hasOrdered(s, [a, b])).length;
  const reachedABC = sequences.filter((s) => hasOrdered(s, [a, b, c])).length;
  const transitions = [
    { atStep: `${a} → ${b}`, from: reachedA, to: reachedAB },
    { atStep: `${b} → ${c}`, from: reachedAB, to: reachedABC },
  ];
  let worst: { atStep: string; dropped: number; dropRate: number } | null = null;
  for (const t of transitions) {
    if (t.from === 0) continue;
    const dropRate = (t.from - t.to) / t.from;
    if (!worst || dropRate > worst.dropRate) worst = { atStep: t.atStep, dropped: t.from - t.to, dropRate: round3(dropRate) };
  }
  return worst;
}

/** True when `sub` appears in `arr` as an in-order (not necessarily contiguous) subsequence. */
function hasOrdered(arr: string[], sub: string[]): boolean {
  let i = 0;
  for (const x of arr) {
    if (i < sub.length && x === sub[i]) i++;
    if (i === sub.length) return true;
  }
  return i === sub.length;
}

/** Users most at risk of stalling, ranked by probability then inactivity, each with a recommendation. */
export async function identifyAtRiskUsers(projectId: string, threshold = 0.3): Promise<AtRiskUser[]> {
  const model = buildProjectModel(projectId, await journeys(projectId));
  const trained = trainConversionModel(model);
  const atRisk: AtRiskUser[] = [];

  for (const f of model.users) {
    const probability = predictProbability(f, trained);
    if (probability >= threshold) continue;

    const journey = model.journeys.find((j) => j.userId === f.userId);
    const events = journey ? journey.events : [];
    const sorted = sortByTime(events);
    const last = sorted[sorted.length - 1];
    const diag = diagnoseOnboarding(events);

    atRisk.push({
      userId: f.userId,
      probability: round3(probability),
      lastAction: last ? getReadableEventName(last.name) : 'No events',
      lastActionTime: last ? last.occurredAt : new Date(model.referenceNow).toISOString(),
      inactiveHours: last ? Math.max(0, Math.round((model.referenceNow - new Date(last.occurredAt).getTime()) / 3600000)) : 0,
      progressPercent: diag.progressPercent,
      recommendation: diag.recommendation || 'Re-engage with targeted onboarding guidance',
      factors: buildFactors(f),
    });
  }

  atRisk.sort((a, b) => a.probability - b.probability || b.inactiveHours - a.inactiveHours);
  return atRisk;
}

/**
 * Predict a user's next action by blending two signals:
 *  1. the project-wide P(next | current) transition distribution (strong, stable prior), and
 *  2. the next-events of the k most behaviourally similar users (personalised).
 */
export async function predictNextAction(userId: string, projectId: string): Promise<NextActionPrediction> {
  const model = buildProjectModel(projectId, await journeys(projectId));
  const f = model.users.find((u) => u.userId === userId);
  if (!f || f.prefix.length < 2) {
    return { nextAction: 'No events to predict from', nextActionName: '', probability: 0, similarUsers: 0, rationale: 'Insufficient event data for prediction' };
  }

  const lastEvent = f.prefix[f.prefix.length - 1];
  const globalDist = model.nextEventDist.get(lastEvent);

  const k = Math.max(3, Math.min(20, Math.round(Math.sqrt(model.users.length))));
  const neighbours = model.users
    .filter((u) => u.userId !== userId && u.prefix.length >= 2)
    .map((u) => ({ u, d: sequenceDistance(f.prefix, u.prefix) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, k);

  const similarUsers = neighbours.filter((n) => n.d < 0.5).length;

  const blended = new Map<string, number>();
  for (const [name, weight] of Array.from(globalDist ?? new Map<string, number>())) blended.set(name, weight);
  for (const n of neighbours) {
    const idx = n.u.prefix.lastIndexOf(lastEvent);
    if (idx >= 0 && idx + 1 < n.u.prefix.length) {
      const nxt = n.u.prefix[idx + 1];
      blended.set(nxt, (blended.get(nxt) ?? 0) + (1 - n.d) * 2);
    }
  }

  let bestNext = '';
  let bestScore = 0;
  let totalScore = 0;
  for (const [name, score] of Array.from(blended)) {
    totalScore += score;
    if (score > bestScore) {
      bestScore = score;
      bestNext = name;
    }
  }

  if (!bestNext) {
    return { nextAction: 'Unable to predict', nextActionName: '', probability: 0, similarUsers, rationale: 'No observed follow-up action after this step' };
  }

  const directPrecedents = globalDist?.get(bestNext) ?? 0;
  return {
    nextAction: getReadableEventName(bestNext),
    nextActionName: bestNext,
    probability: Math.round((totalScore > 0 ? bestScore / totalScore : 0) * 100),
    similarUsers,
    rationale: `Across ${model.users.length} users, “${getReadableEventName(lastEvent)}” is most often followed by “${getReadableEventName(bestNext)}” (${directPrecedents} direct precedents, ${similarUsers} similar users).`,
  };
}

/** Behavioural distance (0–1) between two users' event sequences; 0 = identical. */
function sequenceDistance(a: string[], b: string[]): number {
  const lastSim = a[a.length - 1] === b[b.length - 1] ? 1 : 0;

  let lcp = 0;
  const m = Math.min(a.length, b.length);
  while (lcp < m && a[lcp] === b[lcp]) lcp++;
  const prefixSim = m > 0 ? lcp / m : 0;

  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const x of Array.from(setA)) if (setB.has(x)) inter++;
  const union = setA.size + setB.size - inter;
  const jaccard = union > 0 ? inter / union : 0;

  return 1 - (0.5 * lastSim + 0.3 * prefixSim + 0.2 * jaccard);
}

/**
 * k-means behavioural clustering over normalised features. Deterministic farthest-point
 * seeding keeps results stable across requests; `k` is capped at the user count.
 */
export async function behavioralClustering(projectId: string, k = 4): Promise<{
  clusters: BehavioralCluster[];
  k: number;
  error?: string;
}> {
  const model = buildProjectModel(projectId, await journeys(projectId));
  if (model.users.length < k) return { clusters: [], k, error: 'Not enough users for clustering' };

  const vectors = model.users.map((u) => featureVector(u).slice(1)); // drop bias term
  const labels = kmeans(vectors, k, 25);

  const groups = new Map<number, number[]>();
  labels.forEach((label, i) => {
    const arr = groups.get(label) ?? [];
    arr.push(i);
    groups.set(label, arr);
  });

  const clusters: BehavioralCluster[] = Array.from(groups.values())
    .sort((a, b) => b.length - a.length)
    .map((idxs, rank) => {
      const members = idxs.map((i) => model.users[i]);
      const centroid = {
        eventCount: avg(members.map((m) => m.eventCount)),
        activeDays: avg(members.map((m) => m.daysActive)),
        weekendRatio: round2(avgRaw(members.map((m) => m.weekendRatio))),
        frictionRatio: round2(avgRaw(members.map((m) => m.frictionRatio))),
        milestoneRatio: round2(avgRaw(members.map((m) => m.milestoneRatio))),
        recencyDays: avg(members.map((m) => m.recencyDays)),
      };
      const { name, profile, recommendation } = describeCluster(centroid, members.length, rank);
      return { name, users: members.map((m) => m.userId), size: members.length, centroid, profile, recommendation };
    });

  return { clusters, k, error: clusters.length === 0 ? 'No users could be clustered' : undefined };
}

function kmeans(points: number[][], k: number, iterations: number): number[] {
  if (points.length === 0) return [];
  const dim = points[0].length;
  const centroids: number[][] = [points[0].slice()]; // deterministic first seed

  while (centroids.length < k) {
    let bestIdx = 0;
    let bestDist = -1;
    for (let i = 0; i < points.length; i++) {
      let d = Infinity;
      for (const c of centroids) d = Math.min(d, euclid2(points[i], c));
      if (d > bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    centroids.push(points[bestIdx].slice());
  }

  const labels = new Array(points.length).fill(0);
  for (let iter = 0; iter < iterations; iter++) {
    let changed = false;
    for (let i = 0; i < points.length; i++) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const d = euclid2(points[i], centroids[c]);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      if (labels[i] !== best) {
        labels[i] = best;
        changed = true;
      }
    }

    const sums = Array.from({ length: k }, () => new Array(dim).fill(0));
    const counts = new Array(k).fill(0);
    for (let i = 0; i < points.length; i++) {
      counts[labels[i]]++;
      for (let j = 0; j < dim; j++) sums[labels[i]][j] += points[i][j];
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) continue;
      for (let j = 0; j < dim; j++) centroids[c][j] = sums[c][j] / counts[c];
    }
    if (!changed) break;
  }
  return labels;
}

function euclid2(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return s;
}

function avgRaw(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

function avg(xs: number[]): number {
  return round2(avgRaw(xs));
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

function describeCluster(
  c: BehavioralCluster['centroid'],
  size: number,
  rank: number
): { name: string; profile: string; recommendation: string } {
  if (c.frictionRatio > 0.3) {
    return {
      name: 'Friction-Blocked',
      profile: `${size} users hitting errors early — ${Math.round(c.frictionRatio * 100)}% of their actions are failures.`,
      recommendation: 'Pull the error logs for this cohort and ship a targeted unblocking fix.',
    };
  }
  if (c.milestoneRatio > 0.3 && c.frictionRatio < 0.3) {
    return {
      name: 'Activated Movers',
      profile: `${size} users reaching conversion milestones with low friction.`,
      recommendation: 'Ask for referrals, case studies, or expansion — these are your advocates.',
    };
  }
  if (c.recencyDays > 7 && c.eventCount >= 5) {
    return {
      name: 'Gone Quiet',
      profile: `${size} previously-engaged users with no recent activity (avg ${c.recencyDays}d dormant).`,
      recommendation: 'Run a win-back nudge highlighting the value they had already unlocked.',
    };
  }
  if (c.eventCount <= 3) {
    return {
      name: 'Early Evaluators',
      profile: `${size} users still exploring with little signal yet.`,
      recommendation: 'Surface a one-click path to first value within the first session.',
    };
  }
  return {
    name: `Segment ${rank + 1}`,
    profile: `${size} users averaging ${c.eventCount} events over ${c.activeDays} active days.`,
    recommendation: 'Monitor and refine onboarding for this cohort.',
  };
}

/** Compact, export-friendly summary for a single user. */
export async function buildUserPredictionSummary(userId: string, projectId: string): Promise<PredictionSummary> {
  const model = buildProjectModel(projectId, await journeys(projectId));
  const f = model.users.find((u) => u.userId === userId);
  if (!f) {
    return { userId, conversionProbability: 0, atRisk: true, nextLikelyAction: 'No events to predict from', behavioralArchetype: 'general', funnelStep: 'start' };
  }

  const trained = trainConversionModel(model);
  const probability = predictProbability(f, trained);
  const next = await predictNextAction(userId, projectId);
  const journey = model.journeys.find((j) => j.userId === userId);
  const diag = diagnoseOnboarding(journey ? journey.events : []);

  return {
    userId,
    conversionProbability: round3(probability),
    atRisk: probability < 0.3,
    nextLikelyAction: next.nextAction,
    behavioralArchetype: diag.archetype,
    funnelStep: f.prefix.length ? getReadableEventName(f.prefix[f.prefix.length - 1]) : 'start',
  };
}

/**
 * Project-wide model in one shot — for callers that want everything without N round-trips.
 * Returns training metadata (support, base rate, feature names) alongside per-user scores.
 */
export async function analyzeProject(projectId: string): Promise<{
  model: { support: number; baseRate: number; features: string[] };
  scores: Array<{ userId: string; conversionProbability: number; confidence: 'high' | 'medium' | 'low'; factors: ConversionFactors }>;
  users: UserFeatures[];
}> {
  const model = buildProjectModel(projectId, await journeys(projectId));
  const trained = trainConversionModel(model);

  const scores = model.users.map((f) => ({
    userId: f.userId,
    conversionProbability: round3(predictProbability(f, trained)),
    confidence: confidenceFor(f, trained),
    factors: buildFactors(f),
  }));

  return {
    model: { support: trained.support, baseRate: round3(trained.baseRate), features: [...FEATURE_NAMES].slice(1) },
    scores,
    users: model.users,
  };
}

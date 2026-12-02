export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { funnel, DEFAULT_FUNNEL } from '@/lib/insights';
import { projectScope, scopeError } from '@/lib/project-scope';

export async function GET(req: Request) {
  try {
    const projectId = await projectScope(req);
    const params = new URL(req.url).searchParams;
    const raw = params.get('steps');
    const steps = (raw ? raw.split(',') : DEFAULT_FUNNEL).map((s) => s.trim()).filter(Boolean);
    const days = Number(params.get('days')) || undefined;
    if (!projectId) return Response.json({ ok: true, funnel: { steps: [], entered: 0, completed: 0, conversionRate: 0, days: days ?? 30 } });
    const result = await funnel(projectId, steps, days);
    return Response.json({ ok: true, funnel: result });
  } catch (e) {
    return scopeError(e);
  }
}

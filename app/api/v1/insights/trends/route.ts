export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { trends } from '@/lib/insights';
import { projectScope, scopeError } from '@/lib/project-scope';

export async function GET(req: Request) {
  try {
    const projectId = await projectScope(req);
    const params = new URL(req.url).searchParams;
    const event = (params.get('event') ?? '').trim();
    const days = Number(params.get('days')) || undefined;
    if (!projectId) return Response.json({ ok: true, trend: { event, days: days ?? 30, total: 0, uniqueUsers: 0, points: [] } });
    const trend = await trends(projectId, event, days);
    return Response.json({ ok: true, trend });
  } catch (e) {
    return scopeError(e);
  }
}

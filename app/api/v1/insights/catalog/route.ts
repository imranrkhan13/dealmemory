export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { eventCatalog } from '@/lib/insights';
import { projectScope, scopeError } from '@/lib/project-scope';

export async function GET(req: Request) {
  try {
    const projectId = await projectScope(req);
    if (!projectId) return Response.json({ ok: true, events: [] });
    const days = Number(new URL(req.url).searchParams.get('days')) || undefined;
    const events = await eventCatalog(projectId, days);
    return Response.json({ ok: true, events });
  } catch (e) {
    return scopeError(e);
  }
}

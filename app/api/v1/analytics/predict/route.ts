export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { NextRequest } from 'next/server';
import { analyzeProject, discoverFunnels, identifyAtRiskUsers, predictNextAction, buildUserPredictionSummary, behavioralClustering } from '@/lib/predictive-analytics';
import { getProjectPlanState } from '@/lib/billing';
import { projectScope, scopeError } from '@/lib/project-scope';
import { ensureDatabaseSchema } from '@/lib/db';

export async function GET(request: NextRequest) {
  try {
    await ensureDatabaseSchema();
    const url = new URL(request.url);
    const requestedProject = url.searchParams.get('projectId');
    const projectId = requestedProject || (await projectScope(request));

    if (!projectId) {
      return new Response(
        JSON.stringify({ error: 'projectId is required' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Get plan state to understand limits
    const planState = await getProjectPlanState(projectId);

    // 1. Conversion probabilities for all users — one project load, real confidence per user
    const { model, scores: conversionScores } = await analyzeProject(projectId);
    const totalUsers = model.support;

    // 2. Discover automatic funnels
    const funnelDiscovery = await discoverFunnels(projectId, 5);

    // 3. Identify at-risk users
    const atRiskUsers = await identifyAtRiskUsers(projectId, 0.3);

    // 4. Predict next actions for the most at-risk users (top 3)
    const nextActionPredictions = await Promise.all(
      atRiskUsers.slice(0, 3).map((user) => predictNextAction(user.userId, projectId))
    );

    // 5. Behavioral clustering
    const clustering = await behavioralClustering(projectId, 4);

    // 6. Build summary for a specific user (if query param provided)
    const searchParams = request.nextUrl.searchParams;
    const targetUserId = searchParams.get('userId');
    let userSummary: Awaited<ReturnType<typeof buildUserPredictionSummary>> | null = null;

    if (targetUserId) {
      try {
        userSummary = await buildUserPredictionSummary(targetUserId, projectId);
      } catch {
        // User not found, continue without summary
      }
    }

    return new Response(
      JSON.stringify({
        projectId,
        planState,
        model,
        conversionScores,
        funnelDiscovery,
        atRiskUsers: atRiskUsers.slice(0, 10), // top 10 at-risk
        nextActionPredictions,
        clustering,
        userSummary,
        metadata: {
          totalUsers,
          generatedAt: new Date().toISOString(),
        },
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch (err) {
    return scopeError(err);
  }
}

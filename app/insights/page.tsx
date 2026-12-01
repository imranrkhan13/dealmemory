export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { AppShell } from '@/components/app-shell';
import ProjectGate from '@/components/project-gate';
import TrendsView from '@/components/trends-view';

export default function InsightsPage() {
  return (
    <AppShell>
      <ProjectGate>
        <TrendsView />
      </ProjectGate>
    </AppShell>
  );
}

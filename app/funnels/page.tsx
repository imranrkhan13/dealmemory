export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { AppShell } from '@/components/app-shell';
import ProjectGate from '@/components/project-gate';
import FunnelsView from '@/components/funnels-view';

export default function FunnelsPage() {
  return (
    <AppShell>
      <ProjectGate>
        <FunnelsView />
      </ProjectGate>
    </AppShell>
  );
}

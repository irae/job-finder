<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { views } from '../src/jobs/job.ts';
import { plural } from './format.ts';
import AppIcon from './AppIcon.vue';
import type { IconName } from './icons.ts';
import { connectIfRunning, sidebarRun } from './run-stream.ts';
import { appStatus, counts, refreshCounts, refreshStatus } from './triage.ts';

const route = useRoute();
const viewIcons: Record<string, IconName> = { inbox: 'inbox', unread: 'unread', starred: 'star', applied: 'applied', archived: 'archive' };

const sidebar = ref<HTMLElement>();

// Below 860px the sidebar is a horizontally scrolling bar: keep the current item in view.
function revealCurrent() {
  const bar = sidebar.value;
  const current = bar?.querySelector('[aria-current="page"]');
  if (!bar || !current || bar.scrollWidth <= bar.clientWidth) return;
  const [box, item] = [bar.getBoundingClientRect(), current.getBoundingClientRect()];
  bar.scrollLeft += item.left - box.left - (box.width - item.width) / 2;
}

onMounted(() => { void refreshCounts(); void refreshStatus(); connectIfRunning(); revealCurrent(); });
</script>

<template>
  <header ref="sidebar" class="sidebar">
    <RouterLink class="brand" to="/inbox">
      <span class="brand-mark" aria-hidden="true">J</span>
      <span class="brand-name">job-finder</span>
    </RouterLink>
    <nav aria-label="Work">
      <div class="nav-group">
        <p class="nav-label">Triage</p>
        <RouterLink v-for="view in views" :key="view" class="nav-item" :to="`/${view}`"
          :aria-current="route.meta.view === view ? 'page' : undefined">
          <AppIcon :name="viewIcons[view]!" />
          {{ view[0]!.toUpperCase() + view.slice(1) }}
          <span v-if="counts && counts[view] !== undefined" class="nav-count num">{{ counts[view] }}</span>
        </RouterLink>
      </div>
      <div class="nav-group">
        <p class="nav-label">Tuning</p>
        <RouterLink class="nav-item" to="/candidate" :aria-current="route.meta.view === 'candidate' ? 'page' : undefined"><AppIcon name="user" />Candidate</RouterLink>
        <RouterLink class="nav-item" to="/judgment" :aria-current="route.meta.view === 'judgment' ? 'page' : undefined"><AppIcon name="judgment" />Judgment</RouterLink>
        <RouterLink class="nav-item" to="/runs" :class="{ 'nav-run-active': sidebarRun }"
          :aria-current="route.meta.view === 'runs' ? 'page' : undefined"><AppIcon name="runs" />Runs</RouterLink>
      </div>
    </nav>
    <RouterLink v-if="sidebarRun" to="/runs" class="sidebar-run">
      <strong>{{ sidebarRun.status === 'finalization-failed' ? 'Finalization failed' : sidebarRun.status === 'stopping' ? 'Stopping…' : sidebarRun.waitingRetry ? '429 wait' : 'Running' }}</strong>
      · {{ sidebarRun.processed.toLocaleString() }} / {{ sidebarRun.total.toLocaleString() }}
      ({{ sidebarRun.total ? Math.round(sidebarRun.processed / sidebarRun.total * 100) : 0 }}%)
      <br>{{ sidebarRun.promptTitle }}<template v-if="sidebarRun.failed"> · {{ plural(sidebarRun.failed, 'error') }}</template>
    </RouterLink>
    <div class="sidebar-foot">
      <strong>job-finder<template v-if="appStatus"> · {{ appStatus.environment }}</template></strong>
      <template v-if="appStatus">
        {{ plural(appStatus.promptsInUse, 'Prompt') }} in use ·
        <RouterLink v-if="appStatus.selectedProfile" to="/candidate">{{ appStatus.selectedProfile }}</RouterLink><template v-else>no profile</template>
        · {{ plural(appStatus.totalJobs, 'Job') }}
      </template>
    </div>
  </header>
</template>

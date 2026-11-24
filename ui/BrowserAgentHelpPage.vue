<script setup lang="ts">
import AppLayout from './AppLayout.vue';
import PageHeader from './PageHeader.vue';

const instanceUrl = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000';
</script>

<template>
  <AppLayout>
    <PageHeader title="Browser Agent" crumb-label="Inbox" crumb-to="/inbox">
      Connect an external Browser Agent to fill application forms from any Job detail page.
    </PageHeader>
    <section class="panel help-panel" aria-labelledby="setup-title">
      <h2 id="setup-title" class="panel-title">setup</h2>
      <div class="help-content">
        <h3>Install and connect</h3>
        <p>If you want to automate the process to apply, use an AI agent to install the <code>skills/job-finder-apply</code> skill from this repository. The skill asks for this Job Finder URL to connect here:</p>
        <pre><code>JOB_FINDER_URL={{ instanceUrl }}</code></pre>
        <p>When the agent connects without a saved token, a 6-digit pairing code appears in the bottom-left sidebar. Give that 6-digit code to the agent to finish pairing. The pairing token stays valid for 12 hours.</p>

        <h3>Once connected</h3>
        <p>Once connected, a green indicator appears in the sidebar. Click Apply on any Job to send the Job details to the agent and mark the Job read.</p>
        <p>The agent opens the posting in a visible browser, fills the application form, and stops before submitting so you can review and submit it yourself. Once you confirm submission, the agent records an Apply Proof and moves the Job to Applied.</p>
      </div>
    </section>
  </AppLayout>
</template>

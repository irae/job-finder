// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import ApplyPairingPanel from '../../../ui/ApplyPairingPanel.vue';
import { stubFetch } from './helpers.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const TOKEN = 'a'.repeat(64);

async function mountPanel() {
  stubFetch({
    '/api/agent/pairing-token': {
      pairingToken: TOKEN,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    },
  });
  const wrapper = mount(ApplyPairingPanel, { props: { requestId: 1 } });
  await flushPromises();
  return wrapper;
}

test('ApplyPairingPanel shows "Don\'t install skill" first by default and switches tabs with clicks and arrow keys', async () => {
  const wrapper = await mountPanel();

  const tablist = wrapper.get('.seg[role="tablist"]');
  const tabs = tablist.findAll('button[role="tab"]');
  expect(tabs.map(tab => tab.text())).toEqual(["Don't install skill", 'Install skill']);
  expect(tabs[0]!.attributes('aria-selected')).toBe('true');
  expect(tabs[1]!.attributes('aria-selected')).toBe('false');

  expect(wrapper.findAll('[role="tabpanel"]')).toHaveLength(1);
  expect(wrapper.get('[role="tabpanel"]').attributes('data-prompt')).toBe('no-skill');
  expect(wrapper.get('[role="tabpanel"] pre').text()).toContain('/api/agent/pair');
  const noSkillPrompt = wrapper.get('[role="tabpanel"] pre').text();
  expect(noSkillPrompt).toContain('/api/agent/jobs/<jobId>/blocker');
  expect(noSkillPrompt).toContain('job-unavailable, job-closed, candidate-ineligible');
  expect(noSkillPrompt).toContain(`GET ${window.location.origin}/api/agent/skill`);
  expect(noSkillPrompt.indexOf('Open each Job')).toBeLessThan(noSkillPrompt.indexOf('If the posting is gone'));
  expect(noSkillPrompt).toContain('skip the rest of that Job');

  await tabs[1]!.trigger('click');
  expect(tabs[0]!.attributes('aria-selected')).toBe('false');
  expect(tabs[1]!.attributes('aria-selected')).toBe('true');
  expect(wrapper.get('[role="tabpanel"]').attributes('data-prompt')).toBe('skill');
  const skillPrompt = wrapper.get('[role="tabpanel"] pre').text();
  expect(skillPrompt).toContain(`${window.location.origin}/api/agent/skill`);
  expect(skillPrompt).toContain('api/agent/skill/files/<path>');
  expect(skillPrompt).not.toContain('from this repository');
  expect(skillPrompt).toContain('node scripts/cli.ts blocker');
  expect(skillPrompt).toContain('job-unavailable, job-closed, candidate-ineligible');
  expect(skillPrompt.indexOf('Open each posting')).toBeLessThan(skillPrompt.indexOf('If it is gone'));
  expect(skillPrompt).toContain('skip the rest of that Job');

  await tabs[1]!.trigger('keydown', { key: 'ArrowLeft' });
  expect(tabs[0]!.attributes('aria-selected')).toBe('true');
  expect(wrapper.get('[role="tabpanel"]').attributes('data-prompt')).toBe('no-skill');

  await tabs[0]!.trigger('keydown', { key: 'ArrowRight' });
  expect(tabs[1]!.attributes('aria-selected')).toBe('true');
  expect(wrapper.get('[role="tabpanel"]').attributes('data-prompt')).toBe('skill');
});

test('ApplyPairingPanel copies the currently visible tab prompt', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const wrapper = await mountPanel();

  const noSkillText = wrapper.get('[role="tabpanel"] pre').text();
  await wrapper.get('button.copy-prompt').trigger('click');
  await flushPromises();
  expect(writeText).toHaveBeenLastCalledWith(noSkillText);
  expect(wrapper.get('button.copy-prompt').text()).toBe('Copied');

  await wrapper.findAll('button[role="tab"]')[1]!.trigger('click');
  expect(wrapper.get('button.copy-prompt').text()).toBe('Copy prompt');
  const skillText = wrapper.get('[role="tabpanel"] pre').text();
  await wrapper.get('button.copy-prompt').trigger('click');
  await flushPromises();
  expect(writeText).toHaveBeenLastCalledWith(skillText);
  expect(wrapper.get('button.copy-prompt').text()).toBe('Copied');
});

async function readBothPrompts() {
  const wrapper = await mountPanel();
  const noSkill = wrapper.get('[role="tabpanel"][data-prompt="no-skill"] pre').text();
  await wrapper.findAll('button[role="tab"]')[1]!.trigger('click');
  const skill = wrapper.get('[role="tabpanel"][data-prompt="skill"] pre').text();
  wrapper.unmount();
  return { noSkill, skill };
}

test('both prompts state strict agent boundaries in development and production', async () => {
  for (const prod of [false, true]) {
    vi.stubEnv('PROD', prod);
    const { noSkill, skill } = await readBothPrompts();
    for (const prompt of [noSkill, skill]) {
      expect(prompt).toContain('./candidate-notes.md');
      expect(prompt).toContain('JOB_FINDER_APPLY_DIR');
      expect(prompt).toContain('$XDG_DATA_HOME/job-finder-apply');
      expect(prompt).toContain('~/.local/share/job-finder-apply');
      expect(prompt).toContain('~/Library/Application Support/job-finder-apply');
      expect(prompt).toContain('%LOCALAPPDATA%\\job-finder-apply');
      expect(prompt).toMatch(/process/i);
      expect(prompt).toMatch(/source/i);
      expect(prompt).toMatch(/data directory/i);
      expect(prompt).toMatch(/database/i);
      expect(prompt).toMatch(/local ports/i);
    }
  }
});

test('both prompts include the development instance notice only when env.production is false', async () => {
  vi.stubEnv('PROD', false);
  const dev = await readBothPrompts();
  expect(dev.noSkill).toMatch(/development instance/i);
  expect(dev.skill).toMatch(/development instance/i);
  expect(dev.noSkill).toMatch(/remote production service/i);
  expect(dev.skill).toMatch(/remote production service/i);

  vi.stubEnv('PROD', true);
  const prod = await readBothPrompts();
  expect(prod.noSkill).not.toMatch(/development instance/i);
  expect(prod.skill).not.toMatch(/development instance/i);
});

test('the no-skill prompt uses the shared stateDir layout, file formats, and POSIX permissions', async () => {
  const { noSkill } = await readBothPrompts();
  const origin = window.location.origin;

  expect(noSkill).toContain(`config.json\`: \`{"url":"${origin}"}\``);
  expect(noSkill).toContain(`token.json\`: \`{"token":"<bearerToken>","expiresAt":"<ISO-8601>","url":"${origin}","name":"Browser Agent"}\``);
  expect(noSkill).toContain('candidate/');
  expect(noSkill).toContain('profiles/');
  expect(noSkill).toContain('preferences/');
  expect(noSkill).toContain('files/');
  expect(noSkill).toContain('manifest.json');
  expect(noSkill).toContain('syncedAt');
  expect(noSkill).toContain('browser-profile/');
  expect(noSkill).toContain('tabs.json');
  expect(noSkill).toContain('tabs/<jobId>.md');
  expect(noSkill).toContain('sites/<host>.md');
  expect(noSkill).toContain('user-instructions.md');
  expect(noSkill).toContain('0o700');
  expect(noSkill).toContain('0o600');
});

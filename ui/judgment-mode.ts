import { ref } from 'vue';
import { loadSetting, saveSetting } from './local-settings.ts';

export type JudgmentMode = 'inbox' | 'detailed' | 'debug';

const modes: readonly unknown[] = ['inbox', 'detailed', 'debug'];
const saved = loadSetting<unknown>('judgment-mode', 'inbox');
export const judgmentMode = ref<JudgmentMode>(modes.includes(saved) ? saved as JudgmentMode : 'inbox');

export function setJudgmentMode(mode: JudgmentMode) {
  judgmentMode.value = mode;
  saveSetting('judgment-mode', mode);
}

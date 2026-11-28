import { ref } from 'vue';
import { loadSetting, saveSetting } from './local-settings.ts';

export type JudgmentMode = 'inbox' | 'detailed';

export const judgmentMode = ref<JudgmentMode>(loadSetting<unknown>('judgment-mode', 'inbox') === 'detailed' ? 'detailed' : 'inbox');

export function setJudgmentMode(mode: JudgmentMode) {
  judgmentMode.value = mode;
  saveSetting('judgment-mode', mode);
}

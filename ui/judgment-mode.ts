import { ref } from 'vue';

export type JudgmentMode = 'inbox' | 'detailed';

export const judgmentMode = ref<JudgmentMode>(localStorage.getItem('judgment-mode') === 'detailed' ? 'detailed' : 'inbox');

export function setJudgmentMode(mode: JudgmentMode) {
  judgmentMode.value = mode;
  localStorage.setItem('judgment-mode', mode);
}

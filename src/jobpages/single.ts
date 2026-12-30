import { isSuccess, type SavedJobPage } from '../store/job-pages.ts';

export function usablePageDescription(page: Pick<SavedJobPage, 'status' | 'description'>) {
  return isSuccess(page.status) && page.description?.trim() ? page.description : null;
}

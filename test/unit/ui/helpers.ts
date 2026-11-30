import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import { vi } from 'vitest';
import App from '../../../ui/App.vue';
import { createAppRouter } from '../../../ui/router.ts';

export function stubFetch(handlers: Record<string, unknown | ((init?: RequestInit) => unknown)>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const key = Object.keys(handlers).find(known => url === known) ?? Object.keys(handlers).filter(known => url.startsWith(known)).sort((a, b) => b.length - a.length)[0];
    if (!key && url === '/api/pipeline') return Response.json({ finalScorePromptId: null, descriptionCheckPromptId: null });
    if (!key) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    const body = await (typeof handlers[key] === 'function' ? (handlers[key] as (init?: RequestInit) => unknown)(init) : handlers[key]);
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  return calls;
}

export async function mountApp(path: string) {
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  await router.isReady();
  const wrapper = mount(App, { global: { plugins: [router] } });
  await flushPromises();
  return { wrapper, router };
}

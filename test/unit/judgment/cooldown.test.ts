import { expect, test } from 'vitest';
import { JevCooldown, type JevWait } from '../../../src/judgment/cooldown.ts';

const receipt = { answered: false, cancelled: false, retryAfterMs: null as number | null, httpStatus: null as number | null };

function gate(now = 0) {
  let clock = now;
  const sleeps: number[] = [];
  const cooldown = new JevCooldown({
    now: () => clock,
    sleep: async ms => { sleeps.push(ms); clock += ms; },
  });
  return { cooldown, sleeps, at: () => clock, advance: (ms: number) => { clock += ms; } };
}

const admit = (cooldown: JevCooldown) => {
  const admitted = cooldown.admit();
  expect(typeof admitted).toBe('function');
  return admitted as (result: typeof receipt) => JevWait | null;
};

test('the first 429 closes the gate and a concurrent 429 extends the deadline without shortening it or stepping twice', () => {
  const { cooldown } = gate();
  const rounds: number[] = [];
  cooldown.subscribe(event => { if (event.type === 'throttle') rounds.push(event.round); });
  const first = admit(cooldown);
  const second = admit(cooldown);
  first({ ...receipt, httpStatus: 429, retryAfterMs: 10_000 });
  second({ ...receipt, httpStatus: 429, retryAfterMs: 4_000 });
  expect(cooldown.state()).toEqual({ retryAt: new Date(10_000).toISOString(), probing: false });
  expect(cooldown.blocked()).toEqual(cooldown.state());
  expect(rounds).toEqual([1]);

  const longer = gate();
  const early = admit(longer.cooldown);
  const later = admit(longer.cooldown);
  early({ ...receipt, httpStatus: 429, retryAfterMs: 4_000 });
  later({ ...receipt, httpStatus: 429, retryAfterMs: 12_000 });
  expect(longer.cooldown.state()?.retryAt).toBe(new Date(12_000).toISOString());
});

test('missing Retry-After steps the fallback once per throttle round', () => {
  const { cooldown, advance } = gate();
  const first = admit(cooldown);
  const second = admit(cooldown);
  first({ ...receipt, httpStatus: 429 });
  second({ ...receipt, httpStatus: 429 });
  expect(cooldown.state()?.retryAt).toBe(new Date(2_000).toISOString());
  advance(2_000);
  const probe = admit(cooldown);
  expect(cooldown.blocked()).toMatchObject({ probing: true, retryAt: new Date(2_000).toISOString() });
  probe({ ...receipt, httpStatus: 429 });
  expect(cooldown.state()?.retryAt).toBe(new Date(6_000).toISOString());
});

test('after the deadline one probe is admitted and a non-429 response reopens the gate', () => {
  const { cooldown, advance } = gate();
  admit(cooldown)({ ...receipt, httpStatus: 429, retryAfterMs: 5_000 });
  advance(5_000);
  const probe = admit(cooldown);
  expect(cooldown.state()).toMatchObject({ probing: true });
  expect(cooldown.admit()).toMatchObject({ probing: true });
  probe({ ...receipt, httpStatus: 200, answered: true });
  expect(cooldown.state()).toBeNull();
  expect(typeof cooldown.admit()).toBe('function');
});

test('an older in-flight success does not clear a cooldown opened by a concurrent 429', () => {
  const { cooldown } = gate();
  const older = admit(cooldown);
  const limited = admit(cooldown);
  limited({ ...receipt, httpStatus: 429, retryAfterMs: 8_000 });
  older({ ...receipt, httpStatus: 200, answered: true });
  expect(cooldown.state()).toEqual({ retryAt: new Date(8_000).toISOString(), probing: false });
});

test('cancelling the probe does not clear the shared cooldown', () => {
  const { cooldown, advance } = gate();
  admit(cooldown)({ ...receipt, httpStatus: 429, retryAfterMs: 5_000 });
  advance(5_000);
  const probe = admit(cooldown);
  probe({ ...receipt, httpStatus: 200, cancelled: true, answered: true });
  expect(cooldown.state()).toMatchObject({ probing: false, retryAt: new Date(5_000).toISOString() });
  expect(typeof cooldown.admit()).toBe('function');
});

test('a completed wait lets the next caller probe even when the injected clock did not move', async () => {
  let clock = 1_000;
  let slept = 0;
  const cooldown = new JevCooldown({ now: () => clock, sleep: async ms => { slept = ms; } });
  admit(cooldown)({ ...receipt, httpStatus: 429, retryAfterMs: 5_000 });
  await cooldown.wait(new AbortController().signal);
  expect(slept).toBe(5_000);
  expect(clock).toBe(1_000);
  expect(typeof cooldown.admit()).toBe('function');
  expect(cooldown.admit()).toMatchObject({ probing: true });
});

test('aborting one waiter leaves the cooldown closed', async () => {
  const cooldown = new JevCooldown({ now: () => 0, sleep: async (_ms, signal) => {
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  } });
  admit(cooldown)({ ...receipt, httpStatus: 429, retryAfterMs: 5_000 });
  const stop = new AbortController();
  const waiting = cooldown.wait(stop.signal);
  stop.abort();
  await waiting;
  expect(cooldown.state()).toEqual({ retryAt: new Date(5_000).toISOString(), probing: false });
  expect(cooldown.blocked()?.retryAt).toBe(new Date(5_000).toISOString());
});

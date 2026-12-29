import { describe, expect, it } from 'vitest';
import { hasMeaningfulDescriptionChange } from '../../../src/jobpages/meaningful-difference.ts';

const baseline = `## About the role

We work together to maintain a fictional observatory and share our findings with the public.

${'Record conditions nightly and review charts before testing lenses and calibration tools. Restore mounts safely when weather permits. '.repeat(20)}

- Keep records of past repairs.
- Help visitors find the instrument gallery.`;
const candidate = {
  profile: '**TypeScript**, PostgreSQL, GraphQL, Rust, distributed systems, Kubernetes, C++, C#, Node.js, Go. Software engineer on a platform team.',
  preferences: 'Remote from Canada, async culture, visa sponsorship, no travel.',
};

describe('hasMeaningfulDescriptionChange', () => {
  it.each([
    ['formatting only', `### ABOUT THE ROLE\n\n${baseline.slice(baseline.indexOf('\n\n')).replaceAll('- ', '* ')}\n\n[Apply](https://acme.example)`],
    ['minor wording', baseline.replace('share our findings with the public', 'publish discoveries for visitors to the observatory')],
    ['small word-count delta', `${baseline}\n\nNight shifts alternate to accommodate seasonal weather and quarterly group visits across the valley.`],
    ['generic job terms', `${baseline}\n\nOur team has software experience building products for the company.`],
  ])('ignores %s', (_label, description) => {
    expect(hasMeaningfulDescriptionChange(baseline, description, candidate)).toBe(false);
  });

  it('ignores changing boilerplate, including Markdown and linked actions', () => {
    const old = `${baseline}\n\n- **Posted 2 days ago**\n12 applicants\nReq ID: R-100\n`;
    const next = `${baseline}\n\n> *Posted: yesterday*\n87 applicants\nReq ID: R-101\n- [Share this position](https://acme.example/share)\n3 people clicked apply\n`;
    expect(hasMeaningfulDescriptionChange(old, next, { profile: 'yesterday applicants position clicked' })).toBe(false);
  });

  it('ignores one-edit and two-edit spelling corrections before applying either trigger', () => {
    const misspelled = 'enviroment managment collaberate postgrsxl envionment '.repeat(20);
    const corrected = 'environment management collaborate postgresql environment '.repeat(20);
    expect(hasMeaningfulDescriptionChange(baseline + '\n' + misspelled, baseline + '\n' + corrected, candidate)).toBe(false);
  });

  it('ignores rearranged text and small changes in repetition of Candidate terms', () => {
    expect(hasMeaningfulDescriptionChange(baseline + '\nRemote from Canada.', 'Canada: remote.\n' + baseline + '\nCanada.', candidate)).toBe(false);
  });

  it.each([
    [baseline + '\nMust be located in US; no visa sponsorship.'],
    [baseline + '\nMaintaining Rust and GraphQL tooling.'],
    [baseline + '\nFamiliarity with Kubernetes.'],
    [baseline + '\nC++ proficiency.'],
    [baseline + '\nC# proficiency.'],
    [baseline + '\nWrite Go services.'],
    [baseline + '\nMaintain Node.js services.'],
  ])('recognizes a small edit introducing a significant Candidate term', description => {
    expect(hasMeaningfulDescriptionChange(baseline, description, candidate)).toBe(true);
  });

  it('recognizes a removed Candidate term', () => {
    expect(hasMeaningfulDescriptionChange(baseline + '\nLocated in Canada.', baseline + '\nLocated in Chile.', candidate)).toBe(true);
  });

  it('recognizes a substantial rewrite and a substantial new section without Candidate documents', () => {
    const rewrite = baseline.replaceAll('Record conditions nightly and review charts before testing lenses and calibration tools. ',
      'Preserve photographic plates with archivists, investigate darkroom faults, and inventory donated cameras. ');
    const section = 'Interview panels meet on Tuesdays. Review compensation bands before scheduling the initial walkthrough. '.repeat(6);
    expect(hasMeaningfulDescriptionChange(baseline, rewrite)).toBe(true);
    expect(hasMeaningfulDescriptionChange(baseline, baseline + '\n' + section)).toBe(true);
  });

  it.each([
    [187, 15, true], [188, 15, false], [100, 14, false],
  ])('requires both the rewrite ratio and token count (%s baseline words, %s replaced)', (words, replaced, expected) => {
    const shared = 'observatory '.repeat(words - replaced);
    expect(hasMeaningfulDescriptionChange(shared + 'spectroscope '.repeat(replaced), shared + 'weather '.repeat(replaced))).toBe(expected);
  });

  it.each([
    [333, 40, true], [334, 40, false], [250, 39, false],
  ])('requires both the length ratio and word count (%s baseline words, %s added)', (words, added, expected) => {
    const old = 'observatory '.repeat(words);
    expect(hasMeaningfulDescriptionChange(old, old + 'volunteer '.repeat(added))).toBe(expected);
  });
});

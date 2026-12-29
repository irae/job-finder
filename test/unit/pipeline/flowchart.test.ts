import { describe, expect, test } from 'vitest';
import { DEFAULT_PIPELINE_YAML, parsePipelineYaml } from '../../../src/pipeline/definition.ts';
import { layoutPipelineFlowchart } from '../../../src/pipeline/flowchart.ts';

describe('layoutPipelineFlowchart', () => {
  test('lays out the default graph left-to-right with explicit conditions, any-of join, and bound Prompt titles', () => {
    const parsed = parsePipelineYaml(DEFAULT_PIPELINE_YAML);
    if (!parsed.ok) throw new Error('default YAML invalid');
    const layout = layoutPipelineFlowchart(
      parsed.definition,
      { descriptionCheck: 1, finalScore: 4, steps: { scoring: [2, 3] } },
      [
        { id: 1, title: 'Real posting' },
        { id: 2, title: 'Remote fit' },
        { id: 3, title: 'Tech stack' },
        { id: 4, title: 'Overall score' },
      ],
    );

    const byId = Object.fromEntries(layout.nodes.map(node => [node.id, node]));
    expect(byId['fetch-page']!.layer).toBe(0);
    expect(byId['page-check']!.layer).toBe(1);
    expect(byId['intake-check']!.layer).toBe(2);
    expect(byId['scoring']!.layer).toBe(3);
    expect(byId['final-score']!.layer).toBe(4);
    expect(byId['fetch-page']!.items.map(item => item.label)).toContain('Closed ends the Pipeline');
    expect(byId['intake-check']!.joinKind).toBe('any');

    expect(byId['scoring']!.joinKind).toBe('any');
    expect(byId['scoring']!.items.map(item => item.label)).toEqual(['Remote fit', 'Tech stack']);
    expect(byId['intake-check']!.items.map(item => item.label)).toEqual(['Real posting']);
    expect(byId['page-check']!.items.map(item => item.label)).toEqual(['Real posting']);
    expect(byId['final-score']!.items.map(item => item.label)).toEqual(['Overall score']);

    const edgeSummary = layout.edges.map(edge => ({ from: edge.from, to: edge.to, mode: edge.mode, label: edge.label }));
    expect(edgeSummary).toEqual([
      { from: 'fetch-page', to: 'page-check', mode: 'all', label: 'true' },
      { from: 'fetch-page', to: 'intake-check', mode: 'any', label: 'false' },
      { from: 'page-check', to: 'intake-check', mode: 'any', label: 'false' },
      { from: 'intake-check', to: 'scoring', mode: 'any', label: 'true' },
      { from: 'page-check', to: 'scoring', mode: 'any', label: 'true' },
      { from: 'scoring', to: 'final-score', mode: 'all', label: null },
    ]);

    const skipEdge = layout.edges.find(edge => edge.from === 'fetch-page' && edge.to === 'intake-check')!;
    expect(skipEdge.labelY).toBeLessThan(byId['fetch-page']!.y);
    expect(layout.width).toBeGreaterThan(byId['final-score']!.x + byId['final-score']!.width);
    expect(layout.height).toBeGreaterThan(0);
  });

  test('marks missing bindings, all-of joins, and stop-if-deal-breakers badges', () => {
    const yaml = `
steps:
  intake-check:
    type: description-check
    source: intake
    input: prompt
    requires-one-of:
      - { step: fetch-page, result: false }
      - { step: page-check, result: false }
  fetch-page:
    type: fetch-page
  page-check:
    type: description-check
    source: job-page
    input: prompt
    requires: [{ step: fetch-page, result: true }]
  gate:
    type: prompt
    input: prompt
    stop-if-deal-breakers: true
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  deep:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  final-score:
    type: final-score
    input: prompt
    requires: [gate, deep]
`;
    const parsed = parsePipelineYaml(yaml);
    if (!parsed.ok) throw new Error('YAML invalid');
    const layout = layoutPipelineFlowchart(parsed.definition, { descriptionCheck: null, finalScore: null, steps: { gate: null, deep: null } }, []);
    const byId = Object.fromEntries(layout.nodes.map(node => [node.id, node]));
    expect(byId['gate']!.stopIfDealBreakers).toBe(true);
    expect(byId['gate']!.missingBinding).toBe(true);
    expect(byId['deep']!.layer).toBe(byId['gate']!.layer);
    expect(byId['final-score']!.joinKind).toBe('all');
    expect(byId['final-score']!.missingBinding).toBe(true);
  });
});

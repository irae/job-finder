<script setup lang="ts">
import { computed } from 'vue';
import type { NormalizedPipeline, PipelineBindings } from '../src/pipeline/definition.ts';
import { layoutPipelineFlowchart, type FlowchartEdge, type FlowchartNode } from '../src/pipeline/flowchart.ts';

const props = defineProps<{
  definition: NormalizedPipeline;
  bindings: PipelineBindings;
  prompts: { id: number; title: string }[];
  stale?: boolean;
}>();

const layout = computed(() => layoutPipelineFlowchart(props.definition, props.bindings, props.prompts));

function markerFor(edge: FlowchartEdge): string {
  if (edge.result === true) return 'url(#pl-arrow-true)';
  if (edge.result === false) return 'url(#pl-arrow-false)';
  if (edge.mode === 'any') return 'url(#pl-arrow-any)';
  return 'url(#pl-arrow-all)';
}

function joinText(kind: FlowchartNode['joinKind']): string {
  switch (kind) {
    case 'any': return 'any of';
    case 'all': return 'all of';
    case 'all-and-any': return 'all + any of';
    case 'none': return '';
  }
}

function labelWidth(label: string): number {
  return Math.max(38, label.length * 7 + 14);
}
</script>

<template>
  <section class="panel pl-flowchart-panel" aria-labelledby="pipeline-flowchart-title">
    <h2 id="pipeline-flowchart-title" class="panel-title">dependency flowchart</h2>
    <div class="pl-flowchart-head">
      <ul class="pl-legend" aria-label="Flowchart legend">
        <li><span class="pl-legend-line" aria-hidden="true"></span> all of (<code>requires</code>)</li>
        <li><span class="pl-legend-line is-any" aria-hidden="true"></span> any of (<code>requires-one-of</code>)</li>
        <li><span class="pl-legend-pill is-true">true</span> / <span class="pl-legend-pill is-false">false</span> condition result</li>
      </ul>
      <span v-if="stale" class="pl-stale-graph-note">Showing last valid definition while YAML has errors</span>
    </div>
    <div class="pl-canvas-scroll">
      <div class="pl-canvas" :style="{ width: `${layout.width}px`, height: `${layout.height}px` }"
        role="img" aria-label="Pipeline dependency flowchart">
        <svg class="pl-svg" :width="layout.width" :height="layout.height" :viewBox="`0 0 ${layout.width} ${layout.height}`" aria-hidden="true">
          <defs>
            <marker id="pl-arrow-all" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#7c7d73" />
            </marker>
            <marker id="pl-arrow-any" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#a64000" />
            </marker>
            <marker id="pl-arrow-true" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#2f6b1f" />
            </marker>
            <marker id="pl-arrow-false" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#9b2c1f" />
            </marker>
          </defs>
          <g v-for="edge in layout.edges" :key="edge.id" :data-edge-from="edge.from" :data-edge-to="edge.to" :data-edge-mode="edge.mode">
            <path class="pl-edge"
              :class="{ 'is-any': edge.mode === 'any', 'is-true': edge.result === true, 'is-false': edge.result === false }"
              :d="edge.path" :marker-end="markerFor(edge)" />
            <g v-if="edge.label !== null">
              <rect class="pl-edge-label-bg"
                :class="{ 'is-true': edge.result === true, 'is-false': edge.result === false }"
                :x="edge.labelX - labelWidth(edge.label) / 2"
                :y="edge.labelY - 9"
                :width="labelWidth(edge.label)"
                height="18"
                rx="3" />
              <text class="pl-edge-label-text"
                :class="{ 'is-true': edge.result === true, 'is-false': edge.result === false }"
                :x="edge.labelX"
                :y="edge.labelY">{{ edge.label }}</text>
            </g>
          </g>
        </svg>
        <article v-for="node in layout.nodes" :key="node.id"
          class="pl-node"
          :class="[`is-${node.type}`, { 'is-missing': node.missingBinding }]"
          :data-step-id="node.id"
          :style="{ left: `${node.x}px`, top: `${node.y}px`, width: `${node.width}px`, minHeight: `${node.height}px` }">
          <header class="pl-node-head">
            <div class="pl-node-title-row">
              <span class="pl-node-id" :title="node.id">{{ node.id }}</span>
              <span v-if="node.joinKind !== 'none'" class="pl-node-join"
                :class="node.joinKind === 'all' ? 'is-all' : 'is-any'">{{ joinText(node.joinKind) }}</span>
            </div>
            <span class="pl-node-kind">{{ node.subtitle }}</span>
          </header>
          <ul class="pl-node-items">
            <li v-for="(item, idx) in node.items" :key="item.id ?? `empty-${idx}`"
              class="pl-node-item" :class="{ 'is-missing': item.missing }">
              <span class="pl-node-item-dot" aria-hidden="true"></span>
              <span class="pl-node-item-label" :title="item.label">{{ item.label }}</span>
            </li>
          </ul>
          <footer v-if="node.stopIfDealBreakers" class="pl-node-stop">Stops on Deal breaker</footer>
        </article>
      </div>
    </div>
  </section>
</template>

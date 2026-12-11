import { isMain } from './lib/cli.ts'
import { runCatalogArtifact } from './lib/catalog-specs.ts'

const GATE = 'verify-doc-graphs'
const SOURCE = 'doc-graph.json'
const OUTPUT = 'doc-graph.md'

/** Documentation graph source. */
export interface DocGraph {
  nodes?: unknown
  edges?: { from?: unknown; to?: unknown }[]
}

/** Splits a node path into a stable Mermaid id. */
export function nodeId(path: string): string {
  return path.replace(/[^A-Za-z0-9_]/g, '_')
}

/** Validate the documentation graph source. */
export function checkDocGraph(graph: DocGraph): string[] {
  const errors: string[] = []
  if (!Array.isArray(graph.nodes) || graph.nodes.length === 0) {
    errors.push('nodes must be a non-empty array')
    return errors
  }
  const nodes = new Set<string>()
  for (const node of graph.nodes) {
    if (typeof node !== 'string' || node.trim() === '') errors.push('node paths must be non-empty strings')
    else if (nodes.has(node)) errors.push(`duplicate node ${node}`)
    else nodes.add(node)
  }
  if (!Array.isArray(graph.edges)) {
    errors.push('edges must be an array')
    return errors
  }
  for (const edge of graph.edges) {
    const from = typeof edge.from === 'string' ? edge.from : ''
    const to = typeof edge.to === 'string' ? edge.to : ''
    if (!nodes.has(from)) errors.push(`edge source ${JSON.stringify(from)} is not a declared node`)
    if (!nodes.has(to)) errors.push(`edge target ${JSON.stringify(to)} is not a declared node`)
    if (from === to && from !== '') errors.push(`edge ${from} cannot point to itself`)
  }
  return errors
}

/** Render the documentation graph. */
export function renderDocGraph(graph: DocGraph): string {
  const nodes = Array.isArray(graph.nodes) ? graph.nodes as string[] : []
  const edges = Array.isArray(graph.edges) ? graph.edges : []
  const lines = ['# Documentation graph', '', `> Generated from ${SOURCE}; do not edit.`, '', '```mermaid', 'graph LR']
  for (const node of nodes) lines.push(`  ${nodeId(node)}["${node}"]`)
  for (const edge of edges) {
    lines.push(`  ${nodeId(String(edge.from ?? ''))} --> ${nodeId(String(edge.to ?? ''))}`)
  }
  lines.push('```', '')
  return lines.join('\n')
}

/** Run the gate. */
export function run(): never {
  return runCatalogArtifact({
    gate: GATE,
    lane: 'doc graph',
    source: SOURCE,
    output: OUTPUT,
    check: checkDocGraph,
    render: renderDocGraph,
  })
}

if (isMain(import.meta.url)) run()

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { absoluteFileAddress } from '../src/client/file-address.ts'
import { translator, type LabelKey } from '../src/client/copy.ts'
import { BlockList, FileCardView, GlossaryBook, GlossaryHits, SourceLines, StructureTree } from '../src/client/components/Basic.tsx'
import { DocumentBody } from '../src/client/components/DocumentBody.tsx'
import { PanelView } from '../src/client/components/PanelView.tsx'
import { installDom } from './dom.ts'
import { FIXTURE_TEXT, makeCard, makeMap, readyRuntime } from './fixture.ts'

let cleanupDom: () => void
const L = translator(undefined)
const hostT = (key: string, params?: Readonly<Record<string, string | number>>): string => L(key as LabelKey, params)

before(() => { cleanupDom = installDom() })
after(() => { cleanupDom() })

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

function mount(element: ReactElement): { root: Root; container: HTMLDivElement; unmount: () => Promise<void> } {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => { root.render(element) })
  return {
    root, container,
    unmount: async () => {
      await act(async () => { root.unmount() })
      container.remove()
    },
  }
}

test('FileCardView shows one-liner by default and expands analogy/detail only when chosen', async () => {
  let jumped = -1
  const card = makeCard()
  const view = mount(<FileCardView card={card} L={L} onJump={(line) => { jumped = line }} />)
  assert.ok(view.container.querySelector('[data-ce-file-card]'))
  assert.equal(view.container.querySelector('[data-ce-tab="oneLiner"]')?.getAttribute('aria-selected'), 'true')
  assert.ok(view.container.querySelector('[data-ce-one-liner]')?.textContent?.includes('核心代码文件'))
  assert.equal(view.container.querySelector('[data-ce-analogy]'), null)
  assert.equal(view.container.querySelector('[data-ce-detail-expanded]'), null)
  assert.equal(view.container.querySelector('[data-ce-model-state]')?.getAttribute('data-ce-model-state'), 'fallback')
  assert.ok(view.container.querySelector('[data-ce-model-label]')?.textContent?.includes('未接模型'))
  assert.ok(view.container.querySelector('[data-ce-from-cache]') === null)

  await act(async () => { (view.container.querySelector('[data-ce-tab="analogy"]') as HTMLElement).click() })
  assert.ok(view.container.querySelector('[data-ce-analogy]')?.textContent?.includes('岗位说明书'))
  assert.equal(view.container.querySelector('[data-ce-one-liner]'), null)
  assert.equal(view.container.querySelector('[data-ce-detail-expanded]'), null)

  await act(async () => { (view.container.querySelector('[data-ce-tab="detail"]') as HTMLElement).click() })
  assert.ok(view.container.querySelector('[data-ce-detail-expanded]'))
  assert.ok(view.container.querySelector('[data-ce-detail-expanded]')?.textContent?.includes('文件共'))
  await act(async () => { (view.container.querySelector('[data-ce-evidence]') as HTMLElement).click() })
  assert.equal(jumped, 1)
  await view.unmount()
})

test('BlockList hover tooltip, click card, evidence jump and close', async () => {
  const card = makeCard()
  const greet = card.blocks.find(block => block.name === 'greet')!
  let jump: [number, number | undefined] | undefined
  const view = mount(<BlockList blocks={card.blocks} L={L} onJump={(start, end) => { jump = [start, end] }} />)
  const item = view.container.querySelector(`[data-ce-block-item="${greet.id}"]`) as HTMLElement
  assert.ok(item)
  await act(async () => { item.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: null })) })
  const hover = view.container.querySelector(`[data-ce-hover-card][data-ce-hover-block="${greet.id}"]`)
  assert.ok(hover, 'hover popover should appear')
  await act(async () => { item.click() })
  const popover = view.container.querySelector('[data-ce-block-popover]')
  assert.ok(popover)
  assert.ok(view.container.querySelector('[data-ce-block-card]')?.textContent?.includes('负责什么'))
  assert.ok(view.container.querySelector('[data-ce-block-role]')?.textContent?.includes('函数'))
  await act(async () => { (view.container.querySelector('[data-ce-block-evidence]') as HTMLElement).click() })
  assert.deepEqual(jump, [greet.startLine, greet.endLine])
  await act(async () => { (view.container.querySelector('.dsh-ce-blockcard-actions button') as HTMLElement).click() })
  assert.equal(view.container.querySelector('[data-ce-block-popover]'), null)
  await view.unmount()
})

test('GlossaryHits jump and GlossaryBook filters', async () => {
  const card = makeCard()
  let jumped = -1
  const hits = mount(<GlossaryHits hits={card.glossary} L={L} onJump={(line) => { jumped = line }} />)
  const first = hits.container.querySelector('[data-ce-glossary-hit-btn]') as HTMLElement
  assert.ok(first)
  await act(async () => { first.click() })
  assert.ok(jumped >= 1)
  await hits.unmount()

  const book = mount(<GlossaryBook terms={[{ term: 'function', zh: '函数', explanation: '一段能重复使用的指令。' }, { term: 'class', zh: '类', explanation: '图纸。' }]} L={L} />)
  assert.equal(book.container.querySelectorAll('tbody tr').length, 2)
  const input = book.container.querySelector('input[type="search"]') as HTMLInputElement
  await act(async () => {
    const input = book.container.querySelector('input[type="search"]') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, '函数')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  assert.equal(input.value, '函数')
  assert.equal(book.container.querySelectorAll('tbody tr').length, 1)
  await book.unmount()
})

test('StructureTree collapses folders and opens files and sections with line numbers', async () => {
  const map = makeMap('/repo')
  const opened: Array<[string, number | undefined]> = []
  const view = mount(<StructureTree nodes={[{
    id: 'root', kind: 'root', name: 'repo', path: '/repo', role: '项目根目录', badges: ['entry'], children: map.children,
  }]} L={L} onOpen={(path, line) => { opened.push([path, line]) }} />)
  assert.ok(view.container.querySelector('[data-ce-tree-kind="file"]'))
  await act(async () => {
    const toggle = view.container.querySelector('[data-ce-tree-kind="directory"] .dsh-ce-tree-toggle') as HTMLElement
    toggle.click()
  })
  assert.equal(view.container.querySelector('[data-ce-tree-kind="file"]'), null)
  await act(async () => {
    ;(view.container.querySelector('[data-ce-tree-kind="directory"] .dsh-ce-tree-toggle') as HTMLElement).click()
  })
  await act(async () => {
    ;(view.container.querySelector('[data-ce-tree-file="index.ts"]') as HTMLElement).click()
  })
  assert.deepEqual(opened[0], ['/repo/src/index.ts', undefined])
  const expanded = view.container.querySelector('[data-ce-tree-kind="directory"] .dsh-ce-tree-toggle') as HTMLElement
  assert.equal(expanded.getAttribute('aria-expanded'), 'true')
  const section = view.container.querySelector('[data-ce-tree-kind="section"] [data-ce-tree-leaf]') as HTMLElement
  assert.ok(section)
  await act(async () => { section.click() })
  assert.equal(opened[1]?.[0], '/repo/src/index.ts')
  assert.equal(opened[1]?.[1], 5)
  await view.unmount()
})

test('SourceLines highlights a line range with data attributes', async () => {
  const view = mount(<SourceLines text={FIXTURE_TEXT} L={L} highlight={{ startLine: 6, endLine: 7 }} />)
  const rows = view.container.querySelectorAll('[data-ce-source-row], .dsh-ce-source-row')
  assert.ok(rows.length >= 10)
  const highlighted = view.container.querySelectorAll('[data-ce-highlight="true"]')
  assert.equal(highlighted.length, 2)
  assert.equal(highlighted[0]?.getAttribute('data-ce-line'), '6')
  await view.unmount()
})

test('DocumentBody renders file card, official viewer slot, blocks and selected-text card', async () => {
  const runtime = readyRuntime()
  const address = absoluteFileAddress('/repo/src/greeter.ts')
  const useResource = () => ({ status: 'live', value: { absolutePath: '/repo/src/greeter.ts' } })
  const renderFactorySlot = (name: string) => <pre data-test-viewer={name}>viewer-slot:{FIXTURE_TEXT.slice(0, 10)}</pre>
  let selectedText = ''
  const originalGetSelection = window.getSelection
  window.getSelection = (() => ({ toString: () => selectedText })) as unknown as typeof window.getSelection
  try {
    const view = mount(
      <DocumentBody
        runtime={runtime}
        t={hostT}
        content={{ kind: 'text', text: FIXTURE_TEXT, eof: true }}
        resourceAddress={address}
        useResource={useResource}
        useProjection={() => '/repo'}
        useSession={selector => selector({ cwd: '/repo' })}
        useTabInfo={() => ({ tab: { contentId: address, actions: { openResource: () => {} } } })}
        renderFactorySlot={renderFactorySlot}
      />,
    )
    await flush(10)
    assert.ok(view.container.querySelector('[data-ce-document]'))
    assert.ok(view.container.querySelector('[data-ce-file-card]'))
    assert.ok(view.container.querySelector('[data-ce-classification-role]'))
    assert.equal(view.container.querySelector('[data-ce-model-state]')?.getAttribute('data-ce-model-state'), 'fallback')
    assert.ok(view.container.querySelector('[data-ce-document]')?.getAttribute('data-ce-document-path') === '/repo/src/greeter.ts')
    assert.ok(view.container.querySelector('[data-test-viewer="code.viewer"]'))
    assert.ok(view.container.querySelectorAll('[data-ce-block-item]').length >= 3)
    assert.ok(view.container.querySelectorAll('[data-ce-glossary-term]').length >= 2)

    selectedText = 'return helper(name)'
    await act(async () => {
      const viewer = view.container.querySelector('[data-ce-source-viewer]') as HTMLElement
      viewer.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await flush(10)
    assert.ok(view.container.querySelector('[data-ce-selection-card]'), 'selection card should pop after mouseup')
    assert.ok(view.container.querySelector('[data-ce-selected-text]')?.textContent?.includes('return helper(name)'))
    assert.ok(view.container.querySelector('[data-ce-selection-role]')?.textContent?.includes('函数'))
    await act(async () => { (view.container.querySelector('[data-ce-selection-card] button') as HTMLElement).click() })
    assert.equal(view.container.querySelector('[data-ce-selection-card]'), null)
    await view.unmount()
  } finally {
    window.getSelection = originalGetSelection
  }
})

test('DocumentBody degrades to plain source when Remote is unavailable and falls back viewer', async () => {
  const runtime = readyRuntime({ failCard: true })
  const view = mount(
    <DocumentBody
      runtime={runtime}
      t={hostT}
      content={{ kind: 'text', text: 'const a = 1\n', eof: true }}
      resourceAddress={absoluteFileAddress('/repo/src/missing.ts')}
      useResource={() => ({ status: 'live', value: { absolutePath: '/repo/src/missing.ts' } })}
    />,
  )
  await flush(10)
  assert.ok(view.container.querySelector('[data-ce-error]'))
  assert.ok(view.container.querySelector('[data-ce-code-fallback]')?.textContent?.includes('const a = 1'))
  await view.unmount()
})

test('PanelView: structure map → file explanation with source highlight → tour → glossary', async () => {
  const runtime = readyRuntime()
  runtime.setRoot('/repo')
  const opened: Array<[string, number | undefined]> = []
  const view = mount(
    <PanelView
      runtime={runtime}
      t={hostT}
      variant="main"
      initialRoot="/repo"
      onOpenLocation={(path, line) => { opened.push([path, line]); return false }}
      useProjection={() => '/repo'}
      useSession={selector => selector({ cwd: '/repo' })}
    />,
  )
  assert.ok(view.container.querySelector('[data-ce-panel]')?.getAttribute('data-ce-runtime-phase') === 'ready')
  assert.equal(view.container.querySelector('[data-ce-panel-tab-active="true"]')?.getAttribute('data-ce-panel-tab'), 'map')

  await act(async () => { (view.container.querySelector('[data-ce-load-root]') as HTMLElement).click() })
  await flush(10)
  assert.ok(view.container.querySelector('[data-ce-map-stats]')?.textContent?.includes('已扫描 3 个文件'))
  assert.ok(view.container.querySelector('[data-ce-map-tree]'))
  assert.ok(view.container.querySelector('[data-ce-tree-file="index.ts"]'))

  await act(async () => { (view.container.querySelector('[data-ce-tree-file="index.ts"]') as HTMLElement).click() })
  await flush(10)
  assert.equal(view.container.querySelector('[data-ce-panel-tab-active="true"]')?.getAttribute('data-ce-panel-tab'), 'file')
  assert.ok(view.container.querySelector('[data-ce-file-card]'))
  assert.ok(view.container.querySelector('[data-ce-file-source]'))
  assert.ok(view.container.querySelectorAll('.dsh-ce-source-row').length >= 10)

  await act(async () => { (view.container.querySelector('[data-ce-block-item]') as HTMLElement).click() })
  assert.ok(view.container.querySelector('[data-ce-block-card]'))
  await act(async () => { (view.container.querySelector('[data-ce-block-evidence]') as HTMLElement).click() })
  assert.ok(view.container.querySelector('[data-ce-highlight="true"]'), 'evidence click must highlight source lines in panel')
  await view.unmount()

  // Tour tab + glossary tab with a fresh panel.
  const view2 = mount(
    <PanelView runtime={runtime} t={hostT} variant="main" initialRoot="/repo" useProjection={() => '/repo'} useSession={selector => selector({ cwd: '/repo' })} />,
  )
  await act(async () => { (view2.container.querySelector('[data-ce-panel-tab="tour"]') as HTMLElement).click() })
  await flush(10)
  assert.ok(view2.container.querySelector('[data-ce-tour-step="1"]'))
  assert.ok(view2.container.querySelector('[data-ce-tour-step="2"]'))
  assert.ok(view2.container.querySelector('[data-ce-tour-note]') === null)
  await act(async () => { (view2.container.querySelector('[data-ce-tour-jump]') as HTMLElement).click() })
  await flush(10)
  assert.equal(view2.container.querySelector('[data-ce-panel-tab-active="true"]')?.getAttribute('data-ce-panel-tab'), 'file')
  assert.ok(view2.container.querySelector('[data-ce-file-card]'))

  await act(async () => { (view2.container.querySelector('[data-ce-panel-tab="glossary"]') as HTMLElement).click() })
  await flush(10)
  assert.ok(view2.container.querySelector('[data-ce-glossary-book]'))
  assert.ok(view2.container.querySelector('tbody tr')?.textContent?.includes('function'))
  await view2.unmount()
})

test('PanelView shows unavailable state cleanly and validates file paths', async () => {
  const runtime = readyRuntime()
  runtime.markUnavailable('remote-missing')
  const view = mount(<PanelView runtime={runtime} t={hostT} variant="main" initialRoot="/repo" />)
  assert.ok(view.container.querySelector('[data-ce-panel-banner]'))
  await act(async () => { (view.container.querySelector('[data-ce-panel-tab="file"]') as HTMLElement).click() })
  await act(async () => {
    const input = view.container.querySelector('[data-ce-file-input]') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, 'relative/file.ts')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { (view.container.querySelector('[data-ce-load-file]') as HTMLElement).click() })
  const errors = [...view.container.querySelectorAll('.dsh-ce-error')].map(node => node.textContent ?? '')
  assert.ok(errors.some(text => text.includes('绝对路径')), `errors: ${errors.join(' | ')}`)
  await view.unmount()
})

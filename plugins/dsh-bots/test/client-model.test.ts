import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  agentModelLabel, avatarImageSrc, avatarInitial, avatarPaint, avatarTone, botChatTime, botRowTime, buildBotsView,
  buildWorkersByBot, computerLabel, filterBots, formatRelativeTime, parseSoulPreview, permissionModeLabel,
  safeCssColor, truncateText, visibleWorkers,
} from '../src/client/model.ts'
import { en, zh, createTranslator } from '../src/client/locales.ts'
import type { BotSummaryDto, BotsSnapshotDto, WorkerRunDto } from '../src/shared/remote-types.ts'

const t = createTranslator(zh)
const ten = createTranslator(en)

test('relative time uses compact Orca-style units and omits missing timestamps', () => {
  const now = 1_700_000_000_000
  assert.equal(formatRelativeTime(now, undefined, t), undefined)
  assert.equal(formatRelativeTime(now, Number.NaN, t), undefined)
  assert.equal(formatRelativeTime(now, now - 20_000, t), '现在')
  assert.equal(formatRelativeTime(now, now + 20_000, t), '现在')
  assert.equal(formatRelativeTime(now, now - 4 * 60_000, t), '4分钟')
  assert.equal(formatRelativeTime(now, now - 21 * 3_600_000, t), '21小时')
  assert.equal(formatRelativeTime(now, now - 2 * 86_400_000, t), '2天')
  assert.equal(formatRelativeTime(now, now - 65 * 86_400_000, t), '2个月')
  assert.equal(formatRelativeTime(now, now - 400 * 86_400_000, t), '1年')
  assert.equal(formatRelativeTime(now, now - 4 * 60_000, ten), '4m')
  assert.equal(formatRelativeTime(now, now - 2 * 86_400_000, ten), '2d')
})

test('preview text collapses whitespace and clamps at 200 characters including the ellipsis', () => {
  assert.equal(truncateText(undefined), undefined)
  assert.equal(truncateText('   '), undefined)
  assert.equal(truncateText(' a\n\nb\tc '), 'a b c')
  const exact = 'x'.repeat(200)
  assert.equal(truncateText(exact), exact)
  const long = 'y'.repeat(250)
  const clipped = truncateText(long)
  assert.equal(clipped?.length, 200)
  assert.equal(clipped?.endsWith('…'), true)
  assert.equal(Array.from(clipped ?? '').length, 200)
  assert.equal(truncateText('😀'.repeat(205))?.length !== undefined, true)
  assert.equal(Array.from(truncateText('😀'.repeat(205)) ?? '').length, 200)
})

test('avatar helpers accept only web/data image sources and safe CSS colors', () => {
  assert.equal(avatarInitial('alpha'), 'A')
  assert.equal(avatarInitial('vela'), 'V')
  assert.equal(avatarInitial(' 小助手 '), '小')
  assert.equal(avatarInitial('😀bot'), '😀')
  assert.equal(avatarInitial('   '), '?')
  assert.equal(avatarImageSrc('https://example.test/a.png'), 'https://example.test/a.png')
  assert.equal(avatarImageSrc('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA')
  assert.equal(avatarImageSrc('blob:http://localhost/1'), 'blob:http://localhost/1')
  assert.equal(avatarImageSrc('/etc/passwd'), undefined)
  assert.equal(avatarImageSrc('javascript:alert(1)'), undefined)
  assert.equal(avatarImageSrc(null), undefined)
  assert.equal(avatarImageSrc('  '), undefined)
  assert.equal(safeCssColor('#ab12ef'), '#ab12ef')
  assert.equal(safeCssColor('rgb(10, 20, 30)'), 'rgb(10, 20, 30)')
  assert.equal(safeCssColor('hsl(120 40% 50%)'), 'hsl(120 40% 50%)')
  assert.equal(safeCssColor('red; position: fixed'), undefined)
  assert.equal(safeCssColor(undefined), undefined)
  assert.equal(avatarTone('alpha'), avatarTone('alpha'))
  assert.ok(avatarTone('alpha') >= 0 && avatarTone('alpha') < 5)
})

function luminanceOf(rgb: readonly [number, number, number]): number {
  const linear = (channel: number): number => {
    const value = channel / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2])
}

function contrastOfRgb(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const la = luminanceOf(a)
  const lb = luminanceOf(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

function rgbOf(paint: { readonly backgroundColor: string }): [number, number, number] {
  const match = /rgb\((\d+), (\d+), (\d+)\)/.exec(paint.backgroundColor)
  assert.ok(match !== null, paint.backgroundColor)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

test('avatarPaint picks dark text on light fills, white on dark fills, and adjusts mid-tones to 4.5:1', () => {
  assert.equal(avatarPaint(undefined), undefined)
  assert.equal(avatarPaint('not-a-color;'), undefined)

  const light = avatarPaint('#e0e7ff')!
  assert.equal(light.color, 'var(--dsw-static-neutral-bluish-1000)')
  assert.deepEqual(rgbOf(light), [224, 231, 255])
  assert.ok(contrastOfRgb(rgbOf(light), [15, 17, 21]) >= 4.5)

  const dark = avatarPaint('#1e3a8a')!
  assert.equal(dark.color, 'var(--dsw-static-neutral-bluish-00)')
  assert.deepEqual(rgbOf(dark), [30, 58, 138])
  assert.ok(contrastOfRgb(rgbOf(dark), [255, 255, 255]) >= 4.5)

  // Mid-tone fills are nudged slightly so the chosen foreground still reaches 4.5:1.
  const mid = avatarPaint('#4f6df5')!
  const midRgb = rgbOf(mid)
  const midFg: readonly [number, number, number] = mid.color === 'var(--dsw-static-neutral-bluish-00)' ? [255, 255, 255] : [15, 17, 21]
  assert.ok(contrastOfRgb(midRgb, midFg) >= 4.5, `${midRgb} vs ${midFg}`)
  assert.ok(Math.abs(midRgb[2] - 245) < 20)

  assert.equal(avatarPaint('rgb(224, 231, 255)')?.color, 'var(--dsw-static-neutral-bluish-1000)')
  assert.equal(avatarPaint('hsl(0, 100%, 50%)')?.color, 'var(--dsw-static-neutral-bluish-1000)')
})

test('parseSoulPreview renders headings, paragraphs, and lists and hides template placeholders', () => {
  assert.equal(parseSoulPreview(undefined), undefined)
  assert.equal(parseSoulPreview('# Soul'), undefined)
  assert.equal(parseSoulPreview('# 灵魂\n\n—'), undefined)
  assert.equal(parseSoulPreview('---\n***'), undefined)

  const blocks = parseSoulPreview([
    '# 灵魂',
    '',
    '你是 Aurora，负责整理发版清单。',
    '',
    '## 做事方式',
    '- 先给结论，再给依据。',
    '- 拿不准就提问。',
    '',
    '1. 第一步',
    '2. 第二步',
  ].join('\n'))
  assert.ok(blocks !== undefined)
  assert.deepEqual(blocks, [
    { kind: 'heading', level: 1, text: '灵魂' },
    { kind: 'paragraph', text: '你是 Aurora，负责整理发版清单。' },
    { kind: 'heading', level: 2, text: '做事方式' },
    { kind: 'list', ordered: false, items: ['先给结论，再给依据。', '拿不准就提问。'] },
    { kind: 'list', ordered: true, items: ['第一步', '第二步'] },
  ])
})

function bot(id: string, patch: Partial<BotSummaryDto> = {}): BotSummaryDto {
  return { id, name: id.toUpperCase(), ...patch }
}

function run(id: string, botId: string, issueId: string, patch: Partial<WorkerRunDto> = {}): WorkerRunDto {
  return { workerRunId: id, issueId, botId, adapter: 'dsh-session', status: 'succeeded', attempt: 1, ...patch }
}

test('bot row/chat timestamps prefer the last message time and fall back to last active time', () => {
  assert.equal(botRowTime(bot('a', { lastActiveAt: 10 })), 10)
  assert.equal(botRowTime(bot('a', { lastActiveAt: 10, lastMessageAt: 20 })), 20)
  assert.equal(botChatTime(bot('a', { lastActiveAt: 10 })), 10)
  assert.equal(botChatTime(bot('a', { lastMessageAt: 20 })), 20)
  assert.equal(botRowTime(bot('a')), undefined)
})

test('worker rows sort newest first and degrade to summaries or worker ids', () => {
  const bots = [bot('b1'), bot('b2')]
  const runs: WorkerRunDto[] = [
    run('w1', 'b1', 'ISS-1', { startedAt: 1_000, status: 'running' }),
    run('w2', 'b1', 'ISS-2', { startedAt: 2_000, finishedAt: 5_000, summary: 'fallback summary' }),
    run('w3', 'b1', 'ISS-3', { startedAt: 3_000 }),
    run('w4', 'b1', 'ISS-4', { startedAt: 4_000 }),
    run('w5', 'b2', 'ISS-5', { startedAt: 1_500 }),
    run('w9', 'ghost', 'ISS-1', { startedAt: 9_000 }),
  ]
  const grouped = buildWorkersByBot(bots, runs)
  assert.deepEqual(grouped.get('ghost'), undefined)
  assert.deepEqual(grouped.get('b2')?.map(row => [row.workerRunId, row.issueId]), [['w5', 'ISS-5']])
  const b1 = grouped.get('b1') ?? []
  assert.deepEqual(b1.map(row => row.workerRunId), ['w2', 'w4', 'w3', 'w1'])
  assert.equal(b1[0]?.title, 'fallback summary')
  assert.equal(b1[0]?.timeAt, 5_000)
  assert.deepEqual(b1[1], {
    workerRunId: 'w4', issueId: 'ISS-4', title: 'ISS-4', status: 'succeeded', adapter: 'dsh-session',
    timeAt: 4_000,
  })
  assert.equal(b1[2]?.title, 'ISS-3')
  assert.equal(b1[3]?.title, 'ISS-1')
  // Unknown issue uses the run's issueId, not a fabricated title.
  const a = run('w6', 'b1', 'missing-issue', { summary: undefined, startedAt: 10 })
  const degraded = buildWorkersByBot([bot('b1')], [a])
  assert.equal(degraded.get('b1')?.[0]?.title, 'missing-issue')
  assert.equal(degraded.get('b1')?.[0]?.issueId, 'missing-issue')
})

test('visibleWorkers caps the default list at three and reports the hidden remainder', () => {
  const rows = [1, 2, 3, 4, 5].map(n => ({
    workerRunId: `w${n}`, issueId: `ISS-${n}`, title: `t${n}`, status: 'succeeded' as const, adapter: 'dsh-session' as const,
  }))
  assert.deepEqual(visibleWorkers(rows.slice(0, 2), false), { visible: rows.slice(0, 2), hiddenCount: 0 })
  const capped = visibleWorkers(rows, false)
  assert.equal(capped.visible.length, 3)
  assert.equal(capped.hiddenCount, 2)
  assert.equal(visibleWorkers(rows, true).hiddenCount, 0)
  assert.equal(visibleWorkers(rows, true).visible.length, 5)
})

test('buildBotsView and filterBots match names, previews, and worker titles without reordering', () => {
  const bots = [
    bot('b1', { name: 'vela', lastMessagePreview: '我读完了这份 1374 行…', purpose: 'reports' }),
    bot('b2', { name: 'alpha', lastMessagePreview: 'building parser' }),
  ]
  const snapshot: BotsSnapshotDto = { revision: 3, generatedAt: 1, bots }
  const view = buildBotsView(
    snapshot,
    [run('w1', 'b2', 'ISS-7', { startedAt: 100, summary: 'Matter 工单「开始做」' })],
  )
  assert.equal(view.bots.length, 2)
  assert.equal(view.workersByBot.get('b2')?.[0]?.title, 'Matter 工单「开始做」')
  assert.deepEqual(filterBots(view, '').map(b => b.id), ['b1', 'b2'])
  assert.deepEqual(filterBots(view, '  ').map(b => b.id), ['b1', 'b2'])
  assert.deepEqual(filterBots(view, '1374').map(b => b.id), ['b1'])
  assert.deepEqual(filterBots(view, 'REPORTS').map(b => b.id), ['b1'])
  assert.deepEqual(filterBots(view, 'ALPHA').map(b => b.id), ['b2'])
  assert.deepEqual(filterBots(view, '工单').map(b => b.id), ['b2'])
  assert.deepEqual(filterBots(view, 'nothing-matches'), [])
  const noSnapshot = buildBotsView(undefined, undefined)
  assert.deepEqual(noSnapshot.bots, [])
  assert.equal(noSnapshot.workersByBot.size, 0)
})

test('locale banks cover the same keys and interpolate parameters', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  assert.equal(t('bots.summary.running', { count: 2 }), '在跑 2')
  assert.equal(ten('bots.summary.running', { count: 2 }), '2 running')
  assert.equal(t('bots.needsYou.waited', { label: '2小时' }), '已等 2小时')
  assert.equal(ten('bots.needsYou.waited', { label: '2h' }), 'Waiting 2h')
  assert.equal(t('missing.key'), 'missing.key')
})

test('settings row helpers map permission modes, computers, and agent·model values', () => {
  assert.equal(permissionModeLabel('full-access', t), '完全访问')
  assert.equal(permissionModeLabel('read-only', t), '只读')
  assert.equal(permissionModeLabel('workspace-write', ten), 'Workspace write')
  // Unknown values pass through verbatim; absent/blank modes are undefined.
  assert.equal(permissionModeLabel('custom-mode', t), 'custom-mode')
  assert.equal(permissionModeLabel(undefined, t), undefined)
  assert.equal(permissionModeLabel('  ', t), undefined)
  assert.equal(computerLabel(undefined, t), '本机 Mac')
  assert.equal(computerLabel('', t), '本机 Mac')
  assert.equal(computerLabel('local', t), '本机 Mac')
  assert.equal(computerLabel('ssh:dev-box', t), 'ssh:dev-box')
  assert.equal(agentModelLabel({ agent: 'Matter 模式', model: 'deepseek/chat' }, t), 'Matter 模式 · deepseek/chat')
  assert.equal(agentModelLabel({ agentPreset: 'matter', model: 'm' }, t), 'matter · m')
  assert.equal(agentModelLabel({ agent: 'Matter 模式' }, t), 'Matter 模式')
  assert.equal(agentModelLabel({ model: 'm' }, t), 'm')
  assert.equal(agentModelLabel({}, t), '默认')
  assert.equal(agentModelLabel({ agent: 'Agent', launch: { model: 'launch-model' } }, ten), 'Agent · launch-model')
})

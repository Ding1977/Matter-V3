import assert from 'node:assert/strict'
import { test } from 'node:test'
import { botMatterMemberId, evaluateAsk } from '../src/host/access.ts'
import {
  countMemoryTopics,
  renderBotContextText,
  renderMemoryIndex,
  parseSkillFrontmatter,
} from '../src/host/home-dir.ts'

test('evaluateAsk allows the owner and room-member Bots, and refuses unauthorized external askers', () => {
  const policy = {
    whoCanAsk: [
      { kind: 'member' as const, id: 'USR-1', name: 'Lin', source: 'manual' as const },
      { kind: 'channel-member' as const, id: 'CHN-1', source: 'manual' as const },
    ],
    matterMemberId: 'USR-9',
  }
  assert.deepEqual(evaluateAsk(policy, { kind: 'owner' }), { allowed: true, reason: 'owner' })
  assert.deepEqual(evaluateAsk(policy, { kind: 'bot', id: 'bot_a' }, new Set(['bot_a'])), { allowed: true, reason: 'room-member' })
  assert.deepEqual(evaluateAsk(policy, { kind: 'bot', id: 'bot_z' }, new Set(['bot_a'])), { allowed: false, reason: 'not-room-member' })
  assert.deepEqual(evaluateAsk(policy, { kind: 'member', id: 'USR-1' }), { allowed: true, reason: 'who-can-ask' })
  assert.deepEqual(evaluateAsk(policy, { kind: 'member', id: 'USR-2', channelId: 'CHN-1' }), { allowed: true, reason: 'who-can-ask' })
  assert.deepEqual(evaluateAsk(policy, { kind: 'member', id: 'USR-2', channelId: 'CHN-2' }), { allowed: false, reason: 'not-in-who-can-ask' })
  assert.deepEqual(evaluateAsk(policy, { kind: 'member', id: '' }), { allowed: false, reason: 'missing-asker-id' })
  assert.deepEqual(evaluateAsk(policy, { kind: 'unknown', id: 'x' }), { allowed: false, reason: 'unknown-asker' })
  assert.deepEqual(evaluateAsk({ whoCanAsk: [] }, { kind: 'member', id: 'USR-1' }), { allowed: false, reason: 'not-in-who-can-ask' })
})

test('botMatterMemberId prefers explicit matterMemberId and falls back to legacy matters.memberId', () => {
  assert.equal(botMatterMemberId({ matterMemberId: 'USR-2', matters: { memberId: 'USR-1' } }), 'USR-2')
  assert.equal(botMatterMemberId({ matters: { memberId: 'USR-1' } }), 'USR-1')
  assert.equal(botMatterMemberId({}), undefined)
  assert.equal(botMatterMemberId({ matterMemberId: '', matters: { memberId: '' } }), undefined)
})

test('parseSkillFrontmatter accepts native DSH skill frontmatter fences and skips malformed', () => {
  const parsed = parseSkillFrontmatter('---\nname: ci-triage\ndescription: "Triage CI failures"\n---\n# Body\nLine two\n')
  assert.equal(parsed.name, 'ci-triage')
  assert.equal(parsed.description, 'Triage CI failures')
  assert.equal(parsed.body, '# Body\nLine two\n')
  assert.deepEqual(parseSkillFrontmatter('# no frontmatter'), { body: '# no frontmatter' })
  assert.deepEqual(parseSkillFrontmatter('---\nname: only-name\n---\nbody'), { name: 'only-name', body: 'body' })
  assert.deepEqual(parseSkillFrontmatter('not---\nname: x\n---\nbody'), { body: 'not---\nname: x\n---\nbody' })
})

test('renderMemoryIndex and renderBotContextText bound MEMORY.md and SOUL.md bodies', () => {
  const memory = '# Memory\n\n## Topic one\n\n## Topic two\n\n' + 'sensitive body '.repeat(400)
  const index = renderMemoryIndex(memory, { maxIndexChars: 1200, maxHeadings: 24 })
  assert.match(index, /## Topic one/)
  assert.match(index, /## Topic two/)
  assert.equal(index.includes('sensitive body'), false)
  const bullets = renderMemoryIndex('- alpha fact\n- beta fact\n' + 'body '.repeat(500), { maxIndexChars: 1200, maxHeadings: 24 })
  assert.equal(bullets, '- alpha fact\n- beta fact')
  assert.equal(renderMemoryIndex(undefined), '')
  assert.equal(countMemoryTopics(memory), 2)

  const soul = '# Soul\n\nShort purpose line.\n\nBODY ' + 'z'.repeat(8000)
  const context = renderBotContextText(soul, memory, { maxIndexChars: 1200, maxHeadings: 24, maxSoulChars: 300, maxContextBytes: 2048 })
  assert.match(context, /<bot-context>/)
  assert.match(context, /<bot-soul-summary>\nShort purpose line\.\n<\/bot-soul-summary>/)
  assert.match(context, /<bot-memory-index>/)
  assert.equal(context.includes('BODY '), false)
  assert.equal(context.includes('sensitive body'), false)
  assert.equal(Buffer.byteLength(context, 'utf8') <= 2048, true)
  assert.equal(renderBotContextText(undefined, undefined), '')
  // Oversized index is truncated to the byte budget.
  const huge = renderMemoryIndex('\n'.repeat(0) + Array.from({ length: 40 }, (_, i) => `## Topic ${i} ${'long'.repeat(50)}`).join('\n'), { maxIndexChars: 5000, maxHeadings: 40 })
  const bounded = renderBotContextText(undefined, huge, { maxIndexChars: 5000, maxHeadings: 40, maxSoulChars: 300, maxContextBytes: 400 })
  assert.equal(Buffer.byteLength(bounded, 'utf8') <= 400, true)
})

// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { afterEach, assert, hostError, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'
import type { MatterLauncherStatus, MatterOpenResult } from './protocol'

const secretToken = { configured: true, source: 'secret' as const }
const focusedTarget = {
  label: '当前聚焦工作区',
  selector: 'id:repo-1::/tmp/matter-demo',
  source: 'focused' as const
}

const idleStatus: MatterLauncherStatus = {
  dsh: 'stopped',
  tab: 'none',
  detail: null,
  error: null,
  warnings: [],
  target: focusedTarget,
  token: secretToken
}

const openedStatus: MatterLauncherStatus = {
  dsh: 'running',
  tab: 'open',
  detail: null,
  error: null,
  warnings: [],
  target: focusedTarget,
  token: secretToken
}

const openedResult: MatterOpenResult = {
  outcome: 'opened',
  code: null,
  message: 'Matter v3 已在 Orca 内置浏览器中打开（当前聚焦工作区）。',
  status: openedStatus
}

let view: TestPanel | undefined
afterEach(() => view?.unmount())

test('shows the idle launcher state and opens Matter v3 from the button', async () => {
  let openCalls = 0
  const host = mockHost({
    requests: {
      'matter.status': () => idleStatus,
      'matter.open': () => {
        openCalls += 1
        return openedResult
      }
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ type: 'Heading', text: 'Matter v3' }))
  assert.ok(view.find({ text: 'DSH Web 服务' }))
  assert.ok(view.find({ text: '未启动' }))
  assert.ok(view.find({ text: '未打开' }))
  assert.ok(view.find({ text: '打开 Matter v3' }))
  assert.ok(view.find({ text: /当前聚焦工作区/ }))
  assert.ok(view.find({ text: /只复用目标工作区里已有的 Matter v3 标签页/ }))

  await view.press({ text: '打开 Matter v3' })
  assert.equal(openCalls, 1)
  assert.ok(view.find({ text: '运行中' }))
  assert.ok(view.find({ text: /Matter v3 已在 Orca 内置浏览器中打开/ }))
  assert.equal(view.find({ text: '未启动' }), null)
  assert.ok(!JSON.stringify(view.tree()).includes('http'))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('shows error and warnings separately and keeps the button available', async () => {
  let openCalls = 0
  const errorStatus: MatterLauncherStatus = {
    dsh: 'error',
    tab: 'unknown',
    detail: '无法打开标签页（selector_not_found）。；配置同步已跳过。',
    error: '无法打开标签页（selector_not_found）：目标工作区不存在。',
    warnings: ['配置同步已跳过：检测到 .bak-matter-v3 占位。'],
    target: focusedTarget,
    token: { configured: false, source: null }
  }
  const host = mockHost({
    requests: {
      'matter.status': () => idleStatus,
      'matter.open': () => {
        openCalls += 1
        return {
          outcome: 'error',
          code: 'selector_not_found',
          message: '无法打开标签页（selector_not_found）：目标工作区不存在。',
          status: errorStatus
        } satisfies MatterOpenResult
      }
    }
  })
  view = await mount(panel, { host })
  await view.press({ text: '打开 Matter v3' })
  assert.equal(openCalls, 1)
  assert.ok(view.find({ label: '无法打开 Matter v3' }))
  assert.ok(view.find({ text: /找不到|目标工作区不存在|无法打开标签页/ }))
  assert.ok(view.find({ label: '提示' }))
  assert.ok(view.find({ text: /配置同步已跳过/ }))
  assert.ok(view.find({ text: '启动失败' }))
  assert.ok(view.find({ text: '未知' }))
  assert.ok(view.find({ text: /未配置/ }))
  // The button is usable again after the failed attempt.
  await view.press({ text: '打开 Matter v3' })
  assert.equal(openCalls, 2)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('shows a request error from the worker and retries through the status button', async () => {
  let statusCalls = 0
  const host = mockHost({
    requests: {
      'matter.status': () => {
        statusCalls += 1
        if (statusCalls === 1) throw hostError('unavailable', 'worker 未启动')
        return idleStatus
      },
      'matter.open': () => openedResult
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ label: '状态读取失败' }))
  assert.ok(view.find({ text: /worker 未启动/ }))
  assert.equal(statusCalls, 1)

  await view.press({ text: '刷新状态' })
  assert.equal(statusCalls, 2)
  assert.ok(view.find({ text: '未启动' }))
  assert.equal(view.find({ label: '状态读取失败' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('shows the resolved target workspace and token source in the status card', async () => {
  const host = mockHost({
    requests: {
      'matter.status': () => ({
        dsh: 'stopped',
        tab: 'none',
        detail: null,
        error: null,
        warnings: [],
        target: { label: '固定工作区（Fixed Team）', selector: 'folder:fixed-uuid', source: 'configured' },
        token: { configured: true, source: 'file' as const }
      }),
      'matter.open': () => openedResult
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ text: '目标工作区' }))
  assert.ok(view.find({ text: '固定工作区（Fixed Team）' }))
  assert.ok(view.find({ text: '已配置（0600 文件）' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('renders worker-pushed status updates from matter.status.changed', async () => {
  const host = mockHost({
    requests: {
      'matter.status': () => idleStatus,
      'matter.open': () => openedResult
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ text: '未启动' }))
  await view.post('matter.status.changed', {
    dsh: 'running',
    tab: 'open',
    detail: '另有 1 个 Matter v3 标签页在其它工作区（未动它）。',
    error: null,
    warnings: ['另有 1 个 Matter v3 标签页在其它工作区（未动它）。'],
    target: focusedTarget,
    token: secretToken
  })
  assert.ok(view.find({ text: '运行中' }))
  assert.ok(view.find({ text: /另有 1 个 Matter v3 标签页/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('saves and clears MATTER_TOKEN through the worker request without echoing it', async () => {
  let savedToken = ''
  const host = mockHost({
    requests: {
      'matter.status': () => idleStatus,
      'matter.open': () => openedResult,
      'matter.saveToken': (input) => {
        savedToken = input?.token ?? ''
        return {
          ok: true,
          message: '已保存 Matter 令牌；下次启动或重启 DSH Web 时生效。',
          status: { ...idleStatus, token: secretToken }
        }
      },
      'matter.clearToken': () => ({
        ok: true,
        message: '已清除保存的 Matter 令牌；下次启动 DSH Web 时生效。',
        status: { ...idleStatus, token: { configured: false, source: null } }
      })
    }
  })
  view = await mount(panel, { host })
  const input = view.find({ label: 'MATTER_TOKEN' })
  assert.ok(input)
  await view.type({ label: 'MATTER_TOKEN' }, 'TOKEN_FROM_TEST')
  await view.press({ text: '保存令牌' })
  assert.equal(savedToken, 'TOKEN_FROM_TEST')
  assert.ok(view.find({ text: /已保存 Matter 令牌/ }))
  assert.ok(!JSON.stringify(view.tree()).includes('TOKEN_FROM_TEST'))
  await view.press({ text: '清除令牌' })
  assert.ok(view.find({ text: /已清除保存的 Matter 令牌/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('shows the detail note and reused message', async () => {
  const host = mockHost({
    requests: {
      'matter.status': () => ({
        dsh: 'running',
        tab: 'open',
        detail: '配置同步失败，已使用现有 Web 配置：desktop profile package.json not found',
        error: null,
        warnings: ['配置同步失败，已使用现有 Web 配置：desktop profile package.json not found'],
        target: focusedTarget,
        token: secretToken
      }),
      'matter.open': () => ({
        outcome: 'reused',
        code: null,
        message: '已复用已打开的 Matter v3 标签页。',
        status: openedStatus
      })
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ text: /配置同步失败/ }))
  await view.press({ text: '打开 Matter v3' })
  assert.ok(view.find({ text: /已复用已打开的 Matter v3 标签页/ }))
  assert.ok(view.find({ label: '已打开' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

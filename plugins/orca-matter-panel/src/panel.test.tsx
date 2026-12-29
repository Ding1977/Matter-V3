// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { afterEach, assert, hostError, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'
import type { MatterLauncherStatus, MatterOpenResult } from './protocol'

const idleStatus: MatterLauncherStatus = { dsh: 'stopped', tab: 'none', detail: null }

const openedResult: MatterOpenResult = {
  outcome: 'opened',
  message: 'Matter v3 已在 Orca 内置浏览器中打开（固定工作区（Matter team））。',
  status: { dsh: 'running', tab: 'open', detail: null }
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
  assert.ok(view.find({ text: /标签页固定开在插件设置的固定工作区/ }))

  await view.press({ text: '打开 Matter v3' })
  assert.equal(openCalls, 1)
  assert.ok(view.find({ text: '运行中' }))
  assert.ok(view.find({ text: /Matter v3 已在 Orca 内置浏览器中打开（固定工作区/ }))
  assert.equal(view.find({ text: '未启动' }), null)
  assert.ok(!JSON.stringify(view.tree()).includes('http'))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('shows an error when opening fails and keeps the button available', async () => {
  let openCalls = 0
  const host = mockHost({
    requests: {
      'matter.status': () => idleStatus,
      'matter.open': () => {
        openCalls += 1
        return {
          outcome: 'error',
          message: '找不到 Orca CLI，无法打开内置浏览器标签页。',
          status: { dsh: 'error', tab: 'unknown', detail: '找不到 Orca CLI，无法打开内置浏览器标签页。' }
        } satisfies MatterOpenResult
      }
    }
  })
  view = await mount(panel, { host })
  await view.press({ text: '打开 Matter v3' })
  assert.equal(openCalls, 1)
  assert.ok(view.find({ label: '无法打开 Matter v3' }))
  assert.ok(view.find({ text: /找不到 Orca CLI/ }))
  assert.ok(view.find({ text: '启动失败' }))
  assert.ok(view.find({ text: '未知' }))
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

test('shows the resolved target workspace in the status card', async () => {
  const host = mockHost({
    requests: {
      'matter.status': () => ({
        dsh: 'stopped',
        tab: 'none',
        detail: null,
        target: { label: '固定工作区（Matter team）', selector: 'folder:c7a869ef-7d44-4371-84f0-c95966918fce' }
      }),
      'matter.open': () => openedResult
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ text: '目标工作区' }))
  assert.ok(view.find({ text: '固定工作区（Matter team）' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('shows the detail note and reused message', async () => {
  const host = mockHost({
    requests: {
      'matter.status': () => ({
        dsh: 'running',
        tab: 'open',
        detail: '配置同步失败，已使用现有 Web 配置：desktop profile package.json not found'
      }),
      'matter.open': () => ({
        outcome: 'reused',
        message: '已复用已打开的 Matter v3 标签页。',
        status: { dsh: 'running', tab: 'open', detail: null }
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

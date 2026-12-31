// `orca plugin check` renders the launcher panel once per scenario on a fresh host. The requests
// stubs keep check away from DSH Web, the Orca CLI, and the real browser.
import { defineCheck } from 'orca/testing'
import type { MatterLauncherStatus, MatterOpenResult } from './protocol'

const emptyToken = { configured: false, source: null }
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

const openedResult: MatterOpenResult = {
  outcome: 'opened',
  code: null,
  message: 'Matter v3 已在 Orca 内置浏览器中打开（当前聚焦工作区）。',
  status: {
    dsh: 'running',
    tab: 'open',
    detail: null,
    error: null,
    warnings: [],
    target: focusedTarget,
    token: secretToken
  }
}

export default defineCheck({
  idle: {
    requests: {
      'matter.status': idleStatus,
      'matter.open': openedResult
    }
  },
  running: {
    requests: {
      'matter.status': {
        dsh: 'running',
        tab: 'open',
        detail: null,
        error: null,
        warnings: [],
        target: focusedTarget,
        token: secretToken
      },
      'matter.open': openedResult
    }
  },
  busy: {
    requests: {
      'matter.status': {
        dsh: 'starting',
        tab: 'none',
        detail: '需要配置 MATTER_TOKEN：请在 Matter v3 面板保存令牌（secrets:own），或在插件设置中指定权限为 0600 的令牌文件路径。',
        error: null,
        warnings: [
          '需要配置 MATTER_TOKEN：请在 Matter v3 面板保存令牌（secrets:own），或在插件设置中指定权限为 0600 的令牌文件路径。'
        ],
        target: focusedTarget,
        token: emptyToken
      },
      'matter.open': openedResult
    }
  },
  error: {
    requests: {
      'matter.status': {
        dsh: 'error',
        tab: 'unknown',
        detail:
          '无法在 Orca 内置浏览器中打开标签页（selector_not_found）：目标工作区不存在（选择器：folder:missing，来源：插件设置「固定目标工作区」）。；配置同步已跳过。',
        error:
          '无法在 Orca 内置浏览器中打开标签页（selector_not_found）：目标工作区不存在（选择器：folder:missing，来源：插件设置「固定目标工作区」）。',
        warnings: ['配置同步已跳过：检测到 .bak-matter-v3 占位。'],
        target: { label: '固定工作区（插件设置）', selector: 'folder:missing', source: 'configured' },
        token: secretToken
      },
      'matter.open': {
        outcome: 'error',
        code: 'selector_not_found',
        message:
          '无法在 Orca 内置浏览器中打开标签页（selector_not_found）：目标工作区不存在（选择器：folder:missing，来源：插件设置「固定目标工作区」）。',
        status: {
          dsh: 'error',
          tab: 'unknown',
          detail:
            '无法在 Orca 内置浏览器中打开标签页（selector_not_found）：目标工作区不存在（选择器：folder:missing，来源：插件设置「固定目标工作区」）。；配置同步已跳过：检测到 .bak-matter-v3 占位。',
          error:
            '无法在 Orca 内置浏览器中打开标签页（selector_not_found）：目标工作区不存在（选择器：folder:missing，来源：插件设置「固定目标工作区」）。',
          warnings: ['配置同步已跳过：检测到 .bak-matter-v3 占位。'],
          target: { label: '固定工作区（插件设置）', selector: 'folder:missing', source: 'configured' },
          token: secretToken
        }
      }
    }
  }
})

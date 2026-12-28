// `orca plugin check` renders the launcher panel once per scenario on a fresh host. The requests
// stubs keep check away from DSH Web, the Orca CLI, and the real browser.
import { defineCheck } from 'orca/testing'

const openedResult = {
  outcome: 'opened' as const,
  message: 'Matter v3 已在 Orca 内置浏览器中打开（linmo 工作区（Home Chat 所在文件夹））。',
  status: { dsh: 'running' as const, tab: 'open' as const, detail: null }
}

export default defineCheck({
  idle: {
    requests: {
      'matter.status': { dsh: 'stopped' as const, tab: 'none' as const, detail: null },
      'matter.open': openedResult
    }
  },
  running: {
    requests: {
      'matter.status': { dsh: 'running' as const, tab: 'open' as const, detail: null },
      'matter.open': openedResult
    }
  },
  busy: {
    requests: {
      'matter.status': { dsh: 'starting' as const, tab: 'none' as const, detail: null },
      'matter.open': openedResult
    }
  },
  error: {
    requests: {
      'matter.status': {
        dsh: 'error' as const,
        tab: 'unknown' as const,
        detail: '找不到 Orca CLI，无法打开内置浏览器标签页。请确认 Orca 已安装或设置 ORCA_CLI_COMMAND。'
      },
      'matter.open': openedResult
    }
  }
})

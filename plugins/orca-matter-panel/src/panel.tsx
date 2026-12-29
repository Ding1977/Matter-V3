// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Heading,
  plugin,
  read,
  Row,
  set,
  Spinner,
  Stack,
  Text,
  type PanelContext,
  type Tone
} from 'orca'
import type { DshState, MatterLauncherStatus, TabState } from './protocol'

interface PanelError {
  title: string
  message: string
}

interface LauncherState {
  status: MatterLauncherStatus | null
  loadingStatus: boolean
  opening: boolean
  error: PanelError | null
  notice: string | null
}

const launcherState = atom<LauncherState>({
  status: null,
  loadingStatus: false,
  opening: false,
  error: null,
  notice: null
})

const dshLabels: Record<DshState, string> = {
  stopped: '未启动',
  starting: '启动中…',
  running: '运行中',
  error: '启动失败'
}

const dshTones: Record<DshState, Tone> = {
  stopped: 'neutral',
  starting: 'accent',
  running: 'success',
  error: 'danger'
}

const tabLabels: Record<TabState, string> = {
  open: '已打开',
  none: '未打开',
  unknown: '未知'
}

const tabTones: Record<TabState, Tone> = {
  open: 'success',
  none: 'neutral',
  unknown: 'warning'
}

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object') {
    const info = error as { code?: unknown; message?: unknown }
    const code = typeof info.code === 'string' ? info.code : ''
    const message = typeof info.message === 'string' ? info.message : ''
    if (code && message && !message.includes(code)) return `${code}：${message}`
    if (message) return message
    if (code) return code
  }
  if (typeof error === 'string' && error) return error
  return '未知错误'
}

async function loadStatus(signal?: AbortSignal): Promise<void> {
  const before = read(launcherState)
  if (before.loadingStatus || before.opening) return
  set(launcherState, { ...before, loadingStatus: true })
  try {
    const status = signal
      ? await plugin.request('matter.status', undefined, { signal })
      : await plugin.request('matter.status')
    set(launcherState, { ...read(launcherState), status, loadingStatus: false, error: null })
  } catch (error) {
    if (signal?.aborted) return
    set(launcherState, {
      ...read(launcherState),
      loadingStatus: false,
      error: { title: '状态读取失败', message: errorMessage(error) }
    })
  }
}

async function openMatter(): Promise<void> {
  const before = read(launcherState)
  if (before.opening) return
  set(launcherState, { ...before, opening: true, error: null, notice: null })
  try {
    const result = await plugin.request('matter.open', undefined, { timeoutMs: 110_000 })
    const current = read(launcherState)
    if (result.outcome === 'error') {
      set(launcherState, {
        ...current,
        opening: false,
        status: result.status,
        error: { title: '无法打开 Matter v3', message: result.message },
        notice: null
      })
    } else {
      set(launcherState, {
        ...current,
        opening: false,
        status: result.status,
        error: null,
        notice: result.message
      })
    }
  } catch (error) {
    const current = read(launcherState)
    set(launcherState, {
      ...current,
      opening: false,
      error: { title: '无法打开 Matter v3', message: errorMessage(error) },
      notice: null
    })
  }
}

/** Runs once before the first render: read the current DSH Web and tab state. */
export function setup(ctx: PanelContext): void {
  void loadStatus(ctx.signal)
}

function StatusCard({ state }: { state: LauncherState }) {
  const status = state.status
  return (
    <Card title="运行状态">
      {!status && state.loadingStatus ? (
        <Spinner label="正在读取 Matter v3 状态…" />
      ) : !status ? (
        <Text muted size="sm">
          尚未读取到状态。点击「刷新状态」重试，或直接点击「打开 Matter v3」。
        </Text>
      ) : (
        <Stack gap="sm">
          {status.target ? (
            <Row justify="between" align="center" gap="xs" wrap>
              <Text size="sm" weight="medium">
                目标工作区
              </Text>
              <Text size="sm" muted>
                {status.target.label}
              </Text>
            </Row>
          ) : null}
          <Row justify="between" align="center" gap="xs" wrap>
            <Text size="sm" weight="medium">
              DSH Web 服务
            </Text>
            <Badge tone={dshTones[status.dsh]}>{dshLabels[status.dsh]}</Badge>
          </Row>
          <Row justify="between" align="center" gap="xs" wrap>
            <Text size="sm" weight="medium">
              内置浏览器标签页
            </Text>
            <Badge tone={tabTones[status.tab]}>{tabLabels[status.tab]}</Badge>
          </Row>
          {status.detail ? (
            <Callout tone="warning" title="说明" icon="info">
              <Text size="sm">{status.detail}</Text>
            </Callout>
          ) : null}
        </Stack>
      )}
    </Card>
  )
}

export default function Panel() {
  const state = read(launcherState)
  const busy = state.opening
  return (
    <Stack gap="md">
      <Row justify="between" align="center" gap="sm">
        <Heading>Matter v3</Heading>
        <Button
          variant="outline"
          size="sm"
          icon="refresh"
          disabled={state.loadingStatus || busy}
          onPress={() => void loadStatus()}
        >
          {state.loadingStatus ? '读取中…' : '刷新状态'}
        </Button>
      </Row>

      <Text muted size="sm">
        在 Orca 内置浏览器中打开完整的 DeepSeek Harness + Matter v3 应用（工单、项目、文档、代码评审、日历、邮件等）。标签页固定开在插件设置的固定工作区（默认 Matter team 群聊工作区）；再次点击只复用该工作区里已有的 Matter v3 标签页。
      </Text>

      <StatusCard state={state} />

      <Row gap="sm" align="center" wrap>
        <Button
          icon="globe"
          disabled={busy || state.loadingStatus}
          onPress={() => void openMatter()}
        >
          {busy ? '正在打开…' : '打开 Matter v3'}
        </Button>
        {busy ? <Spinner label="正在同步配置并启动 DSH Web…" /> : null}
      </Row>

      {state.error ? (
        <Callout tone="danger" title={state.error.title} icon="warning">
          <Text size="sm">{state.error.message}</Text>
        </Callout>
      ) : null}

      {state.notice ? (
        <Callout tone="success" title="已打开" icon="check">
          <Text size="sm">{state.notice}</Text>
        </Callout>
      ) : null}

      <Text muted size="xs">
        同一时间只保留一个 DSH Web 进程；目标工作区里已有 Matter v3 标签页时复用它，没有时在目标工作区新建。其它工作区里的 Matter v3 标签页不会被复用、聚焦或关闭，只会在消息里提示。首次打开会同步桌面 profile 并启动 DSH Web，可能需要几秒钟。
      </Text>
    </Stack>
  )
}

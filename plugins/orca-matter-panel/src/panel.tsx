// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Heading,
  Input,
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
import type {
  DshState,
  MatterActionOutcome,
  MatterLauncherStatus,
  MatterTokenState,
  TabState
} from './protocol'

interface PanelError {
  title: string
  message: string
}

interface LauncherState {
  status: MatterLauncherStatus | null
  loadingStatus: boolean
  opening: boolean
  actionBusy: boolean
  error: PanelError | null
  notice: string | null
  actionError: string | null
  actionNotice: string | null
  tokenDraft: string
}

const launcherState = atom<LauncherState>({
  status: null,
  loadingStatus: false,
  opening: false,
  actionBusy: false,
  error: null,
  notice: null,
  actionError: null,
  actionNotice: null,
  tokenDraft: ''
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

function tokenLabel(token: MatterTokenState): string {
  if (!token.configured) return '未配置'
  if (token.source === 'secret') return '已配置（secrets:own）'
  if (token.source === 'file') return '已配置（0600 文件）'
  if (token.source === 'launchctl') return '已配置（launchctl）'
  return '已配置'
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
    set(launcherState, {
      ...read(launcherState),
      status,
      loadingStatus: false,
      error: status.error ? { title: '最近一次失败', message: status.error } : null
    })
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

function applyActionResult(result: MatterActionOutcome, successNotice: boolean): void {
  const current = read(launcherState)
  set(launcherState, {
    ...current,
    actionBusy: false,
    status: result.status,
    actionNotice: result.ok ? result.message : null,
    actionError: result.ok ? null : result.message,
    ...(successNotice && result.ok ? { tokenDraft: '' } : {})
  })
}

async function saveToken(draft?: string): Promise<void> {
  const before = read(launcherState)
  if (before.actionBusy) return
  const token = (draft ?? before.tokenDraft).trim()
  if (!token) {
    set(launcherState, { ...before, actionError: '请输入 MATTER_TOKEN。', actionNotice: null })
    return
  }
  set(launcherState, { ...before, actionBusy: true, actionError: null, actionNotice: null })
  try {
    const result = await plugin.request('matter.saveToken', { token })
    applyActionResult(result, true)
  } catch (error) {
    set(launcherState, {
      ...read(launcherState),
      actionBusy: false,
      actionError: `无法保存令牌：${errorMessage(error)}`
    })
  }
}

async function clearToken(): Promise<void> {
  const before = read(launcherState)
  if (before.actionBusy) return
  set(launcherState, { ...before, actionBusy: true, actionError: null, actionNotice: null })
  try {
    const result = await plugin.request('matter.clearToken', undefined)
    applyActionResult(result, false)
  } catch (error) {
    set(launcherState, {
      ...read(launcherState),
      actionBusy: false,
      actionError: `无法清除令牌：${errorMessage(error)}`
    })
  }
}

async function pinWorktree(): Promise<void> {
  const before = read(launcherState)
  if (before.actionBusy) return
  set(launcherState, { ...before, actionBusy: true, actionError: null, actionNotice: null })
  try {
    const result = await plugin.request('matter.pinWorktree', undefined)
    applyActionResult(result, false)
  } catch (error) {
    set(launcherState, {
      ...read(launcherState),
      actionBusy: false,
      actionError: `无法固定当前工作区：${errorMessage(error)}`
    })
  }
}

/** Runs once before the first render: read state and listen for worker status pushes. */
export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('matter.status.changed', (status) => {
      const current = read(launcherState)
      set(launcherState, {
        ...current,
        status,
        loadingStatus: false,
        error: status.error ? { title: '最近一次失败', message: status.error } : current.error
      })
    })
  )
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
          ) : (
            <Row justify="between" align="center" gap="xs" wrap>
              <Text size="sm" weight="medium">
                目标工作区
              </Text>
              <Text size="sm" muted>
                未解析（默认跟随当前聚焦工作区）
              </Text>
            </Row>
          )}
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
          <Row justify="between" align="center" gap="xs" wrap>
            <Text size="sm" weight="medium">
              Matter 令牌
            </Text>
            <Badge tone={status.token.configured ? 'success' : 'warning'}>
              {tokenLabel(status.token)}
            </Badge>
          </Row>
        </Stack>
      )}
    </Card>
  )
}

export default function Panel() {
  const state = read(launcherState)
  const status = state.status
  const busy = state.opening || state.actionBusy
  const warnings = status?.warnings ?? []
  const workerError = status?.error ?? null
  const shownError = state.error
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
        在 Orca 内置浏览器中打开完整的 DeepSeek Harness + Matter v3 应用（工单、项目、文档、代码评审、日历、邮件等）。默认在
        当前聚焦工作区打开，也可在插件设置里固定目标工作区；再次点击只复用目标工作区里已有的 Matter v3 标签页。
      </Text>

      <StatusCard state={state} />

      <Row gap="sm" align="center" wrap>
        <Button icon="globe" disabled={busy || state.loadingStatus} onPress={() => void openMatter()}>
          {state.opening ? '正在打开…' : '打开 Matter v3'}
        </Button>
        <Button
          variant="outline"
          icon="folder"
          disabled={busy || state.loadingStatus}
          onPress={() => void pinWorktree()}
        >
          把当前工作区设为固定目标
        </Button>
        {state.opening ? <Spinner label="正在启动 DSH Web 并打开标签页…" /> : null}
      </Row>

      {shownError ? (
        <Callout tone="danger" title={shownError.title} icon="warning">
          <Text size="sm">{shownError.message}</Text>
        </Callout>
      ) : workerError ? (
        <Callout tone="danger" title="最近一次失败" icon="warning">
          <Text size="sm">{workerError}</Text>
        </Callout>
      ) : null}

      {warnings.length > 0 ? (
        <Stack gap="sm">
          {warnings.map((warning) => (
            <Callout tone="warning" title="提示" icon="info">
              <Text size="sm">{warning}</Text>
            </Callout>
          ))}
        </Stack>
      ) : null}

      {state.notice ? (
        <Callout tone="success" title="已打开" icon="check">
          <Text size="sm">{state.notice}</Text>
        </Callout>
      ) : null}

      <Card title="Matter 令牌" description="只保存在 Orca 插件 secrets:own，或使用设置里的 0600 令牌文件路径。">
        <Stack gap="sm">
          <Input
            label="MATTER_TOKEN"
            type="password"
            value={state.tokenDraft}
            placeholder="粘贴 Matter token（不会回显到日志或返回值）"
            disabled={busy}
            onChange={(value) => set(launcherState, { ...read(launcherState), tokenDraft: value })}
            onSubmit={(value) => {
              set(launcherState, { ...read(launcherState), tokenDraft: value })
              void saveToken(value)
            }}
          />
          <Row gap="sm" align="center" wrap>
            <Button
              variant="outline"
              size="sm"
              icon="check"
              disabled={busy || !state.tokenDraft.trim()}
              onPress={() => void saveToken()}
            >
              {state.actionBusy ? '保存中…' : '保存令牌'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon="delete"
              disabled={busy}
              onPress={() => void clearToken()}
            >
              清除令牌
            </Button>
          </Row>
          {state.actionError ? (
            <Callout tone="danger" title="令牌操作失败" icon="warning">
              <Text size="sm">{state.actionError}</Text>
            </Callout>
          ) : null}
          {state.actionNotice ? (
            <Callout tone="success" title="令牌" icon="check">
              <Text size="sm">{state.actionNotice}</Text>
            </Callout>
          ) : null}
          <Text muted size="xs">
            环境变量中的 MATTER_TOKEN 不会传入插件 worker；非 macOS 平台没有 launchctl 回退，请在面板保存令牌或在设置中指定权限为
            0600 的令牌文件。
          </Text>
        </Stack>
      </Card>

      <Text muted size="xs">
        同一时间只保留一个 DSH Web 进程；目标工作区里已有 Matter v3 标签页时复用它，没有时在目标工作区新建。其它工作区里的 Matter v3
        标签页不会被复用、聚焦或关闭，只会在消息里提示。默认不会改写 DSH profile；只有显式开启「启动前同步 DSH Web profile」时才会同步到
        $DSH_HOME/profiles/web。
      </Text>
    </Stack>
  )
}

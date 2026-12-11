type DemoModel = {
  id: string
  name: string
  status: "new" | "known" | "gone"
  served: boolean
  selectable: boolean
  hidden: boolean
  blocked: boolean
  context: string
  output: string
  reference: string
  effective: string
  state: "base" | "peak" | "off-peak" | "promotion" | "plan"
  source: string
}

type DemoProvider = {
  id: string
  name: string
  enabled: boolean
  billing: string
  source: string
  version: string
  balance: string
  balanceNote: string
  month: { input: string; output: string; cost: string; requests: string; cache: string }
  plan: string
  windows: { label: string; remaining: number; note: string }[]
  models: DemoModel[]
  pricing: {
    base: string
    currency: string
    fx: string
    windows: { label: string; time: string; rate: string }[]
    promotions: { label: string; time: string; effect: string }[]
    next: string
    warning?: string
  }
  usage: { label: string; value: string }[]
}

const providers: DemoProvider[] = [
  {
    id: "deepseek",
    name: "DeepSeek",
    enabled: true,
    billing: "payg",
    source: "pi-ai",
    version: "v28d3d53c2b98",
    balance: "¥128.50",
    balanceNote: "账户余额 · 5 分钟前",
    month: { input: "1,820,000", output: "240,000", cost: "¥18.60", requests: "42", cache: "28.0%" },
    plan: "按量计费",
    windows: [{ label: "账户币种 CNY", remaining: 64, note: "¥128.50 / 建议充值 ¥200" }],
    models: [
      {
        id: "deepseek-v4-pro",
        name: "DeepSeek V4 Pro",
        status: "known",
        served: true,
        selectable: true,
        hidden: false,
        blocked: false,
        context: "1M",
        output: "384k",
        reference: "$1.32 / $3.96",
        effective: "¥2.00 / ¥6.00",
        state: "off-peak",
        source: "pi-ai",
      },
      {
        id: "deepseek-v4-flash",
        name: "DeepSeek V4 Flash",
        status: "known",
        served: true,
        selectable: false,
        hidden: true,
        blocked: false,
        context: "1M",
        output: "384k",
        reference: "$0.30 / $1.20",
        effective: "¥1.00 / ¥3.00",
        state: "off-peak",
        source: "pi-ai",
      },
      {
        id: "deepseek-v4-flash-vision-exp",
        name: "DeepSeek V4 Flash Vision",
        status: "new",
        served: false,
        selectable: false,
        hidden: false,
        blocked: false,
        context: "1M",
        output: "384k",
        reference: "$0.30 / $1.20",
        effective: "未配置",
        state: "base",
        source: "pi-ai",
      },
    ],
    pricing: {
      base: "¥4.00 / ¥12.00",
      currency: "CNY",
      fx: "1 USD = ¥7.20 · 昨天更新",
      windows: [
        { label: "Off-peak", time: "00:30–08:30 · Asia/Shanghai", rate: "¥2.00 / ¥6.00" },
        { label: "Peak", time: "其余时段", rate: "¥4.00 / ¥12.00" },
      ],
      promotions: [{ label: "新用户首月", time: "12-01 → 12-31", effect: "9 折 · exclusive" }],
      next: "今天 08:30 回到 Peak",
    },
    usage: [
      { label: "本月输入", value: "1,820,000" },
      { label: "本月输出", value: "240,000" },
      { label: "缓存命中", value: "28.0%" },
      { label: "本月成本", value: "¥18.60" },
    ],
  },
  {
    id: "opencode-go",
    name: "OpenCode Go",
    enabled: true,
    billing: "plan",
    source: "pi-ai",
    version: "v3b18ff284b3",
    balance: "周 37%",
    balanceNote: "5h 100% · 月 45% · 1 分钟前",
    month: { input: "640,000", output: "82,000", cost: "套餐内", requests: "17", cache: "12.0%" },
    plan: "OpenCode Go · 月度套餐",
    windows: [
      { label: "5h 窗口", remaining: 100, note: "本窗口未使用" },
      { label: "周窗口", remaining: 37, note: "周一 00:00 重置" },
      { label: "月窗口", remaining: 45, note: "12-27 02:38 重置" },
    ],
    models: [
      {
        id: "deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        status: "known",
        served: true,
        selectable: true,
        hidden: false,
        blocked: false,
        context: "1M",
        output: "384k",
        reference: "$0.15 / $0.60",
        effective: "套餐内",
        state: "plan",
        source: "pi-ai",
      },
      {
        id: "glm-5.3",
        name: "GLM-5.3",
        status: "known",
        served: true,
        selectable: true,
        hidden: false,
        blocked: false,
        context: "200k",
        output: "128k",
        reference: "—",
        effective: "套餐内",
        state: "plan",
        source: "pi-ai",
      },
      {
        id: "kimi-k3",
        name: "Kimi K3",
        status: "known",
        served: false,
        selectable: false,
        hidden: false,
        blocked: true,
        context: "256k",
        output: "64k",
        reference: "—",
        effective: "套餐内",
        state: "plan",
        source: "pi-ai",
      },
    ],
    pricing: {
      base: "套餐内 · 不按 token 计价",
      currency: "credits",
      fx: "1 USD = ¥7.20 · 昨天更新",
      windows: [{ label: "订阅窗口", time: "5h / week / month", rate: "percent" }],
      promotions: [],
      next: "周一 00:00 周窗口重置",
    },
    usage: [
      { label: "本月输入", value: "640,000" },
      { label: "本月输出", value: "82,000" },
      { label: "缓存命中", value: "12.0%" },
      { label: "本月成本", value: "套餐内" },
    ],
  },
  {
    id: "zai",
    name: "Z.AI",
    enabled: false,
    billing: "plan",
    source: "pi-ai",
    version: "v7f11a20c4d",
    balance: "已停用",
    balanceNote: "软停用 · 请求会拒绝",
    month: { input: "0", output: "0", cost: "¥0.00", requests: "0", cache: "—" },
    plan: "Coding Plan · Lite",
    windows: [{ label: "周窗口", remaining: 82, note: "软停用前剩余" }],
    models: [
      {
        id: "glm-5.3",
        name: "GLM-5.3",
        status: "known",
        served: true,
        selectable: false,
        hidden: false,
        blocked: false,
        context: "200k",
        output: "128k",
        reference: "¥2.00 / ¥8.00",
        effective: "¥2.00 / ¥8.00",
        state: "base",
        source: "pi-ai",
      },
    ],
    pricing: {
      base: "¥2.00 / ¥8.00",
      currency: "CNY",
      fx: "1 USD = ¥7.20 · 昨天更新",
      windows: [{ label: "Coding Plan", time: "5h / week", rate: "套餐内" }],
      promotions: [],
      next: "无",
    },
    usage: [
      { label: "本月输入", value: "0" },
      { label: "本月输出", value: "0" },
      { label: "缓存命中", value: "—" },
      { label: "本月成本", value: "¥0.00" },
    ],
  },
]

let selectedProvider = providers[0]
let activeTab: "models" | "account" | "pricing" | "usage" = "models"
let modelQuery = ""

const stateLabel: Record<DemoModel["state"], string> = {
  base: "基础价",
  peak: "Peak",
  "off-peak": "Off-peak",
  promotion: "活动",
  plan: "套餐内",
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char] ?? char)
}

function providerList(): string {
  return providers.map((provider) => `
    <button class="provider-item${provider.id === selectedProvider.id ? " is-active" : ""}" data-provider="${escapeHtml(provider.id)}">
      <span class="dot ${provider.enabled ? "is-on" : "is-off"}"></span>
      <span class="provider-copy">
        <strong>${escapeHtml(provider.name)}</strong>
        <small>${escapeHtml(provider.billing)} · ${escapeHtml(provider.balance)}</small>
      </span>
      ${provider.enabled ? "" : '<span class="badge badge-muted">停用</span>'}
    </button>
  `).join("")
}

function modelRows(): string {
  const query = modelQuery.trim().toLowerCase()
  const rows = selectedProvider.models.filter((model) =>
    query.length === 0
    || model.name.toLowerCase().includes(query)
    || model.id.toLowerCase().includes(query))
  if (rows.length === 0) {
    return `<tr><td colspan="7" class="empty-cell">没有匹配的模型</td></tr>`
  }
  return rows.map((model) => `
    <tr data-model="${escapeHtml(model.id)}">
      <td>
        <div class="model-name">${escapeHtml(model.name)}</div>
        <div class="model-id">${escapeHtml(model.id)} · ${escapeHtml(model.source)}</div>
      </td>
      <td><span class="badge badge-${model.status === "known" ? "ok" : model.status === "new" ? "info" : "muted"}">${model.status}</span></td>
      <td>${model.served ? "可执行" : "—"}</td>
      <td>${model.selectable ? "可选" : model.hidden ? "隐藏" : model.blocked ? "阻断" : "—"}</td>
      <td>
        <div>${escapeHtml(model.effective)}</div>
        <small class="muted">${stateLabel[model.state]}</small>
      </td>
      <td class="muted">${escapeHtml(model.reference)}</td>
      <td>${escapeHtml(model.context)} / ${escapeHtml(model.output)}</td>
      <td class="row-actions">
        <button class="ghost" data-toggle="hidden" data-model="${escapeHtml(model.id)}">${model.hidden ? "显示" : "隐藏"}</button>
        <button class="ghost danger" data-toggle="blocked" data-model="${escapeHtml(model.id)}">${model.blocked ? "解阻" : "阻断"}</button>
      </td>
    </tr>
  `).join("")
}

function modelsTab(): string {
  return `
    <div class="tab-toolbar">
      <input id="model-search" class="search" placeholder="搜索模型" value="${escapeHtml(modelQuery)}">
      <span class="muted">${selectedProvider.models.length} 个模型 · ${selectedProvider.models.filter((m) => m.selectable).length} 可选</span>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>模型</th><th>状态</th><th>服务</th><th>可选</th><th>当前价</th><th>参考价</th><th>上下文 / 输出</th><th></th></tr></thead>
        <tbody>${modelRows()}</tbody>
      </table>
    </div>
  `
}

function accountTab(): string {
  const provider = selectedProvider
  return `
    <div class="card-grid">
      <article class="panel">
        <h3>计费形态</h3>
        <p class="big">${escapeHtml(provider.billing)}</p>
        <p class="muted">${escapeHtml(provider.plan)}</p>
      </article>
      <article class="panel">
        <h3>账户余额</h3>
        <p class="big">${escapeHtml(provider.balance)}</p>
        <p class="muted">${escapeHtml(provider.balanceNote)}</p>
      </article>
      <article class="panel">
        <h3>本月用量</h3>
        <p class="big">${escapeHtml(provider.month.cost)}</p>
        <p class="muted">${escapeHtml(provider.month.input)} in / ${escapeHtml(provider.month.output)} out</p>
      </article>
    </div>
    <article class="panel">
      <h3>配额窗口</h3>
      ${provider.windows.map((window) => `
        <div class="quota-row">
          <div class="quota-label"><strong>${escapeHtml(window.label)}</strong><span>${escapeHtml(window.note)}</span></div>
          <div class="quota-bar"><span style="width:${String(window.remaining)}%"></span></div>
          <strong>${String(window.remaining)}%</strong>
        </div>
      `).join("")}
    </article>
    <div class="tab-toolbar">
      <span class="muted">最后刷新：刚刚</span>
      <button class="primary">刷新余额</button>
    </div>
  `
}

function pricingTab(): string {
  const provider = selectedProvider
  return `
    <div class="card-grid">
      <article class="panel">
        <h3>基础价</h3>
        <p class="big">${escapeHtml(provider.pricing.base)}</p>
        <p class="muted">币种 ${escapeHtml(provider.pricing.currency)} · 每百万 token</p>
      </article>
      <article class="panel">
        <h3>汇率</h3>
        <p class="big">${escapeHtml(provider.pricing.fx)}</p>
        <p class="muted">手工维护 · 超过 7 天标 stale</p>
      </article>
      <article class="panel">
        <h3>下次变化</h3>
        <p class="big">${escapeHtml(provider.pricing.next)}</p>
        <p class="muted">报价预览按供应商时区</p>
      </article>
    </div>
    <div class="split">
      <article class="panel">
        <h3>峰谷窗口</h3>
        ${provider.pricing.windows.map((window) => `
          <div class="line-item"><div><strong>${escapeHtml(window.label)}</strong><small>${escapeHtml(window.time)}</small></div><span>${escapeHtml(window.rate)}</span></div>
        `).join("")}
      </article>
      <article class="panel">
        <h3>活动</h3>
        ${provider.pricing.promotions.length === 0
          ? '<p class="muted">没有进行中的活动</p>'
          : provider.pricing.promotions.map((promotion) => `
            <div class="line-item"><div><strong>${escapeHtml(promotion.label)}</strong><small>${escapeHtml(promotion.time)}</small></div><span>${escapeHtml(promotion.effect)}</span></div>
          `).join("")}
        <p class="muted">v1 只支持 exclusive；叠加在保存前拒绝。</p>
      </article>
    </div>
    ${provider.pricing.warning === undefined ? "" : `<p class="warning">${escapeHtml(provider.pricing.warning)}</p>`}
    <div class="tab-toolbar">
      <span class="muted">保存前展示窗口/活动冲突与汇率过期提示</span>
      <button class="primary">编辑价格册</button>
    </div>
  `
}

function usageTab(): string {
  const provider = selectedProvider
  const bars = [18, 32, 12, 44, 28, 60, 34, 48, 22, 56, 38, 64, 30, 46]
  return `
    <div class="card-grid">
      ${provider.usage.map((item) => `<article class="panel"><h3>${escapeHtml(item.label)}</h3><p class="big">${escapeHtml(item.value)}</p></article>`).join("")}
    </div>
    <article class="panel">
      <h3>近 14 天用量</h3>
      <div class="bars">${bars.map((height) => `<span style="height:${String(height)}%"></span>`).join("")}</div>
      <p class="muted">小时桶写入，日 rollup 聚合；混合币种分币种小计。</p>
    </article>
    <div class="tab-toolbar">
      <span class="muted">范围：本月 · 桶：日</span>
      <button class="ghost">导出 CSV</button>
    </div>
  `
}

function detail(): string {
  const provider = selectedProvider
  const tabContent = activeTab === "models"
    ? modelsTab()
    : activeTab === "account"
      ? accountTab()
      : activeTab === "pricing"
        ? pricingTab()
        : usageTab()
  return `
    <header class="detail-head">
      <div>
        <div class="eyebrow">${escapeHtml(provider.source)} · ${escapeHtml(provider.version)}</div>
        <h2>${escapeHtml(provider.name)} <span class="badge badge-${provider.enabled ? "ok" : "muted"}">${provider.enabled ? "运行中" : "已停用"}</span></h2>
        <p class="muted">${escapeHtml(provider.billing)} · ${escapeHtml(provider.balance)} · ${provider.models.length} 个模型</p>
      </div>
      <div class="detail-actions">
        <button class="ghost" data-provider-toggle>${provider.enabled ? "软停用" : "启用"}</button>
        <button class="primary">同步目录</button>
      </div>
    </header>
    <nav class="tabs" role="tablist">
      ${(["models", "account", "pricing", "usage"] as const).map((tab) => `
        <button role="tab" aria-selected="${String(tab === activeTab)}" data-tab="${tab}">${({ models: "模型", account: "账户", pricing: "价格与活动", usage: "用量" })[tab]}</button>
      `).join("")}
    </nav>
    <div class="tab-body">${tabContent}</div>
  `
}

function render(root: HTMLElement): void {
  root.dataset.app = "dsh-web"
  root.innerHTML = `
    <main class="settings-page">
      <header class="page-head">
        <div><div class="eyebrow">设置</div><h1>模型</h1></div>
        <div class="page-actions"><button class="ghost">刷新价格</button><button class="ghost">刷新余额</button><button class="primary">+ 添加供应商</button></div>
      </header>
      <div class="settings-layout">
        <aside class="provider-rail">
          <input id="provider-search" class="search" placeholder="搜索供应商" aria-label="搜索供应商">
          <div class="provider-list">${providerList()}</div>
          <p class="rail-note">目录来源与运行时状态只读；停用/隐藏不删除配置。</p>
        </aside>
        <section class="provider-detail">${detail()}</section>
      </div>
    </main>
  `
}

/** Mount the static settings-page mockup. */
export function renderDemo(root: HTMLElement): void {
  render(root)
  root.addEventListener("click", (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const provider = target.closest<HTMLElement>("[data-provider]")
    if (provider !== null) {
      const next = providers.find((item) => item.id === provider.dataset.provider)
      if (next !== undefined) {
        selectedProvider = next
        modelQuery = ""
        render(root)
      }
      return
    }
    const tab = target.closest<HTMLElement>("[data-tab]")
    if (tab !== null && tab.dataset.tab !== undefined) {
      activeTab = tab.dataset.tab as typeof activeTab
      render(root)
      return
    }
    const toggle = target.closest<HTMLElement>("[data-toggle]")
    if (toggle !== null) {
      const model = selectedProvider.models.find((item) => item.id === toggle.dataset.model)
      if (model !== undefined) {
        if (toggle.dataset.toggle === "hidden") model.hidden = !model.hidden
        if (toggle.dataset.toggle === "blocked") model.blocked = !model.blocked
        model.selectable = !model.hidden && !model.blocked && selectedProvider.enabled && model.status === "known"
        render(root)
      }
      return
    }
    if (target.closest("[data-provider-toggle]") !== null) {
      selectedProvider.enabled = !selectedProvider.enabled
      for (const model of selectedProvider.models) {
        model.selectable = !model.hidden && !model.blocked && selectedProvider.enabled && model.status === "known"
      }
      render(root)
    }
  })
  root.addEventListener("input", (event) => {
    const target = event.target
    if (target instanceof HTMLInputElement && target.id === "model-search") {
      modelQuery = target.value
      render(root)
      const input = root.querySelector<HTMLInputElement>("#model-search")
      input?.focus()
    }
  })
}

---
name: record-browser-gif
description: 录制浏览器或 Web UI 交互演示并编码为优化 GIF 时使用；也用于每个改变产品用户可见 GUI 行为的 PR。可用浏览器控制流程优先，必要时用 Playwright 视频或截图序列；附到 PR 时用 gh --attach，GIF 超过 5 MiB 拆成编号分片。
---

# 录制浏览器 GIF

产出简短、真实的 UI 演示为本地 GIF；只有任务包含「附到 PR」时，才在最后走发布流程。优先用可用的浏览器控制流程；它支持更高帧率连续捕获时用 Playwright 视频；用本 skill 附带的编码器做裁剪、变速、结尾停留、尺寸与体积控制。

> 本 skill 附带 `scripts/encode_gif.py`（从 DSH 原样引入）。Web 应用与浏览器控制设施尚未在本仓建立；落地后按本流程执行。

## 每个 GUI PR 都要有 GIF

改变产品用户可见 GUI 行为的 PR **必须**包含用本 skill 录制的演示 GIF，并通过[发布流程](#发布-gif)嵌入 PR 正文。

录制本身是证据的一部分：用该 PR 分支树的真实服务器、真实 API key 与真实模型轮次。**绝不用 fixture 查询、mock 传输、合成事件注入或测试专用 hook 替代**，除非用户明确要求 fixture 录制。嵌入旁写明确切 commit SHA、提供服务的 tree 与 origin、任何模式开关或浏览器状态例外、是否跑了真实模型轮次，让评审者知道录制证明了什么。

## 录制与发布分开

- 录制产出本地视频或截图；编码产出一个 `.gif` 或超过 5 MiB 时的编号分片。两者都不改远端状态。
- 发布——用 `gh --attach` 附到 PR 正文——是独立的最后一步，只在任务包含附到 PR 时做；它绝不向任何分支提交。
- 保持要求的录制条件。真实服务器/真实 API 演示不得用 fixture、mock、合成事件或测试 hook。凭据或服务器不可用时报告限制，不要用 fixture 替代。
- 绝不读取或暴露凭据值。走应用正常配置路径，用无害的演示提示词。

## 准备应用

针对具体 PR 的 GIF 要证明该 PR 的树，所以按 PR 分别准备：

1. 要求干净 worktree，用 `git rev-parse HEAD` 记录确切 commit，再构建该记录树（用仓库实际构建命令）。用另一个 commit 的构建录 GIF 会错误归因证据。
2. 从该树按端口启动一个服务器，使用全新的临时数据目录、workspace 与会话状态。给浏览器全新的隔离 context 或 profile；浏览器流程建不了时，导航前清该 origin 的 cookie 与站点存储。凭据走应用正常提供方解析，绝不回显。
3. 一个 storyboard 就是一次证据运行：每个发布帧都来自该服务器、那些状态根、workspace、会话与模型场景。捕获自动化失败时丢弃其帧，从全新根重跑；**绝不拼接不同运行的帧**。
4. 在 PR 间切换时，按 PID 或命令行精确匹配停旧服务器。宽泛的 `pkill -f` 可能杀掉启动它的 shell，包括你自己的。

## 录制流程

按可用浏览器控制流程的 setup、交互与清理执行。它提供 `recordVideo` 时，在同一受控 context 开启视频以捕获更多中间帧；否则用[截图捕获](#截图捕获)。视频可用性不决定选哪个浏览器控制流程。用户既有浏览器状态是显式的隔离例外。

只有浏览器控制不可用时，才用仓库声明的 Playwright 依赖在隔离无头浏览器里录，并在捕获说明里写明 fallback。**不要另装 driver，也不要打开用户浏览器。**

录制前确认 origin、构建/开发服务器、传输与任何模式覆盖。生产默认打开自动化驱动不了的原生界面时，通过正常应用配置选官方可浏览器操作的后端，并披露覆盖。

脚本、原始视频、计时笔记、QA 帧与 GIF 放在仓库 gitignored 的 `.playwright-mcp/` 下；先建本次运行目录。

### 捕获视频

显式匹配 `viewport` 与 `recordVideo.size`：Playwright 否则会把视频缩到 800×800，UI 文字可能不可读。

独立 Playwright fallback 示例：

```js
const { chromium } = createRequire(join(repo, '<声明 playwright 的 package.json>'))('playwright')
const browser = await chromium.launch()
const size = { width: 1440, height: 900 }
const context = await browser.newContext({
  viewport: size,
  recordVideo: { dir: join(runDir, 'videos'), size },
})
try {
  const page = await context.newPage()
  const video = page.video()
  // 在这里导航并操作真实应用。
  await context.close()
  await video.saveAs(join(runDir, 'demo.webm'))
} finally {
  await context.close()
  await browser.close()
}
```

从 `node:module` 导入 `createRequire`，从 `node:path` 导入 `join`；`repo` 与新的 `runDir` 用绝对路径。关闭页面前先保留 video 句柄。先 await `context.close()` 再 `video.saveAs()` 或编码；只关浏览器不保证视频 flush。每页有独立视频：明确选被演示页，不拼接无关页或运行。失败运行只作诊断。

选三到六个有意义状态的短故事。操作前等唯一语义 locator；可访问名相等用 `exact: true`，文本完成谓词要排除提示回显。固定等待可以在状态已验证后提供阅读停留，但绝不用于建立就绪。录视频时保留动画与滚动。

演示工具调用、拒绝或恢复时，打开其详情或轨迹，让视频显示工具身份、状态或稳定错误码与下游结果。瞬时运行态重要时，提示一个慢的前台操作并观察其具体 DOM 标记；连续视频会捕获中间帧。给模型一个短的最终哨兵锚定完成。演示状态可见后停止不必要的长真实 API 运行。

不捕获 secret、个人数据、无关标签或通知。浏览器视频包含页面内容而非浏览器 chrome；避免在应用里渲染带凭据的 URL。完整看所选区间，包括中间状态。全程保持一个视口。

## 编码 GIF

需要 `python3`、`ffmpeg`、`ffprobe`。缺媒体二进制时报告依赖，不要在未授权时安装软件。`GIF_SKILL_DIR` 单独一行 export；同一命令里内联赋值影响不到参数展开。

```sh
export GIF_SKILL_DIR=/absolute/path/to/this/skill
python3 "$GIF_SKILL_DIR/scripts/encode_gif.py" \
  /absolute/path/to/demo.webm \
  /absolute/path/to/demo.gif \
  --start 2 --end 32 --speed 2 --final-hold 3 \
  --fps 10 --max-width 1200 --colors 128
```

`--start` / `--end` 选一个连续源区间（秒）。默认保留全片 1× 速度并加两秒结尾停留。`--speed` 改播放速度；在 GIF 旁披露它与所选区间，避免演示暗示实测响应延迟。用观察到的视频时间，不猜墙钟偏移，保留完整因果。结尾停留重复最后选中帧。`--fps` 设编码帧率，提高它不能恢复源录制没捕到的运动。保留原始 WebM 供 QA；不拼接不同运行，不合成缺失状态。

编码器探测 WebM 容器时长，在调色板转换前应用裁剪与变速，并检查编码时长、动画、宽度与字节大小。它拒绝空/越界区间、短于两输出帧的选择、模式不匹配的参数与意外覆盖。体积大时依次降 `--max-width`、`--colors`、`--fps`，保持文字可读。只有确认输出路径后才用 `--force`。

### 截图捕获

连续视频不可用或用户要求 storyboard 时，按可用浏览器控制流程，在一次隔离运行里用截图 API 捕获三到六个已验证状态。把图片字节直接存到同一运行目录，命名 `00-initial.png`、`01-typed.png` 等；尺寸与裁剪一致。瞬时状态在同一浏览器脚本调用里轮询 DOM 标记并截图。

```sh
python3 "$GIF_SKILL_DIR/scripts/encode_gif.py" \
  /absolute/path/to/frames /absolute/path/to/demo.gif \
  --durations 1.5,1.5,1.5,3.5 --fps 10 --max-width 1200 --colors 128
```

单一时长作用于每张截图；否则每帧给一个正时长，落定状态停留最久。目录输入拒绝少于两帧或尺寸/时长数量不匹配。视频时间参数只用于视频文件；`--durations` 与 `--pattern` 只用于截图目录。

## 验证产物

1. 读编码器 JSON 摘要，确认输出路径、源区间与速度（或截图数）、编码帧数、尺寸、时长与字节大小。
2. 亲眼看编码后的 GIF，不只源帧。确认过渡可读、最后状态停留足够、无敏感内容。查看器只渲染首帧时，用 `ffmpeg` 解码代表性帧检查；编码前截图不能证明编码后的顺序、调色板或结尾停留。
3. `git status --short` 确认原始视频、QA 帧与产物只落在 ignored 路径。
4. 返回 GIF 绝对路径；客户端支持本地媒体时渲染它，并说明录制用的是真实 API、fixture 还是其它传输。任务不含附 PR 时到此为止。

编码器维护：装好媒体依赖后运行 `python3 -m unittest discover -s "$GIF_SKILL_DIR/scripts" -p 'test_*.py' -v`；这些本地媒体测试不进仓库 CI。

## 发布 GIF

只在任务包含附到 PR 时执行。

**绝不要把 GIF commit 到 PR 分支或任何分支**：任何分支上的媒体都会被每次默认 clone 与全历史 fetch 下载。只用 `gh --attach` 发布，它上传到 GitHub 并原地改写正文引用，不加分支负担。

### 用 gh 附加

附加前检查 `gh --version`。`gh --attach` 需要 `gh` v2.99.0+、github.com 仓库（不支持 GitHub Enterprise Server）与仓库写权限。`gh` 更旧时停下，让开发者升级；保留已验证 GIF 供重试，未授权不安装/升级 `gh`。其它要求不满足或附加失败（认证、写权限、非 github.com、上传错误）时停下报告。**绝不用其它方式发布。**

发布 ≤5 MiB 的 GIF（编码器默认 `--max-bytes`）。编码器因体积拒绝时，依次降 `--max-width`、`--colors`、`--fps`。文字可读质量下仍超 5 MiB 就拆分：把同一证据运行的连续、不重叠区间编码成编号分片，每片都过体积检查——同一视频用 `--start` / `--end`，截图用连续子集 `--pattern`——并逐片验证。每个嵌入旁写位置（如 `2/3`）与源区间或帧。

在正文文件里用普通本地路径引用，路径与传给 `--attach` 的相同；`gh` 会原地改写成上传 URL，保留位置与 alt 文本，所以正文引用顺序决定分片显示顺序：

```markdown
![<alt text>](<path/to/demo.gif>)
```

被演示 PR 通常就是发布目标。工具 PR 可以嵌入另一个 PR 的明确标注示例；命名源 PR，并在下面每次检查时对比其实时 head。绝不把示例归因给工具分支。

附加前立刻重读被演示 PR 的实时 head（新 PR 则为已推分支 tip），与 GIF 旁记录的 commit 对比；移动了就停止并重录。然后附加：

```sh
gh pr create --body-file <body.md> --attach <path/to/demo.gif>     # 新建 PR
gh pr edit <pr> --body-file <body.md> --attach <path/to/demo.gif>  # 既有 PR
```

`--attach` 可重复但拒绝同一文件两次。分片在一次 `gh pr create`/`gh pr edit` 里各传一个 `--attach`，让一对实时 head 检查覆盖所有分片。正文未引用的 GIF 会追加到末尾，flag 上的 alt（`--attach '<path>#<alt text>'`）生效；被改写的引用保留正文 alt。附加后重读被演示实时 head，要求仍在记录 commit；重读正文确认引用指向上传 URL，用 GitHub Markdown API 渲染确认期望的 `<img>`，并 fetch 上传 URL 一次确认 `200` 与 `image/gif`。

### 既有 assets 分支

早期 PR 正文从 orphan `*-assets` 分支引用 GIF。**绝不新增、删除、重写或 force-push 它们**：已合并 PR 正文引用其 URL。

# Agent Note: DSH 新功能先上 dev 通道

Status: implemented

## Problem

matter 的浏览器增强依赖 DSH Desktop 的 Electron main/BrowserHost、扩展 preload 桥和 Host 侧 `desktopBrowserHost` 服务；这些能力不在 DSH 生产版 `0.4.0-rc.1` 的插件 API 中，普通插件无法注入 main/preload。把这类功能直接对准生产，只能复制壳、修改生产应用或重做一套浏览器，维护成本与风险都偏离 matter 范围。

## Decision

新开发的功能先上 dev：先在 Harness Dev.app / DSH 开发构建实现、启用与验收，生产版保持官方能力。`@matter/dsh-browser` 只在带扩展 BrowserHost 的开发构建启用；生产 profile 不启用，生产版即使误装本插件也由客户端能力门控保持官方浏览器。功能迁移到生产以 DSH 官方发布等价的 BrowserHost/preload 桥为前提。

## Alternatives considered

为 matter 构建独立的 rc.1 补丁 Electron app：需要长期维护额外壳和 worktree，不采用。

在生产版以纯插件重做 Playwright/Chrome CDP 浏览器：需重写浏览器后端与 UI，并失去右侧栏内嵌体验，不采用。

向 DSH 上游提交 BrowserHost 改动：超出 matter 范围，不采用。

## Consequences

`@matter/dsh-browser` 依赖与 DSH 开发构建基线 `0.4.0-alpha.1` 对齐；生产版 `0.4.0-rc.1` 上保持不可用且不接管官方浏览器。

新浏览器功能先在 dev 通道验收，不在生产承诺可用，直到官方壳提供等价能力。

生产 profile 不安装或启用本插件。

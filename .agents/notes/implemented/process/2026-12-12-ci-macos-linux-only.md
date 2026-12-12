# Agent Note: CI runs macOS and Linux only

Status: implemented

## Problem

`ci.yml` 把 `check-all` 的同一份聚合跑在 Ubuntu、macOS、Windows 三个 runner 上，而 `main` 上的 Windows lane 长期失败：`verify-doc-reachability` 把所有文档判为不可达、`verify-application-entrypoints` 拼错 `main`/`bin` 路径、`verify-runtime-closure` 的 fixture 用 `/` 匹配 Windows 反斜杠路径。

分支保护只要求 `gates (ubuntu-latest)` 与 `gates (macos-latest)`，所以这些失败既不能合并阻断，也让每个 PR 常驻一个红叉。`docs/development.md` 却写着三平台必须全过，文档与配置互相矛盾。

## Decision

CI 矩阵固定为 Ubuntu 与 macOS。Windows 移出矩阵，不再提供该 lane 的证据；`docs/development.md` 与 `docs/dsh-gates-adoption-plan.md` 同步改成当前状态。

保留 Linux lane 的理由是它提供 macOS 独有环境拿不到的证据：APFS 默认大小写不敏感，`import "./Host.ts"` 指向 `host.ts` 这类错误在本地通过、在 Linux 失败。

Windows 特有检查仍留在本仓：`verify-windows-site` 校验生成站点的保留名、大小写冲突与结尾点/空格，在 Linux 与 macOS 上照常运行；`verify-native-system` 接受 ELF、Mach-O 与 PE 三种 magic，不依赖 Windows runner。

## Alternatives considered

**保留 Windows 作为非阻断 lane**：分支保护本来就没要求它，但常驻红叉会训练忽略 CI；且该 lane 只证明门禁脚本能在 Windows 上跑，不证明产品可用。

**修到全绿后保留**：需要先修完门禁脚本的可移植性，与 provider 接入无关；真要支持 Windows 桌面端再加回，并从加回当天保持绿。

**只保留 macOS**：省一次 runner，但失去大小写敏感这类本地无法发现的回归。

## Consequences

Windows 上的编辑器、路径分隔符与保留名问题不再有 CI 证据；贡献者在 Windows 上运行门禁时可能遇到本仓未覆盖的失败。

仓库为 public，Actions 分钟数不计费，剩余成本只是 PR 等待时间：Linux 约 3 分钟，macOS 约 4 分钟。

重新启用 Windows 需要改回矩阵、把 lane 修到绿，并同步更新 `docs/development.md`。

---
name: dsh-cua-macos-signing
description: 在 macOS 上从源码使用 Computer Use、重建 helper 或切换 worktree 时，主动建议个人固定签名身份，减少重复授权。用户选定后，在 DSH home 之外生成或复用密钥并配置路径；也处理解锁与删除。已安装发行版的用户不需要。
---

# macOS CUA 开发签名

> 本 skill 附带 `scripts/signing_identity.py` 与 `scripts/signing_e2e.py`，均从 DSH 原样引入；签名、钥匙串与脚本行为按脚本实现为准。Computer Use 运行时尚未在本仓落地时，本流程仅作准备。

## 识别开发用法并建议签名

macOS 开发者从源码使用 Computer Use、重建 helper、准备另一个 worktree，或调查重复权限提示时，主动建议一个可复用的个人签名身份。开发者不必正在改 CUA 代码，也不必先问证书。跨 worktree 做权限保留测试前，先确认两个构建选择同一固定身份。

结合任务上下文与现有配置给建议：

- 已配置身份：建议复用，需要时解锁；不要为每个 worktree 另建密钥。
- 未配置或 `ad-hoc`：简短说明代码哈希变化可能需要重新授权，建议在 `~/.cua-macos-keys/` 下建一个本地身份，并提出配置 `cordis.patch.yml` 选择它。说明首次 macOS 授权仍需手动。

建议本身不授权建密钥或改配置；建密钥或改配置前按下面的授权规则确认。

不要仅因为用户在用已安装的 DSH app、在做无关仓库、或开发时不使用 Computer Use 就建议开发者密钥。用户选择继续 ad-hoc 时，继续任务，情况没有相关变化前不要重复建议。

## 理解签名选择

源码构建默认 `sourceSigning: ad-hoc`，不需要开发者证书。ad-hoc 的 designated requirement 含代码哈希，因此二进制变化、干净重建或不同 worktree 可能需要重新授予辅助功能与屏幕录制权限，即使源码没变。

想要更少重复授权的开发者，配置一张固定证书并跨构建复用。首次授权仍手动；要验证实际权限保留，不能只凭签名一致就宣称保留。

运行时 provider 拥有两种配置：`ad-hoc`，或 `{ identity, keychain }`。构建只消费既有证书，不创建、不解锁。开发者密钥材料留在 DSH home 之外；DSH home 只保存选择它的配置。

## 创建或复用身份

在 macOS 仓库 checkout 中、使用所选 Apple 命令行工具运行。明确要求「设置开发者签名」或「减少重复开发授权」即授权安装与相应本地配置修改；仅咨询时只解释选项，不创建身份。

```sh
python3 .agents/skills/dsh-cua-macos-signing/scripts/signing_identity.py setup
```

脚本创建或复用 `~/.cua-macos-keys/dev/signing.keychain-db`，把密码与证书指纹存到相邻的 `identity.json`（模式 `0600`），并保持目录私有。它只把自己的专用钥匙串加入用户搜索列表，并允许 `codesign` 访问而不弹登录密码。同级 `dev.lock` 在 worktree 间串行化 setup 与 remove；自定义目录名保留完整名称再加 `.lock`。开发者选择 DSH home 与 checkout 之外的位置时，传 `--directory <绝对身份目录>`。

setup 只占用新目录或空目录，并写 `.dsh-cua-macos-signing` 作为所有权标记。没有标记、含意外条目或身份文件是符号链接时，setup 与 remove 在改钥匙串前拒绝。保留早期工具留下的无标记身份，不要自动补标记；它们仍可作为既有用户钥匙串被选择。

setup 只以 JSON 打印证书指纹与钥匙串绝对路径。密码记录不得进入聊天、日志、commit 或配置。同用户的其它进程可以读取存储的密码并使用该开发身份；这是本地开发设置的安全模型。

既有记录损坏、钥匙串或证书缺失时 setup 停止。不要静默替换身份：替换会改变证书并可能需要重新授权。只有授权替换时，才按报告执行 remove/setup。

## 配置源码构建

解析开发者使用的 DSH home（`DSH_HOME`，否则 `~/.dsh`）。把打印的两个值合并进它的 `cordis.patch.yml`，目标 entry 是加载 `@deepseek-ai/dsh-cua-macos` 的那条；发行 entry ID 是 `cua-macos`：

```yaml
- id: cua-macos
  config:
    sourceSigning:
      identity: "<setup 打印的指纹>"
      keychain: "/Users/<user>/.cua-macos-keys/dev/signing.keychain-db"
```

用打印的绝对路径，不写 `~`。保留无关 patch 与该 entry 有效配置里的每个既有字段：Cordis patch 替换整个 `config` 对象，不做深合并。provider 有 `helperPath` 时会绕过源码签名；只有开发者确实要测源码构建 helper 时才移除该覆盖。加 patch 前确认 profile 真的加载该 provider。

用开发者现有 `dsh` profile 启动。home 级 patch 让使用同一 home 的 profile 与 worktree 共享选择；其他 DSH home 可以显式选择同一证书。记录改过的路径与所选公开指纹，绝不记录密码。

## 解锁与验证

重启或手动锁钥匙串后，重跑 `setup`；它会解锁并复用既有身份。不要向开发者要登录钥匙串密码，也不要存储。源码构建不会自动解锁钥匙串，锁定时可能失败或弹窗。

在系统设置里给 `DSH Computer Use Dev.app` 授予辅助功能与屏幕录制。调用 `getCapabilities`，修改并重建 Swift helper，再用同一配置测另一个 worktree。逐步报告观察到的权限标志。`codesign -d -r- <application>` 的 requirement 一致只确认签名连续，不替代权限检查。

只做临时、无需权限的签名机制检查时：

```sh
python3 .agents/skills/dsh-cua-macos-signing/scripts/signing_e2e.py
```

它创建隔离身份，测试复用与解锁，给变化的二进制签名，然后删除钥匙串并检查搜索列表恢复。不要与其它钥匙串列表修改并发运行。

## 删除身份

先移除选择它的配置，或在每个受影响 home 设 `sourceSigning: ad-hoc`。授权的删除：

```sh
python3 .agents/skills/dsh-cua-macos-signing/scripts/signing_identity.py remove
```

自定义位置传同一 `--directory`。remove 只删除带标记身份的文件与搜索列表条目，再删空目录；空的同级锁保留，供等待进程继续协调。只删 DSH home 不会删开发者身份。系统设置里的权限条目独立存在，只在被要求时移除。

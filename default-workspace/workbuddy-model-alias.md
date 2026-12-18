# WorkBuddy 模型：筛选与系统名

> 规则见 [模型显示名与标签规范](model-display-spec.md)；数据取自 `~/.dsh/llm-catalog.json`（46 条）。系统名写入 `overlay.alias`，不改上游 facts。

- 保留 32：可见 14 · 阻断 18
- 剔除 14：自动路由预设 3 · 内部实验版 10 · 已下线 1

## 保留

| id | 上游名 | 系统名 | 标签 | 当前 |
|---|---|---|---|---|
| `deepseek-v3-0324-lkeap` | DeepSeek-V3-0324 | DeepSeek V3 0324 | — | 阻断 |
| `deepseek-v3-1` | DeepSeek-V3.1 | DeepSeek V3.1 | — | 阻断 |
| `deepseek-v3-1-lkeap` | DeepSeek-V3-1 | DeepSeek V3.1 | — | 阻断 |
| `deepseek-v3-1-volc` | DeepSeek-V3-1-Terminus | DeepSeek V3.1 Terminus | — | 阻断 |
| `deepseek-v3-2-volc` | DeepSeek-V3.2 | DeepSeek V3.2 | — | 阻断 |
| `deepseek-v4-flash` | Deepseek-V4-Flash | DeepSeek V4 Flash | — | 阻断 |
| `deepseek-v4-pro` | DeepSeek-V4-Pro | DeepSeek V4 Pro | — | 可见 |
| `deepseek-v4.1-flash` | DeepSeek-V4.1-Flash | DeepSeek V4.1 Flash | — | 可见 |
| `glm-4.6` | GLM-4.6 | GLM 4.6 | — | 阻断 |
| `glm-4.6v` | GLM-4.6V | GLM 4.6V | — | 阻断 |
| `glm-5.0-turbo` | GLM-5.0-Turbo | GLM 5.0 Turbo | — | 阻断 |
| `glm-5.2` | GLM-5.2 | GLM 5.2 | — | 阻断 |
| `glm-5.3` | GLM-5.3 | GLM 5.3 | — | 阻断 |
| `glm-5.3-flash` | GLM-5.3-Flash | GLM 5.3 Flash | — | 可见 |
| `glm-5.3-flashx` | GLM-5.3-FlashX | GLM 5.3 FlashX | — | 阻断 |
| `glm-5.4` | GLM-5.4 | GLM 5.4 | — | 可见 |
| `hy4flash` | hy4flash | Hy4 Flash | — | 可见 |
| `hy4flash-free` | hy4flash-free | Hy4 Flash | Free | 可见 |
| `hy4std` | hy4std | Hy4 | — | 可见 |
| `kimi-k2-thinking` | Kimi-K2-Thinking | Kimi K2 Thinking | — | 阻断 |
| `kimi-k2.5` | Kimi-K2.5 | Kimi K2.5 | — | 阻断 |
| `kimi-k2.8-preview` | Kimi-K2.8-Preview | Kimi K2.8 | Preview | 阻断 |
| `kimi-k3-2` | Kimi-K3 | Kimi K3 | — | 阻断 |
| `kimi-k3.1-pro` | Kimi-K3.1-Pro | Kimi K3.1 Pro | — | 可见 |
| `kimi-k3.1-pro-highspeed` | Kimi-K3.1-Pro-Highspeed | Kimi K3.1 Pro HighSpeed | — | 可见 |
| `mimo-v2.6-pro` | Xiaomi MiMo-V2.6-Pro | MiMo V2.6 Pro | — | 可见 |
| `minimax-m2.5` | MiniMax-M2.5 | MiniMax M2.5 | — | 阻断 |
| `minimax-m3-pay` | MiniMax-M3 | MiniMax M3 | — | 阻断 |
| `minimax-m3.1-flash` | MiniMax-M3.1-Flash | MiniMax M3.1 Flash | — | 可见 |
| `minimax-m4` | MiniMax-M4 | MiniMax M4 | — | 可见 |
| `space-bunny` | Space-Bunny | Space Bunny | — | 可见 |
| `step-5` | Step-5 | Step 5 | — | 可见 |

## 剔除

| id | 上游名 | 原因 |
|---|---|---|
| `balanced-model` | 均衡 | 自动路由预设 |
| `deep-model` | 极致 | 自动路由预设 |
| `fast-model` | 快速 | 自动路由预设 |
| `hy4-preview-ctrl` | hy4-preview-ctrl | 内部实验版 |
| `hy4-preview-exp` | hy4-preview-exp | 内部实验版 |
| `hy4-preview-x` | hy4-preview-x | 内部实验版 |
| `hy4ctrl` | hy4ctrl | 内部实验版 |
| `hy4dev1128a-exp1` | hy4dev1128a-exp1 | 内部实验版 |
| `hy4dev1128b-exp3` | hy4dev1128b-exp3 | 内部实验版 |
| `hy4dev1130a-exp2` | hy4dev1130a-exp2 | 内部实验版 |
| `hy4dev1130b-exp4` | hy4dev1130b-exp4 | 内部实验版 |
| `hy4preview-exp1` | hy4preview-exp1 | 内部实验版 |
| `hy4preview-exp2` | hy4preview-exp2 | 内部实验版 |
| `minimax-m2.7` | MiniMax-M2.7 | 已下线 |

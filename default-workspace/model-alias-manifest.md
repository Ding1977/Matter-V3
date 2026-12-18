# 模型系统名清单

> 来源 `~/.dsh/llm-catalog.json`；规则见 [模型显示名与标签规范](model-display-spec.md)。
> `系统名` 写入 `overlay.alias`，不改上游 facts；`标签` 由投影层只读推导，不写回数据。

- 条目 136：需设置 59，本来就一致 77
- 标签：Free 9 · Contributor 5 · Preview 3
- 日期快照 `Ling 3.1 Flash (1019)`、`Qwen 3.8 Max (0902)` 是唯一保留括号的两条。

## OpenCode Go

| id | 上游名 | 系统名 | 标签 | 需设置 |
|---|---|---|---|---|
| `beam-contributor` | Beam Contributor | Beam | Contributor | 是 |
| `claude-haiku-5-5` | Claude Haiku 5.5 | Claude Haiku 5.5 | — | — |
| `deepseek-v4-pro` | DeepSeek V4 Pro | DeepSeek V4 Pro | — | — |
| `deepseek-v4.1-flash` | DeepSeek V4.1 Flash 1017 | DeepSeek V4.1 Flash | — | 是 |
| `deepseek-v4.1-flash-fast` | DeepSeek V4.1 Flash Fast | DeepSeek V4.1 Flash Fast | — | — |
| `gemini-4-argon` | Gemini 4 Argon | Gemini 4 Argon | — | — |
| `glm-5.3` | GLM-5.3 | GLM 5.3 | — | 是 |
| `glm-5.3-flash` | GLM-5.3-Flash | GLM 5.3 Flash | — | 是 |
| `glm-5.4` | GLM-5.4 | GLM 5.4 | — | 是 |
| `gpt-5.6-luna` | GPT-5.6 Luna | GPT 5.6 Luna | — | 是 |
| `gpt-6-luna` | GPT-6 Luna | GPT 6 Luna | — | 是 |
| `grok-4.7` | Grok 4.7 | Grok 4.7 | — | — |
| `hy4` | Hy4 | Hy4 | — | — |
| `hy4-flash` | Hy4 flash | Hy4 Flash | — | 是 |
| `iceman-contributor-free` | Iceman Contributor Free | Iceman | Free | 是 |
| `kimi-k3` | Kimi K3 | Kimi K3 | — | — |
| `kimi-k3.1-pro` | Kimi K3.1 Pro | Kimi K3.1 Pro | — | — |
| `longcat-2.5` | LongCat-2.5 | LongCat 2.5 | — | 是 |
| `mimo-v2.6-flash` | MiMo-V2.6-Flash | MiMo V2.6 Flash | — | 是 |
| `mimo-v2.6-pro` | MiMo-V2.6-Pro | MiMo V2.6 Pro | — | 是 |
| `minimax-m3` | MiniMax-M3 | MiniMax M3 | — | 是 |
| `minimax-m3.1-flash` | MiniMax M3.1 Flash | MiniMax M3.1 Flash | — | — |
| `minimax-m4` | MiniMax M4 | MiniMax M4 | — | — |
| `muse-ember-1.1-free` | Muse Ember 1.1 Free | Muse Ember 1.1 | Free | 是 |
| `muse-spark-1.2-contributor` | Muse Spark 1.2 Contributor | Muse Spark 1.2 | Contributor | 是 |
| `muse-spark-1.3-contributor` | Muse Spark 1.3 Contributor | Muse Spark 1.3 | Contributor | 是 |
| `qwen3.7-plus` | Qwen3.7 Plus | Qwen 3.7 Plus | — | 是 |
| `qwen3.8-flash` | Qwen3.8 Flash | Qwen 3.8 Flash | — | 是 |
| `qwen3.8-max` | Qwen3.8 Max | Qwen 3.8 Max | — | 是 |
| `qwen4-max` | Qwen4 Max | Qwen 4 Max | — | 是 |
| `step-5` | Step 5 | Step 5 | — | — |
| `subq-savant-1.4-free` | SubQ Savant 1.4 Free | SubQ Savant 1.4 | Free | 是 |

## Command Code

| id | 上游名 | 系统名 | 标签 | 需设置 |
|---|---|---|---|---|
| `amazon/ergo-1.0` | Ergo 1.0 | Ergo 1.0 | — | — |
| `deepseek/deepseek-v4-flash` | DeepSeek V4 Flash (latest) | DeepSeek V4 Flash | — | 是 |
| `deepseek/deepseek-v4-flash-fast` | DeepSeek V4 Flash Fast | DeepSeek V4 Flash Fast | — | — |
| `deepseek/deepseek-v4-flash-vision-exp` | DeepSeek V4 Flash Vision (exp) | DeepSeek V4 Flash Vision | Preview | 是 |
| `deepseek/deepseek-v4-pro` | DeepSeek V4 Pro (latest) | DeepSeek V4 Pro | — | 是 |
| `deepseek/deepseek-v4.1-flash` | DeepSeek V4.1 Flash (latest) | DeepSeek V4.1 Flash | — | 是 |
| `deepseek/deepseek-v4.1-flash-fast` | DeepSeek V4.1 Flash Fast (latest) | DeepSeek V4.1 Flash Fast | — | 是 |
| `deepseek/deepseek-v4.1-flash-ultrafast` | DeepSeek V4.1 Flash Ultrafast | DeepSeek V4.1 Flash Ultrafast | — | — |
| `google/gemini-3.1-flash-lite` | Gemini 3.1 Flash Lite | Gemini 3.1 Flash Lite | — | — |
| `google/gemini-3.5-flash` | Gemini 3.5 Flash | Gemini 3.5 Flash | — | — |
| `google/gemini-3.5-flash-lite` | Gemini 3.5 Flash Lite | Gemini 3.5 Flash Lite | — | — |
| `google/gemini-3.6-flash` | Gemini 3.6 Flash | Gemini 3.6 Flash | — | — |
| `google/gemini-3.7-flash` | Gemini 3.7 Flash | Gemini 3.7 Flash | — | — |
| `google/gemini-3.8-flash` | Gemini 3.8 Flash | Gemini 3.8 Flash | — | — |
| `google/gemini-4-argon` | Gemini 4 Argon | Gemini 4 Argon | — | — |
| `google/gemini-4-carbon` | Gemini 4 Carbon | Gemini 4 Carbon | — | — |
| `google/gemini-4-neon` | Gemini 4 Neon | Gemini 4 Neon | — | — |
| `gpt-5.3-codex` | GPT-5.3 Codex | GPT 5.3 Codex | — | 是 |
| `gpt-5.4` | GPT-5.4 | GPT 5.4 | — | 是 |
| `gpt-5.4-mini` | GPT-5.4 Mini | GPT 5.4 Mini | — | 是 |
| `gpt-5.5` | GPT-5.5 | GPT 5.5 | — | 是 |
| `gpt-5.6-luna` | GPT-5.6 Luna | GPT 5.6 Luna | — | 是 |
| `gpt-5.6-sol` | GPT-5.6 Sol | GPT 5.6 Sol | — | 是 |
| `gpt-5.6-terra` | GPT-5.6 Terra | GPT 5.6 Terra | — | 是 |
| `gpt-6-astra` | GPT-6 Astra | GPT 6 Astra | — | 是 |
| `gpt-6-luna` | GPT-6 Luna | GPT 6 Luna | — | 是 |
| `gpt-6-sol` | GPT-6 Sol | GPT 6 Sol | — | 是 |
| `gpt-6.1-sol` | GPT-6.1 Sol | GPT 6.1 Sol | — | 是 |
| `gpt-6.1-terra` | GPT-6.1 Terra | GPT 6.1 Terra | — | 是 |
| `gpt-6.2-astra` | GPT-6.2 Astra | GPT 6.2 Astra | — | 是 |
| `gpt-6.2-sol` | GPT-6.2 Sol | GPT 6.2 Sol | — | 是 |
| `gpt-6.3-astra` | GPT-6.3 Astra | GPT 6.3 Astra | — | 是 |
| `inclusionai/ling-3.1-flash` | Ling 3.1 Flash | Ling 3.1 Flash | — | — |
| `inclusionai/ling-3.1-flash-1019` | Ling 3.1 Flash 1019 | Ling 3.1 Flash (1019) | — | 是 |
| `meituan/LongCat-2.0` | LongCat 2.0 | LongCat 2.0 | — | — |
| `meta/muse-ember` | Muse Ember | Muse Ember | — | — |
| `meta/muse-ember-1.1` | Muse Ember 1.1 | Muse Ember 1.1 | — | — |
| `meta/muse-ember-1.1:free` | Muse Ember 1.1 | Muse Ember 1.1 | Free | — |
| `meta/muse-spark-1.1` | Muse Spark 1.1 | Muse Spark 1.1 | — | — |
| `meta/muse-spark-1.2` | Muse Spark 1.2 | Muse Spark 1.2 | — | — |
| `meta/muse-spark-1.2-contributor` | Muse Spark 1.2 Contributor | Muse Spark 1.2 | Contributor | 是 |
| `meta/muse-spark-1.3` | Muse Spark 1.3 | Muse Spark 1.3 | — | — |
| `meta/muse-spark-1.3-contributor` | Muse Spark 1.3 Contributor | Muse Spark 1.3 | Contributor | 是 |
| `meta/muse-spark-open` | Muse Spark Open | Muse Spark Open | — | — |
| `meta/muse-wonder-1.0` | Muse Wonder | Muse Wonder | — | — |
| `minimax/minimax-m3.1-flash` | MiniMax M3.1 Flash | MiniMax M3.1 Flash | — | — |
| `minimax/minimax-m4` | MiniMax M4 | MiniMax M4 | — | — |
| `MiniMaxAI/MiniMax-M2.5` | MiniMax M2.5 | MiniMax M2.5 | — | — |
| `MiniMaxAI/MiniMax-M2.7` | MiniMax M2.7 | MiniMax M2.7 | — | — |
| `MiniMaxAI/MiniMax-M3` | MiniMax M3 | MiniMax M3 | — | — |
| `mistral/mistral-large-4` | Mistral Large 4 | Mistral Large 4 | — | — |
| `moonshotai/Kimi-K2.5` | Kimi K2.5 | Kimi K2.5 | — | — |
| `moonshotai/Kimi-K2.6` | Kimi K2.6 | Kimi K2.6 | — | — |
| `moonshotai/Kimi-K2.7-Code` | Kimi K2.7 Code | Kimi K2.7 Code | — | — |
| `moonshotai/Kimi-K2.7-Code-Highspeed` | Kimi K2.7 Code HighSpeed | Kimi K2.7 Code HighSpeed | — | — |
| `moonshotai/Kimi-K3` | Kimi K3 | Kimi K3 | — | — |
| `moonshotai/Kimi-K3.1-Pro` | Kimi K3.1 Pro | Kimi K3.1 Pro | — | — |
| `nvidia/nemotron-3-ultra-550b-a55b` | Nemotron 3 Ultra | Nemotron 3 Ultra | — | — |
| `nvidia/nemotron-3.5-super-vl` | Nemotron 3.5 Super VL | Nemotron 3.5 Super VL | — | — |
| `ornith/ornith-1.5-122b` | Ornith 1.5 122B | Ornith 1.5 122B | — | — |
| `Qwen/Qwen3.6-Max-Preview` | Qwen 3.6 Max Preview | Qwen 3.6 Max | Preview | 是 |
| `Qwen/Qwen3.6-Plus` | Qwen 3.6 Plus | Qwen 3.6 Plus | — | — |
| `Qwen/Qwen3.7-Flash` | Qwen 3.7 Flash | Qwen 3.7 Flash | — | — |
| `Qwen/Qwen3.7-Max` | Qwen 3.7 Max | Qwen 3.7 Max | — | — |
| `Qwen/Qwen3.7-Plus` | Qwen 3.7 Plus | Qwen 3.7 Plus | — | — |
| `Qwen/Qwen3.8-27B` | Qwen 3.8 27B | Qwen 3.8 27B | — | — |
| `Qwen/Qwen3.8-Flash` | Qwen 3.8 Flash | Qwen 3.8 Flash | — | — |
| `Qwen/Qwen3.8-Max` | Qwen 3.8 Max | Qwen 3.8 Max | — | — |
| `Qwen/Qwen3.8-Max-0902` | Qwen 3.8 Max 0902 | Qwen 3.8 Max (0902) | — | 是 |
| `Qwen/Qwen3.8-Max-Prime` | Qwen 3.8 Max Prime | Qwen 3.8 Max Prime | — | — |
| `Qwen/Qwen3.8-Omni-Flash` | Qwen 3.8 Omni Flash | Qwen 3.8 Omni Flash | — | — |
| `Qwen/Qwen4-Max` | Qwen 4 Max | Qwen 4 Max | — | — |
| `recursive/flint-v1.1:free` | Flint 1.1 | Flint 1.1 | Free | — |
| `reflection/beam-contributor:free` | Beam 1.0 Contributor | Beam 1.0 | Free | 是 |
| `sakana/fugu-ultra` | Fugu Ultra | Fugu Ultra | — | — |
| `stealth/crux-alpha:free` | Crux Alpha | Crux Alpha | Free | — |
| `stealth/glyph-cluster:free` | Glyph Cluster | Glyph Cluster | Free | — |
| `stepfun/Step-3.5-Flash` | Step 3.5 Flash | Step 3.5 Flash | — | — |
| `stepfun/Step-3.7-Flash` | Step 3.7 Flash | Step 3.7 Flash | — | — |
| `stepfun/Step-5` | Step 5 | Step 5 | — | — |
| `subquadratic/subq-savant-1.4` | SubQ Savant 1.4 | SubQ Savant 1.4 | — | — |
| `subquadratic/subq-savant-1.4:free` | SubQ Savant 1.4 | SubQ Savant 1.4 | Free | — |
| `tencent/hy3-paid` | Tencent Hy3 | Hy3 | — | 是 |
| `tencent/hy4` | Tencent Hy4 | Hy4 | — | 是 |
| `tencent/hy4-flash` | Tencent Hy4 Flash | Hy4 Flash | — | 是 |
| `tencent/hy4-preview` | Tencent Hy4 Preview | Hy4 | Preview | 是 |
| `thinkingmachines/inkling` | Inkling | Inkling | — | — |
| `thinkingmachines/inkling-2-mini` | Inkling 2 Mini | Inkling 2 Mini | — | — |
| `thinkingmachines/inkling-2-small` | Inkling 2 Small | Inkling 2 Small | — | — |
| `thinkingmachines/inkling-small` | Inkling Small | Inkling Small | — | — |
| `xai/grok-4.5` | Grok 4.5 | Grok 4.5 | — | — |
| `xai/grok-4.6` | Grok 4.6 | Grok 4.6 | — | — |
| `xai/grok-4.7` | Grok 4.7 | Grok 4.7 | — | — |
| `xiaomi/mimo-v2.6-flash` | MiMo V2.6 Flash | MiMo V2.6 Flash | — | — |
| `xiaomi/mimo-v2.6-pro` | MiMo V2.6 Pro | MiMo V2.6 Pro | — | — |
| `xiaomi/mimo-v2.6-pro-ultraspeed` | MiMo V2.6 Pro UltraSpeed | MiMo V2.6 Pro UltraSpeed | — | — |
| `z-ai/glm-5.3-flash` | GLM-5.3 Flash | GLM 5.3 Flash | — | 是 |
| `z-ai/glm-5.3-flashx` | GLM-5.3 FlashX | GLM 5.3 FlashX | — | 是 |
| `zai-org/GLM-5` | GLM-5 | GLM 5 | — | 是 |
| `zai-org/GLM-5.1` | GLM-5.1 | GLM 5.1 | — | 是 |
| `zai-org/GLM-5.2` | GLM-5.2 | GLM 5.2 | — | 是 |
| `zai-org/GLM-5.2-Fast` | GLM-5.2 Fast | GLM 5.2 Fast | — | 是 |
| `zai-org/GLM-5.3` | GLM-5.3 | GLM 5.3 | — | 是 |
| `zai-org/GLM-5.4` | GLM-5.4 | GLM 5.4 | — | 是 |

# 在 Orca 中接入 Matter v3 并验证安全闭环

## 你会得到

Orca 中的「Matter v3」启动器打开完整的 DSH Web + Matter v3 应用（不复制工单 UI、不直连 Matter 后端），并通过一台临时 loopback `matter-server` 验证安全闭环：viewer 不可写、撤权立即失效、scope 收窄拒绝、`channel.work` 不能调业务面、CORS 只允许显式来源，且令牌不落盘、不进日志、不入仓库。

## 前置条件

- macOS 本机，Node 24+ 与 Corepack pnpm 10.34.9，在仓库根目录执行过 `pnpm install`；临时验收脚本用 `python3` 解析 JSON。
- Orca Desktop 与 CLI 可用：`orca --version`（本机实测 `1.4.328`）。插件需要主人批准 `trusted-worker`、`workspace:read`、`settings:own`、`storage:own`、`secrets:own` 与事件 `workspace.changed` 的权限项和指纹；自动化流程不得自行批准。
- DSH 桌面 App 可执行文件存在，或用插件设置 `dshApp` / `dshBin` 指定；DSH Web 所需的 Matter token 由插件 `secrets:own` 的 `MATTER_TOKEN`（面板保存）优先，其次设置 `tokenFile` 指定的 0600 文件，最后才在 macOS 上回退 `/bin/launchctl getenv MATTER_TOKEN`；Orca worker 不继承 `MATTER_*` / `MATTER_PANEL_*` / `DSH_HOME` 环境变量。
- 临时验收只使用 `127.0.0.1`、端口 `34871`，数据库放在 `mktemp -d` 的临时目录中并在结束时删除；不得使用生产数据库、生产令牌、端口 `3211` 或 DSH Web 的固定端口 `63564`。

## 步骤

### 1. 本机运行插件静态检查（已实跑）

本命令完成 `types` → `tsc` → `validate` → `test` → `check`，依赖本机 Orca CLI；GitHub CI 没有 Orca CLI，不运行它。

```sh
pnpm run check:orca-plugin
```

### 2. 由主人批准并加载插件（需主人操作，本次自动化未执行，未验证）

```sh
cd plugins/orca-matter-panel
orca plugin dev watch . --check --shot .orca/shots --json
```

首次运行返回 `approval_required`（退出码 3），列出 `trusted-worker`、`workspace:read`、`settings:own`、`storage:own`、`secrets:own` 与 `workspace.changed` 等授权项与指纹。主人核对后加 `--approve <fingerprint>` 重新运行，或执行 `orca plugin dev load . --json --approve <fingerprint>`；加载成功后在右侧栏选择「Matter v3」，或执行 `orca plugin open local.matter-v3 --panel matter-v3`。在面板、命令面板或状态栏点击「打开 Matter v3」后，插件在 `settings.worktree`（默认为空 = 当前聚焦工作区）解析目标工作区，启动随机端口的 DSH Web（默认不同步 DSH profile；只有显式开启 `syncProfile` 才写 `$DSH_HOME/profiles/web`），并用 Orca CLI 在目标工作区打开带一次性登录令牌的地址；令牌只在面板保存到 `secrets:own`、使用 0600 文件或 macOS launchctl 回退，不读取 worker 环境变量。不要自动化批准，也不要把指纹或令牌写入仓库。

### 3. 用临时 loopback `matter-server` 跑安全验收（已实跑）

下面的脚本在仓库根目录执行；结束时 `trap` 会停止服务并删除临时目录。

```bash
set -euo pipefail
TMP=$(mktemp -d /tmp/matter-orca-verify.XXXXXX)
PORT=34871
DB="$TMP/matter.sqlite"
CLI="packages/api/matter-server/src/cli.ts"
SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; fi
  rm -rf "$TMP"
}
trap cleanup EXIT

admin() { node --import tsx "$CLI" admin "$@" 2>/dev/null; }

OWNER_JSON=$(admin bootstrap --db "$DB" --workspace WS-1 --email owner@example.com --name Owner)
OWNER_TOKEN=$(printf '%s\n' "$OWNER_JSON" | sed -n 's/^token: //p')
MEMBER_JSON=$(admin member add --db "$DB" --workspace WS-1 --email member@example.com --name Member --role member)
MEMBER_USER_ID=$(printf '%s\n' "$MEMBER_JSON" | sed -n 's/^userId: //p')
VIEWER_JSON=$(admin member add --db "$DB" --workspace WS-1 --email viewer@example.com --name Viewer --role viewer)
VIEWER_USER_ID=$(printf '%s\n' "$VIEWER_JSON" | sed -n 's/^userId: //p')
MEMBER_TOKEN_JSON=$(admin token issue --db "$DB" --workspace WS-1 --login member@example.com --name member-pat)
MEMBER_TOKEN=$(printf '%s\n' "$MEMBER_TOKEN_JSON" | sed -n 's/^token: //p')
VIEWER_TOKEN_JSON=$(admin token issue --db "$DB" --workspace WS-1 --login viewer@example.com --name viewer-pat)
VIEWER_TOKEN=$(printf '%s\n' "$VIEWER_TOKEN_JSON" | sed -n 's/^token: //p')
VIEWER_TOKEN_ID=$(printf '%s\n' "$VIEWER_TOKEN_JSON" | sed -n 's/^tokenId: //p')

MATTER_ALLOWED_ORIGINS='dsh-app://app' node --import tsx "$CLI" --host 127.0.0.1 --port "$PORT" --db "$DB" --workspace WS-1 > "$TMP/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 100); do
  if curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then break; fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then echo "server exited"; cat "$TMP/server.log"; exit 1; fi
  sleep 0.1
done
curl -fsS "http://127.0.0.1:$PORT/healthz" > "$TMP/health.json"

call() { # name token path json
  local name=$1 token=$2 path=$3 data=$4
  curl -sS -o "$TMP/$name.json" -w '%{http_code}' -X POST "http://127.0.0.1:$PORT$path" \
    -H "Authorization: Bearer $token" -H 'Content-Type: application/json' -d "$data" > "$TMP/$name.code"
}
mcp_call() { # name token json
  local name=$1 token=$2 data=$3
  curl -sS -o "$TMP/$name.json" -w '%{http_code}' -X POST "http://127.0.0.1:$PORT/mcp" \
    -H "Authorization: Bearer $token" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d "$data" > "$TMP/$name.code"
}

call viewer-list "$VIEWER_TOKEN" /api/matterIssues/list '{"args":{}}'
call viewer-create "$VIEWER_TOKEN" /api/matterIssues/create '{"args":{"request":{"requestId":"viewer-1","title":"Should fail","issueType":"task"}}}'
call member-create "$MEMBER_TOKEN" /api/matterIssues/create '{"args":{"request":{"requestId":"member-1","title":"Allowed","issueType":"task"}}}'

call scoped-create "$OWNER_TOKEN" /api/matterIdentity/createUserToken "{\"args\":{\"request\":{\"requestId\":\"scope-read\",\"userId\":\"$MEMBER_USER_ID\",\"name\":\"read-only\",\"scopes\":[\"resource.view\"]}}}"
SCOPED_TOKEN=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["value"]["token"])' "$TMP/scoped-create.json")
call scoped-list "$SCOPED_TOKEN" /api/matterIssues/list '{"args":{}}'
call scoped-create-issue "$SCOPED_TOKEN" /api/matterIssues/create '{"args":{"request":{"requestId":"scoped-1","title":"Should fail by scope","issueType":"task"}}}'

call worker-create "$OWNER_TOKEN" /api/matterIdentity/createUserToken "{\"args\":{\"request\":{\"requestId\":\"scope-worker\",\"userId\":\"$MEMBER_USER_ID\",\"name\":\"worker\",\"scopes\":[\"channel.work\"]}}}"
WORKER_TOKEN=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["value"]["token"])' "$TMP/worker-create.json")
call worker-list "$WORKER_TOKEN" /api/matterIssues/list '{"args":{}}'

call viewer-before-revoke "$VIEWER_TOKEN" /api/matterIssues/list '{"args":{}}'
mcp_call mcp-viewer-create "$VIEWER_TOKEN" '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"matter_issue","arguments":{"action":"create","requestId":"mcp-viewer-1","title":"No","issueType":"task"}}}'
mcp_call mcp-scoped-create "$SCOPED_TOKEN" '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"matter_issue","arguments":{"action":"create","requestId":"mcp-scoped-1","title":"No","issueType":"task"}}}'
call viewer-revoke "$OWNER_TOKEN" /api/matterIdentity/revokeUserToken "{\"args\":{\"request\":{\"userId\":\"$VIEWER_USER_ID\",\"tokenId\":\"$VIEWER_TOKEN_ID\"}}}"
call viewer-after-revoke "$VIEWER_TOKEN" /api/matterIssues/list '{"args":{}}'

CORS_OK_CODE=$(curl -sS -o /dev/null -D "$TMP/cors-ok.headers" -w '%{http_code}' -X OPTIONS "http://127.0.0.1:$PORT/mcp" -H 'Origin: dsh-app://app' -H 'Access-Control-Request-Method: POST')
CORS_BAD_CODE=$(curl -sS -o /dev/null -D "$TMP/cors-bad.headers" -w '%{http_code}' -X OPTIONS "http://127.0.0.1:$PORT/mcp" -H 'Origin: https://evil.example' -H 'Access-Control-Request-Method: POST')

leaks=0
for name in OWNER_TOKEN MEMBER_TOKEN VIEWER_TOKEN SCOPED_TOKEN WORKER_TOKEN; do
  value="${!name}"
  if grep -aF -q "$value" "$DB"; then echo "LEAK: $name in sqlite"; leaks=$((leaks+1)); fi
  if grep -aF -q "$value" "$TMP/server.log"; then echo "LEAK: $name in server log"; leaks=$((leaks+1)); fi
  if git ls-files -z --cached --others --exclude-standard | xargs -0 grep -aF -l "$value" 2>/dev/null | grep -q .; then echo "LEAK: $name in working tree"; leaks=$((leaks+1)); fi
done

python3 - "$TMP" "$CORS_OK_CODE" "$CORS_BAD_CODE" "$leaks" <<'PY'
import json, sys, pathlib
tmp = pathlib.Path(sys.argv[1])
cors_ok_code, cors_bad_code, leaks = sys.argv[2], sys.argv[3], int(sys.argv[4])
def load(name):
    return json.loads((tmp / f"{name}.json").read_text())
def code(name):
    return (tmp / f"{name}.code").read_text().strip()
checks = []
def check(label, condition, detail):
    checks.append((label, bool(condition), detail))

health = load("health")
check("healthz", health == {"ok": True}, json.dumps(health))

body = load("viewer-list")
check("viewer 可读列表", code("viewer-list") == "200" and body.get("ok") is True, f"HTTP {code('viewer-list')} ok={body.get('ok')}")
body = load("viewer-create")
err = body.get("error", {})
check("viewer 写工单被拒", body.get("ok") is False and err.get("code") == "remote-access/denied" and err.get("details", {}).get("reason") == "deny",
      f"HTTP {code('viewer-create')} code={err.get('code')} reason={err.get('details', {}).get('reason')} action={err.get('details', {}).get('action')}")
body = load("member-create")
check("member 写工单成功", body.get("ok") is True, f"HTTP {code('member-create')} ok={body.get('ok')} id={(body.get('value') or {}).get('id')}")

body = load("scoped-list")
check("resource.view 令牌可读", body.get("ok") is True, f"HTTP {code('scoped-list')} ok={body.get('ok')}")
body = load("scoped-create-issue")
err = body.get("error", {})
check("resource.view 令牌写工单被 scope 拒绝", body.get("ok") is False and err.get("code") == "remote-access/denied" and err.get("details", {}).get("reason") == "scope" and err.get("details", {}).get("action") == "issue.write",
      f"HTTP {code('scoped-create-issue')} code={err.get('code')} reason={err.get('details', {}).get('reason')} action={err.get('details', {}).get('action')} message={err.get('message')}")
body = load("worker-list")
err = body.get("error", {})
check("channel.work 令牌调业务 API 被 scope 拒绝", body.get("ok") is False and err.get("code") == "remote-access/denied" and err.get("details", {}).get("reason") == "scope" and err.get("details", {}).get("action") == "resource.view",
      f"HTTP {code('worker-list')} code={err.get('code')} reason={err.get('details', {}).get('reason')} action={err.get('details', {}).get('action')}")

body = load("viewer-before-revoke")
check("撤权前 viewer 令牌可用", body.get("ok") is True, f"ok={body.get('ok')}")
body = load("viewer-revoke")
check("owner 在线撤销 viewer 令牌", body.get("ok") is True and body.get("value") is True, f"HTTP {code('viewer-revoke')} ok={body.get('ok')} value={body.get('value')}")
body = load("viewer-after-revoke")
err = body.get("error", {})
check("撤权后同一令牌下一次请求 401", code("viewer-after-revoke") == "401" and err.get("code") == "identity/unauthorized",
      f"HTTP {code('viewer-after-revoke')} code={err.get('code')}")

body = load("mcp-viewer-create")
res = body.get("result", {})
text = (res.get("content") or [{}])[0].get("text", "")
check("MCP viewer 写工单被拒", res.get("isError") is True, f"HTTP {code('mcp-viewer-create')} isError={res.get('isError')} text={text[:120]}")
body = load("mcp-scoped-create")
res = body.get("result", {})
text = (res.get("content") or [{}])[0].get("text", "")
check("MCP 收窄 scope 写工单被拒", res.get("isError") is True and "scope" in text, f"HTTP {code('mcp-scoped-create')} isError={res.get('isError')} text={text[:160]}")

ok_headers = (tmp / "cors-ok.headers").read_text()
bad_headers = (tmp / "cors-bad.headers").read_text()
check("CORS 允许显式来源", cors_ok_code == "204" and "access-control-allow-origin: dsh-app://app" in ok_headers.lower(), f"HTTP {cors_ok_code} allow-origin={'dsh-app://app' if 'dsh-app://app' in ok_headers else 'missing'}")
check("CORS 拒绝未列入来源", cors_bad_code == "403" and "access-control-allow-origin" not in bad_headers.lower(), f"HTTP {cors_bad_code} allow-origin={'present' if 'access-control-allow-origin' in bad_headers.lower() else 'absent'}")
check("令牌明文不落盘/不进日志/不入仓库 diff", leaks == 0, f"leaks={leaks}")

failed = 0
for label, passed, detail in checks:
    print(("PASS " if passed else "FAIL ") + label + " · " + detail)
    if not passed: failed += 1
print(f"\n{len(checks) - failed} passed, {failed} failed")
sys.exit(1 if failed else 0)
PY
```

### 4. 真实加载后检查状态与令牌边界（需主人批准，本次自动化未执行，未验证）

状态保存在插件自己的 `storage:own`（key `dsh-web`，位置由 Orca 管理，内容只有 `pid` / `port` / `startedAt`）；在面板或 `orca plugin logs <plugin-key>` 查看状态与脱敏诊断，不要查找或手写旧的状态文件路径。

## 验证

1. 第 1 步 `pnpm run check:orca-plugin` 退出码 0：`orca plugin validate` 返回 `"valid": true`、`errors: []`；`orca plugin test` 全部通过（当前 44 用例）；`orca plugin check` 返回 `"ok": true`，四个面板场景（idle / running / busy / error）的 `issues` 与 `warnings` 为空。
2. 第 3 步脚本末尾输出 `15 passed, 0 failed`，逐项应看到：
   - `viewer 写工单被拒`：HTTP 200，信封 `remote-access/denied`，`reason=deny`，`action=issue.write`；
   - `resource.view 令牌写工单被 scope 拒绝`：`reason=scope`、`action=issue.write`，消息为 `token scope may not call matterIssues/create (issue.write)`；
   - `channel.work 令牌调业务 API 被 scope 拒绝`：`reason=scope`、`action=resource.view`；
   - `撤权后同一令牌下一次请求 401`：HTTP 401，`identity/unauthorized`；
   - `MCP viewer 写工单被拒` 与 `MCP 收窄 scope 写工单被拒`：HTTP 200，`isError=True`，文本含 `role viewer may not call matter_issue/create (issue.write)` / `token scope does not grant issue.write for matter_issue/create`；
   - `CORS 允许显式来源`：HTTP 204，`access-control-allow-origin: dsh-app://app`；`CORS 拒绝未列入来源`：HTTP 403 且无该响应头；
   - `令牌明文不落盘/不进日志/不入仓库 diff`：`leaks=0`（SQLite、server 日志与工作区文件均搜不到明文令牌）。
3. 第 3 步脚本的 `trap cleanup EXIT` 在结束时停止服务并删除临时目录；`lsof -nP -iTCP:34871 -sTCP:LISTEN` 应无输出。
4. 第 4 步（未自动执行）应看到插件状态只含 `pid`、`port`、`startedAt`，没有令牌或登录 URL；面板显示「运行中」、目标工作区与令牌来源，Orca 内置浏览器标签标题为「Matter v3」，再次触发复用同一 DSH Web 与目标工作区的标签页。

## 失败与恢复

- `pnpm run check:orca-plugin` 报需要本机 Orca Desktop/CLI → 安装 Orca Desktop，或设置 `ORCA_CLI_COMMAND` / `ORCA_CLI_BIN_DIR`；GitHub CI 没有 Orca CLI，不运行该检查。
- `orca plugin dev watch` 返回 `approval_required`（退出码 3）→ 由主人核对权限项与指纹后加 `--approve <fingerprint>`；插件文件或权限变化会改变指纹，需要重新批准。
- 面板提示 `需要配置 MATTER_TOKEN` → 在 Matter v3 面板保存令牌（`secrets:own`），或在插件设置中指定权限为 0600 的 `tokenFile`；macOS 也可用 `launchctl setenv MATTER_TOKEN` 作为可选回退，非 macOS 没有 launchctl 回退。
- 第 3 步端口被占用或启动报 `already running` → 把 `PORT` 改为其他非 `3211`/`63564` 的空闲端口，确认没有生产服务与临时数据库冲突；脚本退出会自动清理临时目录。
- 越权请求返回 `http/invalid-request` → 请求体需为 `{"args":{…}}` 且参数名匹配控制器形参；权限在参数校验之后判定，参数错时看到的不是拒绝。
- viewer 写工单返回 HTTP 200 但 `ok: false` 是预期的信封失败；HTTP 401 才表示令牌缺失、写错或已撤销。
- 撤权后仍返回 200 → 确认调用的是 `matterIdentity/revokeUserToken`（`userId` 与 `tokenId` 对应被撤销令牌），再发一次请求；撤销立即生效，无需重启服务。
- 令牌泄漏检查非零 → 立即停止临时服务并删除临时目录、撤销临时令牌；生产令牌只放插件 `secrets:own`、macOS launchd 或 0600 令牌文件，不写进仓库、日志或命令历史。

## 延伸

- 集成边界、L2 不做项与 linmo 桥接 Bot 职责：[Orca 客户端接入 Agent Note](../../.agents/notes/implemented/architecture/2026-12-23-orca-client-integration.md)
- 关联键、字段归属、状态映射、幂等与审批分工：[Orca 互通](../subsystems/orca-interop.md) 与 [Orca 与 Matter 关联与回写契约](../../.agents/notes/implemented/architecture/2026-12-23-orca-matter-linkback-contract.md)
- 反向创建、双向留链与 `matter_watch` 回拉：[从 Orca 反向创建 Matter 工单并双向追踪](orca-matter-reverse-sync.md)
- 插件配置、权限、令牌来源与不共进程限制：[plugins/orca-matter-panel/README.md](../../plugins/orca-matter-panel/README.md)
- 独立服务契约：[独立数据服务](../subsystems/standalone-server.md)；身份与最小权限 PAT 分面：[身份与权限](../subsystems/identity.md)；MCP 与 CORS 细节：[MCP 工具面](../subsystems/mcp.md)
- 远程部署与 DSH 远程模式：[部署 Matter 独立数据服务](deploy-matter-server.md)

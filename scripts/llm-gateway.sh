#!/usr/bin/env bash
# 管理本机 Matter 模型网关（launchd LaunchAgent，默认 127.0.0.1:4320）。
# 用法：scripts/llm-gateway.sh <install|uninstall|start|stop|restart|status|health|logs>
set -euo pipefail

LABEL="com.matter.llm-gateway"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE="${NODE:-$(command -v node || true)}"
DATA_DIR="${MATTER_GATEWAY_HOME:-$HOME/.matter-llm-gateway}"
CONFIG="${MATTER_GATEWAY_CONFIG:-$DATA_DIR/gateway.json}"
LOG_DIR="${HOME}/Library/Logs"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
TEMPLATE="${REPO}/scripts/launchd/${LABEL}.plist"
DOMAIN="gui/$(id -u)"
PORT="${MATTER_GATEWAY_PORT:-4320}"

usage() {
  cat <<'EOF'
Usage: scripts/llm-gateway.sh <command>

Commands:
  install    安装/更新 LaunchAgent 并启动（不覆盖已有 gateway.json）
  uninstall  停止并移除 LaunchAgent（保留数据目录）
  start      启动或拉起服务（未安装时先安装）
  stop       停止服务
  restart    重启服务
  status     查看 launchd 状态与 /healthz
  health     调用 GET /healthz
  logs       跟踪 stdout/stderr 日志
EOF
}

require_node() {
  if [[ -z "${NODE}" || ! -x "${NODE}" ]]; then
    echo "node not found; set NODE=/path/to/node" >&2
    exit 1
  fi
}

render_plist() {
  mkdir -p "${HOME}/Library/LaunchAgents" "${LOG_DIR}" "${DATA_DIR}"
  chmod 700 "${DATA_DIR}"
  local tmp
  local tmpdir="${TMPDIR:-/tmp}"
  tmp="$(mktemp "${tmpdir%/}/matter-llm-gateway.XXXXXX")"
  sed \
    -e "s|__NODE__|${NODE}|g" \
    -e "s|__REPO__|${REPO}|g" \
    -e "s|__DATA_DIR__|${DATA_DIR}|g" \
    -e "s|__CONFIG__|${CONFIG}|g" \
    -e "s|__LOG_DIR__|${LOG_DIR}|g" \
    "${TEMPLATE}" > "${tmp}"
  mv "${tmp}" "${PLIST}"
  chmod 600 "${PLIST}"
}

install_agent() {
  require_node
  render_plist
  launchctl bootout "${DOMAIN}/${LABEL}" >/dev/null 2>&1 || true
  launchctl bootstrap "${DOMAIN}" "${PLIST}"
  launchctl enable "${DOMAIN}/${LABEL}" >/dev/null 2>&1 || true
  echo "installed ${PLIST}"
}

start_agent() {
  if launchctl print "${DOMAIN}/${LABEL}" >/dev/null 2>&1; then
    launchctl kickstart -k "${DOMAIN}/${LABEL}"
  else
    install_agent
  fi
}

stop_agent() {
  launchctl bootout "${DOMAIN}/${LABEL}" >/dev/null 2>&1 || true
}

status_agent() {
  launchctl print "${DOMAIN}/${LABEL}" 2>/dev/null | sed -n '1,18p' || echo "not loaded"
  echo "--- health ---"
  curl -fsS "http://127.0.0.1:${PORT}/healthz" || echo "health check failed"
  echo
}

case "${1:-}" in
  install)
    install_agent
    ;;
  uninstall)
    stop_agent
    rm -f "${PLIST}"
    echo "uninstalled ${LABEL}"
    ;;
  start)
    start_agent
    ;;
  stop)
    stop_agent
    ;;
  restart)
    stop_agent
    sleep 1
    start_agent
    ;;
  status)
    status_agent
    ;;
  health)
    curl -fsS "http://127.0.0.1:${PORT}/healthz"
    echo
    ;;
  logs)
    tail -n 100 -f "${LOG_DIR}/matter-llm-gateway.log" "${LOG_DIR}/matter-llm-gateway.error.log"
    ;;
  *)
    usage
    exit 2
    ;;
esac

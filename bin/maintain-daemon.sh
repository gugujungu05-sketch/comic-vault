#!/usr/bin/env bash
# 漫画库本地巡检守护
# ------------------------------------------------------------
# 沙箱/本机活跃时生效：距上次巡检 ≥ 12 小时就跑一次
#   node scripts/auto-maintain.cjs  (本地模式，能调真实后端 + 装 GitHub 开源源)
# 随后若有 workbuddy publish.js，则把更新后的 data/（源库/报告）发布到线上后端。
# GitHub Actions 云端定时（.github/workflows/maintenance.yml）负责"每日两次可靠触发"；
# 本守护负责"线上后端数据真正更新"，两者互补。沙箱休眠时本守护暂停，唤醒后自动补跑。
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1
LOCK=/tmp/cv-maintain.lock
STAMP="$ROOT/data/.maintain-last-run"
PUBLISH_JS=/root/.codebuddy/skills/sites/scripts/publish.js
INTERVAL=$((12 * 3600))   # 12 小时

log() { echo "[$(date '+%F %T')] [maintain] $*"; }

last=$(cat "$STAMP" 2>/dev/null || echo 0)
now=$(date +%s)
if [ $((now - last)) -lt "$INTERVAL" ]; then
  log "距上次巡检未满 12h，跳过（上次 $(date -d @${last} '+%F %T' 2>/dev/null || echo '?')）"
  exit 0
fi

# 单实例锁
exec 9>"$LOCK"
if ! flock -n 9; then
  log "已有巡检在运行，退出"
  exit 0
fi

log "开始巡检修复（本地模式）…"
if node scripts/auto-maintain.cjs; then
  date +%s > "$STAMP"
  log "巡检完成，已记录时间"
  # 把巡检报告/开源源目录同步到 GitHub Pages（线上可查证）
  if [ -f "$ROOT/scripts/sync-reports-to-pages.cjs" ]; then
    log "同步巡检报告到 Pages…"
    node "$ROOT/scripts/sync-reports-to-pages.cjs" >>/tmp/cv-maintain-sync.log 2>&1 \
      && log "报告已同步到 Pages" \
      || log "报告同步失败（详见 /tmp/cv-maintain-sync.log）"
  fi
  # 把更新后的源库/报告发布到线上后端（若 publish.js 可用）
  if [ -f "$PUBLISH_JS" ]; then
    log "发布更新到线上后端…"
    if node "$PUBLISH_JS" --dir "$ROOT" --port 8787 >/tmp/cv-maintain-publish.log 2>&1; then
      log "线上后端发布成功"
    else
      log "线上后端发布失败（详见 /tmp/cv-maintain-publish.log），本地数据已更新"
    fi
  else
    log "未找到 publish.js，跳过线上发布（仅本地更新）"
  fi
else
  log "巡检脚本执行失败，稍后重试"
fi

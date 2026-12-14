#!/usr/bin/env bash
# 漫画库每日两次调度器（常驻循环）
# ------------------------------------------------------------
# 每 5 分钟检查一次当前时间（Asia/Shanghai），命中 08:00-08:59 或 20:00-20:59
# 且当天该时段尚未执行，就调用 maintain-daemon.sh（强制模式）跑巡检+publish。
# 沙箱活跃时持续运行；休眠暂停，唤醒后立即补跑错过的时段。
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1
LOCK=/tmp/cv-scheduler.lock
RUNMARK="$ROOT/data/.maintain-schedule-mark"   # 记录 "YYYY-MM-DD_HH" 已执行

exec 9>"$LOCK"
if ! flock -n 9; then
  echo "[scheduler] 已有调度器运行，退出"
  exit 0
fi

echo "[scheduler] 启动：每日 08:xx / 20:xx 执行巡检修复（$(date '+%F %T %Z')）"
run_once() {
  local key="$1"
  echo "[scheduler] 命中执行窗口 $key，开始巡检修复"
  # 强制跑：清掉 12h 节流标记，让 maintain-daemon 必定执行
  rm -f "$ROOT/data/.maintain-last-run"
  if bash "$ROOT/bin/maintain-daemon.sh"; then
    echo "$key" >> "$RUNMARK"
    echo "[scheduler] $key 执行完成并记账"
  else
    echo "[scheduler] $key 执行失败，下个循环重试"
  fi
}
while true; do
  # 用 TZ=Asia/Shanghai 取北京时间
  H=$(TZ=Asia/Shanghai date +%H)
  MIN=$(TZ=Asia/Shanghai date +%M)
  DAY=$(TZ=Asia/Shanghai date +%F)
  H10=$((10#$H))   # 去掉前导 0，避免八进制解析
  # 补跑逻辑：确定"当前已过期的最近一个时段"，只补这一个（避免单次循环连跑两次）
  #   00-07 点 → 无到期时段（等 08 点）
  #   08-19 点 → 最近时段 08
  #   20-23 点 → 最近时段 20
  SLOT=""
  if [ "$H10" -ge 20 ]; then SLOT="20"
  elif [ "$H10" -ge 8 ]; then SLOT="08"
  fi
  if [ -n "$SLOT" ]; then
    KEY="${DAY}_${SLOT}"
    if ! grep -qxF "$KEY" "$RUNMARK" 2>/dev/null; then
      run_once "$KEY"
    fi
  fi
  sleep 300   # 5 分钟
done

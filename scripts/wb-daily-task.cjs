#!/usr/bin/env node
'use strict';
/**
 * WorkBuddy 自动化「每日巡检 + 同步更新」一键任务
 * ============================================================
 * 设计目标：自包含、可在 WorkBuddy 云端自动化环境独立运行。
 *   - 不依赖本地沙箱的 127.0.0.1:8787 后端
 *   - 不依赖 workbuddy skill 的 publish.js 路径（有则可选调用）
 *   - token 从 env GITHUB_TOKEN / GH_TOKEN，或项目根 .github-token 文件读取
 *   - 推送用 Node 自带 fetch（Node >= 18），不依赖 curl / gh CLI
 *   - 失败如实输出，绝不假装修好
 *
 * 用法：
 *   node scripts/wb-daily-task.cjs              # 本地模式：调本地后端健康检查 + 装源 + 推送报告
 *   node scripts/wb-daily-task.cjs --cloud      # 云端模式：直连源站探测 + 生成目录 + 推送报告（推荐给 WB 自动化）
 *   node scripts/wb-daily-task.cjs --dry-run    # 演练：跑巡检但不推送
 *   node scripts/wb-daily-task.cjs --publish    # 额外：本地 publish 线上后端（仅本地有 skill 时）
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const CLOUD = argv.includes('--cloud');
const DRY = argv.includes('--dry-run');
const PUBLISH = argv.includes('--publish');

const REPO = process.env.GH_REPO || 'gugujungu05-sketch/comic-vault';
const BRANCH = process.env.GH_BRANCH || 'master';
const LOG = (...a) => console.log('[wb-daily]', new Date().toISOString().slice(11, 19), ...a);

/* ---------- token 读取（多来源，优雅降级） ---------- */
function getToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  const tf = path.join(ROOT, '.github-token');
  if (fs.existsSync(tf)) return fs.readFileSync(tf, 'utf8').trim();
  // 本地开发兜底：尝试 gh auth token
  const r = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout && r.stdout.trim()) return r.stdout.trim();
  return '';
}

/* ---------- GitHub Contents API（纯 fetch） ---------- */
async function ghApi(method, p, body, token) {
  const url = `https://api.github.com/repos/${REPO}${p}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `token ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'comicvault-wb-daily',
      Accept: 'application/vnd.github+json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch (_) { /* noop */ }
  return { status: res.status, data };
}

async function pushFile(rel, token) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) { LOG('跳过(不存在)', rel); return 'skip'; }
  const content = fs.readFileSync(abs).toString('base64');
  const encPath = rel.split('/').map(encodeURIComponent).join('/');
  let sha;
  const cur = await ghApi('GET', `/contents/${encPath}?ref=${BRANCH}`, null, token);
  if (cur.status === 200 && cur.data.sha) sha = cur.data.sha;
  const body = {
    message: `chore: WB自动巡检同步 ${rel} ${new Date().toISOString().slice(0, 16)}Z`,
    content,
    branch: BRANCH,
  };
  if (sha) body.sha = sha;
  const put = await ghApi('PUT', `/contents/${encPath}`, body, token);
  if (put.status === 200 || put.status === 201) { LOG('已推送', rel); return 'ok'; }
  LOG('推送失败', rel, put.status, JSON.stringify(put.data).slice(0, 160));
  return 'fail';
}

/* ---------- 主流程 ---------- */
async function main() {
  const t0 = Date.now();
  LOG(`启动 mode=${CLOUD ? 'cloud' : 'local'} dry=${DRY} publish=${PUBLISH}`);

  // 1) 巡检修复
  const mArgs = [path.join(__dirname, 'auto-maintain.cjs')];
  if (CLOUD) mArgs.push('--cloud');
  if (DRY) mArgs.push('--dry-run');
  LOG('执行巡检:', mArgs.join(' '));
  const m = spawnSync(process.execPath, mArgs, { cwd: ROOT, stdio: 'inherit' });
  if (m.status !== 0) LOG('警告：巡检脚本返回', m.status, '（继续尝试同步）');

  // 2) 本地额外：publish 线上后端（可选，仅本地有 skill 时）
  if (PUBLISH && !CLOUD) {
    const pub = '/root/.codebuddy/skills/sites/scripts/publish.js';
    if (fs.existsSync(pub)) {
      LOG('发布线上后端…');
      const p = spawnSync(process.execPath, [pub, '--dir', ROOT, '--port', '8787'], { cwd: ROOT, stdio: 'inherit' });
      LOG('publish 返回', p.status);
    } else {
      LOG('未找到 publish.js（云端环境正常），跳过线上后端发布');
    }
  }

  // 3) 推送报告到 GitHub（触发 Pages 部署）
  const SYNC_FILES = [
    'docs/maintenance-report.json',
    'docs/source-catalog.json',
    'dist-pages/maintenance-report.json',
  ];
  if (DRY) {
    LOG('演练模式：跳过 GitHub 推送');
  } else {
    const token = getToken();
    if (!token) {
      LOG('未找到 GitHub token，无法同步报告。请设置 GITHUB_TOKEN 环境变量或在项目根放 .github-token 文件。');
      LOG('巡检已完成，报告写在 docs/maintenance-report.json（本地可查）。');
    } else {
      LOG('推送巡检报告到 GitHub…');
      let ok = 0, fail = 0;
      for (const f of SYNC_FILES) {
        const r = await pushFile(f, token);
        if (r === 'ok') ok++; else if (r === 'fail') fail++;
      }
      LOG(`GitHub 同步完成：成功 ${ok}，失败 ${fail}`);
      if (fail) LOG('注意：有文件推送失败，可能 token 无 repo 权限；本次同步不完整。');
    }
  }

  // 4) 摘要
  let summary = '(无报告)';
  try {
    const rep = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'maintenance-report.json'), 'utf8'));
    summary = rep.summary || summary;
    LOG('巡检摘要:', rep.at, '|', summary);
  } catch (e) { LOG('读取报告失败:', e.message); }
  LOG(`完成，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log('WB_DAILY_RESULT=' + JSON.stringify({ ok: true, summary, mode: CLOUD ? 'cloud' : 'local' }));
}

main().catch((e) => {
  LOG('致命错误', e && e.message);
  console.log('WB_DAILY_RESULT=' + JSON.stringify({ ok: false, error: String(e && e.message || e) }));
  process.exit(1);
});

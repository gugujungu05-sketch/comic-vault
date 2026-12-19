#!/usr/bin/env node
/**
 * 把巡检报告与开源源目录同步到 GitHub Pages（dist-pages/ 为部署根目录）。
 * 由 maintain-daemon.sh 在每次巡检后调用，确保线上 /maintenance-report.json
 * 与 /source-catalog.json 始终反映最新一次巡检结果。
 * 使用 gh auth token（repo scope），逐文件 PUT（带 sha）。
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const REPO = 'gugujungu05-sketch/comic-vault';
const BRANCH = 'master';
const API = `https://api.github.com/repos/${REPO}/contents`;

let token = '';
try { token = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim(); } catch {}
if (!token) { console.error('[sync] 无 GitHub token，跳过'); process.exit(2); }

function api(method, p, body) {
  const args = ['-s', '-X', method,
    '-H', `Authorization: Bearer ${token}`,
    '-H', 'Accept: application/vnd.github+json',
    '-H', 'Content-Type: application/json',
    '--max-time', '60'];
  if (body) args.push('--data-binary', '@-');
  args.push(`${API}/${p}`);
  const out = execFileSync('curl', args, { input: body ? JSON.stringify(body) : undefined, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  try { return JSON.parse(out); } catch { return { raw: String(out).slice(0, 200) }; }
}

// 本地源文件 → Pages 目标路径
const files = [
  { local: 'data/maintenance-report.json', remote: 'dist-pages/maintenance-report.json' },
  { local: 'docs/source-catalog.json', remote: 'dist-pages/source-catalog.json' },
];

let changed = 0;
for (const f of files) {
  const lp = path.join(ROOT, f.local);
  if (!fs.existsSync(lp)) { console.log(`[sync] 跳过（本地缺失） ${f.local}`); continue; }
  const localRaw = fs.readFileSync(lp);
  const localB64 = localRaw.toString('base64');

  const cur = api('GET', `${f.remote}?ref=${BRANCH}`);
  // 内容一致则跳过，避免无意义的提交
  if (cur && cur.content && Buffer.from(cur.content.replace(/\s/g, ''), 'base64').equals(localRaw)) {
    console.log(`[sync] 已是最新 ${f.remote}`);
    continue;
  }
  const body = {
    message: `chore: 同步巡检报告到 Pages（${new Date().toISOString()}）`,
    content: localB64,
    branch: BRANCH,
  };
  if (cur && cur.sha) body.sha = cur.sha;
  const r = api('PUT', f.remote, body);
  const ok = !!(r.content || r.commit);
  console.log(`[sync] ${ok ? 'OK' : 'FAIL'} ${f.remote} ${r.message || ''}`);
  if (ok) changed++;
}
console.log(`[sync] 完成，本次更新 ${changed} 个文件`);
process.exit(0);

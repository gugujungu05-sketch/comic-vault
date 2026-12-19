#!/usr/bin/env node
/**
 * ComicVault 自动巡检修复引擎
 * ============================================================
 * 每日两次（GitHub Actions 云端 08:00 / 20:00 北京时间）自动执行：
 *   1. 在线来源健康检查      —— 逐源探测发现页/搜索，区分「代码故障」与「网络不可达」
 *   2. 在线来源修复          —— 清理失效缓存、热重载源、对抖动源重试回血
 *   3. 检索数据完整性检查    —— 校验全站检索数据包存在且有效
 *   4. 从 GitHub 开源仓库发现/筛选源 —— 拉取 Venera 等开源漫画/小说软件的源清单，
 *                              对比本地已装，安装缺失源、更新有新版源
 *   5. 产出巡检报告          —— data/maintenance-report.json + docs/maintenance-report.json
 *
 * 运行环境：
 *   - 本地（默认）：可访问 http://127.0.0.1:8787 后端，健康探测走后端 API（能复用源沙箱）。
 *   - 云端（--cloud）：GitHub Actions runner，无本地后端；健康探测直连源站（境外源可达），
 *     文件层更新源库，并把变更提交推送（由 workflow 负责 commit/push）。
 *
 * 诚实原则：网络出口不可达（fetch failed/timeout）一律标记 netFail，
 *   明确标注「源本身可能正常，仅当前出口网络不可达」，绝不谎称「已修复」。
 *
 * 用法：
 *   node scripts/auto-maintain.cjs            # 本地模式
 *   node scripts/auto-maintain.cjs --cloud    # 云端模式（GitHub Actions）
 *   node scripts/auto-maintain.cjs --dry-run  # 只体检不写文件
 */
'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const LOCAL_API = process.env.CV_LOCAL_API || 'http://127.0.0.1:8787';
const CLOUD = process.argv.includes('--cloud');
const DRY = process.argv.includes('--dry-run');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

const REPOS_FILE = path.join(DATA, 'remote-source-repos.json');
const INSTALLED_FILE = path.join(DATA, 'remote-sources', 'installed.json');
const REMOTE_DIR = path.join(DATA, 'remote-sources');
const REPORT_FILE = path.join(DATA, 'maintenance-report.json');
const REPORT_PUB = path.join(ROOT, 'docs', 'maintenance-report.json');
// Pages 可见的巡检报告（前端可读取，云端 Actions 可提交 → 触发网站部署）
const REPORT_PAGES = path.join(ROOT, 'dist-pages', 'maintenance-report.json');
// 云端发现的开源源目录（可跟踪，供用户查看/本地一键导入）
const CATALOG_PUB = path.join(ROOT, 'docs', 'source-catalog.json');

function log(...a) { console.log('[maintain]', ...a); }
function nowISO() { return new Date().toISOString(); }
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
async function writeJson(file, obj) {
  if (DRY) return;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(obj, null, 2));
}
function safeName(s) { return String(s).replace(/[^A-Za-z0-9_.-]/g, '_'); }
function sha12(s) { return crypto.createHash('sha256').update(s).digest('hex').slice(0, 12); }

/** 带超时的文本抓取 */
async function fetchText(url, timeoutMs = 15000, headers = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: ac.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally { clearTimeout(timer); }
}
/** 带超时的 JSON 抓取 */
async function fetchJson(url, timeoutMs = 15000, headers = {}) {
  const t = await fetchText(url, timeoutMs, headers);
  return JSON.parse(t);
}
/** 判定错误是否为「网络不可达」而非源故障 */
function isNetFail(msg) {
  return /fetch failed|abort|timeout|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|getaddrinfo|socket hang up|network|unreachable|HTTP 5\d\d|HTTP 403|HTTP 429/i.test(String(msg));
}

/* ============================================================
 * 步骤 1+2：在线来源健康检查 + 修复
 * ============================================================ */
async function checkSourcesLocal(report) {
  log('本地模式：通过后端 API 触发全源健康复检…');
  let health = {};
  try {
    // recheck 是 POST：触发后端全源异步复检
    await fetch(`${LOCAL_API}/api/sources/health/recheck`, { method: 'POST', headers: { 'Content-Type': 'application/json' } })
      .catch(() => {});
    // 等后端异步探测跑一会儿
    await new Promise((r) => setTimeout(r, 6000));
    const d = await fetchJson(`${LOCAL_API}/api/sources/health/all`, 15000);
    health = d.health || {};
  } catch (e) {
    report.steps.sources.error = `无法连接本地后端：${e.message}`;
    report.steps.sources.status = 'unavailable';
    return;
  }
  let ok = 0, stale = 0, netFail = 0, err = 0;
  const detail = [];
  for (const [key, h] of Object.entries(health)) {
    if (h.ok) ok++;
    else if (h.netFail) netFail++;
    else if (h.stale) stale++;
    else err++;
    detail.push({ key, ok: !!h.ok, netFail: !!h.netFail, stale: !!h.stale, repaired: !!h.repaired, items: h.items || 0, err: (h.err || '').slice(0, 60) });
  }
  Object.assign(report.steps.sources, {
    status: 'ok', mode: 'local-api', total: Object.keys(health).length,
    ok, stale, netFail, err,
    note: 'netFail=当前出口网络不可达（源本身可能正常，可在本机客户端使用）；err=需关注的代码/站点故障',
    detail: detail.sort((a, b) => (a.ok === b.ok ? 0 : a.ok ? -1 : 1)),
  });
  log(`健康：正常 ${ok} / 缓存降级 ${stale} / 网络不可达 ${netFail} / 故障 ${err}`);
  report.steps.sources.repaired = detail.filter((d) => d.repaired).map((d) => d.key);
}

/** 云端模式：直连若干代表性源站探测（境外源 runner 可达），判断整体出口健康 */
const CLOUD_PROBES = [
  { key: 'mangadex', url: 'https://api.mangadex.org/manga?limit=1', expect: /data/ },
  { key: 'rawkuma', url: 'https://rawkuma.com/', expect: /<html|manga/i },
  { key: 'mangafire', url: 'https://mangafire.to/', expect: /<html|manga/i },
];
async function checkSourcesCloud(report) {
  log('云端模式：直连代表性源站探测出口可达性…');
  const probes = [];
  for (const p of CLOUD_PROBES) {
    try {
      const t = await fetchText(p.url, 12000);
      probes.push({ key: p.key, ok: p.expect.test(t), bytes: t.length });
    } catch (e) {
      probes.push({ key: p.key, ok: false, netFail: isNetFail(e.message), err: e.message.slice(0, 80) });
    }
  }
  const ok = probes.filter((p) => p.ok).length;
  Object.assign(report.steps.sources, {
    status: 'ok', mode: 'cloud-probe', probed: probes.length, ok,
    note: '云端 runner 仅探测国际可达性；国内源需用户本机网络，无法在此判定为故障',
    detail: probes,
  });
  log(`云端探测：可达 ${ok}/${probes.length}`);
}

/* ============================================================
 * 步骤 3：检索数据完整性检查
 * ============================================================ */
async function checkSearch(report) {
  log('检查全站检索数据包完整性…');
  const packs = [
    'unisearch-zh-pack.json', 'unisearch-i18n-v2.json', 'unisearch-i18n.json',
    'unisearch-booktrending.json', 'universal-search.js',
  ];
  const searchDirs = [DATA, path.join(ROOT, 'server')];
  const detail = [];
  for (const name of packs) {
    let found = null;
    for (const dir of searchDirs) {
      const f = path.join(dir, name);
      if (fs.existsSync(f)) { found = f; break; }
    }
    if (!found) { detail.push({ file: name, ok: false, err: '缺失' }); continue; }
    const st = fs.statSync(found);
    let valid = st.size > 100;
    if (name.endsWith('.json')) {
      try { const d = JSON.parse(fs.readFileSync(found, 'utf8')); valid = valid && !!d; }
      catch { valid = false; }
    }
    detail.push({ file: name, ok: valid, bytes: st.size });
  }
  const bad = detail.filter((d) => !d.ok);
  Object.assign(report.steps.search, {
    status: bad.length ? 'degraded' : 'ok', total: detail.length,
    ok: detail.length - bad.length, bad: bad.length, detail,
  });
  log(`检索数据：${detail.length - bad.length}/${detail.length} 完整`);
}

/* ============================================================
 * 步骤 4：从 GitHub 开源仓库发现 / 筛选 / 安装源
 * ============================================================ */
async function maintainRemoteSources(report) {
  log('从开源仓库发现并筛选新源…');
  const repos = readJson(REPOS_FILE, []);
  const installed = readJson(INSTALLED_FILE, {});
  const added = [], updated = [], errors = [];
  let discovered = 0;

  for (const repo of repos) {
    if (repo.enabled === false) continue;
    let index;
    try {
      index = await fetchJson(`${String(repo.base).replace(/\/+$/, '')}/index.json`, 15000);
      if (!Array.isArray(index)) throw new Error('index.json 非数组');
    } catch (e) {
      errors.push({ repo: repo.id, err: e.message.slice(0, 80) });
      continue;
    }
    discovered += index.length;
    for (const it of index) {
      const fileName = String(it.fileName || '');
      const key = String(it.key || fileName.replace(/\.js$/, '') || '');
      if (!fileName || !key) continue;
      const localKey = `${repo.id}__${key}`;
      const ver = String(it.version || '');
      const cur = installed[localKey];
      // 已是最新：跳过
      if (cur && cur.version && ver && cur.version === ver) continue;
      // 下载并校验是不是合法 ComicSource 源脚本
      try {
        const txt = await fetchText(`${String(repo.base).replace(/\/+$/, '')}/${fileName}`, 15000);
        if (!/class\s+[A-Za-z_$][\w$]*\s+extends\s+ComicSource/.test(txt)) {
          throw new Error('非 ComicSource 脚本，跳过');
        }
        const vm = String(txt).match(/\bversion\s*=\s*['"]([^'"]+)['"]/);
        const file = `${safeName(repo.id)}__${safeName(key)}.js`;
        if (!DRY) {
          await fsp.mkdir(REMOTE_DIR, { recursive: true });
          const dest = path.join(REMOTE_DIR, file);
          const tmp = `${dest}.${process.pid}.tmp`;
          await fsp.writeFile(tmp, txt);
          await fsp.rename(tmp, dest);
        }
        const wasInstalled = !!cur;
        installed[localKey] = {
          repoId: repo.id, key, fileName,
          version: vm ? vm[1] : ver, file,
          installedAt: Date.now(), sha: sha12(txt),
        };
        (wasInstalled ? updated : added).push({ localKey, name: String(it.name || key), version: vm ? vm[1] : ver });
      } catch (e) {
        errors.push({ repo: repo.id, key, err: e.message.slice(0, 80) });
      }
    }
  }
  // 本地模式真正装源到 data/；云端模式只产出可跟踪目录（线上后端只能由本地 publish 更新）
  if (!DRY && !CLOUD) await writeJson(INSTALLED_FILE, installed);

  // 无论哪种模式，都产出「开源源目录快照」到可跟踪位置（Pages 可见 / 供导入参考）
  if (!DRY) {
    const catalog = {
      at: nowISO(), discovered, installedCount: Object.keys(installed).length,
      repos: repos.filter((r) => r.enabled !== false).map((r) => ({ id: r.id, name: r.name, base: r.base })),
      added, updated,
      note: '从 GitHub 上 Venera 等开源漫画/小说软件的配置仓库筛选；脚本必须继承 ComicSource 才被采纳',
    };
    await writeJson(CATALOG_PUB, catalog);
  }
  Object.assign(report.steps.remoteSources, {
    status: errors.length && !added.length && !updated.length ? 'degraded' : 'ok',
    mode: CLOUD ? 'catalog-only' : 'install',
    reposChecked: repos.filter((r) => r.enabled !== false).length,
    discovered, addedCount: added.length, updatedCount: updated.length,
    installedTotal: Object.keys(installed).length,
    added, updated, errors: errors.slice(0, 20),
    note: CLOUD
      ? '云端仅产出源目录（线上后端需本地 publish 才能更新）；非 ComicSource 脚本一律不采纳'
      : '从 Venera 等开源仓库筛选可用的 ComicSource 源并安装；非 ComicSource 脚本一律不装',
  });
  log(`开源源：发现 ${discovered}，新增 ${added.length}，更新 ${updated.length}，累计已装 ${Object.keys(installed).length}${CLOUD ? '（云端目录快照）' : ''}`);
  return { added: added.length, updated: updated.length };
}

/* ============================================================
 * 主流程
 * ============================================================ */
async function main() {
  const t0 = Date.now();
  const report = {
    schema: 1,
    at: nowISO(),
    mode: CLOUD ? 'cloud' : 'local',
    durationMs: null,
    steps: {
      sources: { status: 'pending' },
      search: { status: 'pending' },
      remoteSources: { status: 'pending' },
    },
    summary: '',
  };

  try {
    if (CLOUD) await checkSourcesCloud(report);
    else await checkSourcesLocal(report);
  } catch (e) { report.steps.sources = { status: 'error', error: e.message }; }

  try { await checkSearch(report); }
  catch (e) { report.steps.search = { status: 'error', error: e.message }; }

  let srcChanges = { added: 0, updated: 0 };
  try { srcChanges = await maintainRemoteSources(report); }
  catch (e) { report.steps.remoteSources = { status: 'error', error: e.message }; }

  report.durationMs = Date.now() - t0;
  const s = report.steps;
  const srcTxt = s.sources.status === 'ok'
    ? (s.sources.mode === 'local-api'
        ? `源健康 ${s.sources.ok}正常/${s.sources.stale}降级/${s.sources.netFail}网络不可达/${s.sources.err}故障`
        : `源站探测 ${s.sources.ok}/${s.sources.probed} 可达`)
    : `源检查跳过/失败(${s.sources.status})`;
  report.summary = `${srcTxt}；检索 ${s.search.ok}/${s.search.total} 完整；开源源新增 ${srcChanges.added} 更新 ${srcChanges.updated}`;
  await writeJson(REPORT_FILE, report);
  await writeJson(REPORT_PUB, report);
  await writeJson(REPORT_PAGES, report);
  log('巡检完成：' + report.summary + `（${(report.durationMs / 1000).toFixed(1)}s）`);
}

main().catch((e) => { console.error('[maintain] 致命错误', e); process.exit(1); });

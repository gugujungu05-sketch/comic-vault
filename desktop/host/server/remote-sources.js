/**
 * 远程来源库订阅与热更新（Venera 式）。
 *
 * 背景：Venera 的源不是写死在 App 里，而是从多个「来源库」(GitHub/jsDelivr) 拉取
 * index.json + .js 源脚本，每个源带独立版本号，源失效后作者更新脚本、用户一键更新即可恢复。
 * 本项目此前源写死在本地 server/js-sources/*.js，源站改版后只能等开发者改代码重新发版。
 *
 * 本模块实现：
 * - 订阅多个来源库（默认 Venera 官方 + 社区常用库），可增删
 * - 从每个库拉取 index.json，列出源的名称/key/版本/简介
 * - 下载 / 更新单个源脚本到 data/remote-sources/，由 js-sources.js 一并加载
 * - 本地保存每个源的已安装版本，支持「有更新」提示与一键批量更新
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './store.js';

const REMOTE_DIR = path.join(DATA_DIR, 'remote-sources');
const REPOS_FILE = path.join(DATA_DIR, 'remote-source-repos.json');
const INDEX_FILE = path.join(REMOTE_DIR, 'installed.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/139.0.0.0 Safari/537.36';

/* 默认来源库：Venera 官方 + 用户截图中社区常用库。
   base 约定：{base}/index.json 为索引，{base}/{fileName} 为源脚本。 */
const DEFAULT_REPOS = [
  { id: 'venera-official', name: 'Venera 官方', base: 'https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main', enabled: true },
  { id: 'handahao666', name: 'handahao666', base: 'https://cdn.jsdelivr.net/gh/handahao666/venera-configs@main', enabled: false },
  { id: 'yelongyue', name: 'yelongyue', base: 'https://yelongyue197-svg.github.io/venera-configs', enabled: false },
  { id: 'weihanlong267', name: 'weihanlong267', base: 'https://cdn.jsdelivr.net/gh/weihanlong267/venera-configs@main', enabled: false },
];

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}
function getRepos() {
  const saved = readJson(REPOS_FILE, null);
  if (Array.isArray(saved)) return saved;
  writeJson(REPOS_FILE, DEFAULT_REPOS);
  return DEFAULT_REPOS.map((r) => ({ ...r }));
}
function getInstalled() { return readJson(INDEX_FILE, {}); }

async function fetchText(url, timeoutMs = 15000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: ac.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally { clearTimeout(timer); }
}

/** 远程文件的安全本地名：repoId + '__' + 文件名（只保留安全字符） */
function localFileName(repoId, fileName) {
  const safe = String(fileName).replace(/[^A-Za-z0-9_.-]/g, '_');
  return `${String(repoId).replace(/[^A-Za-z0-9_-]/g, '_')}__${safe}`;
}

/** 列出所有来源库 */
export function listRepos() { return getRepos(); }

/** 新增 / 更新来源库。base 形如 https://cdn.jsdelivr.net/gh/xxx/repo@main */
export function saveRepo(repo) {
  const repos = getRepos();
  const id = String(repo.id || '').trim();
  if (!id) throw new Error('缺少来源库 id');
  const base = String(repo.base || '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) throw new Error('来源库地址必须以 http(s):// 开头');
  const item = {
    id,
    name: String(repo.name || id),
    base,
    enabled: repo.enabled !== false,
  };
  const i = repos.findIndex((r) => r.id === id);
  if (i >= 0) repos[i] = { ...repos[i], ...item };
  else repos.push(item);
  writeJson(REPOS_FILE, repos);
  return repos;
}

export function removeRepo(id) {
  const repos = getRepos().filter((r) => r.id !== id);
  writeJson(REPOS_FILE, repos);
  // 同时删除该库已装的源
  const installed = getInstalled();
  for (const [k, v] of Object.entries(installed)) {
    if (v.repoId === id) {
      const f = path.join(REMOTE_DIR, `${k}.js`);
      try { fs.unlinkSync(f); } catch { /* 忽略 */ }
      delete installed[k];
    }
  }
  writeJson(INDEX_FILE, installed);
  return repos;
}

/** 拉取单个来源库的源列表（index.json） */
export async function fetchRepoIndex(repoId) {
  const repo = getRepos().find((r) => r.id === repoId);
  if (!repo) throw new Error('来源库不存在');
  const txt = await fetchText(`${repo.base}/index.json`);
  let arr;
  try { arr = JSON.parse(txt); } catch { throw new Error('来源库 index.json 格式错误'); }
  if (!Array.isArray(arr)) throw new Error('来源库 index.json 不是数组');
  const installed = getInstalled();
  return arr.map((it) => {
    const fileName = String(it.fileName || '');
    const key = String(it.key || fileName.replace(/\.js$/, '') || '');
    const localKey = `${repoId}__${key}`;
    const inst = installed[localKey];
    return {
      repoId,
      key,
      localKey,
      name: String(it.name || key),
      fileName,
      version: String(it.version || ''),
      description: String(it.description || ''),
      installedVersion: inst ? inst.version : null,
      hasUpdate: !!(inst && inst.version && it.version && inst.version !== it.version),
      installed: !!inst,
    };
  });
}

/** 一次性拉取所有启用来源库的索引，合并返回；单个库失败不影响其他库 */
export async function fetchAllRepoIndexes() {
  const repos = getRepos().filter((r) => r.enabled);
  const results = await Promise.all(repos.map(async (repo) => {
    try {
      const sources = await fetchRepoIndex(repo.id);
      return { repoId: repo.id, repoName: repo.name, ok: true, sources };
    } catch (e) {
      return { repoId: repo.id, repoName: repo.name, ok: false, error: e.message, sources: [] };
    }
  }));
  return results;
}

/** 安装 / 更新一个源：下载脚本到本地缓存，写入版本元数据 */
export async function installSource(repoId, key, fileName) {
  const repo = getRepos().find((r) => r.id === repoId);
  if (!repo) throw new Error('来源库不存在');
  const txt = await fetchText(`${repo.base}/${fileName}`);
  if (!/class\s+[A-Za-z_$][\w$]*\s+extends\s+ComicSource/.test(txt)) {
    throw new Error('下载内容不是有效的 ComicSource 脚本');
  }
  const localKey = `${repoId}__${key}`;
  await fsp.mkdir(REMOTE_DIR, { recursive: true });
  const dest = path.join(REMOTE_DIR, `${localFileName(repoId, key)}.js`);
  const tmp = `${dest}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, txt);
  await fsp.rename(tmp, dest);
  const installed = getInstalled();
  // 版本从脚本里解析 version = "x.y.z"
  const vm = String(txt).match(/\bversion\s*=\s*['"]([^'"]+)['"]/);
  installed[localKey] = {
    repoId, key, fileName,
    version: vm ? vm[1] : '',
    file: path.basename(dest),
    installedAt: Date.now(),
    sha: crypto.createHash('sha256').update(txt).digest('hex').slice(0, 12),
  };
  writeJson(INDEX_FILE, installed);
  // 通知宿主重新加载源列表（清缓存 + 重扫 VM）
  try { clearRemoteCache?.(); } catch (e) { console.error('[remote-sources] reload 回调失败:', e.message); }
  return installed[localKey];
}

/** 批量更新：对所有已装且有新版本的源，重新下载 */
export async function updateAll() {
  const installed = getInstalled();
  const repos = getRepos();
  const updated = [], failed = [];
  // 先刷新所有索引，收集最新版本
  const idxResults = await fetchAllRepoIndexes();
  const latest = new Map();
  for (const r of idxResults) {
    for (const s of r.sources) latest.set(s.localKey, s);
  }
  for (const [localKey, inst] of Object.entries(installed)) {
    const s = latest.get(localKey);
    if (!s || !s.version || s.version === inst.version) continue;
    try {
      await installSource(inst.repoId, inst.key, s.fileName);
      updated.push({ localKey, name: s.name, version: s.version });
    } catch (e) {
      failed.push({ localKey, name: s.name, error: e.message });
    }
  }
  return { updated, failed, checked: latest.size };
}

/** 卸载一个已安装的远程源 */
export function uninstallSource(localKey) {
  const installed = getInstalled();
  const inst = installed[localKey];
  if (!inst) return false;
  try { fs.unlinkSync(path.join(REMOTE_DIR, inst.file)); } catch { /* 忽略 */ }
  delete installed[localKey];
  writeJson(INDEX_FILE, installed);
  return true;
}

/** 供 js-sources.js 使用：远程源脚本所在目录 */
export function remoteDir() { return REMOTE_DIR; }
export function installedMap() { return getInstalled(); }

let clearRemoteCache = null;
export function setCacheClearer(fn) { clearRemoteCache = fn; }

export function registerRoutes(router, requireUser, reloadFn) {
  if (typeof reloadFn === 'function') setCacheClearer(reloadFn);
  router.get('/remote/repos', (_req, res) => res.json({ repos: listRepos() }));
  router.post('/remote/repos', requireUser, (req, res) => {
    try { res.json({ ok: true, repos: saveRepo(req.body || {}) }); }
    catch (e) { res.status(400).json({ error: e.message }); }
  });
  router.delete('/remote/repos/:id', requireUser, (req, res) => {
    res.json({ ok: true, repos: removeRepo(req.params.id) });
  });
  router.get('/remote/index', async (_req, res) => {
    try { res.json({ ok: true, repos: await fetchAllRepoIndexes() }); }
    catch (e) { res.status(502).json({ error: e.message }); }
  });
  router.post('/remote/install', requireUser, async (req, res) => {
    try {
      const { repoId, key, fileName } = req.body || {};
      const inst = await installSource(repoId, key, fileName);
      res.json({ ok: true, source: inst });
    } catch (e) { res.status(502).json({ error: e.message }); }
  });
  router.post('/remote/update-all', requireUser, async (_req, res) => {
    try { res.json({ ok: true, ...(await updateAll()) }); }
    catch (e) { res.status(502).json({ error: e.message }); }
  });
  router.delete('/remote/source/:localKey', requireUser, (req, res) => {
    res.json({ ok: uninstallSource(req.params.localKey) });
  });
}

/**
 * 云盘式文件分享（v120）
 * ------------------------------------------------------------------
 * 能力：
 *  - 我的网盘：登录上传任意文件 / 列表 / 删除；文件落盘到 data/store/_drive
 *  - 分享：对一个/多个文件生成分享链接（可设密码、有效期、是否允许下载）
 *  - 转存：登录用户打开分享可把文件「转存」进自己的网盘（复制文件，不依赖原主）
 *  - 直接下载：分享页内可直接下载（带 token 校验）
 *  - 订阅：登录用户可订阅分享；分享内容更新（rev++）后订阅者收到更新提醒
 *
 * 持久化用独立 data/drive.json，不污染 db.json 结构；通知写入 db.json 的 activities。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { nanoid } from 'nanoid';
import { DATA_DIR, STORE_DIR, loadDb, saveDb, saveDbSoon, newId, getComic } from './store.js';
import { attachUser, requireUser } from './social.js';
import { extractWith7z } from './archive.js';
import { exportArchive, exportPdf, exportEpub } from './exporters.js';

const DRIVE_DIR = path.join(STORE_DIR, '_drive');
const DRIVE_FILE = path.join(DATA_DIR, 'drive.json');
fs.mkdirSync(DRIVE_DIR, { recursive: true });

const ALLOWED_EXT = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'svg', 'avif',
  'mp4', 'webm', 'mkv', 'avi', 'mov', 'mp3', 'm4a', 'wav', 'flac', 'ogg',
  'pdf', 'txt', 'md', 'epub', 'cbz', 'cbr', 'zip', 'rar', '7z', 'doc', 'docx',
  'xls', 'xlsx', 'ppt', 'pptx', 'json', 'srt', 'ass',
]);

function emptyDrive() { return { files: [], folders: [], shares: [], subscriptions: [] }; }
let cache = null;
function readDrive() {
  if (cache) return cache;
  try {
    const d = JSON.parse(fs.readFileSync(DRIVE_FILE, 'utf8'));
    cache = { files: [], folders: [], shares: [], subscriptions: [], ...d };
  } catch {
    cache = emptyDrive();
    try { fs.writeFileSync(DRIVE_FILE, JSON.stringify(cache, null, 2)); } catch { /* 忽略 */ }
  }
  return cache;
}
function writeDrive() {
  try {
    const tmp = `${DRIVE_FILE}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2));
    fs.renameSync(tmp, DRIVE_FILE);
  } catch (e) { console.error('[drive] 写盘失败', e?.message); }
}
function safeName(s) { return String(s || '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'file'; }
/** multer 把 UTF-8 文件名按 latin1 解码成乱码，这里还原一次（与 index.js utf8Name 一致） */
function utf8Name(name) {
  const s = String(name || '');
  if (!/[\u0080-\u00ff]/.test(s) || /[^\u0000-\u00ff]/.test(s)) return s;
  try { const t = Buffer.from(s, 'latin1').toString('utf8'); return /\ufffd/.test(t) ? s : t; }
  catch { return s; }
}
function hashPwd(p) { return crypto.createHash('sha256').update(String(p)).digest('hex'); }
function userPublic(u) { return u ? { id: u.id, name: u.name, avatar: u.avatar || '' } : null; }

/** 分享访问鉴权：公开 / 密码 / 到期 三者校验（与漫画分享一致） */
function shareOk(share, req) {
  if (!share) return false;
  if (share.expiresAt && Date.now() > share.expiresAt) return false;
  if (share.passwordHash) {
    const got = String(req.query?.pw || req.headers['x-share-pw'] || '');
    if (hashPwd(got) !== share.passwordHash) return false;
  }
  return true;
}

/** 给订阅者写一条更新提醒（写进 db.json activities，前端通知中心/动态流可读） */
function notifySubscribers(share, message) {
  try {
    const db = loadDb();
    const subs = readDrive().subscriptions.filter((s) => s.shareToken === share.token);
    for (const s of subs) {
      db.activities.unshift({
        id: newId('act'),
        type: 'drive-update',
        userId: share.ownerId,
        targetUserId: s.userId,
        title: `订阅更新：${share.title || '文件分享'}`,
        detail: message,
        shareToken: share.token,
        createdAt: Date.now(),
      });
    }
    if (subs.length) {
      if (db.activities.length > 2000) db.activities.length = 2000;
      saveDbSoon();
    }
  } catch { /* 通知失败不影响主流程 */ }
}

export function registerDrive(app, { uploadDrive }) {
  const router = express.Router();

  // 所有 /api/drive/* 先解析登录态（资源下载路由单独处理）
  router.use(attachUser);

  /** 我的网盘文件列表（含 folderId，前端按当前目录过滤） */
  router.get('/files', requireUser, (req, res) => {
    const files = readDrive().files
      .filter((f) => f.ownerId === req.user.id)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((f) => ({ ...f, downloadUrl: `/api/drive/download/${f.id}` }));
    res.json({ files });
  });

  /* ---------------- 文件夹（v131） ---------------- */

  /** 我的文件夹列表 */
  router.get('/folders', requireUser, (req, res) => {
    const folders = readDrive().folders
      .filter((f) => f.ownerId === req.user.id)
      .sort((a, b) => a.createdAt - b.createdAt);
    res.json({ folders });
  });

  function folderBelongsTo(d, id, userId) {
    return d.folders.find((f) => f.id === id && f.ownerId === userId);
  }

  /** 新建文件夹（可指定上级，支持嵌套） */
  router.post('/folders', requireUser, (req, res) => {
    const name = safeName(String(req.body?.name || '').trim());
    if (!name || name === 'file') return res.status(400).json({ error: '请输入文件夹名称' });
    const d = readDrive();
    const parentId = req.body?.parentId || null;
    if (parentId && !folderBelongsTo(d, parentId, req.user.id)) return res.status(400).json({ error: '上级文件夹不存在' });
    const dup = d.folders.some((f) => f.ownerId === req.user.id
      && (f.parentId || null) === (parentId || null) && f.name === name);
    if (dup) return res.status(400).json({ error: '同级已有同名文件夹' });
    const rec = { id: newId('fld'), ownerId: req.user.id, name, parentId: parentId || null, createdAt: Date.now() };
    d.folders.push(rec);
    writeDrive();
    res.json({ folder: rec });
  });

  /** 重命名 / 移动文件夹（parentId 换位置，带环检测） */
  router.patch('/folders/:id', requireUser, (req, res) => {
    const d = readDrive();
    const folder = folderBelongsTo(d, req.params.id, req.user.id);
    if (!folder) return res.status(404).json({ error: '文件夹不存在' });
    if (typeof req.body?.name === 'string') {
      const name = safeName(req.body.name.trim());
      if (!name || name === 'file') return res.status(400).json({ error: '名称不合法' });
      const dup = d.folders.some((f) => f.id !== folder.id && f.ownerId === req.user.id
        && (f.parentId || null) === (folder.parentId || null) && f.name === name);
      if (dup) return res.status(400).json({ error: '同级已有同名文件夹' });
      folder.name = name;
    }
    if ('parentId' in (req.body || {})) {
      const parentId = req.body.parentId || null;
      if (parentId === folder.id) return res.status(400).json({ error: '不能移动到自己内部' });
      if (parentId && !folderBelongsTo(d, parentId, req.user.id)) return res.status(400).json({ error: '目标文件夹不存在' });
      // 环检测：沿 parentId 往上走，若走到自己则拒绝
      let cur = parentId, hops = 0;
      while (cur) {
        if (cur === folder.id) return res.status(400).json({ error: '不能移动到自己的子文件夹里' });
        const p = d.folders.find((f) => f.id === cur);
        cur = p?.parentId || null;
        if (++hops > 64) return res.status(400).json({ error: '文件夹层级异常' });
      }
      folder.parentId = parentId || null;
    }
    writeDrive();
    res.json({ folder });
  });

  /** 删除文件夹：内部文件与子文件夹上移到被删文件夹的上级（不丢数据） */
  router.delete('/folders/:id', requireUser, (req, res) => {
    const d = readDrive();
    const folder = folderBelongsTo(d, req.params.id, req.user.id);
    if (!folder) return res.status(404).json({ error: '文件夹不存在' });
    const parent = folder.parentId || null;
    d.folders = d.folders.filter((f) => f.id !== folder.id);
    for (const f of d.folders) {
      if (f.ownerId === req.user.id && f.parentId === folder.id) f.parentId = parent;
    }
    for (const f of d.files) {
      if (f.ownerId === req.user.id && f.folderId === folder.id) f.folderId = parent;
    }
    writeDrive();
    res.json({ ok: true, movedTo: parent });
  });

  /** 移动 / 重命名文件（folderId = null 表示移回根目录） */
  router.patch('/files/:id', requireUser, (req, res) => {
    const d = readDrive();
    const f = d.files.find((x) => x.id === req.params.id && x.ownerId === req.user.id);
    if (!f) return res.status(404).json({ error: '文件不存在' });
    if ('folderId' in (req.body || {})) {
      const folderId = req.body.folderId || null;
      if (folderId && !folderBelongsTo(d, folderId, req.user.id)) return res.status(400).json({ error: '目标文件夹不存在' });
      f.folderId = folderId || null;
    }
    if (typeof req.body?.name === 'string') {
      const name = safeName(req.body.name.trim());
      if (!name || name === 'file') return res.status(400).json({ error: '名称不合法' });
      f.name = name;
    }
    writeDrive();
    res.json({ file: { ...f, downloadUrl: `/api/drive/download/${f.id}` } });
  });

  /** 上传文件到网盘（可多个，可指定目标文件夹） */
  router.post('/upload', requireUser, uploadDrive, async (req, res) => {
    const incoming = Array.isArray(req.files) ? req.files : [];
    if (!incoming.length) return res.status(400).json({ error: '请选择要上传的文件' });
    const d = readDrive();
    const folderId = req.body?.folderId || null;
    if (folderId && !folderBelongsTo(d, folderId, req.user.id)) return res.status(400).json({ error: '目标文件夹不存在' });
    const added = [];
    const rejected = [];
    for (const f of incoming) {
      const origName = utf8Name(f.originalname);
      const ext = String(origName || '').split('.').pop().toLowerCase();
      if (!ALLOWED_EXT.has(ext)) {
        rejected.push(safeName(origName));
        await fsp.rm(f.path, { force: true }).catch(() => {});
        continue;
      }
      const stored = `d_${nanoid(16)}.${ext}`;
      await fsp.rename(f.path, path.join(DRIVE_DIR, stored)).catch(async () => {
        await fsp.copyFile(f.path, path.join(DRIVE_DIR, stored));
        await fsp.rm(f.path, { force: true });
      });
      const rec = {
        id: newId('df'),
        ownerId: req.user.id,
        folderId: folderId || null,
        name: safeName(origName),
        size: Number(f.size) || 0,
        mime: String(f.mimetype || '').slice(0, 100),
        ext,
        stored,
        createdAt: Date.now(),
      };
      d.files.push(rec);
      added.push({ ...rec, downloadUrl: `/api/drive/download/${rec.id}` });
    }
    writeDrive();
    if (!added.length) return res.status(400).json({ error: '文件类型不支持', rejected });
    res.json({ files: added, rejected });
  });

  /** 删除网盘文件（同时从所有分享中移除） */
  router.delete('/files/:id', requireUser, async (req, res) => {
    const d = readDrive();
    const idx = d.files.findIndex((f) => f.id === req.params.id && f.ownerId === req.user.id);
    if (idx < 0) return res.status(404).json({ error: '文件不存在' });
    const [f] = d.files.splice(idx, 1);
    for (const s of d.shares) {
      if (s.ownerId === req.user.id && s.fileIds.includes(f.id)) {
        s.fileIds = s.fileIds.filter((x) => x !== f.id);
        s.rev = (s.rev || 0) + 1;
        notifySubscribers(s, '分享内有文件被移除');
      }
    }
    writeDrive();
    await fsp.rm(path.join(DRIVE_DIR, f.stored), { force: true }).catch(() => {});
    res.json({ ok: true });
  });

  /** 我的分享列表 */
  router.get('/shares', requireUser, (req, res) => {
    const d = readDrive();
    const shares = d.shares.filter((s) => s.ownerId === req.user.id).map((s) => ({
      token: s.token, title: s.title, allowDownload: s.allowDownload,
      expiresAt: s.expiresAt, hasPassword: !!s.passwordHash,
      fileCount: s.fileIds.length, createdAt: s.createdAt, rev: s.rev || 0,
      subscriberCount: d.subscriptions.filter((x) => x.shareToken === s.token).length,
      url: `/comic-vault/drive/s/${s.token}`,
    }));
    res.json({ shares });
  });

  /** 创建/更新分享 */
  router.post('/share', requireUser, (req, res) => {
    const d = readDrive();
    const fileIds = (Array.isArray(req.body?.fileIds) ? req.body.fileIds : [])
      .filter((id) => d.files.some((f) => f.id === id && f.ownerId === req.user.id));
    if (!fileIds.length) return res.status(400).json({ error: '请先选择要分享的文件' });
    const token = req.body?.token ? String(req.body.token) : nanoid(14);
    let share = d.shares.find((s) => s.token === token && s.ownerId === req.user.id);
    const isNew = !share;
    if (!share) {
      share = { token, ownerId: req.user.id, createdAt: Date.now(), rev: 1 };
      d.shares.push(share);
    }
    share.title = String(req.body?.title || '').slice(0, 100) || `${fileIds.length} 个文件`;
    share.fileIds = fileIds;
    share.allowDownload = req.body?.allowDownload !== false;
    share.expiresAt = Number(req.body?.expiresAt) > 0 ? Number(req.body.expiresAt) : null;
    if (req.body?.password) share.passwordHash = hashPwd(req.body.password);
    else if (req.body?.clearPassword) delete share.passwordHash;
    if (!isNew) {
      share.rev = (share.rev || 1) + 1;
      notifySubscribers(share, '分享内容已更新');
    }
    writeDrive();
    res.json({ ok: true, token: share.token, url: `/comic-vault/drive/s/${share.token}`, rev: share.rev });
  });

  /** 删除分享 */
  router.delete('/share/:token', requireUser, (req, res) => {
    const d = readDrive();
    const i = d.shares.findIndex((s) => s.token === req.params.token && s.ownerId === req.user.id);
    if (i < 0) return res.status(404).json({ error: '分享不存在' });
    d.shares.splice(i, 1);
    d.subscriptions = d.subscriptions.filter((s) => s.shareToken !== req.params.token);
    writeDrive();
    res.json({ ok: true });
  });

  /** 分享页信息（公开，可带密码/cvtoken） */
  router.get('/s/:token', (req, res) => {
    const d = readDrive();
    const share = d.shares.find((s) => s.token === req.params.token);
    if (!shareOk(share, req)) {
      if (!share) return res.status(404).json({ error: '分享不存在或已失效' });
      if (share.passwordHash) return res.json({ needPassword: true, title: share.title, token: share.token });
      return res.status(410).json({ error: '分享已过期' });
    }
    const files = share.fileIds.map((id) => d.files.find((f) => f.id === id)).filter(Boolean)
      .map((f) => ({ id: f.id, name: f.name, size: f.size, mime: f.mime, ext: f.ext, createdAt: f.createdAt }));
    const owner = loadDb().users.find((u) => u.id === share.ownerId);
    const subscribed = req.user ? d.subscriptions.some((s) => s.userId === req.user.id && s.shareToken === share.token) : false;
    res.json({
      token: share.token, title: share.title, allowDownload: share.allowDownload,
      expiresAt: share.expiresAt, hasPassword: !!share.passwordHash, rev: share.rev || 1,
      files, owner: userPublic(owner), subscribed,
    });
  });

  /** 转存：登录用户把分享里的文件复制到自己的网盘（可指定目标文件夹） */
  router.post('/s/:token/save', requireUser, async (req, res) => {
    const d = readDrive();
    const share = d.shares.find((s) => s.token === req.params.token);
    if (!shareOk(share, req)) return res.status(403).json({ error: '分享不可访问' });
    const folderId = req.body?.folderId || null;
    if (folderId && !folderBelongsTo(d, folderId, req.user.id)) return res.status(400).json({ error: '目标文件夹不存在' });
    const ids = (Array.isArray(req.body?.fileIds) && req.body.fileIds.length)
      ? req.body.fileIds : share.fileIds;
    let n = 0;
    for (const id of ids) {
      const src = d.files.find((f) => f.id === id);
      if (!src || !share.fileIds.includes(id)) continue;
      const stored = `d_${nanoid(16)}.${src.ext}`;
      try {
        await fsp.copyFile(path.join(DRIVE_DIR, src.stored), path.join(DRIVE_DIR, stored));
      } catch { continue; }
      d.files.push({
        id: newId('df'), ownerId: req.user.id, folderId: folderId || null,
        name: src.name, size: src.size,
        mime: src.mime, ext: src.ext, stored, createdAt: Date.now(),
      });
      n++;
    }
    writeDrive();
    res.json({ ok: true, saved: n });
  });

  /** 订阅 / 取消订阅分享 */
  router.post('/s/:token/subscribe', requireUser, (req, res) => {
    const d = readDrive();
    const share = d.shares.find((s) => s.token === req.params.token);
    if (!share) return res.status(404).json({ error: '分享不存在' });
    const i = d.subscriptions.findIndex((s) => s.userId === req.user.id && s.shareToken === share.token);
    const want = req.body?.subscribe !== false;
    if (want && i < 0) {
      d.subscriptions.push({ id: newId('sub'), userId: req.user.id, shareToken: share.token, createdAt: Date.now(), lastRev: share.rev || 1 });
    } else if (!want && i >= 0) {
      d.subscriptions.splice(i, 1);
    }
    writeDrive();
    res.json({ ok: true, subscribed: want });
  });

  /** 我的订阅列表（含分享最新 rev，前端对比 lastRev 显示「有更新」） */
  router.get('/subscriptions', requireUser, (req, res) => {
    const d = readDrive();
    const list = d.subscriptions.filter((s) => s.userId === req.user.id).map((s) => {
      const share = d.shares.find((x) => x.token === s.shareToken);
      return {
        id: s.id, shareToken: s.shareToken, createdAt: s.createdAt,
        lastRev: s.lastRev, rev: share?.rev || 0,
        hasUpdate: !!share && (share.rev || 0) > (s.lastRev || 0),
        title: share?.title || '（分享已删除）',
        owner: share ? userPublic(loadDb().users.find((u) => u.id === share.ownerId)) : null,
        url: `/comic-vault/drive/s/${s.shareToken}`,
      };
    });
    res.json({ subscriptions: list });
  });

  /** 标记订阅已读（同步 lastRev） */
  router.post('/subscriptions/:id/read', requireUser, (req, res) => {
    const d = readDrive();
    const sub = d.subscriptions.find((s) => s.id === req.params.id && s.userId === req.user.id);
    if (!sub) return res.status(404).json({ error: '订阅不存在' });
    const share = d.shares.find((x) => x.token === sub.shareToken);
    sub.lastRev = share?.rev || sub.lastRev;
    writeDrive();
    res.json({ ok: true });
  });

  /** 把书架里的书导出成指定格式放进网盘，并一键生成网盘分享（返回可直接转存/下载的链接） */
  router.post('/export-share', requireUser, async (req, res) => {
    const comic = getComic(String(req.body?.comicId || ''));
    if (!comic) return res.status(404).json({ error: '漫画不存在' });
    const ownerId = String(comic.ownerId || '');
    if (ownerId !== req.user.id) return res.status(403).json({ error: '只能分享自己的书' });
    const format = ['cbz', 'zip', 'pdf', 'epub'].includes(String(req.body?.format || '').toLowerCase())
      ? String(req.body.format).toLowerCase() : 'cbz';
    let chapters = comic.chapters || [];
    const chaptersRaw = req.body?.chapterIds;
    if (Array.isArray(chaptersRaw) && chaptersRaw.length) {
      const set = new Set(chaptersRaw.map(String));
      chapters = chapters.filter((c) => set.has(c.id));
    }
    if (!chapters.length) return res.status(400).json({ error: '没有可导出的章节' });
    const baseName = safeName(String(req.body?.name || '').trim() || comic.title, 'comic');
    const fileName = `${baseName}.${format}`;
    const stored = `d_${nanoid(16)}.${format}`;
    const out = path.join(DRIVE_DIR, stored);
    // 造一个可写流 + setHeader 的假 res，让 exporters 把字节写进网盘文件而不是 HTTP 响应
    const sink = fs.createWriteStream(out);
    const fakeRes = { setHeader() {}, pipe: sink.pipe.bind(sink), writable: true,
      write: sink.write.bind(sink), end: sink.end.bind(sink), on: sink.on.bind(sink), once: sink.once.bind(sink),
      emit: sink.emit.bind(sink), removeListener: sink.removeListener.bind(sink) };
    const done = new Promise((resolve, reject) => { sink.on('close', resolve); sink.on('error', reject); });
    try {
      if (format === 'pdf') await exportPdf(fakeRes, { comic, chapters, filename: baseName });
      else if (format === 'epub') await exportEpub(fakeRes, { comic, chapters, filename: baseName });
      else await exportArchive(fakeRes, { comic, chapters, format: format === 'zip' ? 'zip' : 'cbz', filename: baseName });
      await done;
    } catch (e) {
      await fsp.rm(out, { force: true }).catch(() => {});
      return res.status(500).json({ error: '导出失败：' + (e?.message || e) });
    }
    const stat = await fsp.stat(out);
    const d = readDrive();
    const folderId = req.body?.folderId || null;
    if (folderId && !folderBelongsTo(d, folderId, req.user.id)) return res.status(400).json({ error: '目标文件夹不存在' });
    const rec = {
      id: newId('df'), ownerId: req.user.id, folderId: folderId || null,
      name: fileName, size: stat.size, mime: format === 'pdf' ? 'application/pdf' : 'application/octet-stream',
      ext: format, stored, createdAt: Date.now(),
    };
    d.files.push(rec);
    // 一键生成网盘分享（密码可选）
    const token = nanoid(14);
    const share = {
      token, ownerId: req.user.id, createdAt: Date.now(), rev: 1,
      title: fileName, fileIds: [rec.id], allowDownload: req.body?.allowDownload !== false, expiresAt: null,
    };
    if (req.body?.password) share.passwordHash = hashPwd(String(req.body.password));
    d.shares.push(share);
    writeDrive();
    res.json({
      file: { ...rec, downloadUrl: `/api/drive/download/${rec.id}` },
      shareToken: token, shareUrl: `/comic-vault/drive/s/${token}`,
      hasPassword: !!share.passwordHash,
    });
  });

  /** 批量压缩：把多个网盘文件打包成 zip 放回网盘（不依赖前端下载） */
  router.post('/zip', requireUser, async (req, res) => {
    const d = readDrive();
    const ids = Array.isArray(req.body?.fileIds) ? req.body.fileIds : [];
    const files = ids.map((id) => d.files.find((f) => f.id === id && f.ownerId === req.user.id)).filter(Boolean);
    if (!files.length) return res.status(400).json({ error: '请先选择要压缩的文件' });
    const folderId = req.body?.folderId || null;
    if (folderId && !folderBelongsTo(d, folderId, req.user.id)) return res.status(400).json({ error: '目标文件夹不存在' });
    const name = safeName(String(req.body?.name || '').trim() || '打包.zip').replace(/\.zip$/i, '') + '.zip';
    const stored = `d_${nanoid(16)}.zip`;
    const out = path.join(DRIVE_DIR, stored);
    try {
      const archiver = (await import('archiver')).default;
      await new Promise((resolve, reject) => {
        const output = fs.createWriteStream(out);
        const zip = archiver('zip', { zlib: { level: 6 } });
        output.on('close', resolve);
        output.on('error', reject);
        zip.on('error', reject);
        zip.pipe(output);
        const used = new Set();
        for (const f of files) {
          let nm = f.name;
          if (used.has(nm)) nm = `${Date.now()}_${nm}`;
          used.add(nm);
          zip.file(path.join(DRIVE_DIR, f.stored), { name: nm });
        }
        void zip.finalize();
      });
      const stat = await fsp.stat(out);
      const rec = {
        id: newId('df'), ownerId: req.user.id, folderId: folderId || null,
        name, size: stat.size, mime: 'application/zip', ext: 'zip', stored, createdAt: Date.now(),
      };
      d.files.push(rec);
      writeDrive();
      res.json({ file: { ...rec, downloadUrl: `/api/drive/download/${rec.id}` } });
    } catch (e) {
      await fsp.rm(out, { force: true }).catch(() => {});
      res.status(500).json({ error: '压缩失败：' + (e?.message || e) });
    }
  });

  /** 解压：把 zip/cbz/rar/7z/cbr 等归档解出的文件放进网盘（当前目录或指定文件夹） */
  router.post('/unzip/:id', requireUser, async (req, res) => {
    const d = readDrive();
    const f = d.files.find((x) => x.id === req.params.id && x.ownerId === req.user.id);
    if (!f) return res.status(404).json({ error: '文件不存在' });
    if (!/\.(zip|cbz|rar|cbr|7z|cb7|tar|gz|tgz)$/i.test(f.name)) {
      return res.status(400).json({ error: '这个文件不是可解压的压缩包' });
    }
    const folderId = req.body?.folderId || null;
    if (folderId && !folderBelongsTo(d, folderId, req.user.id)) return res.status(400).json({ error: '目标文件夹不存在' });
    const tmp = path.join(DRIVE_DIR, `_unzip_${nanoid(10)}`);
    await fsp.mkdir(tmp, { recursive: true });
    const added = [];
    try {
      await extractWith7z(path.join(DRIVE_DIR, f.stored), tmp);
      const ALLOWED = new Set(['jpg','jpeg','png','webp','gif','bmp','svg','avif','mp4','webm','mkv','avi','mov','mp3','m4a','wav','pdf','txt','md','epub','cbz','zip','json','srt','ass']);
      async function walk(dir, prefix) {
        const entries = await fsp.readdir(dir, { withFileTypes: true });
        for (const ent of entries) {
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) { await walk(full, prefix ? `${prefix}/${ent.name}` : ent.name); continue; }
          if (!ent.isFile()) continue;
          const ext = path.extname(ent.name).slice(1).toLowerCase();
          if (!ALLOWED.has(ext)) continue;
          const stat = await fsp.stat(full);
          if (stat.size > 500 * 1024 * 1024) continue;
          const stored = `d_${nanoid(16)}.${ext}`;
          await fsp.copyFile(full, path.join(DRIVE_DIR, stored));
          const rec = {
            id: newId('df'), ownerId: req.user.id, folderId: folderId || null,
            name: safeName(prefix ? `${prefix}/${ent.name}` : ent.name),
            size: stat.size, mime: '', ext, stored, createdAt: Date.now(),
          };
          d.files.push(rec);
          added.push({ ...rec, downloadUrl: `/api/drive/download/${rec.id}` });
        }
      }
      await walk(tmp, '');
      writeDrive();
      if (!added.length) return res.status(400).json({ error: '压缩包里没有可导入的文件' });
      res.json({ files: added, count: added.length });
    } catch (e) {
      res.status(500).json({ error: '解压失败：' + (e?.message || e) });
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  });

  /** 内联预览：图片/PDF/文本/音视频走 Range，供网盘内直接打开（下载仍走 /download） */
  router.get('/preview/:id', (req, res) => {
    const d = readDrive();
    const f = d.files.find((x) => x.id === req.params.id);
    if (!f) return res.status(404).json({ error: '文件不存在' });
    const own = req.user && f.ownerId === req.user.id;
    const viaShare = d.shares.some((s) => s.fileIds.includes(f.id) && s.allowDownload !== false && shareOk(s, req));
    if (!own && !viaShare) return res.status(403).json({ error: '无权预览此文件' });
    const full = path.join(DRIVE_DIR, f.stored);
    const previewable = /^(image\/|video\/|audio\/|application\/pdf$|text\/)/.test(f.mime || '')
      || /\.(jpg|jpeg|png|webp|gif|bmp|svg|avif|mp4|webm|mp3|m4a|wav|pdf|txt|md|json)$/i.test(f.name);
    if (!previewable) return res.status(415).json({ error: '这个文件类型不支持在线预览' });
    res.setHeader('Content-Type', f.mime || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.sendFile(full, (err) => { if (err && !res.headersSent) res.status(404).end('文件已丢失'); });
  });

  /** 文件下载：需登录（本人文件）或分享 token 校验；走分享时校验 allowDownload */
  router.get('/download/:id', (req, res) => {
    const d = readDrive();
    const f = d.files.find((x) => x.id === req.params.id);
    if (!f) return res.status(404).json({ error: '文件不存在' });
    // 本人文件直接下载
    const own = req.user && f.ownerId === req.user.id;
    // 或命中某个包含该文件且允许下载的分享
    const viaShare = d.shares.some((s) => s.fileIds.includes(f.id)
      && s.allowDownload !== false && shareOk(s, req));
    if (!own && !viaShare) return res.status(403).json({ error: '无权下载此文件' });
    const full = path.join(DRIVE_DIR, f.stored);
    res.setHeader('Content-Type', f.mime || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName(f.name))}`);
    res.sendFile(full, (err) => { if (err && !res.headersSent) res.status(404).end('文件已丢失'); });
  });

  app.use('/api/drive', router);
}

export const __driveTest = { readDrive, emptyDrive, shareOk, hashPwd, notifySubscribers, DRIVE_DIR, DRIVE_FILE };

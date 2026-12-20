import { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { Icon } from './Icon';
import { QrCode, qrExportDataUrl, QR_EXPORT_SIZES, QR_EXPORT_FORMATS, type QrExportSize, type QrExportFormat } from './QrCode';
import { api, shareLandingUrl, drive } from '../lib/api';
import type { Chapter, ComicSummary, ShareLog } from '../types';
import { copyText, formatDate } from '../lib/util';
import { useErrorToast, useToast } from './Toasts';

export function ShareDialog({
  comic,
  chapters = [],
  onClose,
  onChanged,
}: {
  comic: ComicSummary;
  chapters?: Chapter[];
  onClose: () => void;
  onChanged: (share: ComicSummary['share']) => void;
}) {
  const toast = useToast();
  const errorToast = useErrorToast();
  const [enabled, setEnabled] = useState(comic.share?.enabled ?? false);
  const [allowDownload, setAllowDownload] = useState(comic.share?.allowDownload ?? true);
  // 是否允许访客切换 AI 译文：默认关闭（隐私/版权保守）
  const [shareTranslations, setShareTranslations] = useState(comic.share?.shareTranslations ?? false);
  const [password, setPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [expires, setExpires] = useState('0');
  const [saving, setSaving] = useState(false);
  const [share, setShare] = useState(comic.share);
  const [tab, setTab] = useState<'link' | 'chapters' | 'logs'>('link');
  const [scope, setScope] = useState<'all' | 'part'>(
    comic.share?.chapterIds?.length ? 'part' : 'all',
  );
  const [selected, setSelected] = useState<string[]>(() =>
    comic.share?.chapterIds?.length ? comic.share.chapterIds : [],
  );
  const [logs, setLogs] = useState<ShareLog[]>([]);
  const [logsLoaded, setLogsLoaded] = useState(false);
  /* 二维码导出参数：尺寸 × 格式（有的平台限制图片大小） */
  const [qrSize, setQrSize] = useState<QrExportSize>(512);
  const [qrFormat, setQrFormat] = useState<QrExportFormat>('png');
  /* 网盘分享（v133）：导出成文件 → 网盘链接，可选格式/密码 */
  const [driveShareOpen, setDriveShareOpen] = useState(false);
  const [driveFormat, setDriveFormat] = useState('cbz');
  const [drivePwd, setDrivePwd] = useState('');
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveLink, setDriveLink] = useState('');

  async function submitDriveShare() {
    setDriveBusy(true);
    setDriveLink('');
    try {
      const r = await drive.exportToDrive({
        comicId: comic.id, format: driveFormat,
        chapterIds: scope === 'part' ? selected : undefined,
        password: drivePwd || undefined,
      });
      let url = '';
      try { url = drive.sharePageUrl(r.shareToken); } catch { url = r.shareUrl; }
      setDriveLink(url);
      await copyText(url).catch(() => {});
      toast('网盘链接已生成并复制');
    } catch (e) { errorToast(e, '生成网盘分享失败'); }
    finally { setDriveBusy(false); }
  }

  useEffect(() => {
    if (comic.share?.expiresAt) {
      const days = Math.ceil((comic.share.expiresAt - Date.now()) / 86400000);
      setExpires(days > 0 ? String(Math.min(days, 365)) : '0');
    }
  }, [comic.share]);

  /**
   * 分享链接必须是「HTTP 200 且服务端能渲染落地页」的地址，才能被二维码 / 微信 /
   * 浏览器直接打开、在线阅读并下载。
   *
   * 历史 bug：拼成 origin + /s/token，在 GitHub Pages 项目站点下少了 /comic-vault/
   * 前缀，直接落到 GitHub 默认 404；即使补齐前缀，/comic-vault/s/token 也是
   * 404.html 兜底的深链，HTTP 状态码仍是 404，扫码和预览一律判定失败。
   * GitHub Pages 是纯静态托管，这类深链的 404 状态码前端无法根治。
   *
   * 主链接改为指向固定后端同源入口（真实 Express + SPA fallback，任意路径都返回
   * 200 并渲染分享落地页，自带网关凭据，别人点开即可看/下载），这是最稳的一条。
   * 另附 GitHub Pages 入口 + ?s=token（静态 200）作为干净备用链接。
   */
  const link = share?.token ? shareLandingUrl(share.token) : '';
  const PUBLIC_SITE = 'https://gugujungu05-sketch.github.io/comic-vault/';
  const githubLink = share?.token ? `${PUBLIC_SITE}?s=${encodeURIComponent(share.token)}` : '';

  async function loadLogs() {
    try {
      const res = await api.shareLogs(comic.id);
      setLogs(res.logs);
      setLogsLoaded(true);
    } catch (err) {
      errorToast(err, '读取访问记录失败');
    }
  }

  useEffect(() => {
    if (tab === 'logs' && !logsLoaded) loadLogs();
  }, [tab, logsLoaded]);

  async function save(next?: Partial<{ enabled: boolean }>, opts?: { close?: boolean }) {
    setSaving(true);
    try {
      const updated = await api.setShare(comic.id, {
        enabled: next?.enabled ?? enabled,
        allowDownload,
        shareTranslations,
        password: clearPassword ? '' : password || undefined,
        expiresInDays: Number(expires),
        chapterIds: scope === 'all' ? [] : selected,
      });
      setShare(updated);
      onChanged(updated);
      setPassword('');
      setClearPassword(false);
      setLogsLoaded(false);
      toast('分享设置已保存');
      if (opts?.close) onClose();
    } catch (err) {
      errorToast(err, '保存失败');
    } finally {
      setSaving(false);
    }
  }

  async function copy() {
    if (!link) return;
    const ok = await copyText(link);
    toast(ok ? '链接已复制' : '复制失败，请手动选择复制', ok ? 'ok' : 'err');
  }

  async function copyGithub() {
    if (!githubLink) return;
    const ok = await copyText(githubLink);
    toast(ok ? '备用链接已复制' : '复制失败，请手动选择复制', ok ? 'ok' : 'err');
  }

  async function revoke() {
    if (!confirm('吊销后旧链接将立即失效，并生成一条新链接。继续？')) return;
    try {
      const updated = await api.rotateShare(comic.id);
      setShare(updated);
      onChanged(updated);
      setLogsLoaded(false);
      toast('已吊销旧链接并生成新链接');
    } catch (err) {
      errorToast(err, '吊销失败');
    }
  }

  async function clearLogs() {
    try {
      await api.clearShareLogs(comic.id);
      setLogs([]);
      toast('访问记录已清空');
    } catch (err) {
      errorToast(err, '清空失败');
    }
  }

  async function downloadQr() {
    const img = document.getElementById('cv-share-qr') as HTMLImageElement | null;
    if (!img?.src && !link) { toast('二维码还在生成中，请稍后再试', 'err'); return; }
    const ext = qrFormat === 'png' ? 'png' : 'jpg';
    const name = `${comic.title}-分享二维码-${qrSize}px.${ext}`.replace(/[\\/:*?"<>|]/g, '_');
    try {
      /* 按所选尺寸/格式重新生成导出图（比直接抓预览图更可控），
         再走 blob URL 触发下载——某些内嵌 WebView 对 data URL 的 download 无反应 */
      const data = await qrExportDataUrl(link, qrSize, qrFormat);
      const blob = await (await fetch(data)).blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast('二维码已保存（静区与纠错已保证可扫描）', 'ok');
    } catch {
      toast('保存失败，请重试', 'err');
    }
  }

  /** 直接把二维码图片写进剪贴板，方便粘贴到微信 / QQ；不支持时回退为图片地址 */
  async function copyQr() {
    const img = document.getElementById('cv-share-qr') as HTMLImageElement | null;
    if (!img?.src) return;
    try {
      const blob = await (await fetch(img.src)).blob();
      const Ctor = (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
      if (!Ctor || !navigator.clipboard?.write) throw new Error('unsupported');
      await navigator.clipboard.write([new Ctor({ 'image/png': blob })]);
      toast('二维码已复制，可直接粘贴', 'ok');
    } catch {
      const ok = await copyText(img.src);
      toast(ok ? '已复制二维码图片地址' : '当前环境不支持复制图片，请点「保存二维码」', ok ? 'ok' : 'err');
    }
  }

  const selectedCount = scope === 'all' ? chapters.length : selected.length;
  const selectedPages =
    scope === 'all'
      ? chapters.reduce((n, c) => n + c.pages.length, 0)
      : chapters.filter((c) => selected.includes(c.id)).reduce((n, c) => n + c.pages.length, 0);

  return (
    <>
    <Modal
      title="分享漫画"
      icon={<Icon name="share" />}
      onClose={onClose}
      width={640}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            关闭
          </button>
          {share?.token && (
            <button className="btn danger ghost" onClick={revoke}>
              <Icon name="refresh" size={14} /> 吊销旧链接
            </button>
          )}
          <button className="btn primary" onClick={() => save(undefined, { close: true })} disabled={saving}>
            {saving ? '保存中…' : '保存设置'}
          </button>
        </>
      }
    >
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <div style={{ fontWeight: 700 }}>开启分享链接</div>
          <div style={{ color: 'var(--muted)', fontSize: 12 }}>
            任何人打开链接都能在线阅读，无需登录
          </div>
        </div>
        <button
          className={`switch ${enabled ? 'on' : ''}`}
          onClick={() => {
            const v = !enabled;
            setEnabled(v);
            save({ enabled: v });
          }}
          aria-label="开启分享"
        >
          <span className="knob" />
        </button>
      </div>

      {/* v120：书架分享两种形式——① 在线阅读分享（本弹窗，token 链接）；② 文件网盘分享（跳网盘，可转存/下载/订阅） */}
      <div className="share-form-row">
        <span className="share-form-label">分享形式</span>
        <span className="share-form-chip active"><Icon name="link" size={13} /> ① 在线阅读分享</span>
        <button className="share-form-chip" onClick={() => setDriveShareOpen(true)}>
          <Icon name="folder" size={13} /> ② 文件网盘分享 <Icon name="right" size={12} />
        </button>
      </div>
      <p className="muted sm-text" style={{ margin: '4px 0 8px' }}>
        形式一：别人点链接在线阅读本书（可在下方设置范围/密码/下载）。形式二：把书导出成文件直接生成网盘链接（可选格式/密码，别人可转存或下载）。
      </p>

      <div className="row" style={{ gap: 6, marginTop: 4 }}>
        {(
          (chapters.length
            ? [
                ['link', '链接与二维码'],
                ['chapters', '分享范围'],
                ['logs', '访问记录'],
              ]
            : [
                ['link', '链接与二维码'],
                ['logs', '访问记录'],
              ]) as [typeof tab, string][]
        ).map(([k, label]) => (
          <button key={k} className={`chip ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)} type="button">
            {label}
          </button>
        ))}
      </div>

      {tab === 'link' && (
        <>
          {share?.token ? (
            <>
              <div className="share-box">
                <Icon name="link" size={16} />
                <span className="url">{link}</span>
                <button className="btn sm" onClick={copy}>
                  <Icon name="copy" size={14} /> 复制
                </button>
                <a className="btn sm" href={link} target="_blank" rel="noreferrer">
                  <Icon name="eye" size={14} /> 打开
                </a>
              </div>
              <div className="row" style={{ gap: 6, marginTop: 6, alignItems: 'center' }}>
                <span style={{ color: 'var(--muted)', fontSize: 12 }}>备用（GitHub 入口）：</span>
                <button className="btn sm ghost" onClick={copyGithub} title={githubLink}>
                  <Icon name="copy" size={13} /> 复制备用链接
                </button>
                <a className="btn sm ghost" href={githubLink} target="_blank" rel="noreferrer">
                  <Icon name="eye" size={13} /> 打开
                </a>
              </div>
              <div style={{ color: 'var(--muted)', fontSize: 11.5, lineHeight: 1.7, marginTop: 6 }}>
                主链接与二维码指向常驻服务器，别人点开即可在线阅读、下载，无需登录；
                网址里带一段访问凭据属正常现象。备用链接用于只需静态页面时。
              </div>
              {!enabled && (
                <div style={{ color: 'var(--warn)', fontSize: 12 }}>当前分享已关闭，链接暂时无法访问。</div>
              )}

              <div className="row" style={{ gap: 16, alignItems: 'flex-start' }}>
                <div>
                  <QrCode text={link} size={148} id="cv-share-qr" />
                  <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                    <button className="btn sm ghost" onClick={downloadQr}>
                      <Icon name="download" size={13} /> 保存二维码
                    </button>
                    <button className="btn sm ghost" onClick={copyQr}>
                      <Icon name="copy" size={13} /> 复制二维码
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                    <select
                      id="cv-qr-size"
                      className="select"
                      style={{ fontSize: 12, padding: '4px 8px' }}
                      value={qrSize}
                      onChange={(e) => setQrSize(Number(e.target.value) as QrExportSize)}
                      title="导出尺寸"
                    >
                      {QR_EXPORT_SIZES.map((s) => (
                        <option key={s.value} value={s.value}>{s.label}</option>
                      ))}
                    </select>
                    <select
                      id="cv-qr-fmt"
                      className="select"
                      style={{ fontSize: 12, padding: '4px 8px' }}
                      value={qrFormat}
                      onChange={(e) => setQrFormat(e.target.value as QrExportFormat)}
                      title="导出格式（平台限制图片大小时选 JPG 轻量）"
                    >
                      {QR_EXPORT_FORMATS.map((s) => (
                        <option key={s.value} value={s.value}>{s.label}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.9 }}>
                  <div>
                    已被访问 <b style={{ color: 'var(--text)' }}>{share.views || 0}</b> 次
                  </div>
                  <div>
                    {share.expiresAt
                      ? `有效期至 ${new Date(share.expiresAt).toLocaleString('zh-CN')}`
                      : '长期有效'}
                  </div>
                  <div>{share.hasPassword ? '需要访问密码' : '无访问密码'}</div>
                  <div>
                    分享范围：
                    {selectedCount === chapters.length || !chapters.length
                      ? '整本'
                      : `${selectedCount} / ${chapters.length} 话`}
                    （{selectedPages} 页）
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>
              还没有分享链接，打开上方开关即可生成。
            </div>
          )}

          <div className="grid-2">
            <div className="field">
              <label>有效期</label>
              <select className="select" value={expires} onChange={(e) => setExpires(e.target.value)}>
                <option value="0">长期有效</option>
                <option value="1">1 天</option>
                <option value="7">7 天</option>
                <option value="30">30 天</option>
                <option value="90">90 天</option>
              </select>
            </div>
            <div className="field">
              <label>访问密码（可选）</label>
              <input
                className="input"
                type="text"
                placeholder={share?.hasPassword ? '已设置，留空表示不变' : '留空表示无需密码'}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setClearPassword(false);
                }}
              />
            </div>
          </div>

          {share?.hasPassword && (
            <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => { setClearPassword(true); setPassword(''); }}>
              清除已设置的密码
            </button>
          )}

          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <div style={{ fontWeight: 700 }}>允许访客下载</div>
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                关闭后访客只能在线阅读，无法导出 CBZ / ZIP / PDF / EPUB
              </div>
            </div>
            <button className={`switch ${allowDownload ? 'on' : ''}`} onClick={() => setAllowDownload(!allowDownload)} aria-label="允许下载">
              <span className="knob" />
            </button>
          </div>

          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <div style={{ fontWeight: 700 }}>允许访客切换 AI 译文</div>
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                开启后，访客可在阅读器里把生肉页切换成你已翻译的中文；
                缺译文的页会现场调用 AI 翻译（消耗服务端额度，可能较慢）
              </div>
            </div>
            <button className={`switch ${shareTranslations ? 'on' : ''}`} onClick={() => setShareTranslations(!shareTranslations)} aria-label="允许访客切换译文">
              <span className="knob" />
            </button>
          </div>
        </>
      )}

      {tab === 'chapters' && (
        <>
          <div style={{ color: 'var(--muted)', fontSize: 12 }}>
            默认分享整本。也可以只挑选几话生成「试读链接」，访客只能看到被选中的章节。
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              className={`chip ${scope === 'all' ? 'active' : ''}`}
              onClick={() => setScope('all')}
              type="button"
            >
              整本（{chapters.length} 话）
            </button>
            <button
              className={`chip ${scope === 'part' ? 'active' : ''}`}
              onClick={() => {
                setScope('part');
                if (!selected.length) setSelected(chapters.slice(0, 1).map((c) => c.id));
              }}
              type="button"
            >
              指定章节
            </button>
            {scope === 'part' && (
              <>
                <button className="btn sm ghost" onClick={() => setSelected(chapters.map((c) => c.id))}>
                  全选
                </button>
                <button className="btn sm ghost" onClick={() => setSelected([])}>
                  清空
                </button>
              </>
            )}
          </div>

          {scope === 'part' && (
            <div className="file-list">
              {chapters.map((c) => (
                <div className="li" key={c.id}>
                  <button
                    className={`chip ${selected.includes(c.id) ? 'active' : ''}`}
                    onClick={() =>
                      setSelected((prev) =>
                        prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id],
                      )
                    }
                    type="button"
                  >
                    <Icon name={selected.includes(c.id) ? 'check' : 'plus'} size={12} />
                  </button>
                  <span className="grow">{c.title}</span>
                  <span style={{ color: 'var(--muted)' }}>{c.pages.length} 页</span>
                </div>
              ))}
            </div>
          )}

          <button className="btn primary" onClick={() => save()} disabled={saving}>
            {saving ? '保存中…' : `保存分享范围（${selectedCount} 话）`}
          </button>
        </>
      )}

      {tab === 'logs' && (
        <>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span style={{ color: 'var(--muted)', fontSize: 12 }}>
              同一访客合并为一条，显示访问次数、时间与最近阅读位置
            </span>
            <div className="row" style={{ gap: 6 }}>
              <button className="btn sm ghost" onClick={loadLogs}>
                <Icon name="refresh" size={13} /> 刷新
              </button>
              <button className="btn sm ghost" onClick={clearLogs}>
                <Icon name="trash" size={13} /> 清空
              </button>
            </div>
          </div>
          {!logs.length ? (
            <div className="empty" style={{ padding: 18, color: 'var(--muted)', fontSize: 13 }}>
              暂无访问记录
            </div>
          ) : (
            <div className="file-list">
              {logs.map((l, i) => (
                <div className="li" key={`${l.ts}-${i}`}>
                  <span className={`chip ${l.event.startsWith('download') ? 'active' : ''}`}>
                    {l.event.startsWith('download')
                      ? `下载 ${l.event.split(':')[1]?.toUpperCase() || ''}`
                      : l.event === 'read' ? '阅读' : '访问'}
                  </span>
                  <span className="grow" style={{ fontSize: 12, minWidth: 0 }}>
                    <div>{formatDate(l.ts)}{l.visits ? ` · 第 ${l.visits} 次访问` : ''}</div>
                    {l.position ? (
                      <div style={{ color: 'var(--accent)', marginTop: 2 }}>
                        读到 {l.position}{l.chapterTitle ? ` · ${l.chapterTitle}` : ''}
                      </div>
                    ) : null}
                  </span>
                  <span style={{ color: 'var(--muted)', fontSize: 12 }}>{l.ip || '未知来源'}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Modal>

    {/* v133：文件网盘分享 —— 导出成文件 + 直接出网盘链接 */}
    {driveShareOpen && (
      <Modal title="文件网盘分享" icon={<Icon name="folder" size={16} />} onClose={() => { setDriveShareOpen(false); setDriveLink(''); }}
        footer={<div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
          {driveLink && <button className="btn" onClick={() => void copyText(driveLink).then(() => toast('链接已复制'))}><Icon name="copy" size={14} /> 复制链接</button>}
          <button className="btn primary" disabled={driveBusy} onClick={() => void submitDriveShare()}>
            {driveBusy ? '生成中…' : driveLink ? '重新生成' : '生成网盘链接'}
          </button>
        </div>}>
        <p className="muted sm-text" style={{ marginTop: 0 }}>
          把这本书导出成文件存进你的网盘，并直接生成网盘分享链接。别人打开可转存到自己的网盘或直接下载，无需跳到网盘页手动操作。
        </p>
        <div className="prop-field">
          <span className="prop-label">文件格式</span>
          <select className="input" value={driveFormat} onChange={(e) => setDriveFormat(e.target.value)} style={{ width: '100%' }}>
            <option value="cbz">CBZ（漫画，带 ComicInfo 元数据）</option>
            <option value="zip">ZIP（通用压缩包）</option>
            <option value="pdf">PDF（适合打印/平板）</option>
            <option value="epub">EPUB（电子书排版）</option>
          </select>
        </div>
        <div className="prop-field">
          <span className="prop-label">访问密码（留空则公开，无需密码）</span>
          <input className="input" value={drivePwd} onChange={(e) => setDrivePwd(e.target.value)} placeholder="不填则任何人可打开" style={{ width: '100%' }} />
        </div>
        {scope === 'part' && selected.length > 0 && (
          <p className="muted sm-text">将导出已选的 {selected.length} 话（与主分享的「分享范围」一致）。</p>
        )}
        {driveLink && (
          <div className="auth-hint" style={{ marginTop: 10, wordBreak: 'break-all' }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>✓ 网盘链接已生成并复制：</div>
            <a href={driveLink} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>{driveLink}</a>
          </div>
        )}
      </Modal>
    )}
    </>
  );
}

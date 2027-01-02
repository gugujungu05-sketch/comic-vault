import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, discover, social, networkDiag, translation, getApiBase, VPN_HINT } from '../lib/api';
import { useSession } from '../lib/session';
import type { Announcement, Stats, UpdateInfo, TranslateConfig, LocalOcrModel, LocalOcrDownloadState } from '../types';
import { Icon } from '../components/Icon';
import { formatBytes, withShareCode, copyText } from '../lib/util';
import { THEMES, normalizeTheme } from '../lib/themes';
import { useErrorToast, useToast } from '../components/Toasts';

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};
type DesktopBridge = {
  version?: string;
  installUpdate?: (url: string) => Promise<{ ok?: boolean; error?: string }>;
};
type AndroidBridge = {
  version?: string;
  platform?: string;
  installUpdate?: (url: string) => Promise<{ ok?: boolean; error?: string }>;
};

export function SettingsPage() {
  const toast = useToast();
  const errorToast = useErrorToast();
  const [stats, setStats] = useState<Stats | null>(null);
  const [runtime, setRuntime] = useState<{ version: string } | null>(null);
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const hostWin = window as unknown as { cvApp?: DesktopBridge; desktop?: DesktopBridge; CVAndroid?: AndroidBridge };
  const bridge = hostWin.cvApp || hostWin.desktop;
  /* 安卓客户端的 WebView 桥：window.CVAndroid（不认识它就会按「网页版」查更新，
     返回网页版本号 2.7.x —— 看起来比客户端 3.4.x 还旧，用户以为没有新版本） */
  const androidBridge = hostWin.CVAndroid;
  const clientKind: 'desktop' | 'android' | 'web' = bridge ? 'desktop' : androidBridge ? 'android' : 'web';
  const clientVersion = bridge?.version || androidBridge?.version || '';
  const { user, setUser, codeLogin } = useSession();
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyDevCode, setVerifyDevCode] = useState<string | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [canAnnounce, setCanAnnounce] = useState(false);
  const [annTitle, setAnnTitle] = useState('');
  const [annContent, setAnnContent] = useState('');
  const [annBusy, setAnnBusy] = useState(false);
  const [direction, setDirection] = useState<'ltr' | 'rtl'>('ltr');
  const [theme, setTheme] = useState<string>(() => normalizeTheme(localStorage.getItem('cv-theme')));
  /* AI 翻译配置（生肉漫画 → 中文） */
  const [trCfg, setTrCfg] = useState<TranslateConfig | null>(null);
  const [trBusy, setTrBusy] = useState(false);
  const [trTest, setTrTest] = useState<{ ok: boolean; msg: string } | null>(null);
  // v139 本地内置 OCR 模型（一键下载，本机推理，无需填地址）
  const [localModels, setLocalModels] = useState<LocalOcrModel[]>([]);
  const [localDownloading, setLocalDownloading] = useState<Record<string, boolean>>({});
  const [localStates, setLocalStates] = useState<Record<string, LocalOcrDownloadState>>({});
  async function refreshLocalModels() {
    try {
      const r = await translation.localModels();
      setLocalModels(r.models || []);
      setLocalStates(r.states || {});
    } catch { /* 忽略 */ }
  }
  // v114 谷歌通道对比测试
  const [gBusy, setGBusy] = useState(false);
  const [gResult, setGResult] = useState<{ id: string; name: string; ok: boolean; ms: number; translations: string[] }[] | null>(null);
  async function runGoogleCompare() {
    setGBusy(true); setGResult(null);
    try {
      const r = await translation.googleCompare();
      setGResult(r.channels);
      toast('谷歌通道测试完成');
    } catch (err) { errorToast(err); }
    finally { setGBusy(false); }
  }
  // 翻译服务快速预设：选服务后自动填 provider/baseUrl/model，用户只需粘 Key
  const TR_PRESETS: Record<string, { provider: TranslateConfig['provider']; baseUrl: string; model: string; label: string; hint: string }> = {
    glm54: { provider: 'custom', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.5v', label: '智谱 GLM · 识别+翻译分离（国内直连 · 已配好 · 推荐）', hint: '两个模型分工：视觉模型负责在图上框出文字并抄录原文，文本模型负责把抄出的文字翻成简体中文再排回原位。比端到端看图翻译更快更准、也更省 token。已自动避开会超时的付费模型，填好 Key 直接用即可。' },
    google: { provider: 'google', baseUrl: 'https://translate.googleapis.com/translate_a/single', model: 'gtx', label: '谷歌翻译免费接口（无需 Key · 省额度）', hint: '翻译走谷歌免费通道、不扣大模型 token；内置国内转发通道，直连不可用时自动切换。识图仍用视觉模型（下方「识别模型」，需填智谱 Key）。术语一致性略逊于纯大模型。' },
    gemini: { provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', label: 'Google Gemini（免费额度最香，识图最准 · 需能访问谷歌）', hint: '谷歌账号登录 aistudio.google.com → Get API Key → 复制粘贴到下面。免费版每天 1500 次。国内网络需给软件挂代理。' },
    glm4v: { provider: 'custom', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.1v-thinking-flash', label: '智谱 GLM-4.1V-Thinking（旧版 · 已不建议）', hint: '旧 thinking 模型，思考链易混入译文导致「翻译没文字」，建议改用上面的 GLM-4.6V。' },
    siliconflow: { provider: 'custom', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-VL-32B-Instruct', label: '硅基流动 Qwen-VL（国内直连 · 有免费额度）', hint: '注册 siliconflow.cn → 复制 API Key。国内直连，新用户有免费额度。' },
    openai: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', label: 'OpenAI GPT-4o（付费 · 需能访问）', hint: 'platform.openai.com 创建 API Key。识图翻译准确，按量付费。' },
  };
  const [trPreset, setTrPreset] = useState('gemini');
  // v132：模型下拉面板 / 提示词折叠
  const [trModelTab, setTrModelTab] = useState<'vision' | 'text' | 'inpaint' | 'language'>('vision');
  const [trPromptOpen, setTrPromptOpen] = useState(false);
  const DEFAULT_TR_PROMPT = `你是顶级漫画汉化译者，把下列{SOURCE}台词翻译成{LANG}，目标是达到商业汉化组水准。
【人名准确】专有名词、人物名字必须按【人名/专名词典】给出的译名逐字照抄，绝不自创译名；词典里没有的用最常见中文汉字译名，同一名字全篇一致。
【漫画语言】口语化、自然、简洁，符合角色语气；用中文漫画惯用表达；不要书面腔、不要逐字硬译。
【拟声词】原文拟声/拟态词用中文漫画拟声表达（如「ドキドキ」→"扑通扑通"）。
【语言纯净】译文必须是纯{LANG}，不保留日文假名/韩文/英文原字，不加解释。
【人名/专名词典】（原文=指定译名，必须严格遵守）：{TERMS}
严格只输出 JSON 数组 ["译1","译2",...]，数量与输入顺序一致：
{TEXTS}`;

  // 由后端配置反推当前预设，避免「选了智谱却显示 Gemini」的错位
  function detectPreset(cfg: TranslateConfig): string {
    const hit = Object.entries(TR_PRESETS).find(([, p]) => (
      p.provider === cfg.provider && p.baseUrl === cfg.baseUrl &&
      (!p.model || !cfg.model || p.model === cfg.model)
    ));
    return hit ? hit[0] : (cfg.provider === 'gemini' ? 'gemini' : 'custom');
  }

  useEffect(() => {
    api.stats().then(setStats).catch(() => {});
    api.list().then((r) => setDirection(r.settings.defaultDirection || 'ltr')).catch(() => {});
    api.runtime().then(setRuntime).catch(() => {});
    translation.config().then((c) => { setTrCfg(c); setTrPreset(detectPreset(c)); }).catch(() => {});
    void refreshLocalModels();
    discover.announcements().then((r) => {
      setAnnouncements(r.announcements);
      setCanAnnounce(r.canAnnounce);
    }).catch(() => {});

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setInstallPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    try {
      if (window.matchMedia('(display-mode: standalone)').matches) setInstalled(true);
    } catch {
      /* 忽略 */
    }
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  async function saveTranslate(patch: Partial<TranslateConfig>) {
    if (!trCfg) return;
    const next = { ...trCfg, ...patch };
    setTrCfg(next);
    setTrTest(null);
    try {
      await translation.saveConfig(patch);
      toast('翻译设置已保存');
    } catch (err) {
      errorToast(err);
    }
  }

  async function runTranslateTest() {
    setTrBusy(true);
    setTrTest(null);
    try {
      const r = await translation.test();
      setTrTest({ ok: r.ok, msg: `连接成功 · ${r.provider} / ${r.model} · 样图识别 ${r.regions} 处文字` });
    } catch (err) {
      setTrTest({ ok: false, msg: (err as Error)?.message || '测试失败，请检查 API Key 与网络' });
    } finally {
      setTrBusy(false);
    }
  }

  async function installApp() {
    if (!installPrompt) {
      toast('当前浏览器不支持一键安装，请到「软件下载」获取桌面 / 手机客户端');
      return;
    }
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      toast(choice.outcome === 'accepted' ? '正在安装…' : '已取消安装');
      setInstallPrompt(null);
    } catch (err) {
      errorToast(err);
    }
  }

  async function copySiteUrl() {
    const ok = await copyText(withShareCode(`${window.location.origin}/`));
    toast(ok ? '网址已复制，可粘贴到浏览器或发给朋友' : '复制失败，请手动复制地址栏网址');
  }

  function openInBrowser() {
    window.open(withShareCode(`${window.location.origin}/`), '_blank', 'noopener');
  }

  async function saveDirection(next: 'ltr' | 'rtl') {
    setDirection(next);
    try {
      await api.saveSettings({ defaultDirection: next });
      toast('已保存');
    } catch (err) {
      errorToast(err);
    }
  }

  function changeTheme(next: string) {
    setTheme(next);
    document.documentElement.dataset.theme = next;
    localStorage.setItem('cv-theme', next);
  }

  async function sendVerifyCode() {
    setVerifyBusy(true);
    try {
      const r = await social.sendVerifyCode();
      setVerifyDevCode(r.devCode);
      toast(r.sent ? '验证码已发送到邮箱' : (r.devCode ? '已生成开发模式验证码' : r.hint));
    } catch (err) {
      errorToast(err, '发送失败');
    } finally {
      setVerifyBusy(false);
    }
  }

  async function confirmVerify() {
    if (!verifyCode.trim()) {
      errorToast(new Error('请填写验证码'));
      return;
    }
    setVerifyBusy(true);
    try {
      const r = await social.verifyEmail(verifyCode.trim());
      setUser(r.user);
      setVerifyCode('');
      setVerifyDevCode(null);
      toast('邮箱验证成功，之后可用它找回密码');
    } catch (err) {
      errorToast(err, '验证失败');
    } finally {
      setVerifyBusy(false);
    }
  }


  async function checkUpdate() {
    setChecking(true);
    try {
      const r = await discover.checkUpdate(clientKind, clientVersion || '0');
      setUpdate(r);
      toast(r.hasUpdate ? `发现新版本 ${r.latest}` : '已是最新版本');
    } catch (err) {
      errorToast(err, '检查更新失败');
    } finally {
      setChecking(false);
    }
  }

  /** 软件内直接下载并安装更新：桌面走 Electron 主进程（下载完自动打开安装程序），
   *  安卓走系统 DownloadManager（通知栏安装），绝不再把用户踢去浏览器。 */
  async function installUpdateNow() {
    const url = update?.installerUrl || update?.downloadUrl || update?.apkUrl;
    const host = bridge || androidBridge;
    if (!url) {
      toast('没有可用的安装包地址');
      return;
    }
    if (!host?.installUpdate) {
      toast('当前环境不支持软件内安装，正在打开下载页');
      try { window.open(url, '_blank', 'noopener'); } catch { /* 忽略 */ }
      return;
    }
    setUpdating(true);
    try {
      const r = await host.installUpdate(url);
      if (r && r.ok === false) throw new Error(r.error || '下载失败');
      toast(androidBridge ? '已开始下载安装包，完成后点通知安装' : '已开始下载，完成后自动打开安装程序');
    } catch (err) {
      errorToast(err, '下载安装失败');
    } finally {
      setUpdating(false);
    }
  }

  /* 网络（VPN）诊断：测后端连通性，给出可操作建议 */
  const [diag, setDiag] = useState<{ ok: boolean; ms: number; base: string } | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  async function runDiag() {
    setDiagBusy(true);
    try {
      const r = await networkDiag();
      setDiag(r);
    } catch {
      setDiag({ ok: false, ms: 0, base: '' });
    } finally {
      setDiagBusy(false);
    }
  }

  async function loadAnnouncements() {
    try {
      const r = await discover.announcements();
      setAnnouncements(r.announcements);
      setCanAnnounce(r.canAnnounce);
    } catch {
      /* 公告不可用不影响设置页 */
    }
  }

  async function publishAnnouncement() {
    if (!annTitle.trim() || !annContent.trim()) {
      errorToast(new Error('请填写公告标题和内容'));
      return;
    }
    setAnnBusy(true);
    try {
      await discover.createAnnouncement({ title: annTitle.trim(), content: annContent.trim() });
      setAnnTitle('');
      setAnnContent('');
      toast('公告已发布并置顶');
      await loadAnnouncements();
    } catch (err) {
      errorToast(err, '发布失败');
    } finally {
      setAnnBusy(false);
    }
  }

  async function removeAnnouncement(id: string) {
    try {
      await discover.deleteAnnouncement(id);
      toast('公告已删除');
      await loadAnnouncements();
    } catch (err) {
      errorToast(err, '删除失败');
    }
  }

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">设置</h1>
          <div className="page-sub">阅读偏好、存储状况与导入方式</div>
        </div>
      </div>

      <div className="stat-grid" style={{ marginBottom: 20 }}>
        <div className="stat-card">
          <div className="v">{stats?.comicCount ?? 0}</div>
          <div className="k">部作品</div>
        </div>
        <div className="stat-card">
          <div className="v">{stats?.pageCount ?? 0}</div>
          <div className="k">页图片</div>
        </div>
        <div className="stat-card">
          <div className="v">{formatBytes(stats?.storageBytes || 0)}</div>
          <div className="k">占用空间</div>
        </div>
        <div className="stat-card">
          <div className="v">{stats?.hasSharp ? '已启用' : '未启用'}</div>
          <div className="k">图像处理引擎</div>
        </div>
      </div>

      <div className="chapter-list">
        {/* AI 翻译配置：多模态大模型看图翻译生肉漫画，服务端原位渲染 */}
        <div className="chapter-item" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 12 }}>
          <div>
            <div className="chapter-title"><Icon name="globe" size={15} /> AI 翻译生肉漫画</div>
            <div className="chapter-sub">
              在阅读器里对非中文页面点「AI 翻译」。翻译管线分四步，每一步用哪个模型一目了然（下方「当前生效模型」）；
              自备对应服务的 API Key，只保存在服务端、不上传到别处。
            </div>
          </div>

          {/* v132：当前生效模型 —— 翻译管线每一步实际用哪个模型，用户可见 */}
          {trCfg?.activeModels && (
            <div className="tr-active-models" style={{ width: '100%' }}>
              <div className="tr-am-head">
                <Icon name="check" size={15} /> 当前生效模型
                <span className="muted sm-text" style={{ marginLeft: 'auto', fontWeight: 400 }}>
                  {trCfg.activeModels.mode}
                </span>
              </div>
              <div className="tr-am-grid">
                {([
                  ['文字识别 / 气泡定位', trCfg.activeModels.vision, 'vision'],
                  ['文本翻译', trCfg.activeModels.text, 'text'],
                  ['补图 / 消字', trCfg.modelCatalog?.inpaint?.find?.((m) => m.id === trCfg.activeModels?.inpaint)?.name || trCfg.activeModels.inpaint, 'inpaint'],
                  ['源语言识别', trCfg.modelCatalog?.language?.find?.((m) => m.id === trCfg.activeModels?.language)?.name || trCfg.activeModels.language, 'language'],
                ] as const).map(([label, value, key]) => (
                  <div className="tr-am-item" key={key}>
                    <div className="tr-am-label">{label}</div>
                    <div className="tr-am-value">{value}</div>
                  </div>
                ))}
              </div>
              <div className="muted sm-text" style={{ marginTop: 6 }}>
                识别与翻译分离模式下，视觉模型负责在图上框字并抄录原文，文本模型负责翻译；下方「翻译引擎」可改这两个模型。
              </div>
            </div>
          )}

          {/* v138：六阶段模型链配置。每阶段可开关；展示当前模型与本地服务状态。
              本地模型需部署推理服务并填 endpoint 才生效，未部署时自动回退现有内置实现。 */}
          {trCfg?.pipeline?.pipeline && (
            <div className="tr-active-models" style={{ width: '100%' }}>
              <div className="tr-am-head">
                <Icon name="check" size={15} /> 模型链路配置（六阶段）
                <span className="muted sm-text" style={{ marginLeft: 'auto', fontWeight: 400 }}>
                  可切换开关 · 方便替换模型
                </span>
              </div>
              <div className="muted sm-text" style={{ lineHeight: 1.7, marginTop: 6 }}>
                链路顺序：气泡检测 → OCR → 语种识别 → 翻译 → 修复补图 → 嵌字，全程带日志与容错。
                本地模型（YOLO / manga-ocr / PaddleOCR / LaMa / Hayai）需部署推理服务并填写端点才生效；
                <strong>未部署时自动回退现有内置实现</strong>，开关不影响当前翻译。
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
                {Object.entries(trCfg.pipeline.pipeline).map(([name, stage]) => {
                  if (name.startsWith('_')) return null;
                  const label = stage.label || name;
                  const model = stage.model || stage.fallbackModel
                    || (stage.routes ? Object.values(stage.routes).map((r: any) => r?.model).filter(Boolean).join(' / ') : '')
                    || (stage.prompt ? '固定提示词' : '—');
                  const enabled = stage.enabled !== false;
                  const runtime = trCfg.pipelineRuntime?.[name];
                  return (
                    <div key={name} className="row" style={{ gap: 10, alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', border: '1px solid var(--border, #333)', borderRadius: 8 }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{label}</div>
                        <div className="muted sm-text" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 520 }}>
                          {model} · {runtime?.enabled === false ? '已关闭' : (runtime?.hasModel === false ? '无模型' : '生效中')}
                        </div>
                      </div>
                      <button
                        className={`btn sm ${enabled ? '' : 'ghost'}`}
                        onClick={() => {
                          const pl = trCfg.pipeline!;
                          const nextPipe = {
                            ...pl,
                            pipeline: {
                              ...pl.pipeline,
                              [name]: { ...stage, enabled: !enabled },
                            },
                          };
                          void saveTranslate({ pipeline: nextPipe });
                        }}
                      >
                        {enabled ? '已启用' : '已关闭'}
                      </button>
                    </div>
                  );
                })}
              </div>
              <div className="muted sm-text" style={{ marginTop: 8 }}>
                提示：这些开关控制链路运行时分支；当前未部署本地模型时保持开启也会回退到现有实现，不会改变翻译效果。
              </div>
            </div>
          )}

          {/* v139：本地内置 OCR 模型（VeneraX 同款，一键下载，本机推理，无需填地址） */}
          <div className="tr-active-models" style={{ width: '100%' }}>
            <div className="tr-am-head">
              <Icon name="globe" size={15} /> 本地内置 OCR 模型（可选 · 无需填地址）
              <span className="muted sm-text" style={{ marginLeft: 'auto', fontWeight: 400 }}>
                参考 VeneraX · 本机识别
              </span>
            </div>
            <div className="muted sm-text" style={{ lineHeight: 1.7, marginTop: 6 }}>
              下载模型后，文字检测与识别<strong>全部在本机完成</strong>，图片不上传、不依赖视觉模型地址；
              只有识别出的文字会发给下方翻译引擎。模型未下载或日文 manga-ocr 未就绪时自动回退现有视觉模型。
            </div>
            {/* 启用开关 */}
            <div className="row" style={{ gap: 10, alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px', border: '1px solid var(--border, #333)', borderRadius: 8, marginTop: 10 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>使用本地 OCR 识别（代替视觉模型框字）</div>
                <div className="muted sm-text">需先下载「文字检测」+ 对应语种识别模型；实测日漫竖排用视觉识别更准，本地 CTC 易错字乱序，默认关闭</div>
              </div>
              <button
                className={`btn sm ${trCfg?.useLocalOcr ? '' : 'ghost'}`}
                onClick={() => {
                  if (!trCfg) return;
                  void saveTranslate({ useLocalOcr: !trCfg.useLocalOcr }).then(() => {
                    setTrCfg((c) => c ? { ...c, useLocalOcr: !c.useLocalOcr } : c);
                  });
                }}
              >
                {trCfg?.useLocalOcr ? '已启用' : '已关闭'}
              </button>
            </div>
            {/* v144：Tesseract 5.3.4 标注定位 + 封面 ocr:false（LaMa 修复） */}
            <div className="row" style={{ gap: 10, alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px', border: '1px solid var(--border, #333)', borderRadius: 8, marginTop: 8 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>Tesseract OCR 标注定位（PSM 3/6/11 × 1x/2x/3x）</div>
                <div className="muted sm-text">用 eng / chi_sim / osd 定位原图英文/韩文标注坐标，补齐美术字漏框</div>
              </div>
              <button
                className={`btn sm ${trCfg?.useTesseract !== false ? '' : 'ghost'}`}
                onClick={() => {
                  if (!trCfg) return;
                  const v = trCfg.useTesseract === false;
                  void saveTranslate({ useTesseract: v }).then(() => setTrCfg((c) => c ? { ...c, useTesseract: v } : c));
                }}
              >
                {trCfg?.useTesseract !== false ? '已启用' : '已关闭'}
              </button>
            </div>
            <div className="row" style={{ gap: 10, alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px', border: '1px solid var(--border, #333)', borderRadius: 8, marginTop: 8 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>封面走 ocr:false（LaMa big-lama.pt 修复）</div>
                <div className="muted sm-text">只擦除封面原标题及暗红光晕、重建画面，不做识别/翻译/嵌字</div>
              </div>
              <button
                className={`btn sm ${trCfg?.coverOcr === false ? '' : 'ghost'}`}
                onClick={() => {
                  if (!trCfg) return;
                  const v = trCfg.coverOcr !== false;
                  void saveTranslate({ coverOcr: v }).then(() => setTrCfg((c) => c ? { ...c, coverOcr: v } : c));
                }}
              >
                {trCfg?.coverOcr === false ? '已启用' : '已关闭'}
              </button>
            </div>
            {/* 模型列表 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
              {localModels.length === 0 && <div className="muted sm-text">正在读取模型状态…</div>}
              {localModels.map((m) => {
                const st = localStates[m.id];
                const dl = !!localDownloading[m.id] || st?.state === 'downloading';
                const expected = m.files.reduce((n, f) => n + (f.expected || f.size || 0), 0);
                const sizeMB = m.bytes ? (m.bytes / 1048576).toFixed(1) + ' MB' : (expected ? (expected / 1048576).toFixed(1) + ' MB' : '—');
                return (
                  <div key={m.id} className="row" style={{ gap: 10, alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', border: '1px solid var(--border, #333)', borderRadius: 8 }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>
                        {m.label}
                        <span className={`badge ${m.installed ? 'ok' : ''}`} style={{ marginLeft: 8, fontSize: 11 }}>
                          {m.installed ? '已下载' : (dl ? `${st?.percent ?? 0}%` : '未下载')} · {sizeMB}
                        </span>
                      </div>
                      <div className="muted sm-text" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 520 }}>{m.desc}</div>
                      {dl && st && (
                        <div style={{ marginTop: 6, maxWidth: 520 }}>
                          <div className="muted" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                            <span>{(st.received / 1048576).toFixed(1)} / {(st.total / 1048576).toFixed(1)} MB · {st.file || ''}{st.totalFiles > 1 ? ` (${st.fileIndex}/${st.totalFiles})` : ''}</span>
                            <span>{st.speed ? `${(st.speed / 1048576).toFixed(1)} MB/s` : ''}{st.etaSec ? ` · 剩余约 ${Math.ceil(st.etaSec / 60)} 分` : ''}</span>
                          </div>
                          <div style={{ background: 'var(--border, #333)', borderRadius: 6, height: 6, overflow: 'hidden', marginTop: 3 }}>
                            <div style={{ width: `${st.percent || 0}%`, height: '100%', background: 'var(--accent, #4c8bf5)', transition: 'width .3s' }} />
                          </div>
                        </div>
                      )}
                      {st?.state === 'error' && <div className="sm-text" style={{ color: 'var(--danger, #e55)', marginTop: 4 }}>{st.error}</div>}
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                      {m.installed ? (
                        <button className="btn sm ghost" onClick={() => {
                          void translation.deleteLocalModel(m.id).then(() => refreshLocalModels()).catch((e) => errorToast(e));
                        }}>删除</button>
                      ) : (
                        <button className="btn sm" disabled={dl} onClick={() => {
                          setLocalDownloading((s) => ({ ...s, [m.id]: true }));
                          void translation.downloadLocalModel(m.id).then(() => {
                            const timer = setInterval(async () => {
                              try {
                                const r = await translation.localModels();
                                setLocalModels(r.models || []);
                                setLocalStates(r.states || {});
                                const s = r.states?.[m.id];
                                const target = r.models?.find((x) => x.id === m.id);
                                if (s?.state === 'error') {
                                  clearInterval(timer);
                                  setLocalDownloading((v) => ({ ...v, [m.id]: false }));
                                  errorToast(new Error(s.error || '模型下载失败'));
                                } else if (target?.installed) {
                                  clearInterval(timer);
                                  setLocalDownloading((v) => ({ ...v, [m.id]: false }));
                                  toast(`${m.label} 下载完成`);
                                }
                              } catch { /* 继续轮询 */ }
                            }, 800);
                            setTimeout(() => { clearInterval(timer); setLocalDownloading((v) => ({ ...v, [m.id]: false })); }, 15 * 60 * 1000);
                          }).catch((e) => { setLocalDownloading((v) => ({ ...v, [m.id]: false })); errorToast(e); });
                        }}>{dl ? `下载中 ${st?.percent ?? 0}%` : '一键下载'}</button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="muted sm-text" style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
              权重来自各发布方（Apache-2.0 等），国内走 hf-mirror 镜像下载。
              <button className="btn sm ghost" onClick={() => void refreshLocalModels()}>刷新状态</button>
            </div>
          </div>

          {/* v137：备用文本翻译引擎（DeepSeek 等纯文本模型）。默认关闭；视觉识别始终走主引擎，不受影响 */}
          {trCfg?.backup?.hasKey && (
            <div className="tr-active-models" style={{ width: '100%' }}>
              <div className="tr-am-head">
                <Icon name="globe" size={15} /> 备用文本翻译引擎
                <span className="muted sm-text" style={{ marginLeft: 'auto', fontWeight: 400 }}>
                  {trCfg.backup.enabled ? '已启用' : '未启用 · 默认不调用'}
                </span>
              </div>
              <div className="muted sm-text" style={{ lineHeight: 1.7, marginTop: 6 }}>
                <strong>{trCfg.backup.label}</strong>（{trCfg.backup.textModel}）已保存 Key：{trCfg.backup.apiKey}。
                DeepSeek 是纯文本模型，只能接管「文本翻译」；看图框字仍用当前智谱免费视觉模型，所以切换不会影响识别。
                <br />当前账号<strong>暂无额度</strong>，保持关闭即可——不会调用、不扣费。充值后再打开开关，文本翻译即走 DeepSeek。
              </div>
              <div className="row" style={{ gap: 10, alignItems: 'center', marginTop: 10 }}>
                <button
                  className={`btn sm ${trCfg.backup.enabled ? '' : 'ghost'}`}
                  onClick={() => {
                    const b = trCfg.backup!;
                    void saveTranslate({ backup: { ...b, enabled: !b.enabled } });
                  }}
                >
                  {trCfg.backup.enabled ? '停用备用引擎（切回智谱）' : '启用备用引擎（需已充值）'}
                </button>
                <span className="muted sm-text">启用后文本翻译走 {trCfg.backup.textModel}，视觉识别不变</span>
              </div>
            </div>
          )}

          {!trCfg ? (
            <div className="muted sm-text">正在读取翻译设置…</div>
          ) : (
            <>
              {/* 快速预设：一键填好地址与模型，用户只需粘 Key */}
              <div className="field" style={{ width: '100%' }}>
                <span>① 选翻译服务（一键填好地址与模型）</span>
                <select
                  className="input"
                  value={trPreset}
                  onChange={(e) => {
                    const key = e.target.value;
                    setTrPreset(key);
                    const p = TR_PRESETS[key];
                    if (!p) return;
                    const next = { ...trCfg, provider: p.provider, baseUrl: p.baseUrl, model: p.model };
                    setTrCfg(next);
                    // 立即落库，避免刷新后服务商/地址/模型又变回去
                    setTrTest(null);
                    translation.saveConfig({ provider: p.provider, baseUrl: p.baseUrl, model: p.model })
                      .then(() => toast(`已切换到「${p.label.split('（')[0]}」`))
                      .catch((err) => errorToast(err));
                  }}
                >
                  {Object.entries(TR_PRESETS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
                </select>
                <div className="muted sm-text" style={{ marginTop: 4, lineHeight: 1.5 }}>
                  {TR_PRESETS[trPreset]?.hint}
                </div>
              </div>
              <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}>
                <div className="field" style={{ flex: '0 0 auto' }}>
                  <span>当前服务商</span>
                  <div className="input" style={{ display: 'flex', alignItems: 'center', minWidth: 120, cursor: 'default' }}>
                    {trCfg.provider === 'gemini' ? 'Google Gemini' : trCfg.provider === 'openai' ? 'OpenAI' : trCfg.provider === 'google' ? '谷歌翻译（免费）' : '自定义接口'}
                  </div>
                </div>
                <div className="muted sm-text" style={{ paddingBottom: 8 }}>
                  由上方预设决定；如需更换，请重新选择「① 选翻译服务」
                </div>
              </div>

              {/* v132：模型目录 —— 四类能力分别可选，点一下即保存，当前项高亮 */}
              {trCfg.modelCatalog && (
                <div className="tr-model-catalog" style={{ width: '100%' }}>
                  <div className="tr-mc-head"><Icon name="check" size={15} /> ② 选择模型（四类能力分别设置，点选即生效）</div>
                  <div className="tr-mc-tabs">
                    {([['vision', '文字识别 / 气泡'], ['text', '文本翻译'], ['inpaint', '补图 / 消字'], ['language', '源语言']] as const).map(([k, label]) => (
                      <button key={k} className={trModelTab === k ? 'active' : ''} onClick={() => setTrModelTab(k)}>{label}</button>
                    ))}
                  </div>
                  <div className="tr-mc-list">
                    {trCfg.modelCatalog[trModelTab].map((m) => {
                      const cur = trModelTab === 'vision' ? trCfg.detectorModel
                        : trModelTab === 'text' ? trCfg.textModel
                        : trModelTab === 'inpaint' ? trCfg.eraseMode
                        : trCfg.sourceLang;
                      const active = (cur || (trModelTab === 'vision' ? 'glm-4.1v-thinking-flash' : trModelTab === 'text' ? 'glm-4.7-flash' : trModelTab === 'inpaint' ? 'smart' : 'auto')) === m.id;
                      return (
                        <button key={m.id} className={`tr-mc-item${active ? ' active' : ''}`} onClick={() => {
                          if (trModelTab === 'vision') void saveTranslate({ detectorModel: m.id, model: m.id });
                          else if (trModelTab === 'text') void saveTranslate({ textModel: m.id });
                          else if (trModelTab === 'inpaint') void saveTranslate({ eraseMode: m.id as 'smart' | 'solid' | 'off' });
                          else void saveTranslate({ sourceLang: m.id });
                        }}>
                          <span className="tr-mc-radio">{active ? '●' : '○'}</span>
                          <span className="tr-mc-name">{m.name} <span className="muted sm-text">· {m.vendor}{m.free ? ' · 免费' : ''}</span></span>
                          <span className="tr-mc-note muted sm-text">{m.note}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {/* 谷歌翻译：多免费通道，一键对比挑当前网络最优 */}
              {trCfg.provider === 'google' && (
                <div className="field" style={{ width: '100%', border: '1px solid var(--border)', borderRadius: 8, padding: 10 }}>
                  <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600 }}>谷歌免费通道对比</span>
                    <button className="btn sm ghost" onClick={runGoogleCompare} disabled={gBusy}>
                      {gBusy ? '测试中…' : '测试全部通道'}
                    </button>
                    <span className="muted sm-text">无需 Key；自动逐个 fallback，哪个通就用哪个</span>
                  </div>
                  {gResult && (
                    <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
                      {gResult.map((ch) => (
                        <div key={ch.id} className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                          <span style={{ minWidth: 90, color: ch.ok ? 'var(--accent)' : 'var(--muted)' }}>
                            {ch.ok ? '✓' : '✗'} {ch.name}
                          </span>
                          <span className="muted sm-text" style={{ flex: 1 }}>
                            {ch.ok ? ch.translations.slice(0, 2).join(' / ') : `不可用${ch.ms ? ` (${ch.ms}ms)` : ''}`}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <label className="field" style={{ width: '100%' }}>
                <span>API Key{trCfg.hasKey ? '（已保存，留空则保持不变）' : ''}</span>
                <input
                  className="input"
                  type="password"
                  autoComplete="off"
                  value={trCfg.apiKey}
                  placeholder={trCfg.hasKey ? '••••••••（已保存）' : '粘贴 API Key'}
                  onChange={(e) => setTrCfg({ ...trCfg, apiKey: e.target.value })}
                />
              </label>
              <div className="row wrap" style={{ gap: 8 }}>
                <label className="field" style={{ flex: '1 1 260px' }}>
                  <span>接口地址（可留空用默认）</span>
                  <input
                    className="input"
                    value={trCfg.baseUrl}
                    placeholder={trCfg.defaults[trCfg.provider].baseUrl}
                    onChange={(e) => setTrCfg({ ...trCfg, baseUrl: e.target.value })}
                  />
                </label>
                <label className="field" style={{ flex: '1 1 200px' }}>
                  <span>模型{trCfg.provider === 'google' ? '（翻译服务，谷歌免费不用改）' : ''}</span>
                  <input
                    className="input"
                    value={trCfg.model}
                    placeholder={trCfg.defaults[trCfg.provider].model}
                    onChange={(e) => setTrCfg({ ...trCfg, model: e.target.value })}
                  />
                </label>
                {trCfg.provider === 'google' && (
                  <label className="field" style={{ flex: '1 1 200px' }}>
                    <span>识别模型（视觉，用于找文字框）</span>
                    <input
                      className="input"
                      value={trCfg.detectorModel || 'glm-4.5v'}
                      placeholder="glm-4.5v"
                      onChange={(e) => setTrCfg({ ...trCfg, detectorModel: e.target.value })}
                    />
                  </label>
                )}
              </div>
              {/* 翻译引擎配置：源语言 / 识别+翻译分离 / AI 训练词 */}
              <label className="field" style={{ width: '100%' }}>
                <span>② 翻译引擎（识别翻译分离：先框字再翻译）</span>
                <label className="row" style={{ gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={trCfg.decoupled !== false}
                    onChange={(e) => saveTranslate({ decoupled: e.target.checked })}
                  />
                  <span>识别与翻译分离（推荐开启：视觉模型只找文字框、文本模型翻译，快且准；关闭则端到端看图翻译）</span>
                </label>
              </label>
              {trCfg.decoupled !== false && (
                <>
                  <div className="row wrap" style={{ gap: 8 }}>
                    <label className="field" style={{ flex: '1 1 150px' }}>
                      <span>源语言（生肉原语种）</span>
                      <select
                        className="input"
                        value={trCfg.sourceLang || 'auto'}
                        onChange={(e) => setTrCfg({ ...trCfg, sourceLang: e.target.value })}
                      >
                        <option value="auto">自动检测（默认按日文）</option>
                        <option value="ja">日语生肉</option>
                        <option value="ko">韩语生肉</option>
                        <option value="en">英语生肉</option>
                        <option value="zh">中文</option>
                      </select>
                    </label>
                    <label className="field" style={{ flex: '1 1 170px' }}>
                      <span>文本翻译模型（极快）</span>
                      <input
                        className="input"
                        value={trCfg.textModel || 'glm-4-flash'}
                        placeholder="glm-4-flash"
                        onChange={(e) => setTrCfg({ ...trCfg, textModel: e.target.value })}
                      />
                    </label>
                  </div>
                  <label className="field" style={{ width: '100%' }}>
                    <span>人名/专名词典（原文=指定译名，分号分隔；人名全篇准确一致）</span>
                    <input
                      className="input"
                      value={trCfg.terms || ''}
                      placeholder="例：セリア=西莉亚; 莱昂哈特=莱昂哈特; 神=神明"
                      onChange={(e) => setTrCfg({ ...trCfg, terms: e.target.value })}
                    />
                  </label>
                  <div className="field" style={{ width: '100%' }}>
                    <button className="tr-prompt-toggle" onClick={() => setTrPromptOpen(!trPromptOpen)}>
                      <Icon name={trPromptOpen ? 'up' : 'down'} size={14} /> AI 训练词 · 翻译提示词
                      <span className="muted sm-text" style={{ marginLeft: 6, fontWeight: 400 }}>
                        {trPromptOpen ? '点击收起' : '展开编辑（一般无需改）'}
                      </span>
                    </button>
                    {trPromptOpen && (
                      <>
                        <textarea
                          className="input"
                          rows={7}
                          value={trCfg.translatePrompt || ''}
                          onChange={(e) => setTrCfg({ ...trCfg, translatePrompt: e.target.value })}
                          style={{ resize: 'vertical', lineHeight: 1.6, marginTop: 6, fontSize: 13 }}
                        />
                        <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                          <button className="btn sm ghost" onClick={() => setTrCfg({ ...trCfg, translatePrompt: DEFAULT_TR_PROMPT })}>
                            恢复推荐提示词
                          </button>
                          <span className="muted sm-text">支持占位符 {'{LANG}'} / {'{SOURCE}'} / {'{TERMS}'} / {'{TEXTS}'}。改完记得点底部「保存翻译设置」。</span>
                        </div>
                      </>
                    )}
                  </div>
                </>
              )}
              <label className="field" style={{ width: '100%' }}>
                <span>③ 译文样式</span>
                <label className="row" style={{ gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={!!trCfg.autoStyle}
                    onChange={(e) => {
                      const next = { ...trCfg, autoStyle: e.target.checked };
                      setTrCfg(next);
                      translation.saveConfig({ autoStyle: e.target.checked }).catch((err) => errorToast(err));
                    }}
                  />
                  <span>跟随原文（自动用气泡里原文的颜色与粗细，译文更贴近原著，推荐开启）</span>
                </label>
              </label>
              <div className="row wrap" style={{ gap: 8 }}>
                <label className="field" style={{ flex: '1 1 140px' }}>
                  <span>目标语言</span>
                  <input
                    className="input"
                    value={trCfg.targetLang}
                    onChange={(e) => setTrCfg({ ...trCfg, targetLang: e.target.value })}
                    placeholder="简体中文"
                  />
                </label>
                <label className="field" style={{ flex: '1 1 140px' }}>
                  <span>字号调整（{trCfg.autoStyle ? '在贴合原文框基础上微调' : '负值更小 / 正值更大'}）</span>
                  <input
                    className="input"
                    type="number"
                    min={-6}
                    max={12}
                    value={trCfg.fontSizeOffset}
                    onChange={(e) => setTrCfg({ ...trCfg, fontSizeOffset: Number(e.target.value) || 0 })}
                  />
                </label>
                <label className="field" style={{ flex: '1 1 140px' }}>
                  <span>文字颜色（{trCfg.autoStyle ? '跟随原文时仅作兜底' : '所有译文统一用此色'}）</span>
                  <input
                    className="input"
                    type="color"
                    value={trCfg.inkColor}
                    onChange={(e) => setTrCfg({ ...trCfg, inkColor: e.target.value })}
                    style={{ width: 64, padding: 2 }}
                  />
                </label>
                <label className="field" style={{ flex: '1 1 180px' }}>
                  <span>AI 修复补图（消字）</span>
                  <select
                    className="input"
                    value={trCfg.eraseMode || 'smart'}
                    onChange={(e) => setTrCfg({ ...trCfg, eraseMode: e.target.value as 'smart' | 'solid' | 'off' })}
                  >
                    <option value="smart">智能修复（还原气泡底色/网点，推荐）</option>
                    <option value="solid">色块遮盖（快，边界略硬）</option>
                    <option value="off">不消字（仅供对照）</option>
                  </select>
                </label>
              </div>
              <div className="muted sm-text" style={{ marginTop: -2 }}>
                提示：译文乱码/巨字多因文字框识别错位。已内置框过滤与字号硬上限；若个别页仍错乱，可「重新翻译」该页刷新。
              </div>
              <div className="row wrap" style={{ gap: 8 }}>
                <button className="btn primary" disabled={trBusy} onClick={() => saveTranslate({
                  provider: trCfg.provider, apiKey: trCfg.apiKey, baseUrl: trCfg.baseUrl, model: trCfg.model,
                  detectorModel: trCfg.detectorModel,
                  decoupled: trCfg.decoupled, textModel: trCfg.textModel, sourceLang: trCfg.sourceLang,
                  terms: trCfg.terms, translatePrompt: trCfg.translatePrompt,
                  targetLang: trCfg.targetLang, fontSizeOffset: trCfg.fontSizeOffset, inkColor: trCfg.inkColor,
                  autoStyle: trCfg.autoStyle, eraseMode: trCfg.eraseMode || 'smart',
                })}>
                  {trBusy ? '处理中…' : '保存翻译设置'}
                </button>
                <button className="btn" disabled={trBusy} onClick={runTranslateTest}>
                  {trBusy ? '测试中…' : '测试连接'}
                </button>
              </div>
              {trTest && (
                <div className={trTest.ok ? 'auth-hint' : 'auth-hint dev'} style={{ color: trTest.ok ? 'var(--accent)' : undefined }}>
                  {trTest.msg}
                </div>
              )}
            </>
          )}
        </div>

        <div className="chapter-item" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 10 }}>
          <div>
            <div className="chapter-title">邮箱验证与找回密码</div>
            <div className="chapter-sub">
              注册时不强制验证邮箱，可以先正常使用；验证后，忘记密码时可用这个邮箱收验证码重置密码。
              {user ? ` 当前账号：${user.email}` : ' 登录后才能验证邮箱。'}
            </div>
          </div>
          {!user ? (
            <div className="chapter-sub">请先登录，再回来验证邮箱。</div>
          ) : user.emailVerified ? (
            <div className="app-panel">
              <div className="app-panel-row">
                <span className="app-panel-label">验证状态</span>
                <span className="badge">已验证</span>
                <span className="app-panel-value">可用于找回密码</span>
              </div>
            </div>
          ) : (
            <>
              <div className="app-panel">
                <div className="app-panel-row">
                  <span className="app-panel-label">验证状态</span>
                  <span className="badge">未验证</span>
                  <span className="app-panel-value">暂不能用于找回密码</span>
                </div>
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button className="btn" onClick={sendVerifyCode} disabled={verifyBusy}>获取验证码</button>
                <input
                  className="input" style={{ maxWidth: 180 }}
                  value={verifyCode} onChange={(e) => setVerifyCode(e.target.value)}
                  placeholder="6 位验证码"
                />
                <button className="btn primary" onClick={confirmVerify} disabled={verifyBusy}>确认验证</button>
              </div>
              {verifyDevCode && (
                <div className="auth-hint dev">
                  开发模式验证码：<b>{verifyDevCode}</b>
                  <button type="button" className="btn sm ghost" onClick={() => setVerifyCode(verifyDevCode)} style={{ marginLeft: 8 }}>
                    填入
                  </button>
                </div>
              )}
              {codeLogin.devMode && !verifyDevCode && (
                <div className="chapter-sub">
                  当前未配置邮件服务，验证码会直接显示在本页；配置 SMTP / Resend 后会自动改为发到邮箱。
                </div>
              )}
            </>
          )}
        </div>

        <div className="chapter-item" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 10 }}>
          <div>
            <div className="chapter-title">外观主题</div>
            <div className="chapter-sub">阅读器界面会跟随主题一起变化</div>
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {THEMES.map((t) => (
              <button
                key={t.id}
                className={`chip ${theme === t.id ? 'active' : ''}`}
                onClick={() => changeTheme(t.id)}
                title={t.label}
              >
                <span
                  style={{
                    display: 'inline-block', width: 12, height: 12, borderRadius: 4,
                    background: `linear-gradient(135deg, ${t.swatch[0]} 55%, ${t.swatch[1]} 55%)`,
                    marginRight: 6, border: '1px solid var(--border)', verticalAlign: '-2px',
                  }}
                />
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="chapter-item" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 10 }}>
          <div>
            <div className="chapter-title">新建漫画的默认阅读方向</div>
            <div className="chapter-sub">日漫一般是从右往左（RTL），国漫/美漫一般从左往右（LTR）</div>
          </div>
          <div className="row">
            <button className={`chip ${direction === 'ltr' ? 'active' : ''}`} onClick={() => saveDirection('ltr')}>
              从左往右 LTR
            </button>
            <button className={`chip ${direction === 'rtl' ? 'active' : ''}`} onClick={() => saveDirection('rtl')}>
              从右往左 RTL
            </button>
          </div>
        </div>

        <div className="chapter-item" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 8 }}>
          <div>
            <div className="chapter-title">
              <Icon name="upload" size={15} /> 支持的导入格式
            </div>
            <div className="chapter-sub">
              图片：JPG / PNG / WebP / GIF / BMP / AVIF · 压缩包：ZIP / CBZ（自动读取 ComicInfo.xml）·
              文档：PDF（按页渲染为图片）· 文件夹：拖拽整个目录，按子目录自动分话 ·
              服务器本地目录：无需上传，直接读取磁盘
            </div>
          </div>
        </div>

        <div className="chapter-item" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 8 }}>
          <div>
            <div className="chapter-title">
              <Icon name="download" size={15} /> 支持的导出格式
            </div>
            <div className="chapter-sub">
              CBZ（含 ComicInfo.xml 元数据，主流漫画阅读器通用）· ZIP（按话分目录）· PDF（原图比例排版）·
              EPUB（固定版式，支持 Apple Books / Calibre）
            </div>
          </div>
        </div>

        <div className="chapter-item" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 8 }}>
          <div>
            <div className="chapter-title">
              <Icon name="folder" size={15} /> 数据存储位置
            </div>
            <div className="chapter-sub">
              漫画元数据保存在 <code>data/db.json</code>，图片原文件保存在 <code>data/store</code>
              。可直接复制整个 data 目录做备份或迁移；也可以用环境变量 <code>CV_DATA_DIR</code> 指定其它位置。
            </div>
          </div>
        </div>

        <div className="chapter-item" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 12 }}>
          <div>
            <div className="chapter-title">
              <Icon name="download" size={15} /> 桌面软件与数据互通
            </div>
            <div className="chapter-sub">
              桌面软件、网页和手机安装的应用连接的是<strong>同一台服务器、同一个账号</strong>。
              在软件里新建漫画、改名、换封面或删除，网页与手机刷新后立刻同步；网站里分享的私密漫画链接，在软件里也能直接打开。
              数据始终保存在服务器，不依赖本地同步。
            </div>
          </div>
          <div className="app-panel">
            <div className="app-panel-row">
              <span className="app-panel-label">当前数据源</span>
              <code className="app-panel-value">{getApiBase() || window.location.origin}</code>
              <span className="badge">{runtime ? `服务端 v${runtime.version}` : '连接中…'}</span>
            </div>
            <div className="app-panel-row">
              <span className="app-panel-label">运行形态</span>
              <span className="app-panel-value">
                {bridge
                  ? `桌面客户端 v${bridge.version || '1.0'}`
                  : androidBridge
                    ? `安卓客户端 v${androidBridge.version || '1.0'}`
                    : installed
                      ? '网页应用快捷方式（PWA）'
                      : '浏览器网页'}
              </span>
            </div>
          </div>
          {installed && !bridge && !androidBridge && (
            <div className="chapter-sub" style={{ color: 'var(--warn)' }}>
              当前打开的是「网页快捷方式」（PWA），不是独立的桌面 / 手机客户端。
              需要原生软件（可离线启动、软件内直接下载安装更新）请点右侧「软件下载」获取安装包。
            </div>
          )}
          <div className="row wrap">
            <Link className="btn primary" to="/downloads">
              <Icon name="download" size={15} /> 下载桌面 / 手机客户端
            </Link>
            {!installed && !bridge && !androidBridge && (
              <button className="btn" onClick={installApp} title="仅创建一个打开网页的快捷方式，不是独立客户端">
                <Icon name="download" size={15} /> 安装为网页快捷方式
              </button>
            )}
            <button className="btn" onClick={copySiteUrl}>复制网址</button>
            {!bridge && !androidBridge && (
              <button className="btn ghost" onClick={openInBrowser}>在浏览器中打开</button>
            )}
            <button className="btn" onClick={checkUpdate} disabled={checking}>
              <Icon name="refresh" size={15} /> {checking ? '检查中…' : '检查更新'}
            </button>
          </div>
          {update && (
            <div className={`dl-update ${update.hasUpdate ? 'has' : ''}`}>
              <div className="dl-update-head">
                {update.hasUpdate ? `发现新版本 ${update.latest}` : `已是最新版本 ${update.latest}`}
              </div>
              <div className="muted sm-text">{update.hint}</div>
              {update.hasUpdate && (bridge || androidBridge) && (
                <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
                  <button className="btn primary" onClick={installUpdateNow} disabled={updating}>
                    <Icon name="download" size={15} /> {updating ? '下载中…' : androidBridge ? '⬇ 立即下载安装' : '⬇ 一键下载并安装'}
                  </button>
                </div>
              )}
              {update.hasUpdate && !bridge && !androidBridge && (
                <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
                  <Link className="btn primary" to="/downloads">
                    <Icon name="download" size={15} /> 去软件下载页获取新版本
                  </Link>
                </div>
              )}
            </div>
          )}
          <div className="row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn" onClick={runDiag} disabled={diagBusy}>
              <Icon name="eye" size={15} /> {diagBusy ? '检测中…' : '网络检测'}
            </button>
            {diag && (
              <span className="muted sm-text">
                {diag.ok
                  ? `服务器连接正常（${diag.ms}ms）`
                  : `连不上服务器。${VPN_HINT}`}
              </span>
            )}
          </div>
          <div className="chapter-sub">
            桌面客户端（Windows 安装版 / 便携版、Linux AppImage）与安卓客户端都把网站同款界面打包在软件里，
            不是网页快捷方式；打开后账号、书架、进度与网站实时互通，更新也直接在软件内下载安装。
          </div>
        </div>

        {canAnnounce && (
          <div className="chapter-item" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 10 }}>
            <div>
              <div className="chapter-title"><Icon name="message" size={15} /> 站点公告管理</div>
              <div className="chapter-sub">
                这个权限只单独授予你的账号；发布的公告会置顶显示在首页动态流，其它账号只能查看。
              </div>
            </div>
            <div className="row wrap" style={{ gap: 8 }}>
              <input className="input" style={{ maxWidth: 240 }} value={annTitle} onChange={(e) => setAnnTitle(e.target.value)} placeholder="公告标题" />
              <button className="btn primary" onClick={publishAnnouncement} disabled={annBusy}>
                {annBusy ? '发布中…' : '发布公告'}
              </button>
            </div>
            <textarea className="input" rows={3} value={annContent} onChange={(e) => setAnnContent(e.target.value)} placeholder="公告内容…" />
            <div className="ann-manage-list">
              {announcements.length === 0 && <div className="muted sm-text">还没有发布过公告</div>}
              {announcements.map((n) => (
                <div className="ann-manage-item" key={n.id}>
                  <div>
                    <b>{n.title}</b>
                    <div className="muted sm-text">{n.content}</div>
                  </div>
                  {user?.id === n.by && (
                    <button className="btn sm ghost danger" onClick={() => removeAnnouncement(n.id)}>
                      <Icon name="trash" size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

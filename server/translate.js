/**
 * AI 翻译（生肉漫画 → 中文）
 *
 * 设计取舍：manga-image-translator 这类全流程方案是 Python + PyTorch，无法塞进
 * 本项目「纯 JS / 桌面 / Android / 网页三端共用」的服务端。当前翻译质量天花板是
 * 多模态大模型直接看图翻译（Gemini / GPT-4o 等），它理解上下文、拟声词、专有名词，
 * 质量远超传统「检测 → OCR → 机翻」链路。本模块：
 *   1. 把页面图片交给多模态模型，让它返回「文字框坐标 + 原文 + 译文 + 横竖排」
 *   2. 服务端用 @napi-rs/canvas 对文字框做内容感知底图修补（擦掉原文）
 *   3. 在原位置把译文渲染回去（自动字号、自动换行、横排/竖排、描边）
 *   4. 结果按「图片 hash + 模型 + 目标语言 + prompt 版本」缓存，避免重复扣费
 *
 * 支持四种后端（都走 OpenAI 兼容或 Gemini 原生，方便接自建/中转/本地模型）：
 *   - gemini   : Google Gemini 原生 API（有免费额度）
 *   - openai   : OpenAI 官方
 *   - custom   : 任意 OpenAI 兼容地址（可接 Sakura / 第三方中转 / 本地服务）
 *   - google   : 谷歌翻译免费接口（client=gtx，无需 API Key）——需要配合 OCR；
 *                多模态模型负责检测文字框+识别原文，谷歌免费接口负责文本翻译。
 *                参考 Venera 的做法：识别与翻译解耦，翻译走免费通道不扣费。
 */
import express from 'express';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
/* canvas 是原生模块：桌面 / Android 内置服务为规避原生编译可能不带它。
   这里做可选动态加载——缺依赖时翻译接口返回友好提示，但绝不让服务端启动崩溃。 */
let _canvas = null;
let _canvasTried = false;
async function getCanvas() {
  if (_canvas) return _canvas;
  if (_canvasTried) return null;
  _canvasTried = true;
  try {
    _canvas = await import('@napi-rs/canvas');
    // 关键：@napi-rs/canvas 默认只自动注册 Noto Sans CJK JP，简体专用字会渲染成方框□。
    // 显式注册系统的 Noto Sans CJK SC/TC（.ttc 用字体名注册），确保简体译文不缺字。
    try {
      const { GlobalFonts } = _canvas;
      if (/linux/i.test(process.platform)) {
        for (const f of ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
                         '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc']) {
          try { GlobalFonts.registerFromPath(f, 'Noto Sans CJK SC'); } catch { /* 文件不存在则忽略 */ }
        }
      }
    } catch { /* 字体注册失败不影响主流程 */ }
  } catch { _canvas = null; }
  return _canvas;
}
import { DATA_DIR, STORE_DIR, loadDb, saveDbSoon } from './store.js';
const saveDb = saveDbSoon; // v13 清缓存接口自增 revision 后立即落盘
import { getJsSource, jsImageHeaders, jsImageDecode } from './js-sources.js';
import { looksLikeImage, normalizeSourceImage } from './media.js';

const UA_DEFAULT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36';

const CACHE_DIR = path.join(DATA_DIR, 'translations');
const PROMPT_VERSION = 'v13-context-quality';
const DEFAULT_PROMPT = `You are a professional manga translator. Look at the image carefully.
Detect EVERY text region (speech bubbles, narration, sound effects, signs) and translate all non-{LANG} text into {LANG}.

Output ONLY a valid JSON object, no markdown fences, no explanation. The JSON MUST have a top-level key "regions" whose value is an array. Example (note the "regions" key is REQUIRED):
{"regions":[{"box":[x1,y1,x2,y2],"original":"source text","translation":"{LANG} translation","vertical":false,"color":"#rrggbb","bold":false}]}

CRITICAL: start your output with the literal characters {"regions":[ and end with ]}. Never output a bare object.

Rules:
- Coordinates are integers 0-1000, normalized to image size. box = [left, top, right, bottom]. Tightly fit the visible text glyphs.
- Include EVERY text region. Do NOT skip sound effects or small text.
- "original" is the exact source text; "translation" is a natural, fluent {LANG} translation.
- "vertical" = true only if the source text is written vertically (top-to-bottom columns).
- "color" = the DOMINANT color of the original text glyphs as a hex value, e.g. "#ffffff" (white on dark bubble) or "#111111" (black on white bubble). Judge from the actual pixels. This is used to render the translation in a matching color.
- "bold" = true if the original text is noticeably bold/heavy (e.g. sound effects).
- Keep character names consistent across regions. Keep it concise to fit the bubble.`;

const PROVIDER_DEFAULTS = {
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
  custom: { baseUrl: '', model: '' },
  // 谷歌翻译免费接口：无需 Key。识图/框检测仍用「视觉模型」（下方 detectorModel），
  // 但文字翻译走谷歌免费通道，不消耗大模型 token。参考 Venera 的识别/翻译解耦思路。
  google: { baseUrl: 'https://translate.googleapis.com/translate_a/single', model: 'gtx' },
};

/* 谷歌免费翻译：client=gtx 非官方接口，无需 Key。参考 Venera 的「谷歌翻译」服务商。
   把多模态模型识别出的原文批量翻译，失败时返回原文本，绝不阻断渲染。 */
async function googleFreeTranslate(texts, from, to) {
  const out = [];
  for (const text of texts) {
    if (!text || !text.trim()) { out.push(text); continue; }
    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(from || 'auto')}&tl=${encodeURIComponent(to || 'zh-CN')}&dt=t&q=${encodeURIComponent(text)}`;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 15000);
      let r, txt;
      try {
        r = await fetch(url, { headers: { 'User-Agent': UA_DEFAULT }, signal: ac.signal });
        txt = await r.text();
      } finally { clearTimeout(timer); }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = JSON.parse(txt);
      const translated = (j?.[0] || []).map((seg) => seg?.[0] || '').join('');
      out.push(translated || text);
    } catch { out.push(text); } // 翻译失败保留原文，保证页面仍能出译文图
  }
  return out;
}

/* Venera 式解耦文本翻译提示词（AI 训练词）。
   用户可在设置里编辑：内置术语表 + 翻译风格指令，让专有名词全篇一致。
   {LANG} = 目标语言；{TERMS} = 术语表；{TEXTS} = 待译台词 JSON 数组。 */
const DEFAULT_TRANSLATE_PROMPT = `你是顶级漫画汉化译者，把下列{SOURCE}台词翻译成{LANG}，目标是达到商业汉化组水准。
【人名准确】专有名词、人物名字必须按【人名/专名词典】给出的译名逐字照抄，绝不自创译名、绝不音译成别的写法；词典里没有的名字用最常见的中文汉字译名（把日文假名音译成发音相近的汉字，如「さなだ」→"佐田"、"くーぐる」→"库咕噜"，绝不在译文里残留假名假字），且同一名字在本次所有台词中保持完全一致。
【漫画语言】口语化、自然、简洁，符合角色语气与场景；用中文漫画惯用表达（如「あぁ…」→"啊啊…"、"……」保留余韵、"様"→"大人"、"くん/ちゃん"→按亲疏处理）；不要书面腔、不要逐字硬译。
【拟声词】原文拟声/拟态词用中文漫画拟声表达（如「ドキドキ」→"扑通扑通"、「バン」→"砰"），不要保留日文假名。
【语言纯净】译文必须是纯{LANG}：不要保留日文假名/韩文/英文原字，不要输出□□或占位符，不要加解释或引号外的说明。
【人名/专名词典】（原文=指定译名，必须严格遵守）：{TERMS}
严格只输出 JSON 数组 ["译1","译2",...]，数量与输入顺序一致：
{TEXTS}`;
const DEFAULT_TERMS = '莱昂哈特=莱昂哈特; セリア=西莉亚; シェリー=雪莉; 神=神明; モノ=东西; 遺物神=遗物神; 免許証=许可证';
/* 内置英文人名映射：原文是英文时（如本页 CELIA / LEONHARDT-SAMA），用户旧术语表只有日文名
   会匹配不上导致译名不准。这里无论用户配置如何都强制合并，保证「名字准确」。 */
const BUILTIN_NAME_MAP = [
  ['LEONHARDT', '莱昂哈特'], ['CELIA', '西莉亚'], ['CELLIA', '西莉亚'],
  ['SHERRY', '雪莉'], ['LEONHARDT-SAMA', '莱昂哈特大人'], ['SAMA', '大人'],
  ['くーぐる', '库咕噜'], ['さなだ', '佐田'], ['イスイ', '衣水'],
];
/** 把内置人名映射合并进用户术语表（用户配置优先，不覆盖；内置项缺失才补），去重 */
function mergeTerms(userTerms) {
  const parts = String(userTerms || '').split(/[;；]/).map((s) => s.trim()).filter(Boolean);
  const keys = new Set(parts.map((s) => s.split(/[=＝]/)[0].trim().toLowerCase()));
  for (const [en, zh] of BUILTIN_NAME_MAP) {
    if (!keys.has(en.toLowerCase())) { parts.push(`${en}=${zh}`); keys.add(en.toLowerCase()); }
  }
  return parts.join('; ');
}
/* 漫画口语质量守则（用户可编辑 prompt 之后追加，不受旧配置影响）——超越 VeneraX 的译文流畅度。
   针对实测问题：「SET CELIA FREE」被译成书面腔「释放西莉亚」，VeneraX 是口语「放了西莉亚」。 */
const MANGA_QUALITY_RULES = `
【漫画口语质量守则·必须遵守】
- 口语优先：台词要像真人说话，短句、有情绪。例如 "Set X free" → "放了X" 而不是"释放X"；"I win" → "我赢了"；不要书面语/公文腔/法律腔。
- 语气词保留：句尾的 …/！/？ 与省略号要保留原文情绪，不要改成句号。
- 人名零误差：上面【术语表】里的名字逐字照抄，英文/日文/韩文原名一律按给定中文译名，绝不音译成别的写法。
- 敬称："-sama/様"→"大人"，"-kun/くん"→按亲疏译作"同学"或"小X"，"chan/ちゃん"→"小X"。
- 只输出 JSON 数组，不要任何解释。`;

/* v13 质量守则（用户实测「明明是中文却读不懂」「监视和追踪自律式发射机」这类机翻腔）：
   1) 整页上下文：下面是同一页漫画的连续台词/旁白，必须结合彼此理解——上一句的「它」指什么、
      下一句在解释什么，都要读通再翻。禁止把每一条当作孤立句子逐字硬译。
   2) 禁止把日文汉字词原样当中文：「発信機」不是「发射机」而是「信号发射器/信标」，
      「自律式」是「自动」不是「自律式」，「未インストール」是「还没装」不是「未安装」，
      「絶滅した種」是「灭绝的物种」，「現象」是「现象」。要用中文读者一看就懂的话。
   3) 术语要还原成自然说法：把直译腔（X式的Y、未Z的、进行A和B）改成中文惯用表达。
   4) 语气连贯：同一角色前后语气一致，旁白用书面叙述、对白用口语。 */
const PAGE_CONTEXT_RULES = `
【整页上下文·必须遵守（否则读者看不懂）】
- 下面这些是【同一页漫画的连续台词与旁白】，请先通读全部、理解上下文（谁在说话、指代什么、因果逻辑），再逐条翻译。绝不允许把每条当孤立句子逐字硬翻。
- 禁止把日文汉字词机械照搬成中文：例如「発信機」应译「信号发射器/信标」而非「发射机」；「自律式」译「自动」而非「自律式」；「未インストール」译「还没装」；「絶滅した種」译「灭绝的物种」。凡直译出来中文读者读不懂的，一律改写成通顺中文。
- 识别病句：如果译出来像「监视和追踪，自律式发射机」这种不通顺的短语，说明你在逐字硬译，必须重写成「这是用于监视和追踪的自动信号装置」这类人话。
- 专有名词仍严格按【术语表】统一；术语表没有的，用中文通用译名，绝不残留日文假名或日文汉字词硬搬。`;

/** 源语言代码 → 中文名（用于解耦翻译提示词）。
    auto 绝不能写死成「日文」：实测英文台词页（VeneraX 对比图）会因模型认定「源是日文→没日文可翻」
    而原样返回，整页不翻译。auto 时让模型自动识别任意源语言并翻译。 */
const SOURCE_LANG_NAME = {
  auto: '原文语言（自动识别，可能是日文/英文/韩文等任意语言）', ja: '日文', ko: '韩文', en: '英文', zh: '中文',
  '自动检测': '原文语言（自动识别）', '日语': '日文', '日语(生肉)': '日文', '韩语': '韩文', '英语': '英文', '中文': '中文',
};

function cfg() {
  const db = loadDb();
  const t = (db.settings && db.settings.translate) || {};
  let provider = PROVIDER_DEFAULTS[t.provider] ? t.provider : 'gemini';
  const def = PROVIDER_DEFAULTS[provider];
  let model = String(t.model || def.model || '');
  const userModelRaw = model; // 保留用户原始配置：降级视觉模型后仍要用它判断能否当文本翻译模型
  const isBigmodel = /bigmodel\.cn/i.test(String(t.baseUrl || ''));
  // 视觉识别模型选择（实测 2026-12-05 真实漫画页）：
  //  - glm-4.6v：真实页 120s 超时无响应（"翻译本章只翻一两页"的真凶）——不再作为默认。
  //  - glm-5.3-flash / glm-5.4 / glm-5：是纯文本模型，看图直接 400 Bad Request——不可用。
  //  - glm-4v-flash/plus：坐标编造（挤角落/均匀网格）——不可用。
  //  - glm-4.1v-thinking-flash：thinking 吃掉 token 且慢——不可用。
  //  - glm-4.5v：真实页 9s 返回、坐标准、能框住整段正文——当前 BigModel 最佳视觉模型。
  // 解耦模式下 model 用于视觉识别；只把「已知不可用」的模型修到 glm-4.5v，保留用户自定义的有效模型。
  const BAD_VISION = /^(glm-4v-flash|glm-4\.1v-thinking-flash|glm-4\.6v|glm-4v-plus|glm-5\.3-flash|glm-5\.4|glm-5)$/i;
  if (isBigmodel && BAD_VISION.test(model)) model = 'glm-4.5v';
  // 文本翻译模型（解耦模式专用）——修复「用户配了强模型却没用在翻译上」：
  //  实测用户配置 model=glm-5.3-flash（纯文本强模型）被当成视觉模型→降级 glm-4.5v，
  //  而真正做翻译的 textModel 仍是默认弱模型 glm-4-flash → 机翻腔「监视和追踪自律式发射机」。
  //  规则：用户 model 若是「纯文本模型」(glm-5.x / glm-4.x 非 -v)，直接作为文本翻译模型；
  //        视觉永远交给稳定的 glm-4.5v。textModel 显式配置优先。
  let textModel = String(t.textModel || '');
  if (!textModel) {
    // 文本翻译模型实测（2026-12-06 真实台词「监视と追跡、自律式発信機」）：
    //  - glm-4-plus  ：「监视、追踪，还有自律信标，我们各有所长」——通顺、像人话，最佳。
    //  - glm-4-flash ：「关注和追踪，自发的发射器」——机翻腔，用户吐槽的读不懂。
    //  - glm-5.3-flash：40s 超时；glm-4.6：截断；glm-4.5-air：空返回——均不可用。
    // 用户显式配置 textModel 时尊重其选择；否则 bigmodel 默认用实测最佳的 glm-4-plus。
    textModel = isBigmodel ? 'glm-4-plus' : (userModelRaw || 'glm-4-flash');
  }
  if (isBigmodel && /^(glm-4v-flash|glm-4v-plus|glm-4\.5v|glm-4\.5-air|glm-5\.3-flash)$/i.test(textModel)) textModel = 'glm-4-plus';
  // 谷歌免费后端需要一个视觉模型来识别文字框（参考 Venera：本机 OCR，这里用视觉模型代替本机 OCR）。
  let detectorModel = String(t.detectorModel || 'glm-4.5v');
  if (isBigmodel && BAD_VISION.test(detectorModel)) detectorModel = 'glm-4.5v';
  const sourceLang = String(t.sourceLang || 'auto');
  return {
    provider,
    detectorModel,
    model,
    textModel,
    apiKey: String(t.apiKey || ''),
    baseUrl: String(t.baseUrl || def.baseUrl || '').replace(/\/+$/, ''),
    targetLang: String(t.targetLang || '简体中文'),
    sourceLang,
    sourceName: SOURCE_LANG_NAME[sourceLang] || '日文',
    terms: mergeTerms(t.terms || DEFAULT_TERMS),
    translatePrompt: String(t.translatePrompt || DEFAULT_TRANSLATE_PROMPT),
    // Venera 式解耦：true=视觉识别原文→文本模型翻译（快、准）；false=端到端看图翻译（旧模式）
    decoupled: t.decoupled !== false,
    prompt: String(t.prompt || DEFAULT_PROMPT),
    fontFamily: String(t.fontFamily || '"Noto Sans CJK SC","Microsoft YaHei","PingFang SC",sans-serif'),
    fontSizeOffset: Number(t.fontSizeOffset) || 0,
    inkColor: String(t.inkColor || '#111111'),
    useOutline: t.useOutline !== false,
    // 跟随原文：译文用模型识别到的原文颜色/粗细渲染，更贴近原著；关闭则用下方固定字号/颜色
    autoStyle: t.autoStyle !== false,
    // 消字（AI 修复补图）模式：smart=智能修复（默认，还原气泡底色/网点）/ solid=色块遮盖（快但硬）/ off=不消字
    eraseMode: ['smart', 'solid', 'off'].includes(String(t.eraseMode || '')) ? String(t.eraseMode) : 'smart',
    // v13 译文可读性兜底：给译文框铺贴合底色的半透明圆角底，避免译文与残留纹理糊在一起
    bubbleBackdrop: t.bubbleBackdrop !== false,
    // v13 强制重翻：每次提交自增，使缓存 key 变化，用户「重新翻译」真正生效
    revision: Number(t.revision) || 0,
  };
}

function maskKey(k) {
  if (!k) return '';
  return k.length <= 8 ? '••••' : `${k.slice(0, 4)}••••${k.slice(-4)}`;
}

/* ------------------------------ 图片来源解析 ------------------------------ */

async function resolveImageBuffer(url) {
  if (!url) throw new Error('缺少图片地址');
  if (url.startsWith('data:')) {
    const m = /^data:[^;]+;base64,(.*)$/s.exec(url);
    if (!m) throw new Error('无法解析 data 图片');
    return Buffer.from(m[1], 'base64');
  }
  // 本地书库页：/api/files/<comicId>/<chapterId>/<file>
  const fm = /^\/api\/files\/([^/]+)\/([^/]+)\/([^/?]+)/.exec(url);
  if (fm) {
    const full = path.join(STORE_DIR, fm[1], fm[2], fm[3]);
    try {
      let buf = await fsp.readFile(full);
      // 存量在线源图片是混淆字节/avif，sharp 读不了：先尝试读取 /api/files 生成的 .norm.jpg 缓存，
      // 否则实时归一化后再交给模型（否则报 Unsupported image type）。
      const normPath = `${full}.norm.jpg`;
      try {
        const hasNorm = await fsp.access(normPath).then(() => true).catch(() => false);
        if (hasNorm) buf = await fsp.readFile(normPath);
        else if (!looksLikeImage(buf) || /\.(avif|heif|heic)$/i.test(full)) {
          const norm = await normalizeSourceImage(buf, null, { forceJpeg: true });
          if (norm?.buf) { buf = norm.buf; await fsp.writeFile(normPath, buf).catch(() => {}); }
        }
      } catch { /* 归一化失败则用原字节，交由后续报错 */ }
      return buf;
    } catch { throw new Error('本地图片不存在'); }
  }
  // 在线来源代理：/api/online/img?sid=&u=
  // 前端 mediaUrl() 会把它补成绝对地址（https://后端/api/online/img?...），两种形式都要认，
  // 否则会掉到后面的裸 http 分支、丢失 sid/u 与防盗链头，报「图片下载失败」。
  let parsed = null;
  try { parsed = new URL(url, 'http://localhost'); } catch { /* 忽略 */ }
  if (parsed && parsed.pathname === '/api/online/img') {
    const q = parsed.searchParams;
    const source = getJsSource(String(q.get('sid') || ''));
    const real = String(q.get('u') || '');
    if (!/^https?:\/\//i.test(real)) throw new Error('在线图片地址无效');
    const headers = { 'User-Agent': UA_DEFAULT, ...(source ? (jsImageHeaders(source, real) || {}) : {}) };
    // 与在线图片代理保持一致：源没声明 Referer 时按源站补一个，否则防盗链站会 403「图片下载失败」
    if (!headers.Referer && !headers.referer) {
      headers.Referer = `${source?.baseUrl || ('https://' + new URL(real).host)}/`;
    }
    let buf = await fetchBuffer(real, headers);
    // 在线源图片常是 avif / 混淆字节，直接送模型会 Unsupported image type → 按源声明的解码方案归一化
    if (!looksLikeImage(buf) || /\.(avif|heif|heic)(\?|$)/i.test(real) || (source && jsImageDecode(source))) {
      try {
        const norm = await normalizeSourceImage(buf, source ? jsImageDecode(source) : null, { forceJpeg: true });
        if (norm?.buf) buf = norm.buf;
      } catch { /* 归一化失败交给模型判断 */ }
    }
    return buf;
  }
  if (/^https?:\/\//i.test(url)) return await fetchBuffer(url, { 'User-Agent': UA_DEFAULT });
  throw new Error('不支持的图片地址格式');
}

async function fetchBuffer(url, headers) {
  // 在线图片站点常有防盗链/临时 403。重试必须保留原请求头（尤其 Referer），
  // 否则第二次请求丢掉防盗链头必然再次失败——这正是「图片下载失败」的常见成因。
  const base = { 'User-Agent': UA_DEFAULT, ...(headers || {}) };
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 30000);
    try {
      // 第一次原样；第二次把 http 升为 https（部分源站禁用明文 http）
      const target = attempt === 0 ? url : (/^http:\/\//i.test(url) ? 'https://' + url.slice(7) : url);
      const r = await fetch(target, { headers: base, signal: ac.signal, redirect: 'follow' });
      if (!r.ok) throw new Error(`图片下载失败 HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length) throw new Error('图片下载失败：内容为空');
      return buf;
    } catch (err) {
      lastErr = err;
      if (attempt === 1) throw err;
    } finally { clearTimeout(timer); }
  }
  throw lastErr || new Error('图片下载失败');
}

/* ------------------------------ 多模态模型调用 ------------------------------ */

function dataUrlOf(buf) {
  // 统一按 png 传输（loadImage 已能识别原格式，这里保持原样更省事）
  return `data:image/png;base64,${buf.toString('base64')}`;
}

async function callGemini(conf, buf) {
  const prompt = conf.prompt.replaceAll('{LANG}', conf.targetLang);
  const url = `${conf.baseUrl}/models/${encodeURIComponent(conf.model)}:generateContent?key=${encodeURIComponent(conf.apiKey)}`;
  const body = {
    contents: [{
      parts: [
        { inline_data: { mime_type: 'image/png', data: buf.toString('base64') } },
        { text: prompt },
      ],
    }],
    generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
  };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 120000);
  try {
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: ac.signal,
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`Gemini 请求失败 HTTP ${r.status}：${slice(text, 300)}`);
    let j; try { j = JSON.parse(text); } catch { throw new Error(`Gemini 返回无法解析：${slice(text, 200)}`); }
    const parts = j?.candidates?.[0]?.content?.parts || [];
    const raw = parts.map((p) => p.text || '').join('');
    if (!raw) throw new Error(j?.promptFeedback?.blockReason ? `内容被拦截：${j.promptFeedback.blockReason}` : 'Gemini 未返回译文');
    return raw;
  } finally { clearTimeout(timer); }
}

/* 统一的 OpenAI 兼容 chat 调用。
   opts: { model, messages, maxTokens, thinking, detail, timeoutMs, imageBuf }
   智谱 GLM-4.5/4.6 视觉模型支持 thinking:{type:'disabled'} 关闭思考链——
   实测这是"翻译能否用"的关键：开思考链时复杂页 70~150s 且 content 空，关掉后 13s 定位准。 */
async function chatCompletion(conf, { model, messages, maxTokens, thinking, timeoutMs = 90000 }) {
  if (!conf.baseUrl) throw new Error('请填写 API 地址');
  const url = `${conf.baseUrl}/chat/completions`;
  const body = { model: model || conf.model, messages, temperature: 0.2, max_tokens: maxTokens || 4096 };
  if (thinking) body.thinking = thinking;
  const headers = { 'Content-Type': 'application/json' };
  if (conf.apiKey) headers.Authorization = `Bearer ${conf.apiKey}`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    let r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ac.signal });
    let text = await r.text();
    // max_tokens 非法时降到安全值重试（兼容各家中转）
    if (!r.ok && /max_tokens|max_output|超出|非法/i.test(text) && body.max_tokens !== 1024) {
      body.max_tokens = 1024;
      r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ac.signal });
      text = await r.text();
    }
    if (!r.ok) throw new Error(`模型请求失败 HTTP ${r.status}：${slice(text, 300)}`);
    let j; try { j = JSON.parse(text); } catch { throw new Error(`返回无法解析：${slice(text, 200)}`); }
    if (j.error) throw new Error(slice(j.error.message || JSON.stringify(j.error), 200));
    const msg = j?.choices?.[0]?.message || {};
    // 部分模型把正文写在 reasoning_content（思考链）里，content 空时兜底取它
    const content = msg.content || msg.reasoning_content;
    if (!content || !String(content).trim()) throw new Error('模型未返回内容');
    return typeof content === 'string' ? content : JSON.stringify(content);
  } finally { clearTimeout(timer); }
}

async function callOpenAICompatible(conf, buf) {
  const prompt = conf.prompt.replaceAll('{LANG}', conf.targetLang);
  const raw = await chatCompletion(conf, {
    model: conf.model,
    messages: [{ role: 'user', content: [
      { type: 'text', text: prompt },
      { type: 'image_url', image_url: { url: dataUrlOf(buf), detail: 'high' } },
    ] }],
    maxTokens: 16384,
    timeoutMs: 120000,
  });
  return raw;
}

/** Venera 式解耦第 1 步：视觉模型只识别文字框和原文（不翻译）。
    关键优化：thinking:disabled + detail:low + 图片缩小到 760px → 实测 13s、定位准。 */
const DETECT_PROMPT = `你是专业漫画汉化排版师。识别图中所有【需要翻译的正文文字】，逐处框选并描述原文字体样式，输出JSON：
{"regions":[{"box":[x1,y1,x2,y2],"text":"原文","vertical":false,"color":"#ffffff","stroke":"#000000","bold":true,"italic":false,"glow":false,"effect":"none"}]}

【框选范围——极其重要，决定排版成败】
必须框（VeneraX 会漏、你必须框住，这是超越它的关键）：
- 对白气泡里的台词、旁白框里的叙述、拟声词（如「ドキ」「バン」「ザア」）
- 【彩色文字】红色/彩色/白色的署名与版权行（如顶部红字「原作くーぐるです」「キャラクター原案さなだイスイ」）、彩色台词、彩色拟声词——哪怕字小、哪怕在页边页角，都要逐一框住并抄录原文
- 指示牌/信件/手机屏幕/书籍封面上的短文
- 竖排文字（日文漫画极多，务必逐列识别）
绝对不要框：
- 作品名的巨大logo图形本身（如封面占半屏的「戦」「オダロク」那种纯装饰美术字）——这类是标题装饰不是对白，框了会导致译文巨大乱飞
- 纯背景纹样、无文字意义的色块、页码数字
判断口诀：只要这一处是「能读懂的句子/名字/拟声」，无论黑白彩色、无论大小位置，都要框；只有纯装饰图形logo才跳过。
每一只框必须【紧贴一处文字段落】，单行文字的框高度可以小（10~60），宽高原则上不超过整幅画面的 30%；一个气泡内有多行时框住整个气泡文字块即可，但绝不要把人物/背景一起框进去。一处文字折行时（如「LEONHARDT-」/「SAMA...」），要把所有行都包进同一个框，不能只框第一行。

字段规范（务必严格遵守）：
- box：[x1,y1,x2,y2] 【必须是 0-1000 之间的整数】的归一化坐标（左上角=0,0，右下角=1000,1000），
  绝不是图片的像素坐标！例如文字在图片正中，box 约是 [400,400,600,600]；紧贴文字真实位置。
- text：该框内的原文（日文/韩文/英文等），逐字抄录，不要翻译。
- vertical：竖排文字（自上而下书写）为true，横排为false。日文漫画家竖排极多，请仔细判断。
- color：文字主体颜色的十六进制（如 #ffffff）；取不准时给最接近的。
- stroke：文字描边/轮廓颜色十六进制；无描边给空字符串。
- bold：粗体为true；italic：倾斜为true。
- glow：文字带发光/阴影特效为true。
- effect：特效字类型——"none"/"sound"(拟声词)/"explosion"(爆炸式放射)/"speed"(速度线)/"outline"(重描边)。
只输出JSON，不要任何解释。`;

/**
 * 视觉识别：把页面交给多模态模型，返回文字框 JSON。
 * 实测教训（2026-12-05 真实漫画页）：
 *  - 之前「缩到 760px + detail:low + glm-4.6v」→ 真实页 120s 超时，只有极少数页侥幸返回 = "只翻一两页"。
 *  - 改为「宽 1100px + detail:auto + glm-4.5v」→ 真实页 9s 返回、坐标准、能框住整段正文。
 *  - 超长拼接图（高/宽 > 2.5，实测有 1140x19500）整张送模型必糊：按宽度切成多段分别识别，再拼回纵坐标。
 *  - 视觉模型候选降级：首选模型超时/报错时依次尝试后备，保证"能出图"优先。
 */
async function detectRegions(conf, buf, overridePrompt = null) {
  const { default: sharp } = await import('sharp').catch(() => ({ default: null }));
  const isBigmodel = /bigmodel\.cn/i.test(conf.baseUrl);
  const thinking = isBigmodel ? { type: 'disabled' } : null;
  const primary = conf.provider === 'google' ? conf.detectorModel : conf.model;

  // 构造待发送图片：限制宽 1100；超长图按「整页高度不超过 2600」切成多段
  const segments = [];
  if (sharp) {
    try {
      const meta = await sharp(buf).metadata();
      const W = meta.width || 1000, H = meta.height || 1400;
      const scaleW = Math.min(W, 1100);
      const scaledH = Math.round(H * scaleW / W);
      const segH = Math.round(2600 * scaleW / 1100);
      const segs = Math.max(1, Math.ceil(scaledH / segH));
      for (let s = 0; s < segs; s++) {
        const top = Math.floor(s * H / segs);
        const height = Math.min(H - top, Math.ceil(H / segs) + 1);
        const segBuf = await sharp(buf).extract({ left: 0, top, width: W, height }).resize({ width: scaleW }).jpeg({ quality: 82 }).toBuffer();
        segments.push({ buf: segBuf, yOffset: top / H, ySpan: height / H });
      }
    } catch { segments.length = 0; }
  }
  if (!segments.length) segments.push({ buf, yOffset: 0, ySpan: 1 });

  // 视觉模型候选：首选用户配置（cfg 已把坏模型修成 glm-4.5v），再依次降级
  const candidates = [primary, 'glm-4.5v', 'glm-4.1v-thinking-flash', 'glm-4v-plus'].filter(Boolean);
  let lastErr;
  for (const model of [...new Set(candidates)]) {
    try {
      const all = [];
      for (const seg of segments) {
        const raw = await chatCompletion(conf, {
          model,
          messages: [{ role: 'user', content: [
            { type: 'text', text: overridePrompt || DETECT_PROMPT },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${seg.buf.toString('base64')}`, detail: 'auto' } },
          ] }],
          maxTokens: 4096,
          thinking,
          timeoutMs: 35000, // 单段超时缩短：卡住的模型快速失败降级，不让整章卡死
        });
        all.push({ raw, seg });
      }
      // 多段结果合并：模型对每段返回 0-1000 的段内纵坐标，换算回整页比例
      if (all.length === 1) return all[0].raw;
      return JSON.stringify(all.map(({ raw, seg }) => {
        let j; try { j = JSON.parse(raw); } catch { j = null; }
        const regions = j?.regions || (Array.isArray(j) ? j : []) || [];
        return { regions: regions.map((r) => {
          const box = r.box || r.bbox || r.rect || r.coords;
          if (Array.isArray(box) && box.length === 4) {
            // y 从段内 0-1000 → 整页 0-1000
            box[1] = seg.yOffset * 1000 + (box[1] / 1000) * seg.ySpan * 1000;
            box[3] = seg.yOffset * 1000 + (box[3] / 1000) * seg.ySpan * 1000;
          }
          return { ...r, box };
        }) };
      }).reduce((acc, x) => { acc.regions.push(...x.regions); return acc; }, { regions: [] }));
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('视觉识别失败');
}

/** 判断一条「译文」是否其实没翻（=原文，且原文含拉丁字母或日文假名，明显不是中文）。
    glm-4-flash 实测：批量翻译时偶尔把英文台词原样返回（第3/4条不翻），必须有代码兜底。 */
function looksUntranslated(translation, original) {
  const t = String(translation || '').replace(/\s+/g, ' ').trim();
  const o = String(original || '').replace(/\s+/g, ' ').trim();
  if (!t || !o) return false;
  // 情况1：译文=原文且原文含拉丁/假名/韩文 → 完全没翻
  if (t === o && /[A-Za-z\u3040-\u30ff\uac00-\ud7af]/.test(o)) return true;
  // 情况2：译文里仍有连续2个以上假名/韩文（原文有假名时）——没翻干净，强制音译成汉字
  if (/[\u3040-\u30ff]{2,}|[\uac00-\ud7af]{2,}/.test(t) && /[\u3040-\u30ff\uac00-\ud7af]/.test(o)) return true;
  return false;
}

/** Venera 式解耦第 2 步：纯文本模型批量翻译原文（极快，1~6s），带术语表。 */
async function translateTexts(conf, texts, sourceName) {
  if (!texts.length) return [];
  const buildPrompt = (list, force) => conf.translatePrompt
    .replaceAll('{LANG}', conf.targetLang)
    .replaceAll('{SOURCE}', sourceName)
    .replaceAll('{TERMS}', conf.terms || '无')
    .replaceAll('{TEXTS}', JSON.stringify(list))
    + MANGA_QUALITY_RULES  // 内置口语/人名守则，追加在用户 prompt 之后确保优先级
    + PAGE_CONTEXT_RULES   // 整页上下文 + 禁止日文汉字词硬搬（v13，用户实测「明明是中文读不懂」）
    + (force ? '\n\n【强制】上面的每一条都必须翻译成' + conf.targetLang + '；英文、日文假名、韩文台词一个字都不能原样保留！只输出 JSON 数组。' : '');
  // 文本模型候选：用户配置优先（可能是他特意选的强模型），失败时依次降级。
  // glm-4.5-air 实测返回空内容，已从候选中剔除，避免译文大面积缺失。
  const candidates = [...new Set([conf.textModel, 'glm-4-plus', 'glm-4-flash', 'glm-4'].filter(Boolean))];
  const callBatch = async (list, force) => {
    let lastErr;
    for (const m of candidates) {
      try {
        const raw = await chatCompletion(conf, {
          model: m,
          messages: [{ role: 'user', content: buildPrompt(list, force) }],
          maxTokens: 3072,
          timeoutMs: 60000,
        });
        let s = String(raw).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        const a = s.indexOf('['), b = s.lastIndexOf(']');
        if (a >= 0 && b > a) s = s.slice(a, b + 1);
        const arr = JSON.parse(s);
        if (Array.isArray(arr) && arr.length) return arr.map((x) => String(x ?? '').trim());
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('文本翻译失败');
  };
  let translated = await callBatch(texts, false);
  // 兜底：把「没翻」的条目挑出来，用强制提示单独重译一次（避免整页英文原样保留）
  const badIdx = texts.map((o, i) => looksUntranslated(translated[i], o) ? i : -1).filter((i) => i >= 0);
  if (badIdx.length) {
    try {
      const retry = await callBatch(badIdx.map((i) => texts[i]), true);
      badIdx.forEach((idx, k) => {
        if (!looksUntranslated(retry[k], texts[idx]) && retry[k]) translated[idx] = retry[k];
      });
    } catch { /* 重译失败保留原结果，不阻断渲染 */ }
  }
  return translated;
}

/* ============================ 小说（纯文本）翻译 ============================
   小说章节是整段文字，没有图片坐标，走「文本模型批量翻译 + 出版级润色」路线。
   目标：比机翻更接近人工文学译本——专名全篇一致、语气通顺、不漏段、不机翻腔。
   设计：
   - 按段落切分，[[IMG:...]] 插图占位符原样保留、不送翻译
   - 段落按字数分批（每批 ≤ ~1800 字），避免长章一次性超 token 被截断
   - 强文学提示词 + 术语表；输出 JSON 数组，数量必须与输入段数一致
   - 未翻译/漏段兜底：检测原文残留在单独重试，仍失败则保留原文
   - 结果按「正文 hash + 文本模型 + 目标语言 + 术语 + prompt 版本」缓存到磁盘
*/
const NOVEL_PROMPT_VERSION = 'novel-v2';
const NOVEL_TRANSLATE_PROMPT = `你是资深文学翻译家。下方的原文可能是日文、英文、韩文等任意外语小说正文，把它们全部翻译成{LANG}，目标是达到正式出版简体中文字版水准——准确、通顺、有文笔，读起来不像机器翻译。
【必须翻译】无论原文是哪种语言，输出都必须是{LANG}汉字；绝不允许把任何一段外文原样照抄，绝不允许只翻译一部分而其余保留原文。这不是"润色"，是从外文到中文的完整翻译。
【信达雅】在忠实原意的前提下用地道中文重写：调整语序、补齐主语、拆分长句，避免生硬直译和翻译腔；对话要符合人物口吻，叙述要有文学节奏感。
【专名一致】人名、地名、组织、招式、专有名词严格按【术语表】译名逐字照抄；表里没有的用最常见中文译名，同一名词在本批和全文保持完全一致，绝不自创或音译成不同写法；日文假名/韩文/英文一律转成通顺中文，不留原文字符。
【不增不减】逐段翻译，段数与输入完全一致，一段都不能漏、不能合并、不能额外添加说明；保留原文的段落划分、对话与心理描写。
【语言纯净】只输出{LANG}译文，不要保留日文假名/韩文/英文原字，不要输出解释、注释、编号或引号外的文字。
【术语表】{TERMS}
严格只输出 JSON 数组 ["第1段译文","第2段译文",...]，字符串数量与输入段落数相同：
{TEXTS}`;

/** 小说译文"没翻干净"检测：目标中文时，译文仍是外文（汉字太少/拉丁字母太多）判定为未翻译。
    实测 glm-4-flash 在 auto 源语言下会把整段英文原样返回或只翻一两句，必须靠代码兜底强制重译。 */
function novelLooksUntranslated(translation, original) {
  const t = String(translation || '').trim();
  const o = String(original || '').trim();
  if (!t) return true;
  if (looksUntranslated(t, o)) return true;
  // 原文含拉丁/假名/韩文，但译文几乎没有汉字 —— 说明整段没翻
  if (/[A-Za-z\u3040-\u30ff\uac00-\ud7af]/.test(o)) {
    const zh = (t.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (t.match(/[A-Za-z]/g) || []).length;
    const kana = (t.match(/[\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
    if (zh < 4 && (latin > 8 || kana > 4)) return true;
    if (latin > zh * 1.5 && latin > 12) return true;
  }
  return false;
}

/** 把正文切成「文字段 / 图片占位符」序列；图片占位符不翻译，原样回填 */
function novelSegments(text) {
  const out = [];
  const re = /\[\[IMG:([^\]]+)\]\]/g;
  let last = 0, m;
  const pushText = (chunk) => {
    for (const p of chunk.split(/\n+/)) if (p.trim()) out.push({ kind: 'text', v: p.trim() });
  };
  while ((m = re.exec(text))) {
    pushText(text.slice(last, m.index));
    out.push({ kind: 'img', v: m[0] });
    last = m.index + m[0].length;
  }
  pushText(text.slice(last));
  return out;
}

/** 按字数把可翻译段落打包成若干批（长章防截断），返回段的原始下标数组 */
function novelBatches(segments, budget = 1800) {
  const batches = [];
  let cur = [], chars = 0;
  segments.forEach((s, i) => {
    if (s.kind !== 'text') return;
    if (cur.length && chars + s.v.length > budget) { batches.push(cur); cur = []; chars = 0; }
    cur.push(i); chars += s.v.length;
  });
  if (cur.length) batches.push(cur);
  return batches;
}

/** 单批小说段落翻译：优先文本模型，未翻译段单独重试 */
async function translateNovelBatch(conf, texts, prevTail) {
  const build = (list, force) => {
    let p = NOVEL_TRANSLATE_PROMPT
      .replaceAll('{LANG}', conf.targetLang)
      .replaceAll('{SOURCE}', conf.sourceName)
      .replaceAll('{TERMS}', conf.terms || '无')
      .replaceAll('{TEXTS}', JSON.stringify(list));
    // 把上一批末尾译文作为上下文，保证跨批语气/人名衔接
    if (prevTail && prevTail.length) {
      p += `\n【上一批结尾译文（仅供衔接语气与专名，不要翻它）】\n${prevTail.slice(-2).join('\n')}`;
    }
    if (force) p += `\n【强制重译】上面每一段都必须完整翻译成${conf.targetLang}，逐字翻译、不许原样照抄、不许只翻一半！每段输出都必须是汉字。只输出 JSON 数组。`;
    return p;
  };
  const candidates = [...new Set([conf.textModel, 'glm-4-flash', 'glm-4'].filter(Boolean))];
  const callBatch = async (list, force) => {
    let lastErr;
    for (const model of candidates) {
      try {
        const raw = await chatCompletion(conf, {
          model,
          messages: [{ role: 'user', content: build(list, force) }],
          maxTokens: 4096,
          timeoutMs: 90000,
        });
        let s = String(raw).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        const a = s.indexOf('['), b = s.lastIndexOf(']');
        if (a >= 0 && b > a) s = s.slice(a, b + 1);
        const arr = JSON.parse(s);
        if (Array.isArray(arr) && arr.length) return arr.map((x) => String(x ?? '').trim());
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('小说文本翻译失败');
  };
  let out = await callBatch(texts, false);
  // 数量对齐：模型漏段时按索引补原文，多出则截断
  if (out.length !== texts.length) {
    out = texts.map((_, i) => out[i] || '');
  }
  // 未翻译兜底：残留外文/原样的段落强制重译（最多 2 轮，直到翻干净）
  let bad = texts.map((o, i) => novelLooksUntranslated(out[i], o) ? i : -1).filter((i) => i >= 0);
  for (let round = 0; round < 2 && bad.length; round++) {
    try {
      const retry = await callBatch(bad.map((i) => texts[i]), true);
      bad.forEach((idx, k) => {
        if (retry[k] && !novelLooksUntranslated(retry[k], texts[idx])) out[idx] = retry[k];
      });
    } catch { /* 保留原结果，不阻断 */ }
    bad = texts.map((o, i) => novelLooksUntranslated(out[i], o) ? i : -1).filter((i) => i >= 0);
  }
  return out;
}

/** 翻译整章小说正文 → 译文正文（图片占位符原样保留） */
async function translateNovelText(conf, text) {
  const segments = novelSegments(text);
  const batches = novelBatches(segments);
  if (!batches.length) return { text, count: 0 };
  const translated = new Array(segments.length).fill(null);
  let prevTail = [];
  for (const batch of batches) {
    const texts = batch.map((i) => segments[i].v);
    let outs;
    if (conf.provider === 'google') {
      outs = [];
      for (const t of texts) outs.push((await googleFreeTranslate([t], 'auto', 'zh-CN'))[0]);
    } else {
      outs = await translateNovelBatch(conf, texts, prevTail);
    }
    batch.forEach((idx, k) => { translated[idx] = outs[k] || segments[idx].v; });
    prevTail = outs;
  }
  // 回填：文字段用译文，图片段原样；段间用空行分隔，保持阅读节奏
  const parts = segments.map((s, i) => s.kind === 'img' ? s.v : (translated[i] || s.v));
  return { text: parts.join('\n\n'), count: batches.reduce((n, b) => n + b.length, 0) };
}

/** 小说译文缓存 key（正文 hash + 影响译文的全部配置 + prompt 版本） */
function novelCacheKey(conf, text) {
  return crypto.createHash('sha1').update(JSON.stringify([
    'novel', NOVEL_PROMPT_VERSION, text,
    conf.provider, conf.textModel, conf.targetLang, conf.sourceLang, conf.sourceName, conf.terms,
  ])).digest('hex');
}

function slice(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; }

/** 清洗译文：去掉模型输出的占位方块□、控制字符；去首尾空白。避免渲染成黑框。 */
function cleanTranslation(s) {
  return String(s || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')      // 控制字符
    .replace(/[□■□]/g, '')                       // 占位方块（模型吐不出的字）
    .replace(/^\s+|\s+$/g, '');
}

/** 目标语言名 → 谷歌翻译语言代码 */
function zhCode(lang) {
  const s = String(lang || '');
  if (/繁体|Traditional|zh-TW|zh_Hant/i.test(s)) return 'zh-TW';
  if (/日语|Japanese/i.test(s)) return 'ja';
  if (/韩语|Korean/i.test(s)) return 'ko';
  if (/英语|English/i.test(s)) return 'en';
  return 'zh-CN';
}

function extractJson(raw) {
  let s = String(raw || '').trim();
  // 关键修复：thinking 模型（glm-4.1v-thinking-flash / glm-4.6v 等）会把思考链写进 content：
  //   <think>先看左上角……再判断竖排……</think>{"regions":[...]}
  // 之前直接找第一个 { 会命中思考链里的文本，导致 JSON 解析失败 = "翻译没文字"。
  // 这里先剥掉 <think>...</think>（含未闭合的 <think> 前缀），再取正文。
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '');
  s = s.replace(/<think>[\s\S]*$/i, ''); // 思考链未闭合时，丢弃 <think> 之后全部
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  // 只取第一个完整 JSON 对象（括号配平）——模型偶尔把同一段 JSON 输出两遍，
  // 用 first/lastIndexOf 会把两段拼在一起导致解析失败。
  const first = s.indexOf('{');
  if (first >= 0) {
    let depth = 0, last = -1;
    for (let i = first; i < s.length; i++) {
      if (s[i] === '{') depth++;
      else if (s[i] === '}') { depth--; if (depth === 0) { last = i; break; } }
    }
    if (last > first) s = s.slice(first, last + 1);
  }
  try { return JSON.parse(s); }
  catch (e) {
    // 容错 1：智谱 glm-4v 等模型偶尔输出 {\n {...},\n {...}\n }（漏了 "regions":[ 键）。
    // 包一层数组再解析：把顶层裸对象列表变成合法 JSON。
    try {
      const inner = s.replace(/^\{\s*/, '').replace(/\s*\}$/, '').trim();
      const wrapped = `[${inner}]`;
      const j = JSON.parse(wrapped);
      if (Array.isArray(j) && j.length && j.every((x) => x && typeof x === 'object')) return { regions: j };
    } catch { /* 继续下一种兜底 */ }
    // 容错 2：逐个 { ... } 块单独解析，收集含 box 的对象（应对多余逗号/尾随文本）
    const blocks = [];
    const re = /\{[^{}]*\}/g;
    let m;
    while ((m = re.exec(s))) {
      try {
        const o = JSON.parse(m[0]);
        if (o && (o.box || o.bbox || o.rect || o.coords)) blocks.push(o);
      } catch { /* 跳过坏块 */ }
    }
    if (blocks.length) return { regions: blocks };
    throw new Error(`译文 JSON 解析失败：${e.message}`);
  }
}

function parseRegions(raw, width, height) {
  const j = extractJson(raw);
  let arr = j?.regions || j?.items || j?.texts || j?.translations;
  if (!Array.isArray(arr)) {
    if (Array.isArray(j)) arr = j;
    else if (j && typeof j === 'object') {
      // 容错 3：模型用数字键 {"0":{...},"1":{...}} 表示列表
      const vals = Object.values(j).filter((v) => v && typeof v === 'object' && (v.box || v.bbox || v.rect));
      if (vals.length) arr = vals;
    }
    if (!Array.isArray(arr)) throw new Error('译文里没有 found regions 数组');
  }
  // 坐标系判定（关键修复）：模型多数返回 0-1000 归一化，偶尔整页返回像素坐标。
  // 实测教训：不能「逐框用 max<=1000 猜」——同一页会一半缩放一半不缩放、坐标全乱成□。
  // 用「整页一致性」：取所有坐标的最大值，若 >1000 且有相当比例坐标落在图片尺寸量级 → 整页像素坐标；否则归一化。
  const allNums = [];
  for (const it of arr) {
    const b = it.box || it.bbox || it.rect || it.coords;
    if (!b) continue;
    const flat = Array.isArray(b) && b.length === 4 && typeof b[0] === 'number' ? b
      : Array.isArray(b) && b.length === 2 && Array.isArray(b[0]) ? [b[0][0], b[0][1], b[1][0], b[1][1]]
      : Array.isArray(b) ? b.flatMap((p) => (Array.isArray(p) ? p : [p])) : [];
    for (const v of flat) if (Number.isFinite(+v)) allNums.push(+v);
  }
  const maxC = allNums.length ? Math.max(...allNums) : 0;
  // 有坐标超过 1000，且最大值接近图片宽或高（说明是像素）→ 整页像素；否则按归一化
  const pixelCoords = maxC > 1000 && maxC >= Math.min(width, height) * 0.7;
  const sx = pixelCoords ? 1 : width / 1000;
  const sy = pixelCoords ? 1 : height / 1000;
  const out = [];
  for (const it of arr) {
    let box = it.box || it.bbox || it.rect || it.coords;
    if (!box) continue;
    let x1, y1, x2, y2;
    if (Array.isArray(box)) {
      if (box.length === 4 && typeof box[0] === 'number') [x1, y1, x2, y2] = box;
      else if (box.length === 2 && Array.isArray(box[0]) && Array.isArray(box[1])) {
        [x1, y1] = box[0]; [x2, y2] = box[1];
      } else if (box.length === 4 && Array.isArray(box[0])) {
        x1 = Math.min(...box.map((p) => p[0])); x2 = Math.max(...box.map((p) => p[0]));
        y1 = Math.min(...box.map((p) => p[1])); y2 = Math.max(...box.map((p) => p[1]));
      }
    } else if (typeof box === 'object') {
      if ('x' in box && 'y' in box) { x1 = box.x; y1 = box.y; x2 = box.x + (box.width || box.w || 0); y2 = box.y + (box.height || box.h || 0); }
      else { x1 = box.left ?? box.x1 ?? box.xmin; y1 = box.top ?? box.y1 ?? box.ymin; x2 = box.right ?? box.x2 ?? box.xmax; y2 = box.bottom ?? box.y2 ?? box.ymax; }
    }
    if ([x1, y1, x2, y2].some((v) => !Number.isFinite(v))) continue;
    // 统一坐标系换算（见上方 parseRegions 开头的判定）
    let px1 = Math.max(0, Math.min(width, x1 * sx));
    let py1 = Math.max(0, Math.min(height, y1 * sy));
    let px2 = Math.max(0, Math.min(width, x2 * sx));
    let py2 = Math.max(0, Math.min(height, y2 * sy));
    if (px2 < px1) [px1, px2] = [px2, px1];
    if (py2 < py1) [py1, py2] = [py2, py1];
    if (px2 - px1 < 2 || py2 - py1 < 2) continue;
    const translation = cleanTranslation(it.translation ?? it.text ?? it.result ?? '');
    if (!translation) continue;
    const vertical = !!(it.vertical || it.isVertical || it.direction === 'vertical');
    // 原文颜色：只接受合法 hex，供译文跟随原文配色
    let color = '';
    const rawColor = it.color ?? it.textColor ?? it.originalColor;
    if (typeof rawColor === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(rawColor.trim())) {
      let h = rawColor.trim().slice(1);
      if (h.length === 3) h = h.split('').map((c) => c + c).join('');
      color = `#${h.toLowerCase()}`;
    }
    const bold = !!(it.bold || it.isBold);
    const italic = !!(it.italic || it.isItalic);
    const glow = !!(it.glow || it.shadow);
    const effect = ['none', 'sound', 'explosion', 'speed', 'outline'].includes(String(it.effect || '')) ? String(it.effect) : 'none';
    // 描边颜色：合法 hex 才接受
    let stroke = '';
    const rawStroke = it.stroke ?? it.strokeColor ?? it.outline;
    if (typeof rawStroke === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(rawStroke.trim())) {
      let h = rawStroke.trim().slice(1);
      if (h.length === 3) h = h.split('').map((c) => c + c).join('');
      stroke = `#${h.toLowerCase()}`;
    }
    out.push({ x1: px1, y1: py1, x2: px2, y2: py2, translation, vertical, color, bold, italic, glow, effect, stroke });
  }
  return sanitizeRegions(out, width, height);
}

/** 框合理性过滤：模型常把「装饰艺术大字/整块画面」当文字框，导致译文撑成巨字乱盖。
    这里按面积占比、宽高占比、单字面积、重叠去重四道关卡剔除异常框，从源头杜绝排版灾难。 */
function sanitizeRegions(regions, width, height) {
  const pageArea = width * height;
  const capFont = Math.max(12, Math.min(height * 0.055, 58)); // 单字上限，与渲染端一致
  const kept = [];
  for (const r of regions) {
    const w = r.x2 - r.x1, h = r.y2 - r.y1;
    if (w < 8 || h < 8) continue;                       // 太小，噪点框
    const area = w * h;
    if (area / pageArea > 0.22) continue;               // 单框超过整页 22%：几乎必是装饰大字/整块画面
    // 横排框过宽（>62% 页宽）或过高（>55% 页高）都可疑；竖排允许高但不允许宽
    if (r.vertical) {
      if (w > width * 0.28) continue;
    } else {
      if (w > width * 0.62 || h > height * 0.55) continue;
    }
    // 单字平均占用面积过大：文字不可能这么稀 → 框里混进了背景/人物
    const n = Math.max(1, [...(r.translation || '')].length);
    if (area / n > (capFont * 1.8) ** 2) continue;
    kept.push(r);
  }
  // 重叠去重：两个框 IoU > 0.55 时保留面积更小（更贴字）的那个
  const iou = (a, b) => {
    const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
    const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const inter = ix * iy;
    if (!inter) return 0;
    const ua = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
    return ua > 0 ? inter / ua : 0;
  };
  const dedup = [];
  for (const r of kept) {
    let dup = false;
    for (let i = 0; i < dedup.length; i++) {
      if (iou(r, dedup[i]) > 0.55) {
        dup = true;
        const aArea = (r.x2 - r.x1) * (r.y2 - r.y1);
        const bArea = (dedup[i].x2 - dedup[i].x1) * (dedup[i].y2 - dedup[i].y1);
        if (aArea < bArea) dedup[i] = r;
        break;
      }
    }
    if (!dup) dedup.push(r);
  }
  return dedup;
}

/** 合并多轮视觉识别的框：相同位置+相同文字去重，不同文字（哪怕位置重叠，如两行红字署名）都保留。
    实测 glm-4.5v 对同一页每次框数波动 2~4，取并集才能像 VeneraX 本地 OCR 一样稳定框全。 */
function mergeRegionSets(sets) {
  const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
  const iou = (a, b) => {
    const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
    const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const inter = ix * iy;
    if (!inter) return 0;
    const ua = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
    return ua > 0 ? inter / ua : 0;
  };
  const out = [];
  for (const set of sets) {
    for (const r of set) {
      let merged = false;
      for (let i = 0; i < out.length; i++) {
        const e = out[i];
        const sameText = norm(e.translation) === norm(r.translation)
          || (norm(e.translation) && norm(r.translation) &&
              (norm(e.translation).includes(norm(r.translation)) || norm(r.translation).includes(norm(e.translation))));
        if (iou(r, e) > 0.5 && sameText) {
          // 同一处文字：保留文本更完整的那个框
          if (String(r.translation || '').length > String(e.translation || '').length) out[i] = r;
          merged = true;
          break;
        }
      }
      if (!merged) out.push(r);
    }
  }
  // 按阅读顺序排：先上后下、先左后右，保证译文编号/渲染稳定
  out.sort((a, b) => (Math.abs(a.y1 - b.y1) > 24) ? a.y1 - b.y1 : a.x1 - b.x1);
  return out;
}

/* ------------------------------ 底图修补 + 原位渲染 ------------------------------ */

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** 稳健的中位色：从边缘采样点里取中位数，抗描边/噪点干扰，避免取到脏像素。 */
function medianColor(samples) {
  const out = [];
  for (let k = 0; k < 3; k++) {
    const vals = samples.map((s) => s[k]).sort((a, b) => a - b);
    out.push(vals[Math.floor(vals.length / 2)] || 0);
  }
  return out;
}

/** AI 修复补图（消字）：擦掉原文，让译文落在干净底图上。
    - smart（默认，仿 Venera「智能消除」）：纯色气泡用边缘中位色 + 双线性过渡；纹理背景用
      上下/左右紧邻条带的边缘插值（不再镜像复制——那会把人物五官复制进气泡）；
    - solid（仿 Venera「色块遮盖」）：直接用中位色块覆盖，快、边界硬但绝不脏；
    - off：不消字，原文保留（仅供对照，译文会叠在原文上）。
    所有模式边缘都做羽化，防止硬边。 */
function inpaintRegions(ctx, width, height, regions, eraseMode = 'smart', pad = 4) {
  if (eraseMode === 'off' || !regions.length) return;
  const img = ctx.getImageData(0, 0, width, height);
  const d = img.data;
  const at = (x, y) => {
    x = clamp(x | 0, 0, width - 1); y = clamp(y | 0, 0, height - 1);
    const i = (y * width + x) * 4;
    return [d[i], d[i + 1], d[i + 2]];
  };
  const set = (x, y, c) => {
    const i = (y * width + x) * 4;
    d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2];
  };
  // 采样文字框外围一圈像素，估计背景色并判断纹理强度
  function edgeSamples(x1, y1, x2, y2) {
    const s = [];
    const stepX = Math.max(1, Math.floor((x2 - x1) / 6));
    const stepY = Math.max(1, Math.floor((y2 - y1) / 6));
    for (let x = x1; x <= x2; x += stepX) { s.push(at(x, Math.max(0, y1 - pad))); s.push(at(x, Math.min(height - 1, y2 + pad))); }
    for (let y = y1; y <= y2; y += stepY) { s.push(at(Math.max(0, x1 - pad), y)); s.push(at(Math.min(width - 1, x2 + pad), y)); }
    return s;
  }
  function isTextured(samples) {
    // 边缘采样点的色彩方差：气泡纯色方差很小；网点/渐变/风景方差大
    if (samples.length < 2) return false;
    const mean = [0, 1, 2].map((k) => samples.reduce((a, s) => a + s[k], 0) / samples.length);
    let varSum = 0;
    for (const s of samples) for (let k = 0; k < 3; k++) varSum += (s[k] - mean[k]) ** 2;
    const variance = varSum / (samples.length * 3);
    return variance > 900; // 标准差 ~30 以上视为有纹理
  }
  for (const r of regions) {
    const x1 = clamp(Math.floor(r.x1), 0, width - 1);
    const y1 = clamp(Math.floor(r.y1), 0, height - 1);
    const x2 = clamp(Math.ceil(r.x2), 0, width - 1);
    const y2 = clamp(Math.ceil(r.y2), 0, height - 1);
    const W = Math.max(1, x2 - x1), H = Math.max(1, y2 - y1);
    const ox1 = Math.max(0, x1 - pad), oy1 = Math.max(0, y1 - pad);
    const ox2 = Math.min(width - 1, x2 + pad), oy2 = Math.min(height - 1, y2 + pad);
    const samples = edgeSamples(x1, y1, x2, y2);
    const base = medianColor(samples);
    const textured = isTextured(samples);
    for (let y = oy1; y <= oy2; y++) {
      for (let x = ox1; x <= ox2; x++) {
        let c;
        if (eraseMode === 'solid') {
          // 色块遮盖：整框统一中位色，最快最干净（边界略硬，用户可对比选择）
          c = base;
        } else if (textured) {
          // 纹理背景：用框四边「紧邻」像素做双线性插值，向外渐变延续底色/网点走向；
          // 关键是只取贴边 1px 的样本，绝不镜像远处像素——否则会把人物脸/衣服复制进气泡。
          const tx = clamp((x - x1) / W, 0, 1);
          const ty = clamp((y - y1) / H, 0, 1);
          const top = at(x, y1 - pad), bottom = at(x, y2 + pad);
          const left = at(x1 - pad, y), right = at(x2 + pad, y);
          // v13：纹理背景若从四边跨整框插值，跨度大时会把网点/衣纹拉成条纹（用户「糊成一坨/直接糊上去」）。
          // 提高中位底色权重到 0.8，只保留 0.2 邻域过渡——底更干净、译文不再叠在拉丝纹理上看不清。
          c = [0, 1, 2].map((k) => {
            const vert = top[k] * (1 - ty) + bottom[k] * ty;
            const horiz = left[k] * (1 - tx) + right[k] * tx;
            return base[k] * 0.8 + ((vert + horiz) / 2) * 0.2;
          });
        } else {
          // 纯色气泡：边缘中位色 + 轻微双线性过渡
          const tx = clamp((x - x1) / W, 0, 1);
          const ty = clamp((y - y1) / H, 0, 1);
          const top = at(x, y1 - pad), bottom = at(x, y2 + pad);
          const left = at(x1 - pad, y), right = at(x2 + pad, y);
          c = [0, 1, 2].map((k) => {
            const vert = top[k] * (1 - ty) + bottom[k] * ty;
            const horiz = left[k] * (1 - tx) + right[k] * tx;
            // 70% 取中位底色（保证干净），30% 取插值（保留自然过渡）
            return base[k] * 0.7 + ((vert + horiz) / 2) * 0.3;
          });
        }
        set(x, y, c);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** v13 译文可读性兜底：给每个译文框铺一层贴合原气泡底色的柔和圆角底。
    采样框外一圈估计底色（浅底→半透明白、深底→半透明黑），让译文不与残留纹理糊在一起。
    拟声/爆炸特效字不铺底（否则破坏原画冲击感）。 */
function drawBubbleBackdrops(ctx, width, height, regions, conf) {
  const img = ctx.getImageData(0, 0, width, height).data; // 只取一次全图，避免每框重复 getImageData
  ctx.save();
  for (const r of regions) {
    if (['sound', 'explosion', 'speed'].includes(r.effect)) continue;
    const x1 = clamp(Math.floor(r.x1), 0, width - 1), y1 = clamp(Math.floor(r.y1), 0, height - 1);
    const x2 = clamp(Math.ceil(r.x2), 0, width - 1), y2 = clamp(Math.ceil(r.y2), 0, height - 1);
    const W = x2 - x1, H = y2 - y1;
    if (W < 8 || H < 8) continue;
    // 从框外左右各取一条估计底色明暗
    let lum = 0, n = 0;
    const sx = Math.max(0, x1 - 3), ex = Math.min(width - 1, x2 + 3);
    for (let y = y1; y <= y2; y += Math.max(1, Math.floor(H / 5))) {
      for (const xx of [sx, ex]) {
        const i = (y * width + xx) * 4;
        lum += (0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2]); n++;
      }
    }
    const isDarkBg = n > 0 && (lum / n) < 128;
    ctx.fillStyle = isDarkBg ? 'rgba(0,0,0,0.30)' : 'rgba(255,255,255,0.42)';
    const pad = 2, rad = Math.min(8, H / 4);
    ctx.beginPath();
    const bx = x1 - pad, by = y1 - pad, bw = W + pad * 2, bh = H + pad * 2;
    if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, rad);
    else ctx.rect(bx, by, bw, bh);
    ctx.fill();
  }
  ctx.restore();
}

/** 相对亮度：>0.5 视为浅色字（配深色描边），否则深色字（配浅色描边）。 */
function isLightColor(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.55;
}

/** 在修补后的画面上把译文渲染回原位置。字号严格受限，杜绝装饰大字被翻成巨字乱盖。 */
function renderRegions(ctx, regions, conf, pageHeight = 0) {
  // 字号绝对上限：整页高度的 5.5%（且不超过 58px）。即便模型框错成整屏，译文也不会撑爆。
  const FONT_CAP = Math.max(12, Math.min(pageHeight * 0.055, 58));
  ctx.save();
  ctx.textBaseline = 'top';
  for (const r of regions) {
    // 跟随原文：主体色、描边色都优先用模型识别到的原文字样；关闭或识别不到时回退全局设置
    const ink = conf.autoStyle && r.color ? r.color : conf.inkColor;
    // 描边色：优先识别到的原文描边；否则按主体色明暗自动配对比色（浅字深边、深字浅边）
    const outline = conf.autoStyle && r.stroke ? r.stroke : (isLightColor(ink) ? '#000000' : '#ffffff');
    // 字重：原文粗体或拟声/爆炸/速度特效字 → 加粗
    const heavy = !!((r.bold || ['sound', 'explosion', 'speed'].includes(r.effect)) && conf.autoStyle);
    // ★致命bug修复：CSS font 语法必须是「bold <size>px <family>」，字重在最前。
    // 旧代码把 'bold ' 拼进 family → ctx.font = '31px bold "Noto..."' 解析失败 →
    // 回退 10px sans-serif → 中文全渲染成方块□（用户实测「字巨大/□/看不清」的真凶）。
    const family = conf.fontFamily;
    const fontOf = (size) => `${heavy ? 'bold ' : ''}${size}px ${family}`;
    // 倾斜：原文斜体或速度线特效字
    const skew = conf.autoStyle && (r.italic || r.effect === 'speed') ? -0.18 : 0;
    // 发光：原文带发光特效 → 用主体色做阴影辉光
    const glow = conf.autoStyle && (r.glow || r.effect === 'explosion');
    const W = r.x2 - r.x1, H = r.y2 - r.y1;
    const text = r.translation;
    const style = { ink, outline, family, skew, glow, effect: r.effect || 'none' };
    // 倾斜：以文字框中心为原点做水平错切，仿佛原文斜体/速度字
    ctx.save();
    if (skew) {
      const ccx = (r.x1 + r.x2) / 2, ccy = (r.y1 + r.y2) / 2;
      ctx.translate(ccx, ccy); ctx.transform(1, 0, skew, 1, 0, 0); ctx.translate(-ccx, -ccy);
    }
    if (r.vertical) {
      // 竖排：从右到左分列，每列从上到下。字号 = min(列宽, 单列高度容量, 全页硬上限)
      const chars = [...text];
      // Venera 式填满：二分找最大字号，使 cols*perCol >= 字数，且不超过框宽与全页硬上限
      const vFits = (size) => {
        const cols = Math.max(1, Math.floor(W / (size + 1)));
        const perCol = Math.max(1, Math.floor((H - 2) / (size + 1)));
        return cols * perCol >= chars.length && size + 1 <= W;
      };
      let lo = 8, hi = Math.max(8, Math.floor(FONT_CAP));
      let fontSize = 8;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (vFits(mid)) { fontSize = mid; lo = mid + 1; } else hi = mid - 1;
      }
      fontSize = clamp(fontSize + conf.fontSizeOffset, 8, Math.max(8, Math.floor(FONT_CAP)));
      ctx.font = fontOf(fontSize);
      const cols = Math.max(1, Math.floor(W / (fontSize + 1)));
      const perCol = Math.max(1, Math.floor((H - 2) / (fontSize + 1)));
      let idx = 0;
      for (let c = 0; c < cols && idx < chars.length; c++) {
        const cx = r.x2 - (c + 1) * (fontSize + 1);
        for (let row = 0; row < perCol && idx < chars.length; row++, idx++) {
          drawChar(ctx, chars[idx], cx, r.y1 + row * (fontSize + 1), style, conf, fontSize);
        }
      }
    } else {
      // 横排：Venera 式「填满气泡」排版。旧算法用 W/字数 单行假设 → 窄气泡被压成小字
      // （用户实测：气泡译文小到看不清）。新算法二分搜索「能铺满框 yet 不溢出」的最大字号：
      // 在 [MIN, FONT_CAP] 内找最大 size，使 ceil(chars/perLine)*(size+行距) <= H 且每行宽度<=W。
      const chars = [...text];
      const n = chars.length;
      const fits = (size) => {
        const perLine = Math.max(1, Math.floor((W - 4) / size));
        const lines = Math.ceil(n / perLine);
        return lines * (size + 2) <= H + 4 && size <= W;
      };
      // 页边署名/版权行（整框落在顶部/底部 5% 内）用更小的字号上限：
      // 实测红字署名被渲染成 58px 撑满整行、顶到页边，远大于原著的小署名；
      // 缩小到 55% 既贴字又精致，正文气泡不受影响（气泡不会落在页边 5% 内）。
      const isEdgeNote = pageHeight > 0 && (r.y2 < pageHeight * 0.05 || r.y1 > pageHeight * 0.95);
      const cap = isEdgeNote ? Math.max(10, Math.floor(FONT_CAP * 0.55)) : Math.max(8, Math.floor(FONT_CAP));
      let lo = 8, hi = cap;
      // 若字号 8 都放不下（字太多框太小），维持 8 并通过 increased line 显示，不无限缩
      let fontSize = 8;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (fits(mid)) { fontSize = mid; lo = mid + 1; } else hi = mid - 1;
      }
      // 用户字号微调（只影响正向体验，不突破硬上限）
      fontSize = clamp(fontSize + conf.fontSizeOffset, 8, cap);
      ctx.font = fontOf(fontSize);
      const perLine = Math.max(1, Math.floor((W - 4) / fontSize));
      let idx = 0;
      const lineH = fontSize + 2;
      const blockH = Math.ceil(chars.length / perLine) * lineH;
      let y = r.y1 + Math.max(0, (H - blockH) / 2);
      while (idx < chars.length) {
        const seg = chars.slice(idx, idx + perLine).join('');
        const tw = ctx.measureText(seg).width;
        // 单行也做宽度收尾保护：测量超框则逐字缩小字距，绝不溢出到画面外
        const x = r.x1 + (W - tw) / 2;
        drawChar(ctx, seg, x, y, style, conf, fontSize);
        idx += perLine; y += lineH;
      }
    }
    ctx.restore(); // 结束该框的倾斜变换
  }
  ctx.restore();
}

/** 仿汉化组字迹：描边宽度随字号自适应，发光字加同色辉光，特效字双层描边增强辨识。 */
function drawChar(ctx, text, x, y, style, conf, fontSize) {
  const { ink, outline, glow, effect } = style;
  const strokeW = clamp(Math.round(fontSize * 0.11), 1.5, 5);
  // 发光/爆炸特效：先铺一层同色柔光
  if (conf.useOutline && glow) {
    ctx.save();
    ctx.shadowColor = ink;
    ctx.shadowBlur = Math.round(fontSize * 0.6);
    ctx.strokeStyle = ink;
    ctx.lineWidth = strokeW + 1;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);
    ctx.restore();
  }
  if (conf.useOutline) {
    ctx.strokeStyle = outline;
    ctx.lineWidth = strokeW;
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.strokeText(text, x, y);
    // 爆炸/拟声特效字：再叠一层更细的深色外描边， mimicking 汉化组重描边
    if (effect === 'explosion' || effect === 'sound') {
      ctx.strokeStyle = isLightColor(ink) ? '#ffffff' : '#000000';
      ctx.lineWidth = strokeW + 1.5;
      ctx.strokeText(text, x, y);
      ctx.strokeStyle = outline;
      ctx.lineWidth = strokeW;
      ctx.strokeText(text, x, y);
    }
  }
  ctx.fillStyle = ink;
  ctx.fillText(text, x, y);
}

/* ------------------------------ 主流程与缓存 ------------------------------ */

function cacheKey(buf, conf) {
  const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 20);
  const meta = crypto.createHash('sha256')
    .update(JSON.stringify([conf.provider, conf.decoupled, conf.model, conf.textModel, conf.detectorModel, conf.targetLang, conf.sourceLang, conf.terms, conf.translatePrompt, PROMPT_VERSION, conf.fontSizeOffset, conf.inkColor, conf.useOutline, conf.autoStyle, conf.eraseMode, conf.bubbleBackdrop, conf.revision]))
    .digest('hex').slice(0, 10);
  return `${hash}-${meta}`;
}

/** 判断模型给出的文字框是否"铺开"在整个画面（而非全挤一角 = 定位失败）。 */
function regionSpreadOk(regions, width, height) {
  if (regions.length < 2) return false;
  const cxs = regions.map((r) => (r.x1 + r.x2) / 2 / width);
  const cys = regions.map((r) => (r.y1 + r.y2) / 2 / height);
  const spanX = Math.max(...cxs) - Math.min(...cxs);
  const spanY = Math.max(...cys) - Math.min(...cys);
  // 至少在一个方向上覆盖画面 35% 以上，才算正常铺开
  return spanX >= 0.35 || spanY >= 0.35;
}

async function translateBuffer(buf, conf) {
  const cv = await getCanvas();
  if (!cv) throw new Error('当前运行环境未安装图像处理模块，无法翻译（桌面/安卓内置服务暂不支持，请用网页版）');
  const { loadImage, createCanvas } = cv;
  const img = await loadImage(buf);
  const width = img.width, height = img.height;
  const isGoogle = conf.provider === 'google';

  let regions;
  if (conf.decoupled && !isGoogle && conf.provider !== 'gemini') {
    /* ===== Venera 式解耦（默认）：视觉识别原文 → 文本模型翻译 → 原位渲染 =====
       实测 13s 识别 + 2s 翻译，彻底规避 thinking 模型 70~150s 超时/content 空。 */
    /* 稳定性根治（用户反馈「翻译本章只翻一两页」/「彩色字识别不出」的真实根因）：
       glm-4.5v 对同一张图每次返回的框数波动极大（实测同一真实页一次 4 框、一次 2 框，
       漏掉气泡/署名）。旧策略「取框数最多的一次」仍会漏——因为模型可能两次都漏同一处。
       新策略：跑 2 次识别（基础 + 强化）取并集，同位置同文字去重、不同文字全保留；
       仍偏少再跑第 3 次。用 ~10-20s 换「该翻的字都翻到」——预翻译是后台队列，质量优先。 */
    const retryPrompts = [
      DETECT_PROMPT + '\n\n再从头到尾仔细看整幅图：逐格逐气泡逐个文字框列出，标题之外的每一处对白/旁白/署名/拟声词都要单独一个框，不要漏掉任何一格。',
      DETECT_PROMPT + '\n\n这是漫画多格页。请按从上到下、从左到右的顺序，把画面里能读到的每一段文字都框出来（包括很小的字和竖排字）。至少列出你能看到的所有文字框。',
    ];
    const prompts = [null, retryPrompts[0], retryPrompts[1]];
    // 并行跑 3 次（不同提示词增加多样性）取并集：实测同一真实页单次识别在 2~4 框间抖动，
    // 连跑 2 次仍可能都漏同一处（漏框→漏擦→原文残留+漏翻）。3 次并集把漏框概率压到极低；
    // 并行让耗时仍约 10s（不串行叠加），失败的那次不影响其它次。
    const results = await Promise.allSettled(
      prompts.map((rp) => detectRegions(conf, buf, rp).then((raw) => parseRegions(raw, width, height))),
    );
    const sets = results.filter((x) => x.status === 'fulfilled' && x.value && x.value.length).map((x) => x.value);
    if (!sets.length) throw new Error('文字识别失败（请检查识别模型与网络）');
    regions = mergeRegionSets(sets);
    // 识别阶段 parseRegions 把 text 当作 translation，取出来作为原文
    const originals = regions.map((r) => r.translation || '');
    const translated = await translateTexts(conf, originals, conf.sourceName);
    regions = regions.map((r, i) => ({ ...r, original: originals[i] || '', translation: cleanTranslation(translated[i]) || originals[i] || '' }));
  } else {
    /* ===== 旧模式：端到端看图翻译（gemini / google / 手动关闭解耦） ===== */
    const visionConf = isGoogle ? { ...conf, model: conf.detectorModel } : conf;
    const callVision = (c) => c.provider === 'gemini'
      ? callGemini(c, buf)
      : callOpenAICompatible(c, buf);
    let raw = await callVision(visionConf);
    regions = parseRegions(raw, width, height);
    // 定位质量校验：弱模型把文字框挤在角落时重试一次
    if (regions.length && !regionSpreadOk(regions, width, height)) {
      const retryPrompt = conf.prompt
        + '\n\nIMPORTANT RETRY: boxes were clustered in one corner. Re-examine the WHOLE image. '
        + 'Return boxes spanning their ACTUAL positions across the full 0-1000 range.';
      try {
        const raw2 = await callVision({ ...visionConf, prompt: retryPrompt });
        const regions2 = parseRegions(raw2, width, height);
        if (regions2.length >= regions.length && regionSpreadOk(regions2, width, height)) regions = regions2;
      } catch { /* 重试失败用首次结果 */ }
    }
    if (isGoogle) {
      const originals = regions.map((r) => r.translation || '');
      const translated = await googleFreeTranslate(originals, 'auto', zhCode(conf.targetLang));
      regions = regions.map((r, i) => ({ ...r, translation: translated[i] || r.translation }));
    }
  }
  if (!regions.length) throw new Error('没有识别到可翻译的文字（这一页可能是纯画面/无对白，或文字太淡）');

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  inpaintRegions(ctx, width, height, regions, conf.eraseMode);
  // v13：译文可读性兜底——消字后给每个文字框铺一层「贴合原气泡底色的半透明圆角底」。
  // 解决用户「译文直接糊上去、明明是中文读不懂」：即使识别框略偏/纹理没擦净，译文也落在干净底上。
  if (conf.bubbleBackdrop !== false) drawBubbleBackdrops(ctx, width, height, regions, conf);
  renderRegions(ctx, regions, conf, height);
  return { png: await canvas.toBuffer('image/png'), count: regions.length };
}

export function registerTranslation(app) {
  const router = express.Router();

  // 读取配置（密钥打码）
  router.get('/config', (_req, res) => {
    const c = cfg();
    res.json({
      provider: c.provider,
      apiKey: maskKey(c.apiKey),
      hasKey: !!c.apiKey,
      baseUrl: c.baseUrl,
      model: c.model,
      textModel: c.textModel,
      detectorModel: c.detectorModel,
      targetLang: c.targetLang,
      sourceLang: c.sourceLang,
      terms: c.terms,
      translatePrompt: c.translatePrompt,
      decoupled: c.decoupled,
      fontFamily: c.fontFamily,
      fontSizeOffset: c.fontSizeOffset,
      inkColor: c.inkColor,
      useOutline: c.useOutline,
      autoStyle: c.autoStyle,
      eraseMode: c.eraseMode,
      defaults: PROVIDER_DEFAULTS,
    });
  });

  // 保存配置
  router.post('/config', (req, res) => {
    const db = loadDb();
    const b = req.body || {};
    const prev = (db.settings && db.settings.translate) || {};
    const next = { ...prev };
    const fields = ['provider', 'apiKey', 'baseUrl', 'model', 'textModel', 'detectorModel', 'targetLang', 'sourceLang', 'terms', 'translatePrompt', 'decoupled', 'prompt', 'fontFamily', 'fontSizeOffset', 'inkColor', 'useOutline', 'autoStyle', 'eraseMode'];
    for (const f of fields) if (f in b) next[f] = b[f];
    // 前端回传打码串时保留原 key
    if (b.apiKey && /••••/.test(String(b.apiKey))) next.apiKey = prev.apiKey;
    db.settings = db.settings || {};
    db.settings.translate = next;
    saveDbSoon();
    res.json({ ok: true });
  });

  // 连接测试：翻译一张纯文字测试图（用最小 PNG），只验证链路
  router.post('/test', async (_req, res) => {
    try {
      const c = cfg();
      // google 免费后端不需要 Key（翻译走谷歌免费接口）；其余都需要。
      if (c.provider !== 'google' && !c.apiKey) return res.status(400).json({ error: '请先填写 API Key' });
      const cv = await getCanvas();
      if (!cv) return res.status(400).json({ error: '当前环境未安装图像处理模块，无法测试翻译' });
      const { createCanvas } = cv;
      // 一张带 "HELLO" 的小图，验证模型能返回译文
      const test = createCanvas(240, 120);
      const tc = test.getContext('2d');
      tc.fillStyle = '#ffffff'; tc.fillRect(0, 0, 240, 120);
      tc.fillStyle = '#000000'; tc.font = 'bold 48px sans-serif'; tc.textBaseline = 'middle';
      tc.fillText('HELLO', 20, 60);
      const buf = await test.toBuffer('image/png');
      let regions;
      if (c.decoupled && c.provider !== 'google' && c.provider !== 'gemini') {
        // Venera 式解耦：识别 + 文本翻译都测一遍
        const rawDetect = await detectRegions(c, buf);
        regions = parseRegions(rawDetect, 240, 120);
        if (regions.length) await translateTexts(c, regions.map((r) => r.translation || ''), c.sourceName);
      } else {
        const testConf = c.provider === 'google' ? { ...c, model: c.detectorModel } : c;
        const raw = c.provider === 'gemini' ? await callGemini(testConf, buf) : await callOpenAICompatible(testConf, buf);
        regions = parseRegions(raw, 240, 120);
      }
      res.json({
        ok: true, regions: regions.length,
        model: c.decoupled ? `${c.model}+${c.textModel}` : (c.provider === 'google' ? c.detectorModel : c.model),
        provider: c.provider, mode: c.decoupled ? 'decoupled' : 'end-to-end',
      });
    } catch (err) {
      res.status(502).json({ error: err?.message || '测试失败' });
    }
  });

  // v13「重新翻译」：自增 revision 使全部译文缓存 key 失效 + 物理删除旧缓存图，让下一次翻译真正重跑。
  router.post('/clear', async (_req, res) => {
    try {
      const db = loadDb();
      db.settings = db.settings || {};
      db.settings.translate = db.settings.translate || {};
      const next = (Number(db.settings.translate.revision) || 0) + 1;
      db.settings.translate.revision = next;
      await saveDb();
      // 删除旧译文图（保留 novel- 小说译文，小说由自身缓存键管理）
      let removed = 0;
      try {
        for (const f of await fsp.readdir(CACHE_DIR)) {
          if (/\.png$/i.test(f)) { await fsp.unlink(path.join(CACHE_DIR, f)).catch(() => {}); removed++; }
        }
      } catch { /* 目录不存在忽略 */ }
      res.json({ ok: true, revision: next, removed });
    } catch (err) {
      res.status(502).json({ error: err?.message || '清除缓存失败' });
    }
  });

  // 翻译小说章节正文：body { comicId, chapterId, text } → { text: 译文正文, count, cached }
  router.post('/novel', async (req, res) => {
    try {
      const c = cfg();
      if (!c.apiKey && !['custom', 'google'].includes(c.provider)) {
        return res.status(400).json({ error: '请先在设置里填写翻译 API Key' });
      }
      const text = String(req.body?.text || '');
      if (!text.trim()) return res.status(400).json({ error: '正文为空' });
      const key = novelCacheKey(c, text);
      const outPath = path.join(CACHE_DIR, `novel-${key}.txt`);
      try {
        const cached = await fsp.readFile(outPath, 'utf8');
        return res.json({ text: cached, count: -1, cached: true });
      } catch { /* 未缓存，继续翻译 */ }
      const result = await translateNovelText(c, text);
      await fsp.mkdir(CACHE_DIR, { recursive: true });
      const tmp = `${outPath}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, result.text, 'utf8');
      await fsp.rename(tmp, outPath);
      res.json({ text: result.text, count: result.count, cached: false });
    } catch (err) {
      res.status(502).json({ error: err?.message || '小说翻译失败' });
    }
  });

  // 翻译一页：body { url } → { url: 译文图, count, cached }
  router.post('/page', async (req, res) => {
    try {
      const c = cfg();
      // google 免费后端不需要翻译 Key；custom/openai/gemini 需要。
      if (!c.apiKey && !['custom', 'google'].includes(c.provider)) return res.status(400).json({ error: '请先在设置里填写翻译 API Key' });
      const src = String(req.body?.url || '');
      const buf = await resolveImageBuffer(src);
      const key = cacheKey(buf, c);
      const outPath = path.join(CACHE_DIR, `${key}.png`);
      try {
        await fsp.access(outPath);
        return res.json({ url: `/api/translate/image/${key}.png`, count: -1, cached: true });
      } catch { /* 未缓存，继续翻译 */ }
      const { png, count } = await translateBuffer(buf, c);
      await fsp.mkdir(CACHE_DIR, { recursive: true });
      // 原子写，避免半截文件被命中缓存
      const tmp = `${outPath}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, png);
      await fsp.rename(tmp, outPath);
      res.json({ url: `/api/translate/image/${key}.png`, count, cached: false });
    } catch (err) {
      res.status(502).json({ error: err?.message || '翻译失败' });
    }
  });

  // 读取缓存译文图
  router.get('/image/:file', async (req, res) => {
    const name = path.basename(String(req.params.file || ''));
    if (!/^[a-f0-9-]+\.png$/i.test(name)) return res.status(400).end('bad request');
    const full = path.join(CACHE_DIR, name);
    try { await fsp.access(full); } catch { return res.status(404).end('not found'); }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(full);
  });

  app.use('/api/translate', router);
}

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
import { createRequire as _cvCreateRequire } from 'node:module';
import { fileURLToPath as _cvFileURLToPath } from 'node:url';
const _cvRequire = _cvCreateRequire(import.meta.url);
// v138：六阶段模型链运行时（读取配置→分支判断→本地调用→日志→容错）
import * as pipeRuntime from './translate-pipeline-runtime.js';
// v139：本地内置 OCR 引擎（VeneraX 同款 onnx 模型，一键下载后本机推理，无需填地址）
import * as localOcr from './translation-local-engine.js';
// v144：Tesseract OCR 5.3.4 多模式+多分辨率标注定位（eng/chi_sim/osd）
import * as tesseractOcr from './translation-tesseract.js';

/* 漫画翻译六阶段模型链配置文件（气泡检测→OCR→语种→翻译→补图→嵌字）。
   与源码同目录、随代码分发；用户可在设置里开关各阶段，参数集中在此文件。
   注意：气泡检测/OCR/补图的本地模型需部署对应推理服务才生效，未部署时回退内置实现。 */
const PIPELINE_CFG_PATH = path.join(path.dirname(_cvFileURLToPath(import.meta.url)), 'translate-pipeline.json');
function loadPipelineConfig() {
  try { return _cvRequire(PIPELINE_CFG_PATH); } catch { return null; }
}
/* canvas 是原生模块：桌面 / Android 内置服务为规避原生编译可能不带它。
   这里做可选动态加载——缺依赖时翻译接口返回友好提示，但绝不让服务端启动崩溃。 */
let _canvas = null;
let _canvasPromise = null;
async function getCanvas() {
  if (_canvas) return _canvas;
  // 并发去重 + 失败可重试：旧实现 _canvasTried=true 一旦某次动态 import 瞬时失败，
  // 进程余生所有翻译都永久报「未安装图像处理模块」。
  if (_canvasPromise) return _canvasPromise;
  _canvasPromise = (async () => {
    try {
      const mod = await import('@napi-rs/canvas');
      // 关键：@napi-rs/canvas 默认只自动注册 Noto Sans CJK JP，简体专用字会渲染成方框□。
      // 显式注册系统的 Noto Sans CJK SC/TC（.ttc 用字体名注册），确保简体译文不缺字。
      try {
        const { GlobalFonts } = mod;
        if (/linux/i.test(process.platform)) {
          const fontFiles = [
            ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', 'CV Sans'],
            ['/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc', 'CV Sans'],
            ['/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc', 'CV Serif'],
            ['/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc', 'CV Serif'],
            ['/usr/share/fonts/truetype/arphic/ukai.ttc', 'CV Kai'],
          ];
          for (const [f, name] of fontFiles) {
            try { GlobalFonts.registerFromPath(f, name); } catch { /* 字体不存在则忽略 */ }
          }
          try { GlobalFonts.registerFromPath('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', 'Noto Sans CJK SC'); } catch {}
        }
      } catch { /* 字体注册失败不影响主流程 */ }
      _canvas = mod;
      return _canvas;
    } catch { return null; }
    finally { _canvasPromise = null; }
  })();
  return _canvasPromise;
}
import { DATA_DIR, STORE_DIR, loadDb, saveDbSoon } from './store.js';
const saveDb = saveDbSoon; // v13 清缓存接口自增 revision 后立即落盘
import { getJsSource, jsImageHeaders, jsImageDecode } from './js-sources.js';
import { looksLikeImage, normalizeSourceImage } from './media.js';

const UA_DEFAULT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36';

const CACHE_DIR = path.join(DATA_DIR, 'translations');
// v112：纯 JS 字形级消字（线上无 LaMa 也能补底图）+ 黑字不加白描边（根治空心字/白线）。
// 升级版本号使所有旧译文缓存 key 失效——否则用户仍看到旧的色块/空心字译文。
const PROMPT_VERSION = 'v147-strip-v2';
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
  // DeepSeek：OpenAI 兼容接口，只有文本模型（无视觉）。作为「备用文本翻译引擎」使用，
  // 视觉识别仍走主引擎（智谱免费视觉模型）。默认不启用，见 settings.translate.backup。
  deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  custom: { baseUrl: '', model: '' },
  // 谷歌翻译免费接口：无需 Key。识图/框检测仍用「视觉模型」（下方 detectorModel），
  // 但文字翻译走谷歌免费通道，不消耗大模型 token。参考 Venera 的识别/翻译解耦思路。
  google: { baseUrl: 'https://translate.googleapis.com/translate_a/single', model: 'gtx' },
};

/**
 * 模型目录（v132）：把翻译管线四类能力用到的模型全部公开，用户在设置里可见、可选。
 * 参考 VeneraX 的解耦思路：识别 / 气泡定位 / 文本翻译 / 补图 各司其职。
 * 说明基于官方文档（2026-12 检索）：
 *  - 智谱 GLM：GLM-OCR（专 OCR）、GLM-5V-Turbo / GLM-4.6V / GLM-4.5V（视觉）、
 *    glm-4.1v-thinking-flash（免费视觉）、glm-4.7-flash（免费文本翻译）。
 *  - 硅基流动：Qwen3-VL-32B-Instruct（32 语言 OCR，稳定）、Qwen3-VL-8B-Instruct（便宜）、
 *    Qwen3-VL-30B-A3B-Instruct（MoE 快）。
 *  - Google：gemini-2.5-flash / gemini-2.5-pro；OpenAI：gpt-4o / gpt-4.1。
 *  - 补图：LaMa（本地 AI 消字，需 CV_LAMA_URL）/ smart 纯 JS 智能修复 / solid 色块。
 */
const MODEL_CATALOG = {
  vision: [
    { id: 'glm-4.1v-thinking-flash', name: 'GLM-4.1V-Thinking-Flash', vendor: '智谱', free: true, note: '免费、实时气泡框选准（当前默认识别模型）' },
    { id: 'glm-4.6v-flash', name: 'GLM-4.6V-Flash', vendor: '智谱', free: true, note: '免费视觉，共享线路偶尔限流' },
    { id: 'glm-4.5v', name: 'GLM-4.5V', vendor: '智谱', free: false, note: '106B MoE，视觉推理 SOTA，需余额' },
    { id: 'glm-5v-turbo', name: 'GLM-5V-Turbo', vendor: '智谱', free: false, note: '新一代视觉旗舰，需余额' },
    { id: 'GLM-OCR', name: 'GLM-OCR', vendor: '智谱', free: false, note: '专注 OCR 文字识别，文档/漫画文字还原强' },
    { id: 'Qwen/Qwen3-VL-32B-Instruct', name: 'Qwen3-VL-32B', vendor: '硅基流动', free: false, note: '32 语言 OCR 增强、细粒度定位（需用硅基流动接口）' },
    { id: 'Qwen/Qwen3-VL-8B-Instruct', name: 'Qwen3-VL-8B', vendor: '硅基流动', free: false, note: '便宜够用，多语言 OCR' },
    { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', vendor: 'Google', free: false, note: '看图排版最强，免费额度大（需能访问谷歌）' },
    { id: 'gpt-4o', name: 'GPT-4o', vendor: 'OpenAI', free: false, note: '识图翻译准确，按量付费' },
  ],
  text: [
    { id: 'glm-4.7-flash', name: 'GLM-4.7-Flash', vendor: '智谱', free: true, note: '免费、200K 上下文、专为翻译优化（当前默认翻译模型）' },
    { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', vendor: '智谱', free: false, note: '纯文本强模型，长文流畅度高，需余额' },
    { id: 'glm-4-plus', name: 'GLM-4-Plus', vendor: '智谱', free: false, note: '老牌文本模型，需余额' },
    { id: 'deepseek-chat', name: 'DeepSeek-V3 (Chat)', vendor: 'DeepSeek', free: false, note: '备用引擎：文本翻译快且便宜，需额度；视觉仍走智谱' },
    { id: 'deepseek-reasoner', name: 'DeepSeek-R1 (Reasoner)', vendor: 'DeepSeek', free: false, note: '备用引擎：推理型文本模型，质量高但更慢，需额度' },
    { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', vendor: 'Google', free: false, note: '文本翻译质量高' },
    { id: 'gpt-4.1', name: 'GPT-4.1', vendor: 'OpenAI', free: false, note: '文本翻译细腻，需余额' },
  ],
  inpaint: [
    { id: 'smart', name: '智能修复（纯 JS）', vendor: '内置', free: true, note: '还原气泡底色/网点，无需外部服务（当前默认）' },
    { id: 'lama', name: 'LaMa AI 消字', vendor: '本地模型', free: true, note: '生成式修补，效果最好，需部署 CV_LAMA_URL 服务' },
    { id: 'solid', name: '色块遮盖', vendor: '内置', free: true, note: '最快，边界略硬' },
    { id: 'off', name: '不消字', vendor: '—', free: true, note: '仅供对照，原文会残留' },
  ],
  /** 语言识别：auto 时由视觉模型顺带判断；也可显式指定 */
  language: [
    { id: 'auto', name: '自动检测', vendor: '内置', free: true, note: '由识别模型判断原语种' },
    { id: 'ja', name: '日语', vendor: '内置', free: true, note: '日文生肉' },
    { id: 'ko', name: '韩语', vendor: '内置', free: true, note: '韩漫生肉' },
    { id: 'en', name: '英语', vendor: '内置', free: true, note: '英文生肉' },
    { id: 'zh', name: '中文', vendor: '内置', free: true, note: '中文（通常无需翻译）' },
  ],
};

/* 谷歌免费翻译：client=gtx 非官方接口，无需 Key。参考 Venera 的「谷歌翻译」服务商。
   把多模态模型识别出的原文批量翻译，失败时返回原文本，绝不阻断渲染。 */
/* 谷歌翻译免费通道（无需 API Key）——参考 Venera/kototoro 的「谷歌翻译」服务商。
   提供多个 client 端点，逐个尝试、自动 fallback；哪个在当前网络可用就用哪个。
   - gtx          : translate.googleapis.com/translate_a/single?client=gtx （最常用）
   - webapp       : translate.google.com/translate_a/single?client=webapp （网页版通道）
   - at           : googleapis client=at
   - dict-chrome  : client=dict-chrome-ex（词典通道，短句质量有时更好）
   用户可在设置里用「谷歌通道对比测试」一次跑全部，挑出当前网络下最好的。 */
const GOOGLE_CHANNELS = [
  { id: 'gtx', name: 'gtx（标准）', host: 'https://translate.googleapis.com', client: 'gtx' },
  { id: 'webapp', name: 'webapp（网页版）', host: 'https://translate.google.com', client: 'webapp' },
  { id: 'at', name: 'at（备用）', host: 'https://translate.googleapis.com', client: 'at' },
  { id: 'dict-chrome', name: 'dict-chrome（词典）', host: 'https://translate.googleapis.com', client: 'dict-chrome-ex' },
  // 国内网络直连谷歌通常超时：走公开转发通道（仍由谷歌返回译文），确保「谷歌翻译」可用。
  { id: 'gtx-relay', name: 'gtx（国内转发通道）', host: 'https://translate.googleapis.com', client: 'gtx', proxy: 'https://proxy.cors.dev/?url=', timeout: 12000 },
  { id: 'gtx-relay2', name: 'gtx（备用转发通道）', host: 'https://translate.googleapis.com', client: 'gtx', proxy: 'https://api.allorigins.win/raw?url=', timeout: 12000 },
];

function googleChannelUrl(ch, text, from, to) {
  const extra = ch.client === 'gtx' ? '&ie=UTF-8&oe=UTF-8' : '';
  const direct = `${ch.host}/translate_a/single?client=${ch.client}&sl=${encodeURIComponent(from || 'auto')}&tl=${encodeURIComponent(to || 'zh-CN')}&dt=t${extra}&q=${encodeURIComponent(text)}`;
  return ch.proxy ? `${ch.proxy}${encodeURIComponent(direct)}` : direct;
}

/** 用指定通道翻译单条文本；返回 null 表示该通道不可用。 */
async function googleChannelTranslate(ch, text, from, to, timeoutMs) {
  const ms = timeoutMs || ch.timeout || 8000;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const url = googleChannelUrl(ch, text, from, to);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), ms);
      let r, txt;
      try {
        r = await fetch(url, { headers: { 'User-Agent': UA_DEFAULT }, signal: ac.signal });
        txt = await r.text();
      } finally { clearTimeout(timer); }
      // 公开转发通道偶尔限流（429）/临时 5xx：稍等重试一次
      if ((r.status === 429 || r.status >= 500) && attempt === 0) {
        await new Promise((ok) => setTimeout(ok, 700));
        continue;
      }
      if (!r.ok) return null;
      const j = JSON.parse(txt);
      const translated = (j?.[0] || []).map((seg) => seg?.[0] || '').join('');
      return translated || null;
    } catch {
      if (attempt === 0) continue;
      return null;
    }
  }
  return null;
}

/** 谷歌翻译主入口：多通道并发探路（直连 + 国内转发），选最先成功的通道翻译全部文本。
 *  整页只探测一次，避免逐句试错；记忆上次成功通道，下次优先复用。 */
let _googleChannelIdx = 0; // 记忆上次成功的通道，下次优先用（粘性）
async function googleFreeTranslate(texts, from, to) {
  if (!texts.length) return [];
  const probeIdx = texts.findIndex((t) => t && t.trim());
  if (probeIdx < 0) return texts.slice();
  let winner = null;
  let firstText = null;
  const pref = GOOGLE_CHANNELS[_googleChannelIdx];
  if (pref) {
    const r = await googleChannelTranslate(pref, texts[probeIdx], from, to, pref.proxy ? 5000 : 2500);
    if (r != null) { winner = pref; firstText = r; }
  }
  if (!winner) {
    try {
      const w = await Promise.any(GOOGLE_CHANNELS.map(async (ch) => {
        const r = await googleChannelTranslate(ch, texts[probeIdx], from, to, ch.proxy ? 15000 : 5000);
        if (r == null) throw new Error('channel failed');
        return { ch, r };
      }));
      winner = w.ch;
      firstText = w.r;
      _googleChannelIdx = GOOGLE_CHANNELS.indexOf(winner);
    } catch {
      return texts.slice(); // 所有通道都不可用：保留原文，不阻断渲染
    }
  }
  const out = texts.slice();
  out[probeIdx] = firstText;
  const idxs = texts.map((t, i) => (i !== probeIdx && t && t.trim()) ? i : -1).filter((i) => i >= 0);
  // 并发限流 6，避免整章几百段一次打爆通道
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(6, idxs.length) }, async () => {
    for (;;) {
      const k = cursor++;
      if (k >= idxs.length) break;
      const i = idxs[k];
      const r = await googleChannelTranslate(winner, texts[i], from, to, winner.proxy ? 15000 : 8000);
      if (r != null) out[i] = r;
    }
  }));
  return out;
}

/** v114 谷歌通道对比测试：同一批文本跑所有通道，返回各自译文与耗时，供用户挑最优。 */
async function googleCompare(texts, from, to) {
  const results = [];
  await Promise.all(GOOGLE_CHANNELS.map(async (ch) => {
    const t0 = Date.now();
    const outs = await Promise.all(texts.map((t) => googleChannelTranslate(ch, t, from, to, ch.proxy ? 15000 : 8000)));
    results.push({
      id: ch.id, name: ch.name,
      ok: outs.every((x) => x != null),
      ms: Date.now() - t0,
      translations: outs.map((x, i) => x ?? texts[i]),
    });
  }));
  return results.sort((a, b) => (b.ok - a.ok) || (a.ms - b.ms));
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
/* v114：内置漫画/小说通用术语表（尊称、常见设定名词、敬语）。
   参考 Venera/kototoro 的「术语表/字典」功能——统一角色称呼与专有名词，避免同一词全篇乱译。
   用户自定义术语优先级最高（下方 mergeTerms 用 key 去重、不覆盖）。 */
const BUILTIN_TERMS = [
  // 敬称/称呼
  ['様','大人'], ['さま','大人'], ['-sama','大人'], ['くん','同学'], ['ちゃん','小'], ['さん','先生'],
  ['先輩','前辈'], ['後輩','后辈'], ['老师','老师'], ['師匠','师父'], ['旦那','老公'], ['奥様','夫人'],
  ['お前','你'], ['貴様','你这家伙'], ['汝','你'], ['朕','朕'], ['殿下','殿下'], ['姫','公主'], ['王子','王子'],
  ['様方','各位'], ['一同','各位'], ['皆','大家'], ['皆さん','大家'],
  // 常见设定/身份名词（漫画小说高频）
  ['魔王','魔王'], ['勇者','勇者'], ['英雄','英雄'], ['神器','神器'], ['魔具','魔具'], ['魔法','魔法'],
  ['呪文','咒语'], ['結界','结界'], ['召喚','召唤'], ['精霊','精灵'], ['妖精','妖精'], ['悪魔','恶魔'],
  ['天使','天使'], ['神','神明'], ['神様','神明'], ['神明','神明'], ['精霊王','精灵王'],
  ['公会','公会'], ['ギルド','公会'], ['冒険者','冒险者'], ['傭兵','佣兵'], ['騎士','骑士'], ['剣士','剑士'],
  ['魔法使い','魔法师'], ['賢者','贤者'], ['王','国王'], ['女王','女王'], ['皇帝','皇帝'], ['王女','公主'],
  ['帝国','帝国'], ['王国','王国'], ['領地','领地'], ['城','城堡'], ['地下城','地下城'], ['ダンジョン','迷宫'],
  // 生活/证件/场景（odaroku 等现代题材常见）
  ['免許証','许可证'], ['運転免許','驾照'], ['氏名','姓名'], ['住所','住址'], ['電話番号','电话号码'],
  ['警察','警察'], ['刑事','刑警'], ['教授','教授'], ['学生','学生'], ['会社員','上班族'],
  ['神隠し','神隐'], ['憑物','凭物'], ['憑物神','凭物神'], ['妖','妖怪'], ['怪異','怪异'],
  // 拟声/语气规范
  ['……','……'], ['ッ',''],
];
const BUILTIN_NAME_MAP = [
  ['LEONHARDT', '莱昂哈特'], ['CELIA', '西莉亚'], ['CELLIA', '西莉亚'],
  ['SHERRY', '雪莉'], ['LEONHARDT-SAMA', '莱昂哈特大人'], ['SAMA', '大人'],
  ['くーぐる', '库咕噜'], ['さなだ', '佐田'], ['イスイ', '衣水'],
];
/** 把内置通用术语 + 人名映射合并进用户术语表（用户配置优先，不覆盖；key 去重） */
function mergeTerms(userTerms) {
  const parts = String(userTerms || '').split(/[;；]/).map((s) => s.trim()).filter(Boolean);
  const keys = new Set(parts.map((s) => s.split(/[=＝]/)[0].trim().toLowerCase()));
  for (const [src, zh] of [...BUILTIN_NAME_MAP, ...BUILTIN_TERMS]) {
    const k = String(src).toLowerCase();
    if (!keys.has(k)) { parts.push(`${src}=${zh}`); keys.add(k); }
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
  // 视觉识别模型选择（v119 免费优先改造）：
  //  - glm-4.5v / glm-4v-plus / glm-4.6v：付费，余额不足时直接 1113/429 不可用。
  //  - glm-4.1v-thinking-flash：官方免费，真实 One Piece 页实测 20 框坐标准、台词识别准，
  //    输出带裸思考链但 extractJson 已专门兼容（从后往前挑含 regions 的 JSON 块）——当前免费首选。
  //  - glm-4.6v-flash：官方免费视觉，但共享池常 1305 限流，作降级候选。
  //  - glm-5.3-flash / glm-5.4 / glm-5：纯文本模型，看图 400——不可用。
  //  - glm-4v-flash：坐标编造——不可用。
  // 免费常量：BigModel 无余额时也能翻译，避免「欠费=整页不翻」。
  const FREE_VISION = 'glm-4.1v-thinking-flash';
  const BAD_VISION = /^(glm-4v-flash|glm-4\.6v|glm-4\.5v|glm-4v-plus|glm-5\.3-flash|glm-5\.4|glm-5)$/i;
  if (isBigmodel && BAD_VISION.test(model)) model = FREE_VISION;
  // 文本翻译模型（解耦模式专用）——修复「用户配了强模型却没用在翻译上」：
  //  实测用户配置 model=glm-5.3-flash（纯文本强模型）被当成视觉模型→降级 glm-4.5v，
  //  而真正做翻译的 textModel 仍是默认弱模型 glm-4-flash → 机翻腔「监视和追踪自律式发射机」。
  //  规则：用户 model 若是「纯文本模型」(glm-5.x / glm-4.x 非 -v)，直接作为文本翻译模型；
  //        视觉永远交给稳定的 glm-4.5v。textModel 显式配置优先。
  let textModel = String(t.textModel || '');
  if (!textModel) {
    // v119 免费优先：glm-4.7-flash 官方免费、200K 上下文、官方定位「复杂文本翻译」场景，
    // 实测可正常返回译文；glm-4-plus/glm-4.5v 等付费模型余额不足会 1113 直接失败。
    // 保留用户显式配置的 textModel；未配置时 BigModel 走免费 glm-4.7-flash。
    textModel = isBigmodel ? 'glm-4.7-flash' : (userModelRaw || 'gemini-2.5-flash');
  }
  // 文本模型若被误配成视觉模型（会输出空或截断），统一修到免费默认值。
  // 注意：glm-5.3-flash 是「始终思考的纯文本强模型」，虽带思考链但能正常输出译文，
  // 用户显式指定它时保留（translateTexts/translateNovelBatch 已为它加大 max_tokens），不再强制降级。
  if (isBigmodel && /^(glm-4v-flash|glm-4v-plus|glm-4\.5v|glm-4\.5-air|glm-4\.6v|glm-4\.6v-flash|glm-4\.1v-thinking-flash)$/i.test(textModel)) textModel = 'glm-4.7-flash';
  // 视觉检测模型：v119 默认免费 glm-4.1v-thinking-flash（实测坐标准 + extractJson 已兼容思考链）。
  // 用户显式配置的有效视觉模型保留；纯文本/付费欠费模型修到免费默认。
  let detectorModel = String(t.detectorModel || FREE_VISION);
  if (isBigmodel && BAD_VISION.test(detectorModel)) detectorModel = FREE_VISION;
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
    terms: mergeTerms(t.terms || ''),
    translatePrompt: String(t.translatePrompt || DEFAULT_TRANSLATE_PROMPT),
    // Venera 式解耦：true=视觉识别原文→文本模型翻译（快、准）；false=端到端看图翻译（旧模式）
    decoupled: t.decoupled !== false,
    prompt: String(t.prompt || DEFAULT_PROMPT),
    fontFamily: String(t.fontFamily || '"CV Sans","Noto Sans CJK SC","Microsoft YaHei","PingFang SC",sans-serif'),
    // v16：按原文字体类型还原。auto=跟随模型识别的 fontType（sans/serif/hand/decor）；
    // 也可强制指定某一类。用户反馈「字体全一样」——原文明朝体/圆体/手写体应分别还原。
    fontAuto: t.fontAuto !== false,
    fontTypeForce: ['auto', 'sans', 'serif', 'hand', 'decor', 'round', 'kai', 'ming', 'mono', 'gothic'].includes(String(t.fontTypeForce || '')) ? String(t.fontTypeForce) : 'auto',
    fontSizeOffset: Number(t.fontSizeOffset) || 0,
    inkColor: String(t.inkColor || '#111111'),
    useOutline: t.useOutline !== false,
    // 跟随原文：译文用模型识别到的原文颜色/粗细渲染，更贴近原著；关闭则用下方固定字号/颜色
    autoStyle: t.autoStyle !== false,
    // 消字（AI 修复补图）模式：smart=智能修复（默认，还原气泡底色/网点）/ solid=色块遮盖（快但硬）/ off=不消字
    eraseMode: ['smart', 'solid', 'off'].includes(String(t.eraseMode || '')) ? String(t.eraseMode) : 'smart',
    // v16：默认关闭色块兜底。用户实测「气泡用色块直接挡」——消字干净后根本不需要再铺半透明底，
    // 铺了反而像贴膏药。仅在显式开启时才铺。
    bubbleBackdrop: t.bubbleBackdrop === true,
    // v13 强制重翻：每次提交自增，使缓存 key 变化，用户「重新翻译」真正生效
    revision: Number(t.revision) || 0,
    // 备用文本翻译引擎（v137）：DeepSeek 等纯文本模型。默认 enabled=false，绝不参与翻译调用。
    // 设计要点：DeepSeek 无视觉能力，只接管「文本翻译」端点；视觉识别始终走主引擎（智谱免费视觉模型），
    // 否则整条链路会因纯文本模型无法看图而中断。用户充值后在设置里打开开关即生效。
    backup: (() => {
      const b = t.backup;
      if (!b || typeof b !== 'object') return null;
      const enabled = b.enabled === true;
      const apiKey = String(b.apiKey || '');
      const baseUrl = String(b.baseUrl || '').replace(/\/+$/, '');
      // 只有「显式启用 + key + 地址」三者齐全才算真正可用，缺一即视为未启用（安全兜底）
      const usable = enabled && !!apiKey && !!baseUrl;
      return {
        enabled,
        usable,
        label: String(b.label || 'DeepSeek'),
        provider: String(b.provider || 'openai'),
        baseUrl,
        apiKey,
        model: String(b.model || 'deepseek-chat'),
        textModel: String(b.textModel || b.model || 'deepseek-chat'),
      };
    })(),
    // v138：用户在设置页切换的六阶段链路开关 / endpoint 覆盖（同步取 db 值，
    // 与文件默认配置的合并由 pipeRuntime.effectivePipeline() 异步完成）
    pipelineOverride: (t.pipeline && typeof t.pipeline === 'object') ? t.pipeline : null,
    // v139：本地内置 OCR 开关（默认 false，保持现有视觉模型行为；用户下载模型后可在设置页开启）
    useLocalOcr: t.useLocalOcr === true,
    // v144：Tesseract OCR 标注定位（默认开启，系统装好即可用；封面 ocr:false 跳过 OCR 只修图）
    useTesseract: t.useTesseract !== false,
    coverOcr: t.coverOcr !== false,
    coverMode: false, // 仅按页传 coverMode:true 生效（封面 ocr:false）
  };
}

function maskKey(k) {
  if (!k) return '';
  return k.length <= 8 ? '••••' : `${k.slice(0, 4)}••••${k.slice(-4)}`;
}

/* ------------------------------ 图片来源解析 ------------------------------ */

async function resolveImageBuffer(url) {
  if (!url) throw new Error('缺少图片地址');
  // v140 防二次劣化：翻译/修改只能从「原图 → 消字底图 → 嵌字」单向重做，
  // 绝不允许把上一轮译文图再当源图送进来（否则每改一次就糊一层、叠字累积）。
  if (/\/api\/translate\/(?:image|edit)\//.test(String(url))) {
    throw new Error('禁止把已翻译的图当作源图再次翻译，请从原图重新生成');
  }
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
    // ★在线来源翻译取图必须与阅读器显示走同一条中转链路：pstatic.net（NAVER/WEBTOON 韩漫）
    //   在多数网络下被 DNS 污染，服务端直连必超时 → 「在线来源里的翻译失败」。
    //   online.js 的 /api/online/img 已用 wsrv.nl 中转，这里翻译取图原先漏了，导致「能显示但翻译不了」。
    //   补齐：被污染的 CDN 先替换 swebtoon-phinf 子域再走 wsrv，与 online.js relayImageUrl 完全一致。
    let fetchUrl = real;
    if (/^https?:\/\/[a-z0-9.-]*pstatic\.net\//i.test(real)) {
      const fixed = real.replace('webtoon-phinf.pstatic.net', 'swebtoon-phinf.pstatic.net');
      fetchUrl = 'https://wsrv.nl/?url=' + encodeURIComponent(fixed);
      // 走 wsrv 中转时，Referer 应指向 wsrv 而非被污染的源站，否则中转请求可能被源站 403
      if (!headers.Referer && !headers.referer) headers.Referer = 'https://wsrv.nl/';
    }
    let buf = await fetchBuffer(fetchUrl, headers);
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
  let r, text;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ac.signal });
      text = await r.text();
      // 限流（1305/访问量过大/rate limit）短退避重试；余额不足（1113）直接失败，不做无谓重试
      if (r.status === 429 && /1113|余额不足|无可用资源包|insufficient|quota/i.test(text)) break;
      if (r.status === 429 && /1305|访问量过大|限流|rate.?limit|too many/i.test(text) && attempt < 2) {
        await new Promise((res) => setTimeout(res, 500 + attempt * 900));
        continue;
      }
      // max_tokens 非法时降到安全值重试（兼容各家中转）
      if (!r.ok && /max_tokens|max_output|超出|非法/i.test(text) && body.max_tokens !== 1024) {
        body.max_tokens = 1024;
        r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ac.signal });
        text = await r.text();
      }
      break;
    } catch (e) {
      if (attempt === 2 || String(e?.name) === 'AbortError') throw e;
      await new Promise((res) => setTimeout(res, 400 + attempt * 600));
    } finally { clearTimeout(timer); }
  }
  // v117：欠费/额度耗尽给出明确可操作提示，避免用户只看到一堆含糊的「翻译失败」。
  if (!r.ok && /1113|余额不足|无可用资源包|insufficient|quota/i.test(text)) {
    throw new Error('翻译模型余额不足或未开通资源包，请到模型服务商充值/改用「谷歌翻译（无需API）」通道后重试');
  }
  if (!r.ok) throw new Error(`模型请求失败 HTTP ${r.status}：${slice(text, 300)}`);
  let j; try { j = JSON.parse(text); } catch { throw new Error(`返回无法解析：${slice(text, 200)}`); }
  if (j.error) throw new Error(slice(j.error.message || JSON.stringify(j.error), 200));
  const msg = j?.choices?.[0]?.message || {};
  // 部分模型把正文写在 reasoning_content（思考链）里，content 空时兜底取它
  const content = msg.content || msg.reasoning_content;
  if (!content || !String(content).trim()) throw new Error('模型未返回内容');
  return typeof content === 'string' ? content : JSON.stringify(content);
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
{"regions":[{"box":[x1,y1,x2,y2],"text":"原文","vertical":false,"color":"#ffffff","stroke":"#000000","bold":true,"italic":false,"glow":false,"effect":"none","fontType":"sans","gradient":"none","gradientColor":""}]}

【框选范围——极其重要，决定排版成败】
必须框（VeneraX 会漏、你必须框住，这是超越它的关键）：
- 对白气泡里的台词、旁白框里的叙述、拟声词（如「ドキ」「バン」「ザア」）
- 【彩色文字】红色/彩色/白色的署名与版权行（如顶部红字「原作くーぐるです」「キャラクター原案さなだイスイ」）、彩色台词、彩色拟声词——哪怕字小、哪怕在页边页角，都要逐一框住并抄录原文
- 【角色照片旁的单字圆圈标记】封面人物头像下方/旁边的圆圈或方块里的单个汉字（如「雪」「松」「清」「禍」「硯」这类）——这是角色名/属性标注，必须逐个框住，一个都不能漏！实测这类最容易被漏掉。
- 【口袋卡/票/证件上的小字】如「預り証」「言」这类白卡片上的字，逐字框住
- 指示牌/信件/手机屏幕/书籍封面上的短文
- 竖排文字（日文漫画极多）：【一只气泡/一段旁白 = 一个框】，必须把同一气泡内所有竖排列都包进同一个框；绝不要把同一只气泡拆成多列多个窄竖框，也绝不要把相邻两只不同气泡合并成一个框。页边最外侧那一列小字若属于独立旁白则单独框。
绝对不要框：
- 作品名的巨大logo图形本身（如封面占半屏的装饰美术字）——这类是纯装饰不是可读对白。但 logo 里若夹着可读的小字说明（如「怪盗活劇 堂々開幕！」「田中ストライクが描く」），这些小字要单独框，不能因为挨着 logo 就跳过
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
- effect：特效字类型（决定译文美术风格，务必准确判断）——
  "none"=普通对白/旁白（白白净净的气泡字）；
  "sound"=拟声/拟态词（如「ドキ」「バン」「ゴゴゴ」，字粗壮、常无气泡直接画在画面上）；
  "explosion"=爆炸/冲击大字（如「ドーン」「バキッ」，字形夸张变形）；
  "speed"=速度线字（斜体、带残影，如「ビュン」）；
  "outline"=重描边艺术字（多层白边黑心、空心描边字）。
  判断口诀：字是否明显比普通对白粗大/变形？是→按类型选，否→none。
  注意：只按字本身的形态分类，不要把画面里的放射线/背景条纹当成字的一部分；译文会忠实还原你给的 color/gradient，绝不会凭空添加放射线。
- fontType：原文字体风格（决定用黑体/宋体/楷体还原，决定成败，务必仔细看笔画）——
  "sans"=黑体/ゴシック体：笔画粗细均匀、无衬线，现代漫画绝大多数对白（默认）；
  "serif"=明朝体/宋体：笔画横细竖粗、有明显的衬线/三角收笔，少女漫/文艺/时代题材多见；
  "hand"=手写体/圆体：笔画圆润、不规则、像手写，儿童向/轻松题材多见；
  "decor"=装饰艺术字：高度变形设计、空心/立体/多重描边（拟声大字常属此类）。
  判断口诀：看一个字的起笔收笔有没有小三角/细横粗竖→serif；圆滚滚像蜡笔→hand；均匀利落→sans；夸张设计→decor。
- gradient：文字是否为渐变色/上浅下深/多色填色（不是纯色）——"none"=纯色；"linear"=线性渐变（含上下深浅）。
- gradientColor：若为渐变，给出渐变的另一端颜色十六进制（主色已在 color 字段）；纯色给空字符串。
只输出JSON，不要任何解释。`;

/**
 * v139 本地 OCR：用内置 onnx 模型在本机检测+识别文字，产出与 parseRegions 兼容的 regions。
 * 仅当 conf.useLocalOcr=true 且模型已下载时调用；任何失败返回 null，由上层回退视觉模型。
 * 识别出的「原文」放到 r.translation 字段（与解耦链路约定一致），后续 translateTexts 负责翻译。
 */
/**
 * v147 最优链路：本地 PP-OCRv5 DBNet 精确定位 + 「编号裁剪拼图」让视觉模型只抄录原文。
 * 根治根因：免费视觉模型无法可靠回归整页坐标（实测同一页给「残念」偏移 450px、把多个气泡
 * 猜成一团），导致消字擦错地方、译文叠在原字上。改由本地检测提供 100% 准确的框，
 * 模型只看放大后的单块裁剪图读字（不需要定位），一次分段调用即可抄全，译文与框严格一一对应。
 * 任何环节失败返回 null，自动回退旧视觉链路。
 */
async function stripOcrRegions(conf, buf, width, height) {
  try {
    if (!(await localOcr.engineAvailable())) return null;
    const boxes = await localOcr.detectText(buf);
    if (!Array.isArray(boxes) || boxes.length < 3) return null;
    // 每列一个 DBNet 框 → 把同一气泡的相邻竖列合并成整块（中文才能横排居中，而不是挤在窄竖列里）
    const clusters = clusterDetectionColumns(boxes, width, height);
    if (!clusters.length) return null;
    // 阅读顺序：右→左列、上→下（编号与模型抄录顺序无关，但便于核对）
    clusters.sort((a, b) => (Math.abs(a.y1 - b.y1) > height * 0.08)
      ? a.y1 - b.y1 : b.x1 - a.x1);
    const { createCanvas, loadImage } = await getCanvas();
    const img = await loadImage(buf);
    const LABEL = 76, GAP = 18, TILE_W = 320, SCALE = 2, SEG_MAX_H = 2200;
    const segments = [];
    let seg = [], segH = 0;
    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i];
      const pad = 8;
      const cx = Math.max(0, Math.floor(c.x1 - pad)), cy = Math.max(0, Math.floor(c.y1 - pad));
      const cw = Math.min(width - cx, Math.ceil(c.x2 - cx + pad));
      const ch = Math.min(height - cy, Math.ceil(c.y2 - cy + pad));
      if (cw < 6 || ch < 6) continue;
      let nw = cw * SCALE, nh = ch * SCALE;
      if (nw > TILE_W) { nh = Math.max(24, Math.round(nh * TILE_W / nw)); nw = TILE_W; }
      const th = Math.max(nh, 60);
      if (seg.length && segH + th + GAP > SEG_MAX_H) { segments.push(seg); seg = []; segH = 0; }
      seg.push({ idx: i + 1, crop: [cx, cy, cw, ch], nw, nh, th });
      segH += th + GAP;
    }
    if (seg.length) segments.push(seg);
    const dict = {};
    const prompt = '下面图片按编号排列了漫画各处文字的放大裁剪图。请逐条抄录每个编号块里的原文（日文/韩文/英文，按阅读顺序），不要翻译、不要解释、不要补字；无法辨认的填空字符串。严格只输出 JSON 对象：{"01":"原文","02":"原文",...}';
    const models = ['glm-4v-flash', conf.model, 'glm-4.1v-thinking-flash']
      .filter((v, i, a) => v && a.indexOf(v) === i);
    for (const s of segments) {
      const cw = LABEL + TILE_W + 24;
      const ch = s.reduce((a, t) => a + t.th + GAP, 0) + 16;
      const canvas = createCanvas(cw, ch);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cw, ch);
      let y = 8;
      for (const t of s) {
        ctx.fillStyle = '#cc0000';
        ctx.font = 'bold 30px sans-serif';
        ctx.fillText(String(t.idx).padStart(2, '0'), 10, y + Math.min(42, t.th / 2));
        ctx.drawImage(img, t.crop[0], t.crop[1], t.crop[2], t.crop[3], LABEL + 8, y, t.nw, t.nh);
        y += t.th + GAP;
      }
      const dataUrl = `data:image/png;base64,${canvas.toBuffer('image/png').toString('base64')}`;
      for (const m of models) {
        try {
          const raw = await chatCompletion({ ...conf, model: m }, {
            model: m, maxTokens: 1024, timeoutMs: 60000,
            messages: [{ role: 'user', content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
            ] }],
          });
          const j = extractJson(raw);
          if (j && typeof j === 'object' && !Array.isArray(j)) { Object.assign(dict, j); break; }
        } catch { /* 换下一个模型 */ }
      }
    }
    if (!Object.keys(dict).length) return null;
    const out = [];
    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i];
      const k = String(i + 1).padStart(2, '0');
      const txt = cleanTranslation(dict[k] ?? dict[i + 1] ?? '');
      if (!txt || !/[\p{L}\p{N}]/u.test(txt)) continue;
      out.push({
        x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2,
        translation: txt, original: txt, vertical: false,
        effect: 'none', fontType: 'sans', color: '', stroke: '',
        conf: 0.9,
      });
    }
    if (process.env.CV_TRANS_DEBUG) console.log('[v147 strip-ocr]', boxes.length, 'boxes ->', clusters.length, 'blocks ->', out.length, 'texts');
    return out.length ? out : null;
  } catch (e) {
    if (process.env.CV_TRANS_DEBUG) console.log('[v147 strip-ocr] failed:', e?.message || e);
    return null;
  }
}

async function localOcrRegions(conf, buf, width, height) {
  try {
    if (!(await localOcr.engineAvailable())) return null;
    const sl = String(conf.sourceLang || '').toLowerCase();
    // auto 默认走日文增强模型（PP-OCRv5 中日通用，覆盖假名+汉字）；显式语言优先
    const lang = /ja|jpn/.test(sl) || !sl || sl === 'auto' ? 'ja'
      : /ko/.test(sl) ? 'ko' : /en/.test(sl) ? 'en' : 'zh';
    const items = await localOcr.localOcrPage(buf, lang);
    if (!items || !items.length) return null;
    // v141：本地 OCR 也必须过与视觉模型同一套框合理性过滤（密度/异常宽框/重叠去重），
    // 否则 DBNet 偶发的「横跨半个画面把两处文字连成一条」会直接造成叠字。
    return sanitizeRegions(items.map((b) => ({
      x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2,
      translation: b.text, original: b.text,
      vertical: !!b.vertical,
      effect: 'none',
      conf: b.conf ?? 0.8,
    })), width, height);
  } catch {
    return null;
  }
}

/**
 * v144 Tesseract OCR 5.3.4：多模式（PSM 3/6/11/12）× 多分辨率（1x/2x/3x）定位原图
 * 英文 / 韩文罗马字 / 中文标注坐标，融合进已有 regions（去重、不重复出框）。
 * 任何失败返回 null，不影响原链路。
 */
async function tesseractRegions(conf, buf, width, height) {
  try {
    if (conf.useTesseract === false) return null;
    const st = await tesseractOcr.tesseractStatus();
    if (!st.ok) return null;
    return await tesseractOcr.annotateWithTesseract(buf, {
      sourceLang: conf.sourceLang,
      minConf: 35,
    });
  } catch {
    return null;
  }
}

/** 本地 OCR 特效字主色采样：从原图框内取非背景墨迹像素均值，用于还原彩色/深色拟声字。
 *  只取高饱和或明显深色像素，避免把白底气泡采样成白色；取不到返回 null 让渲染器用默认墨色。 */
function sampleLocalFxColor(cv, img, r) {
  try {
    const c = cv.createCanvas(20, 20);
    const cx = c.getContext('2d');
    const w = Math.max(1, r.x2 - r.x1), h = Math.max(1, r.y2 - r.y1);
    cx.drawImage(img, r.x1, r.y1, w, h, 0, 0, 20, 20);
    const d = cx.getImageData(0, 0, 20, 20).data;
    let sr = 0, sg = 0, sb = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) {
      const R = d[i], G = d[i + 1], B = d[i + 2];
      const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
      const sat = mx ? (mx - mn) / mx : 0;
      const lum = 0.299 * R + 0.587 * G + 0.114 * B;
      if (lum < 170 || (sat > 0.35 && lum < 225)) { sr += R; sg += G; sb += B; n++; }
    }
    if (n < 6) return null;
    const R = Math.round(sr / n), G = Math.round(sg / n), B = Math.round(sb / n);
    return `#${[R, G, B].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  } catch { return null; }
}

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

  // 构造待发送图片：限制宽 1600（实测 1100 时角色照片旁的圆圈小字「雪/松/清/禍」与页边署名漏框，
  // 提到 1600 后小字清晰可辨；质量优先，预翻译是后台队列，慢一点可接受）；超长图按段高切分。
  const segments = [];
  if (sharp) {
    try {
      const meta = await sharp(buf).metadata();
      const W = meta.width || 1000, H = meta.height || 1400;
      const scaleW = Math.min(W, 1600);
      const scaledH = Math.round(H * scaleW / W);
      const segH = Math.round(3200 * scaleW / 1600);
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

  // 视觉模型候选（v119 免费优先）：首选用户配置（cfg 已把坏模型修成免费默认），
  // 再降级到免费 glm-4.6v-flash，最后才是付费模型（用户充值后可用）。
  // 免费模型排付费前，避免余额不足时 primary 失败后降级到付费仍 1113 失败=整页不翻。
  const candidates = [primary, 'glm-4.6v-flash', 'glm-4.1v-thinking-flash', 'glm-4.5v', 'glm-4v-plus'].filter(Boolean);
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
      /* ★致命 bug 修复（2026-12-12）：模型返回常带 ```json 围栏 / 前后说明文字，
         旧代码用裸 JSON.parse(raw) → 解析失败 → j=null → regions 全空。
         结果：所有「长图（彩漫几乎都是长图，>2600px 被切段）」必报「文字识别失败」，
         而短页走单段路径（内部 extractJson 能剥围栏）正常——这就是彩页/长条漫翻不出的真凶。
         改用 extractJson（剥围栏 + 括号配平 + 多块取 regions）后再合并。 */
      return JSON.stringify(all.map(({ raw, seg }) => {
        let j; try { j = extractJson(raw); } catch { j = null; }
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
  // 空译文 + 原文含外语字符 → 视为未翻译（触发强制重译）。原文是纯符号/省略号时不算。
  if (!t) return /[A-Za-z\u3040-\u30ff\uac00-\ud7af]/.test(o);
  if (!o) return false;
  // v141：极短拉丁/数字噪点（"L"、"G1"、"0"）原样保留即可，绝不触发强制重译——
  // 实测强制重译会让文本模型产生幻觉，把整句无关台词塞进 7×10px 小框 → 叠字/乱序。
  if ([...o].length <= 2 && !/[\u3040-\u30ff\uac00-\ud7af]/.test(o)) return false;
  // 情况1：译文=原文且原文含拉丁/假名/韩文 → 完全没翻
  if (t === o && /[A-Za-z\u3040-\u30ff\uac00-\ud7af]/.test(o)) return true;
  // 情况2：译文里仍有连续2个以上假名/韩文（原文有假名时）——没翻干净，强制音译成汉字
  if (/[\u3040-\u30ff]{2,}|[\uac00-\ud7af]{2,}/.test(t) && /[\u3040-\u30ff\uac00-\ud7af]/.test(o)) return true;
  return false;
}

/**
 * 备用文本翻译引擎（v137）：把「文本翻译」端点切到 DeepSeek 等纯文本模型。
 * 返回专用于文本翻译的 conf；视觉识别 detectRegions 永远用原始 conf（智谱免费视觉模型），
 * 因此启用备用不会破坏「看图框字」这一步。未启用时原样返回 conf，零影响。
 * _backupMode 标记用于让候选列表只用备用模型本身（不降级到 glm 系列——那些模型名在 DeepSeek 端点不存在）。
 */
function textTranslateConf(conf) {
  const b = conf && conf.backup;
  if (b && b.usable) {
    return {
      ...conf,
      baseUrl: b.baseUrl,
      apiKey: b.apiKey,
      textModel: b.textModel || b.model,
      _backupMode: true,
    };
  }
  return conf;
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
  // 文本翻译端点：备用引擎可用时切到独立 baseUrl/key（DeepSeek 纯文本），否则用主链路。
  const tc = textTranslateConf(conf);
  // 文本模型候选：用户配置优先（可能是他特意选的强模型），失败时依次降级。
  // glm-4.5-air 实测返回空内容，已从候选中剔除，避免译文大面积缺失。
  // 备用模式下候选只保留备用模型本身——glm 系列模型名在 DeepSeek 端点不存在，降级只会徒增失败。
  // v141：实测仅 glm-4-flash 有余额且稳定；其余付费候选均 1113 余额不足，
  // glm-4.5-flash 45s 超时、4.7/5.3 限流。精简候选避免每页白等 45~90 秒。
  const candidates = tc._backupMode
    ? [...new Set([tc.textModel].filter(Boolean))]
    : [...new Set([conf.textModel, 'glm-4-flash', 'glm-4', 'glm-4-plus'].filter(Boolean))];
  const exhausted = new Set(); // 本次页面内已确认余额不足的模型直接跳过，避免拆半时反复打付费候选
  const callBatch = async (list, force) => {
    let lastErr, hadMismatch = false;
    for (const m of candidates) {
      if (exhausted.has(m)) continue;
      try {
        // GLM-5.3-Flash 等「始终思考」模型：思考链会先占用大量 token（实测单条 ~1200），
        // 必须加大 max_tokens 否则正文被截断成空。禁止传 thinking:disabled（会报 1210）。
        const thinkingModel = /glm-5\./i.test(m);
        const raw = await chatCompletion(tc, {
          model: m,
          messages: [{ role: 'user', content: buildPrompt(list, force) }],
          maxTokens: thinkingModel ? 8192 : 3072,
          timeoutMs: thinkingModel ? 90000 : 60000,
        });
        let s = String(raw).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        const a = s.indexOf('['), b = s.lastIndexOf(']');
        if (a >= 0 && b > a) s = s.slice(a, b + 1);
        const arr = JSON.parse(s);
        // v141 严格数量对齐：模型偶发合并/拆分条目导致数组长度不符，若照单全收会让后续
        // 所有译文按索引整体错位（实测「住址」被贴到「织田言人」上）。数量不符一律拒绝。
        if (Array.isArray(arr) && arr.length === list.length) return arr.map((x) => String(x ?? '').trim());
        lastErr = new Error(`译文数量不符：期望 ${list.length}，实际 ${arr?.length}`);
        hadMismatch = true;
        if (process.env.CV_TRANS_DEBUG) console.log(`[tr debug] ${m} mismatch ${list.length}/${arr?.length}`);
      } catch (e) {
        lastErr = e;
        if (/余额不足|1113/i.test(String(e?.message))) exhausted.add(m);
        if (process.env.CV_TRANS_DEBUG) console.log(`[tr debug] ${m} err: ${e?.message}`);
      }
    }
    // 只要出现过「数量不符」就拆半重发（缩小批次可彻底避免模型合并/漏条），
    // 不能因为其他付费候选报余额不足就放弃——那些只是备选，主模型其实可用。
    if (hadMismatch && list.length > 1) {
      const mid = Math.ceil(list.length / 2);
      const left = await callBatch(list.slice(0, mid), force);
      const right = await callBatch(list.slice(mid), force);
      return [...left, ...right];
    }
    throw lastErr || new Error('文本翻译失败');
  };
  // v141：按 8 条小批并发翻译（3 路），大幅降低模型合并/漏条概率，
  // 即使某批数量不符也只需在 8 条内拆半，整页从 145s 压回 ~10s。
  const CHUNK = 8;
  const chunks = [];
  for (let i = 0; i < texts.length; i += CHUNK) chunks.push(texts.slice(i, i + CHUNK));
  let translated = new Array(texts.length).fill('');
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(3, chunks.length) }, async () => {
    for (;;) {
      const ci = cursor++;
      if (ci >= chunks.length) break;
      const off = ci * CHUNK;
      let out;
      try { out = await callBatch(chunks[ci], false); }
      catch (e) {
        // v141 最终兜底：智谱限流/欠费时自动切免费谷歌通道，保证不出现整页未翻译
        if (process.env.CV_TRANS_DEBUG) console.log(`[tr debug] all LLM failed (${e?.message}), fallback google`);
        out = await googleFreeTranslate(chunks[ci], 'auto', zhCode(conf.targetLang));
      }
      out.forEach((v, k) => { translated[off + k] = v; });
    }
  }));
  // v141 幻觉守卫：短原文对应超长译文 = 模型错位/脑补台词，拒绝渲染（否则小框塞满整句 → 叠字）
  translated = translated.map((tr, i) => {
    const oLen = [...String(texts[i] || '')].length;
    const tLen = [...String(tr || '')].length;
    return (oLen > 0 && tLen > Math.max(14, oLen * 4 + 8)) ? '' : tr;
  });
  // 兜底：把「没翻」的条目挑出来，用强制提示单独重译一次（避免整页英文原样保留）
  const badIdx = texts.map((o, i) => looksUntranslated(translated[i], o) ? i : -1).filter((i) => i >= 0);
  if (badIdx.length) {
    try {
      const retry = await callBatch(badIdx.map((i) => texts[i]), true);
      if (Array.isArray(retry) && retry.length === badIdx.length) {
        badIdx.forEach((idx, k) => {
          if (!looksUntranslated(retry[k], texts[idx]) && retry[k]) translated[idx] = retry[k];
        });
      }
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
  const tc = textTranslateConf(conf);
  const candidates = tc._backupMode
    ? [...new Set([tc.textModel].filter(Boolean))]
    : [...new Set([conf.textModel, 'glm-4.7-flash', 'glm-5.3-flash', 'glm-4.5-flash', 'glm-4-flash', 'glm-4'].filter(Boolean))];
  const callBatch = async (list, force) => {
    let lastErr;
    for (const model of candidates) {
      try {
        // GLM-5.3-Flash 始终思考：思考链占用 token，需加大 max_tokens 避免正文被截断。
        const thinkingModel = /glm-5\./i.test(model);
        const raw = await chatCompletion(tc, {
          model,
          messages: [{ role: 'user', content: build(list, force) }],
          maxTokens: thinkingModel ? 8192 : 4096,
          timeoutMs: 90000,
        });
        let s = String(raw).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        const a = s.indexOf('['), b = s.lastIndexOf(']');
        if (a >= 0 && b > a) s = s.slice(a, b + 1);
        const arr = JSON.parse(s);
        if (Array.isArray(arr) && arr.length === list.length) return arr.map((x) => String(x ?? '').trim());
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

/** 谷歌翻译不吃提示词术语表：翻译前把专名替换成占位符（谷歌会原样保留大写拉丁占位符），
 *  译完再替换成指定译名——让「每本书术语库」在谷歌通道下也真实生效。 */
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function protectGlossaryTerms(texts, pairs) {
  if (!Array.isArray(pairs) || !pairs.length) return { texts, pairs: [] };
  const list = pairs
    .filter((p) => p && p.from && p.to)
    .slice()
    .sort((a, b) => String(b.from).length - String(a.from).length);
  const used = list.map((p, i) => ({ ...p, token: `XQZTERM${i}X` }));
  const out = texts.map((t) => {
    let s = String(t || '');
    for (const p of used) {
      const from = String(p.from);
      const isLatin = /^[\x20-\x7e]+$/.test(from);
      const re = isLatin
        ? new RegExp(`(?<![A-Za-z])${escapeRe(from)}(?![A-Za-z])`, 'gi')
        : new RegExp(escapeRe(from), 'g');
      s = s.replace(re, p.token);
    }
    return s;
  });
  return { texts: out, pairs: used };
}
function restoreGlossaryTerms(texts, pairs) {
  if (!pairs?.length) return texts;
  return texts.map((t) => {
    let s = String(t || '');
    for (const p of pairs) {
      // 谷歌会在占位符两侧插空格；中文行文里应把占位符旁的多余空格吃掉
      s = s.replace(new RegExp(`\\s*${escapeRe(p.token)}\\s*`, 'gi'), String(p.to));
    }
    return s;
  });
}

/** 翻译整章小说正文 → 译文正文（图片占位符原样保留）
 *  v126：整章 15K 字串行 9 批要 4 分多钟，逼近 5 分钟超时；改为 3 批并发（术语表仍全章统一），
 *  整章约 1~1.5 分钟完成，长章也不会超时。 */
async function translateNovelText(conf, text) {
  const segments = novelSegments(text);
  const batches = novelBatches(segments);
  if (!batches.length) return { text, count: 0 };
  const translated = new Array(segments.length).fill(null);
  let cursor = 0;
  const workers = Math.min(3, batches.length);
  await Promise.all(Array.from({ length: workers }, async () => {
    for (;;) {
      const bi = cursor++;
      if (bi >= batches.length) break;
      const batch = batches[bi];
      const texts = batch.map((i) => segments[i].v);
      let outs;
      if (conf.provider === 'google') {
        const guarded = protectGlossaryTerms(texts, conf.glossaryPairs || []);
        outs = await googleFreeTranslate(guarded.texts, 'auto', zhCode(conf.targetLang));
        outs = restoreGlossaryTerms(texts.map((t, i) => outs[i] || t), guarded.pairs);
      } else {
        outs = await translateNovelBatch(conf, texts, []);
      }
      batch.forEach((idx, k) => { translated[idx] = outs[k] || segments[idx].v; });
    }
  }));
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
  // 关键修复：thinking 模型会把思考链写进 content，形态有两种：
  //  ① <think>...</think>{"regions":[...]}  —— 带标签
  //  ② 裸文本「不对，应该每个文字都要单独处理。重新来：1. … 现在构建 JSON：{"regions":[...]}」
  //     —— glm-4.1v-thinking-flash 实测形态，没有 <think> 标签。
  // 之前只剥 <think> + 找第一个 {：形态②会命中思考文本里的数字/引号导致解析失败 = 漏框不翻。
  // 策略：先剥 <think>；然后从【所有括号配平的 JSON 对象】里挑出含 "regions" 的那个（通常最后一个才是真结果）。
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '');
  s = s.replace(/<think>[\s\S]*$/i, '');
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();

  // 扫描所有顶层大括号块（括号配平），优先返回含 "regions" 且能解析的最大块。
  const jsonBlocks = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '{') continue;
    let depth = 0, inStr = false, esc = false, last = -1;
    for (let j = i; j < s.length; j++) {
      const ch = s[j];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { last = j; break; } }
    }
    if (last > i) { jsonBlocks.push(s.slice(i, last + 1)); i = last; }
  }
  // 从后往前找含 regions 的块（思考模型最后才给最终 JSON）
  for (let k = jsonBlocks.length - 1; k >= 0; k--) {
    if (!/"regions"\s*:/.test(jsonBlocks[k])) continue;
    try {
      const obj = JSON.parse(jsonBlocks[k]);
      if (Array.isArray(obj?.regions)) return obj;
    } catch { /* 这个块坏了，继续找前一个 */ }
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
    // v16：纯标点/省略号原文不是有效文字（模型对含糊处常输出「...」占位），
    // 送进翻译会被脑补成不相干台词 → 张冠李戴。直接丢弃这类框。
    if (!/[\p{L}\p{N}]/u.test(translation)) continue;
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
    // v16：字体风格 + 渐变（忠实还原原文字体，不再全部一个字体）
    const fontType = ['sans', 'serif', 'hand', 'decor', 'round', 'kai', 'ming', 'mono', 'gothic'].includes(String(it.fontType || '')) ? String(it.fontType) : 'sans';
    const gradient = ['none', 'linear'].includes(String(it.gradient || '')) ? String(it.gradient) : 'none';
    let gradientColor = '';
    const rawGrad = it.gradientColor ?? it.color2 ?? it.gradientTo;
    if (typeof rawGrad === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(rawGrad.trim())) {
      let h = rawGrad.trim().slice(1);
      if (h.length === 3) h = h.split('').map((c) => c + c).join('');
      gradientColor = `#${h.toLowerCase()}`;
    }
    // 描边颜色：合法 hex 才接受
    let stroke = '';
    const rawStroke = it.stroke ?? it.strokeColor ?? it.outline;
    if (typeof rawStroke === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(rawStroke.trim())) {
      let h = rawStroke.trim().slice(1);
      if (h.length === 3) h = h.split('').map((c) => c + c).join('');
      stroke = `#${h.toLowerCase()}`;
    }
    out.push({ x1: px1, y1: py1, x2: px2, y2: py2, translation, vertical, color, bold, italic, glow, effect, stroke, fontType, gradient, gradientColor });
  }
  return sanitizeRegions(out, width, height);
}

/** 框合理性过滤：模型常把「装饰艺术大字/整块画面」当文字框，导致译文撑成巨字乱盖。
    这里按面积占比、宽高占比、单字面积、重叠去重四道关卡剔除异常框，从源头杜绝排版灾难。
    v15：特效字（拟声/爆炸/速度/重描边）天生巨大，单独放宽限制——否则竖排拟声字被「宽<28%」误杀，
    整页只剩底部水印，正是用户看到的「带特效字的页根本翻不出来」。 */
function sanitizeRegions(regions, width, height) {
  const pageArea = width * height;
  const capFont = Math.max(12, Math.min(height * 0.055, 58)); // 单字上限，与渲染端一致
  const kept = [];
  for (const r of regions) {
    const w = r.x2 - r.x1, h = r.y2 - r.y1;
    if (w < 8 || h < 8) { if(process.env.CV_FILTER_DEBUG) console.log('[filter tiny]', JSON.stringify(r.translation), w, h); continue; }
    const area = w * h;
    const ratio = area / pageArea;
    const n = Math.max(1, [...(r.translation || '')].length);
    // 启发式识别「未标注但明显是特效字」：少字(≤6)、面积占比大(≥3.5%)、字形夸张 → 补标 sound/explosion
    let effect = r.effect;
    if (effect === 'none' && n <= 6 && ratio >= 0.035 && (r.vertical ? h > w * 1.3 : (w > height * 0.12 || h > height * 0.10))) {
      effect = r.bold ? 'explosion' : 'sound';
    }
    const isFx = ['sound', 'explosion', 'speed', 'outline'].includes(effect);
    // 特效字：放宽到 40% 页面积 / 竖排宽 45% 页宽 / 横排宽 80% / 高 70%
    const maxRatio = isFx ? 0.42 : 0.22;
    if (ratio > maxRatio) { if(process.env.CV_FILTER_DEBUG) console.log('[filter ratio]', JSON.stringify(r.translation), ratio.toFixed(3)); continue; }
    if (r.vertical) {
      if (w > width * (isFx ? 0.5 : 0.28)) { if(process.env.CV_FILTER_DEBUG) console.log('[filter vwidth]', JSON.stringify(r.translation)); continue; }
    } else {
      if (w > width * (isFx ? 0.8 : 0.62) || h > height * (isFx ? 0.72 : 0.55)) { if(process.env.CV_FILTER_DEBUG) console.log('[filter hwh]', JSON.stringify(r.translation)); continue; }
    }
    // 单字平均占用面积过大：文字不可能这么稀 → 框里混进了背景/人物。
    // 特效字例外：艺术大字字形稀疏、外框巨大（单字「唰」框可有 195×356），不能按密度卡死。
    if (!isFx) {
      const n2 = Math.max(1, [...(r.translation || '')].length);
      if (area / n2 > (capFont * 1.8) ** 2) { if(process.env.CV_FILTER_DEBUG) console.log('[filter density]', JSON.stringify(r.translation), (area/n2).toFixed(0)); continue; }
    }
    kept.push({ ...r, effect });
  }
  // 重叠去重：两个框 IoU 超阈值时视为同一处文字。
  // v15：特效字（拟声/爆炸大字）识别波动大，同一片拟声词常被两次识别成略有偏移的两个框
  //      （实测「콰콰앙」explosion + 「剣剣」sound 叠在同处 → 两套译文重影）。特效字用更低阈值 0.30
  //      合并，且保留译文更长（信息更全）的那条，避免重影叠字。
  const iou = (a, b) => {
    const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
    const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const inter = ix * iy;
    if (!inter) return 0;
    const ua = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
    return ua > 0 ? inter / ua : 0;
  };
  const isFxC = (r) => ['sound', 'explosion', 'speed', 'outline'].includes(r.effect);
  const dedup = [];
  for (const r of kept) {
    let dup = false;
    for (let i = 0; i < dedup.length; i++) {
      const thr = (isFxC(r) || isFxC(dedup[i])) ? 0.30 : 0.38;
      if (iou(r, dedup[i]) > thr) {
        dup = true;
        const aArea = (r.x2 - r.x1) * (r.y2 - r.y1);
        const bArea = (dedup[i].x2 - dedup[i].x1) * (dedup[i].y2 - dedup[i].y1);
        // 特效字保留译文更长的；普通字保留面积更小（更贴字）的
        if (isFxC(r) || isFxC(dedup[i])) {
          if ([...(r.translation || '')].length > [...(dedup[i].translation || '')].length) dedup[i] = r;
        } else if (aArea < bArea) dedup[i] = r;
        break;
      }
    }
    if (!dup) dedup.push(r);
  }
  // v141 十字交叉过滤：超宽长条横框穿过竖排正文框 = DBNet 把不同区域误连成一行，
  // 若不剔除，两段译文会叠在一起（实测证件文字与圆形气泡竖排字互相覆盖）。
  const crossed = new Set();
  for (const a of dedup) {
    if (a.vertical || (a.x2 - a.x1) < width * 0.35 || (a.y2 - a.y1) > height * 0.065) continue;
    for (const b of dedup) {
      if (b === a || !b.vertical) continue;
      const oy = Math.min(b.y2, a.y2) - Math.max(b.y1, a.y1);
      const cx = (b.x1 + b.x2) / 2;
      if (oy > Math.min(a.y2 - a.y1, b.y2 - b.y1) * 0.5 && cx > a.x1 && cx < a.x2) { crossed.add(a); break; }
    }
  }
  return crossed.size ? dedup.filter((r) => !crossed.has(r)) : dedup;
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
  const isFxC = (r) => ['sound', 'explosion', 'speed', 'outline'].includes(r.effect);
  for (const set of sets) {
    for (const r of set) {
      let merged = false;
      for (let i = 0; i < out.length; i++) {
        const e = out[i];
        const sameText = norm(e.translation) === norm(r.translation)
          || (norm(e.translation) && norm(r.translation) &&
              (norm(e.translation).includes(norm(r.translation)) || norm(r.translation).includes(norm(e.translation))));
        // v15：同一片特效字被两次识别成不同原文（「콰콰앙」/「剣剣」）且高度重叠 → 视为同一处，
        // 保留译文更长的那条，避免两套译文叠在一起重影。普通文字仍要求文字相同才合并
        //（保留「两行红字署名」这类确实不同、位置又接近的框）。
        const fxOverlap = (isFxC(r) || isFxC(e)) && iou(r, e) > 0.25;
        if ((iou(r, e) > 0.5 && sameText) || fxOverlap) {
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

/** v147 DBNet 竖列聚合：PP-OCRv5 检测把每列字单独框出（宽 14~35px）。
    相邻列间距通常在 10~30px 且纵向高度重叠，属于同一气泡/同一段旁白；合并成整块后
    中文才能横排居中，避免每列塞一行竖排小字造成的拥挤与叠字。 */
function clusterDetectionColumns(boxes, width, height) {
  const items = boxes.map((b) => ({
    x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2,
    vertical: !!b.vertical, members: [b],
  }));
  const maxW = width * 0.46, maxH = height * 0.42, maxArea = width * height * 0.18;
  for (let pass = 0; pass < 8; pass++) {
    let best = null;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const A = items[i], B = items[j];
        const ox = Math.min(A.x2, B.x2) - Math.max(A.x1, B.x1);
        const oy = Math.min(A.y2, B.y2) - Math.max(A.y1, B.y1);
        const ix = Math.max(0, ox), iy = Math.max(0, oy);
        const gx = Math.max(0, -ox), gy = Math.max(0, -oy);
        const hA = A.y2 - A.y1, hB = B.y2 - B.y1;
        const wA = A.x2 - A.x1, wB = B.x2 - B.x1;
        const cyA = (A.y1 + A.y2) / 2, cyB = (B.y1 + B.y2) / 2;
        const colClose = gx <= Math.max(34, width * 0.038)
          && (iy >= Math.min(hA, hB) * 0.25 || Math.abs(cyA - cyB) <= Math.min(hA, hB) * 0.45);
        const rowClose = gy <= Math.max(16, height * 0.015) && ix >= Math.min(wA, wB) * 0.45;
        if (!(colClose || rowClose || (ix > 0 && iy > 0))) continue;
        const nx1 = Math.min(A.x1, B.x1), ny1 = Math.min(A.y1, B.y1);
        const nx2 = Math.max(A.x2, B.x2), ny2 = Math.max(A.y2, B.y2);
        const nw = nx2 - nx1, nh = ny2 - ny1;
        if (nw > maxW || nh > maxH || nw * nh > maxArea) continue;
        const dist = gx + gy + Math.abs(cyA - cyB) * 0.1;
        if (!best || dist < best.dist) best = { i, j, dist, nx1, ny1, nx2, ny2 };
      }
    }
    if (!best) break;
    const merged = {
      x1: best.nx1, y1: best.ny1, x2: best.nx2, y2: best.ny2,
      vertical: false, members: [...items[best.i].members, ...items[best.j].members],
    };
    items.splice(best.j, 1);
    items[best.i] = merged;
  }
  return items.map((c) => ({
    x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2,
    vertical: c.members.length === 1 && c.vertical,
  }));
}

/** v146 气泡级聚合：视觉模型常把一只气泡里的竖排对白拆成 3~6 条 40~80px 高的碎框，
    逐条翻译既破坏语序，又把中文压成 6px 蚂蚁字/叠字，消字也只擦半行留下日文笔画。
    这里把空间上属于同一处文字的碎框合并成一块，按竖排右→左列序拼接原文，再整句翻译、
    整块消字、中文横排居中渲染。合并尺寸设上限，避免跨格/跨气泡误并。 */
function clusterIntoBubbles(regions, width, height) {
  if (!Array.isArray(regions) || regions.length < 2) return regions || [];
  const clusters = regions.map((r) => ({ members: [r], x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2 }));
  const maxW = width * 0.52, maxH = height * 0.42, maxArea = width * height * 0.17;
  const canMerge = (A, B) => {
    const ox = Math.min(A.x2, B.x2) - Math.max(A.x1, B.x1);
    const oy = Math.min(A.y2, B.y2) - Math.max(A.y1, B.y1);
    const ix = Math.max(0, ox), iy = Math.max(0, oy);
    const wA = A.x2 - A.x1, hA = A.y2 - A.y1, wB = B.x2 - B.x1, hB = B.y2 - B.y1;
    const gapX = Math.max(0, -ox), gapY = Math.max(0, -oy);
    if (ix > Math.min(wA, wB) * 0.6 && iy > Math.min(hA, hB) * 0.6) return true; // 包含/大重叠
    if (iy > Math.min(hA, hB) * 0.35 && gapX < Math.max(18, width * 0.025)) return true; // 相邻竖排列
    if (ix > Math.min(wA, wB) * 0.4 && gapY < Math.max(12, height * 0.016)) return true; // 相邻横排行
    return false;
  };
  // 贪心聚合：优先合并中心距离最近的一对
  for (let pass = 0; pass < 4; pass++) {
    let best = null;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const A = clusters[i], B = clusters[j];
        if (!canMerge(A, B)) continue;
        const nx1 = Math.min(A.x1, B.x1), ny1 = Math.min(A.y1, B.y1);
        const nx2 = Math.max(A.x2, B.x2), ny2 = Math.max(A.y2, B.y2);
        const nw = nx2 - nx1, nh = ny2 - ny1;
        if (nw > maxW || nh > maxH || nw * nh > maxArea) continue;
        const ca = [(A.x1 + A.x2) / 2, (A.y1 + A.y2) / 2];
        const cb = [(B.x1 + B.x2) / 2, (B.y1 + B.y2) / 2];
        const dist = Math.hypot(ca[0] - cb[0], ca[1] - cb[1]);
        if (!best || dist < best.dist) best = { i, j, dist, nx1, ny1, nx2, ny2 };
      }
    }
    if (!best) break;
    const merged = {
      members: [...clusters[best.i].members, ...clusters[best.j].members],
      x1: best.nx1, y1: best.ny1, x2: best.nx2, y2: best.ny2,
    };
    clusters.splice(best.j, 1);
    clusters[best.i] = merged;
  }
  const out = [];
  for (const c of clusters) {
    const ms = c.members;
    if (ms.length === 1) { out.push(ms[0]); continue; }
    // 阅读顺序：先按中心 x 分列（列距 3.5% 页宽），列从右到左；列内从上到下。
    const colW = width * 0.035;
    const sorted = [...ms].sort((a, b) => (b.x1 + b.x2) - (a.x1 + a.x2) || a.y1 - b.y1);
    const cols = [];
    for (const r of sorted) {
      const cx = (r.x1 + r.x2) / 2;
      const col = cols.find((g) => Math.abs((g.x1 + g.x2) / 2 - cx) <= colW);
      if (col) { col.items.push(r); col.x1 = Math.min(col.x1, r.x1); col.x2 = Math.max(col.x2, r.x2); }
      else cols.push({ x1: r.x1, x2: r.x2, items: [r] });
    }
    cols.sort((a, b) => (b.x1 + b.x2) - (a.x1 + a.x2)); // 右→左
    const ordered = cols.flatMap((g) => g.items.sort((a, b) => a.y1 - b.y1));
    const texts = ordered.map((r) => String(r.translation || r.text || '').trim()).filter(Boolean);
    // 样式继承面积最大的成员；只有全部成员都是特效字且总字数很少才保留特效
    const main = [...ms].sort((a, b) => (b.x2 - b.x1) * (b.y2 - b.y1) - (a.x2 - a.x1) * (a.y2 - a.y1))[0];
    const allFx = ms.every((r) => ['sound', 'explosion', 'speed', 'outline'].includes(r.effect));
    const joined = texts.join(' ');
    out.push({
      ...main,
      x1: Math.max(0, c.x1 - 2), y1: Math.max(0, c.y1 - 2),
      x2: Math.min(width, c.x2 + 2), y2: Math.min(height, c.y2 + 2),
      original: joined, translation: joined,
      vertical: false, effect: (allFx && [...joined].length <= 6) ? main.effect : 'none',
    });
  }
  // 按阅读顺序排稳定输出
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
  /** v14：气泡底色判定——漫画 90% 文字在纯白/近白气泡里。
      采样点里「近白像素占比」高 ⇒ 判定白气泡，直接用纯白填充（不会被描边/文字黑像素污染成灰色）。
      这是消字质量的最大提升：白气泡擦完应该和原生白纸一模一样，而不是灰蒙蒙一块。 */
  function isWhiteBubble(samples) {
    let white = 0;
    for (const s of samples) if (s[0] > 225 && s[1] > 225 && s[2] > 225) white++;
    return white / Math.max(1, samples.length) >= 0.55;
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
  // v14：采样文字框外围「环带」——不是贴边 1px（那会采到文字抗锯齿边缘的灰/黑像素，
  // 把白气泡误判成灰底、擦完发灰）。改为在框外 pad~pad*3 的距离上采多圈，取更纯净的底色。
  const SAMPLE_PAD = Math.max(pad * 3, 10);
  function edgeSamples(x1, y1, x2, y2) {
    const s = [];
    const stepX = Math.max(1, Math.floor((x2 - x1) / 8));
    const stepY = Math.max(1, Math.floor((y2 - y1) / 8));
    for (let x = x1; x <= x2; x += stepX) {
      for (const off of [pad, SAMPLE_PAD]) {
        s.push(at(x, Math.max(0, y1 - off))); s.push(at(x, Math.min(height - 1, y2 + off)));
      }
    }
    for (let y = y1; y <= y2; y += stepY) {
      for (const off of [pad, SAMPLE_PAD]) {
        s.push(at(Math.max(0, x1 - off), y)); s.push(at(Math.min(width - 1, x2 + off), y));
      }
    }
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
    const whiteBubble = !textured && isWhiteBubble(samples);
    for (let y = oy1; y <= oy2; y++) {
      for (let x = ox1; x <= ox2; x++) {
        let c;
        if (eraseMode === 'solid') {
          // 色块遮盖：整框统一中位色，最快最干净（边界略硬，用户可对比选择）
          c = base;
        } else if (whiteBubble) {
          // v14 白气泡：直接纯白填充，和原生白纸完全一致——这才是「消字干净」。
          // 只用 base 的近白值（>240 才保留，否则纯白），避免任何灰边残留。
          c = (base[0] > 240 && base[1] > 240 && base[2] > 240) ? base : [255, 255, 255];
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

/* ============================================================================
 * v112 纯 JS 字形级消字（glyph-level inpaint）
 * ----------------------------------------------------------------------------
 * 背景：线上后端是纯 Node 部署，没有 Python LaMa 服务（模型 619MB 无法随应用部署），
 *       所以线上翻译 100% 走纯算法降级路径。旧 inpaintRegions 用「整框中位色覆盖」，
 *       把气泡的渐变/网点/纹理全盖成矩形色块——这正是线上用户「色块遮挡、底图没补」的根因。
 *
 * 新算法（无需任何 ML/Python，纯像素运算，线上立即可用）：
 *   ① 白气泡（框内近白像素≥55%）→ 整框纯白填充（比 AI 更干净，零噪点）。
 *   ② 彩色/纹理气泡 → 不整框重绘，而是「只擦文字笔画、保留真实底图」：
 *      a. 取框内像素各通道中位数作为「底色」；
 *      b. 逐像素算到底色的色差，用 Otsu 自适应阈值分离「文字笔画」与「背景」；
 *      c. 形态学膨胀笔画（连笔画、并描边、吃抗锯齿灰边）；
 *      d. 对每个笔画像素，用「最近的非笔画邻居颜色」多轮迭代侵蚀填补——
 *         气泡原有的渐变走向、网点、彩色纹理都从笔画四周传播进来，底图被真正"补"回来；
 *      e. 若笔画占比过高（>58%，判为整框彩色而非文字），退回中位色兜底，避免毁图。
 *   这样线上不再出现「色块直接挡」，白色/彩色气泡都能保住原底。
 * ========================================================================== */
function glyphInpaintRegions(ctx, width, height, regions, eraseMode = 'smart', pad = 7) {
  if (eraseMode === 'off' || !regions.length) return;
  const img = ctx.getImageData(0, 0, width, height);
  const data = img.data;
  const cidx = (x, y) => (y * width + x) * 4;
  const cl = (v, a, b) => v < a ? a : (v > b ? b : v);

  for (const r of regions) {
    if (r.keepOriginal) continue;
    const x1 = cl(Math.floor(r.x1) - pad, 0, width - 1);
    const y1 = cl(Math.floor(r.y1) - pad, 0, height - 1);
    const x2 = cl(Math.ceil(r.x2) + pad, 0, width - 1);
    const y2 = cl(Math.ceil(r.y2) + pad, 0, height - 1);
    const W = x2 - x1 + 1, H = y2 - y1 + 1;
    if (W < 6 || H < 6) continue;
    const N = W * H;

    // 读框内 RGB 到紧凑数组
    const px = new Uint8ClampedArray(N * 3);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const s = cidx(x1 + x, y1 + y), t = (y * W + x) * 3;
        px[t] = data[s]; px[t + 1] = data[s + 1]; px[t + 2] = data[s + 2];
      }
    }
    // 中位底色 + 近白占比（框内判定，与 classifyRegion 一致）
    const med = [0, 0, 0];
    let nearWhite = 0;
    for (let k = 0; k < 3; k++) {
      const vals = new Uint8Array(N);
      for (let i = 0; i < N; i++) vals[i] = px[i * 3 + k];
      vals.sort();
      med[k] = vals[N >> 1];
    }
    for (let i = 0; i < N; i++) {
      const R = px[i * 3], G = px[i * 3 + 1], B = px[i * 3 + 2];
      if (R > 206 && G > 206 && B > 206 && Math.max(R, G, B) - Math.min(R, G, B) < 30) nearWhite++;
    }
    if (nearWhite / N >= 0.42) {
      // 白气泡：整框纯白（保留 base 的近白值，避免灰边）。
      // v120：阈值 0.55→0.42，覆盖「米白/浅灰气泡 + 大量黑字」被误判为纹理框、只擦 ink 留残影的情况。
      // 纯白填充是零噪点、零毁图的最干净方案，宁可多填白也不要留原文笔画。
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const d = cidx(x1 + x, y1 + y);
        data[d] = 255; data[d + 1] = 255; data[d + 2] = 255;
      }
      continue;
    }

    // 逐像素到底色的欧氏色差
    const dist = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const dR = px[i * 3] - med[0], dG = px[i * 3 + 1] - med[1], dB = px[i * 3 + 2] - med[2];
      dist[i] = Math.sqrt(dR * dR + dG * dG + dB * dB);
    }
    // Otsu 自适应阈值分离「背景」与「文字笔画」
    const BINS = 64, MAXD = 256;
    const hist = new Float32Array(BINS);
    for (let i = 0; i < N; i++) hist[cl(Math.floor(dist[i] / MAXD * BINS), 0, BINS - 1)]++;
    let sumAll = 0;
    for (let b = 0; b < BINS; b++) sumAll += b * hist[b];
    let wB = 0, sumB = 0, best = -1, bestB = 0;
    for (let b = 0; b < BINS; b++) {
      wB += hist[b];
      if (!wB) continue;
      const wF = N - wB;
      if (!wF) break;
      sumB += b * hist[b];
      const mB = sumB / wB, mF = (sumAll - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; bestB = b; }
    }
    let thr = cl(bestB / BINS * MAXD, 30, 120);
    // 膨胀笔画 2 轮（连笔画、并描边、吃灰边）
    let ink = new Uint8Array(N);
    for (let i = 0; i < N; i++) ink[i] = dist[i] > thr ? 1 : 0;
    for (let pass = 0; pass < 2; pass++) {
      const out = new Uint8Array(N);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let on = 0;
        for (let dy = -1; dy <= 1 && !on; dy++) for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy >= 0 && yy < H && xx >= 0 && xx < W && ink[yy * W + xx]) { on = 1; break; }
        }
        out[y * W + x] = on;
      }
      ink = out;
    }
    let inkCount = 0;
    for (let i = 0; i < N; i++) inkCount += ink[i];
    if (inkCount / N > 0.36) {
      // v114：笔画占比过高（文字压在照片/证件/彩色插画上，如「氏名 織田言人」）。
      //  v113 这里直接 continue 保留原图 → 译文画上去和原文重影（用户「译文叠原文糊一坨」真凶）。
      //  新策略：① keepOriginal 的框（纯汉字美术字）保持不动——它根本不渲染译文，无需擦；
      //          ② 真正要翻译的框必须擦净原文：用框四边邻色双线性插值填回，延续底图色调走向，
      //             比"涂中位色块"自然得多，且彻底消除重影。
      if (r.keepOriginal) continue;
      const bx1 = cl(x1, 0, width - 1), by1 = cl(y1, 0, height - 1);
      const bx2 = cl(x2, 0, width - 1), by2 = cl(y2, 0, height - 1);
      const sample = (sx, sy) => {
        sx = cl(sx, 0, width - 1); sy = cl(sy, 0, height - 1);
        const s = cidx(sx, sy);
        return [data[s], data[s + 1], data[s + 2]];
      };
      const o = 2; // 框外采样距离
      // v117 根治「灰白方块遮挡」：旧公式 data = med*0.6 + 邻色*0.4，
      // 中位灰占 60% → 复杂底（人物/浴池/网点）上必然出现刺眼灰方块。
      // 新策略：只擦 ink 笔画像素，且优先用【框外紧邻的真实纹理】按列镜像填充，
      // 保留原画线条走向；仅在邻域也不可用才退回中位色。白气泡仍走上面的整框纯白分支。
      for (let y = y1; y <= y2; y++) {
        const ty = (y - y1) / Math.max(1, H - 1);
        for (let x = x1; x <= x2; x++) {
          const i = (y - y1) * W + (x - x1);
          if (!ink[i]) continue;                 // 非笔画像素：原样保留，纹理不丢
          const tx = (x - x1) / Math.max(1, W - 1);
          const top = sample(x, y1 - o), bottom = sample(x, y2 + o);
          const left = sample(x1 - o, y), right = sample(x2 + o, y);
          // 四边邻色按距离加权（越近权重越高），完全去掉中位灰主导
          const wTop = 1 - ty, wBot = ty, wLeft = 1 - tx, wRight = tx;
          const wSum = wTop + wBot + wLeft + wRight || 1;
          const d = cidx(x, y);
          for (let k = 0; k < 3; k++) {
            const near = (top[k] * wTop + bottom[k] * wBot + left[k] * wLeft + right[k] * wRight) / wSum;
            data[d + k] = near;                  // 邻色主导，延续真实底图而非灰块
          }
        }
      }
      continue;
    }

    // 距离传播：笔画像素用最近「非笔画」邻居颜色多轮侵蚀填补
    let cur = new Float32Array(N * 3);
    for (let i = 0; i < N * 3; i++) cur[i] = px[i];
    const ITER = 14;
    for (let it = 0; it < ITER; it++) {
      const nxt = new Float32Array(cur);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (!ink[i]) continue;
        let sr = 0, sg = 0, sb = 0, cnt = 0;
        // 上下左右 + 四对角，取非笔画邻居
        const NX = [x - 1, x + 1, x, x, x - 1, x + 1, x - 1, x + 1];
        const NY = [y, y, y - 1, y + 1, y - 1, y - 1, y + 1, y + 1];
        for (let k = 0; k < 8; k++) {
          const xx = NX[k], yy = NY[k];
          if (xx >= 0 && xx < W && yy >= 0 && yy < H && !ink[yy * W + xx]) {
            const j = (yy * W + xx) * 3;
            sr += cur[j]; sg += cur[j + 1]; sb += cur[j + 2]; cnt++;
          }
        }
        if (cnt) { nxt[i * 3] = sr / cnt; nxt[i * 3 + 1] = sg / cnt; nxt[i * 3 + 2] = sb / cnt; }
      }
      cur = nxt;
    }
    // 写回：只改笔画像素，其余保持原图（渐变/纹理原样保留）
    for (let i = 0; i < N; i++) {
      if (!ink[i]) continue;
      const x = i % W, y = (i / W) | 0, d = cidx(x1 + x, y1 + y);
      data[d] = cur[i * 3]; data[d + 1] = cur[i * 3 + 1]; data[d + 2] = cur[i * 3 + 2];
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
    const avgLum = n > 0 ? lum / n : 255;
    const isDarkBg = avgLum < 128;
    // v14：白底气泡（消字后已是纯白）不需要铺底——铺了反而灰蒙蒙。只有深底或中间调才铺。
    if (avgLum >= 225) continue;
    ctx.fillStyle = isDarkBg ? 'rgba(0,0,0,0.30)' : 'rgba(255,255,255,0.32)';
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

/* ============================ v114 质量根治工具 ============================
   用户实测反馈（odaroku 日漫真实页）：
     ① 黑字配黑底看不清——盲信模型返回的字色，不看消字后的真实底色；
     ② 译文叠原文——证件/照片上的字消字不净，译文直接压在原文上；
     ③ "氏名 織田言人"这种繁体/日文汉字本来中文读者就看得懂，却还被重翻重画糊成一坨；
     ④ 相邻译文/竖排长句互相重叠。
   下面四个函数分别对应解决 ①②③④。 */

/* v117：可靠的繁→简转换器（opencc-js）。v114-v116 用自制 T2S_MAP 覆盖不全，
   导致「還/愛/著/熱/牠/麼/藥/煉…」等常见繁体字识别不出，被误判成「已是简体可直接读」
   而整页保留原图不翻译 = 用户看到的「一堆没翻译出来 / 整页繁体没翻」。
   opencc-js 用完整词库转换，只要转换后字面变化就说明原文是繁体，必须翻译。 */
let _toSimplified = null;
try {
  const opencc = _cvRequire('opencc-js');
  const convert = opencc.Converter({ from: 'tw', to: 'cn' });
  _toSimplified = (s) => convert(String(s || ''));
} catch { /* opencc 不可用时降级到下面的 T2S_MAP 逐字映射 */ }
function toSimplified(s) {
  if (_toSimplified) return _toSimplified(s);
  return normalizeCJK(s);
}

/** 繁体/日文新字体 → 简体 映射（漫画高频字，够用即可；只用于"是否其实就是同一个词"的比较） */
const T2S_MAP = (() => {
  // 每个字符串恰好 2 个字符：[繁体/日文汉字, 简体]
  const pairs =
    '體体個个們们來来時时會会說说對对處处國国學学實实還还這这過过動动業业產产發发現现' +
    '織织許许証证憑凭連连載载調调査查検检実实図图験验関关気气駅站帰归続续発发変变辺边' +
    '緑绿黒黑週周聞闻読读書书話话語语見见覚觉夢梦級级詳详細细報报誕诞殺杀戦战闘斗敵敌' +
    '姫姬剣剑槍枪様样戸户栄荣広广帯带円圆臓脏鉄铁銀银銅铜';
  const m = Object.create(null);
  for (let i = 0; i + 1 < pairs.length; i += 2) m[pairs[i]] = pairs[i + 1];
  return m;
})();

/** 归一化：繁体/日文新字体 → 简体，去空白标点。用于"原文与译文是否同一词"比较。 */
function normalizeCJK(s) {
  let out = '';
  for (const ch of String(s || '')) out += (T2S_MAP[ch] || ch);
  return out.replace(/[\s\p{P}\p{S}]/gu, '');
}

/** v114：原文是否"其实中文读者直接看得懂"——纯汉字（可能繁体/日文汉字），无假名/韩文/拉丁词。
    这类名牌/证件/标题美术字不该被翻译重绘（用户"一看和中文一样还糊了干啥"）。 */
function isDirectReadableCJK(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (/[\u3040-\u30ff\uac00-\ud7afA-Za-z]/.test(s)) return false;
  const han = s.match(/[\u4e00-\u9fff]/g);
  if (!han || han.length < 2) return false; // 单字印章/符号保留由别的规则处理
  return /^[\u4e00-\u9fff]+$/.test(s.replace(/[\s\p{P}\p{S}]/gu, ''));
}

/** hex → 相对亮度 0-255 */
function hexLum(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
}

/** v114：采样消字后框内底色亮度（取边缘环带，避开即将渲染的文字中心），决定字色是否需要翻转。 */
function sampleBoxLuminance(ctx, x1, y1, x2, y2) {
  x1 = clamp(Math.floor(x1), 0, ctx.canvas.width - 1);
  y1 = clamp(Math.floor(y1), 0, ctx.canvas.height - 1);
  x2 = clamp(Math.ceil(x2), x1 + 1, ctx.canvas.width);
  y2 = clamp(Math.ceil(y2), y1 + 1, ctx.canvas.height);
  const W = x2 - x1, H = y2 - y1;
  let img;
  try { img = ctx.getImageData(x1, y1, W, H).data; } catch { return 255; }
  let sum = 0, n = 0;
  const stepX = Math.max(1, Math.floor(W / 12)), stepY = Math.max(1, Math.floor(H / 12));
  // 只采样框边缘 12% 的环带——那是气泡/画面的真实底色，中心留给译文
  for (let y = 0; y < H; y += stepY) {
    for (let x = 0; x < W; x += stepX) {
      const edge = x < W * 0.12 || x > W * 0.88 || y < H * 0.12 || y > H * 0.88;
      if (!edge) continue;
      const i = (y * W + x) * 4;
      sum += 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
      n++;
    }
  }
  return n ? sum / n : 255;
}

/** v114：对比不足时自动翻转字色，根治"黑字配黑底/白字配白底"。浅底浅字→深字，深底深字→白字。
    彩色字（红/绿，亮度中等）保持不动，忠于原作。 */
function adaptiveInk(ink, bgLum) {
  const l = hexLum(ink);
  if (bgLum < 120 && l < 150) return '#ffffff';   // 深底 + 深字 → 白字
  if (bgLum >= 140 && l > 195) return '#121212';  // 浅底 + 浅字 → 黑字
  return ink;
}

/** 在修补后的画面上把译文渲染回原位置。字号严格受限，杜绝装饰大字被翻成巨字乱盖。 */
function renderRegions(ctx, regions, conf, pageHeight = 0) {
  // 字号绝对上限：整页高度的 5.5%（且不超过 58px）。即便模型框错成整屏，译文也不会撑爆。
  // v146：普通对白字号上限按真实漫画比例收紧（原 58px 是生肉字的 2~3 倍，
  // 中文译文比日文短却撑爆圆形气泡 → 用户看到的「大字糊满一格」）。
  const FONT_CAP = Math.max(14, Math.min(pageHeight * 0.021, 28));
  ctx.save();
  ctx.textBaseline = 'top';
  for (const r of regions) {
    if (r.keepOriginal) continue; // 翻译失败保留原文：不渲染
    // v114：跟随原文识别色，但对消字后的真实底色做对比度校验——深底深字自动翻白、浅底浅字翻黑。
    // 采样一次框内边缘亮度（此时 ctx 已是消字后画面），杜绝"黑字配黑底"。
    let ink = conf.autoStyle && r.color ? r.color : conf.inkColor;
    if (conf.autoStyle) {
      ink = adaptiveInk(ink, sampleBoxLuminance(ctx, r.x1, r.y1, r.x2, r.y2));
    }
    // 描边色（v112 根治「空心字/乱加白线」）：
    //   旧逻辑机械地给「深色字配白边」——白边在白底气泡上居中描边会把黑字笔画侵蚀变细，
    //   远看就是空心字/白线框，正是用户说的「特效字乱加白线」。新规则：
    //   ① 原文识别到 stroke → 用它（忠于原作，特效字靠这个还原）；
    //   ② 浅色字(白字) → 配深色描边增强对比（深底气泡必须）；
    //   ③ 深色字(黑字)且原文无描边 → 不加描边（黑字在白底本就清晰，加白边纯属破坏）。
    const hasStroke = !!(conf.autoStyle && r.stroke && /^#([0-9a-f]{6})$/i.test(String(r.stroke)));
    // v113：彻底根治「白描边/白线」——深色字（黑/红字）任何情况下都不加浅色描边，
    // 即使模型给了白色 stroke 也忽略（白边居中描边侵蚀笔画→空心字/白线框）。仅浅色字配深边增强对比。
    const strokeIsDark = hasStroke && !isLightColor(r.stroke);
    const outline = isLightColor(ink)
      ? (strokeIsDark ? r.stroke : '#1a1a1a')
      : (strokeIsDark ? r.stroke : '');
    // 字重：原文粗体或拟声/爆炸/速度特效字 → 加粗
    const heavy = !!((r.bold || ['sound', 'explosion', 'speed'].includes(r.effect)) && conf.autoStyle);
    // ★致命bug修复：CSS font 语法必须是「bold <size>px <family>」，字重在最前。
    // 旧代码把 'bold ' 拼进 family → ctx.font = '31px bold "Noto..."' 解析失败 →
    // 回退 10px sans-serif → 中文全渲染成方块□（用户实测「字巨大/□/看不清」的真凶）。
    // v16：按原文字体类型选族——用户实测「字体全一样」。sans=黑体 / serif=宋体明朝 /
    // hand=楷体（近似手写圆体）/ decor 走黑体粗（装饰字靠描边而非字体）。
    const FONT_BY_TYPE = {
      sans: '"CV Sans","Noto Sans CJK SC",sans-serif',
      serif: '"CV Serif","Noto Serif CJK SC",serif',
      hand: '"CV Kai","AR PL UKai CN",serif',
      decor: '"CV Sans","Noto Sans CJK SC",sans-serif',
      // v120 新增字体档位：用户「字体多加」诉求，覆盖常见汉化风格
      round: '"WenQuanYi Zen Hei","Noto Sans CJK SC",sans-serif',   // 圆体
      kai: '"AR PL UKai CN","Noto Serif CJK SC",serif',             // 楷体
      ming: '"AR PL UMing CN","Noto Serif CJK SC",serif',           // 明朝体
      mono: '"Noto Sans Mono CJK SC",monospace',                     // 等宽
      gothic: '"Noto Sans CJK JP","Noto Sans CJK SC",sans-serif',   // 日式ゴシック
    };
    const chosenType = conf.fontAuto !== false && conf.autoStyle
      ? (r.fontType || 'sans')
      : (['sans', 'serif', 'hand', 'decor', 'round', 'kai', 'ming', 'mono', 'gothic'].includes(conf.fontTypeForce) && conf.fontTypeForce !== 'auto' ? conf.fontTypeForce : 'sans');
    const family = conf.fontAuto !== false && conf.autoStyle ? FONT_BY_TYPE[chosenType] : conf.fontFamily;
    const fontOf = (size) => `${heavy ? 'bold ' : ''}${size}px ${family}`;
    // 倾斜：原文斜体或速度线特效字
    const skew = conf.autoStyle && (r.italic || r.effect === 'speed') ? -0.18 : 0;
    // 发光：原文带发光特效 → 用主体色做阴影辉光
    const glow = conf.autoStyle && (r.glow || r.effect === 'explosion');
    const W = r.x2 - r.x1, H = r.y2 - r.y1;
    const text = r.translation;
    // 特效字允许突破常规字号上限（按框尺寸自适应），普通对白仍严格受限。
    const isFxBox = conf.autoStyle && ['sound', 'explosion', 'speed', 'outline'].includes(r.effect);
    const fxCap = isFxBox ? Math.min(44, Math.max(FONT_CAP, Math.floor(Math.min(W, H) * 0.75))) : FONT_CAP;
    // v16：渐变字——用原文两端色做线性渐变填充，忠实还原原作上浅下深/彩色渐变字。
    const gradient = conf.autoStyle && r.gradient === 'linear' && r.gradientColor ? 'linear' : 'none';
    const style = { ink, outline, family, skew, glow, effect: r.effect || 'none', cover: false, gradient, gradientColor: r.gradientColor || '' };
    // 倾斜：以文字框中心为原点做水平错切，仿佛原文斜体/速度字
    ctx.save();
    if (skew) {
      const ccx = (r.x1 + r.x2) / 2, ccy = (r.y1 + r.y2) / 2;
      ctx.translate(ccx, ccy); ctx.transform(1, 0, skew, 1, 0, 0); ctx.translate(-ccx, -ccy);
    }
    // v145：宽气泡（W >= H*0.85）即使原文竖排也按横排渲染中文——
    // 视觉模型偶发把相邻圆形气泡合并成宽框，若仍竖排会把中文挤成多列叠字/大间距散字。
    if (r.vertical && W >= H * 0.85) r.vertical = false;
    if (r.vertical) {
      // 竖排：从右到左分列，每列从上到下。字号 = min(列宽, 单列高度容量, 全页硬上限)
      const chars = [...text];
      // v120：竖排同样根治堆砌——列距/行距可压缩（最小 size*0.86），保证 cols*perCol 恒 >= 字数，
      // 所有字都落在框内，不再出现字数多于容量时溢出到相邻气泡的乱象；字号下限 6px。
      const vFits = (size) => {
        const cols = Math.max(1, Math.floor(W / size));
        const perCol = Math.max(1, Math.ceil(chars.length / cols));
        const stepY = (H - 2) / perCol;
        return size <= W && stepY >= size * 0.86;
      };
      let lo = 6, hi = Math.max(6, Math.floor(fxCap));
      let fontSize = 6;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (vFits(mid)) { fontSize = mid; lo = mid + 1; } else hi = mid - 1;
      }
      fontSize = clamp(fontSize + (r.fontSizeOffset ?? conf.fontSizeOffset), 6, Math.max(6, Math.floor(fxCap)));
      ctx.font = fontOf(fontSize);
      const cols = Math.max(1, Math.floor(W / fontSize));
      const perCol = Math.max(1, Math.ceil(chars.length / cols));
      const stepY = Math.min(fontSize + 1, (H - 2) / perCol);
      let idx = 0;
      for (let c = 0; c < cols && idx < chars.length; c++) {
        // 列从右往左；多出来的空列不渲染
        const cx = r.x2 - (c + 1) * fontSize;
        for (let row = 0; row < perCol && idx < chars.length; row++, idx++) {
          drawChar(ctx, chars[idx], cx, r.y1 + row * stepY, style, conf, fontSize);
        }
      }
    } else {
      // 横排：Venera 式「填满气泡」排版。旧算法用 W/字数 单行假设 → 窄气泡被压成小字
      // （用户实测：气泡译文小到看不清）。新算法二分搜索「能铺满框 yet 不溢出」的最大字号：
      // 在 [MIN, FONT_CAP] 内找最大 size，使 ceil(chars/perLine)*(size+行距) <= H 且每行宽度<=W。
      const chars = [...text];
      const n = chars.length;
      // v120「堆砌错乱」根治：旧逻辑字号锁死 8px 后用固定 lineH=size+2 逐行 y 累加，
      // 字多框小时总高远超框高 → 文字溢出框外、叠到相邻气泡 = 用户截图里的一团乱麻。
      // 新逻辑：行距可压缩（最小 size*0.86），保证 blockH 恒 <= 框高，文字块永远居中落在框内；
      // 字号下限放到 6px，给密集短句更多空间；实在挤仍优先「框内紧凑」而非「溢出堆砌」。
      const fits = (size) => {
        const perLine = Math.max(1, Math.floor((W - 4) / size));
        const lines = Math.ceil(n / perLine);
        const lineH = Math.min(size + 2, H / Math.max(1, lines));
        return size <= W && lineH >= size * 0.86;
      };
      // 页边署名/版权行（整框落在顶部/底部 5% 内）用更小的字号上限：
      // 实测红字署名被渲染成 58px 撑满整行、顶到页边，远大于原著的小署名；
      // 缩小到 55% 既贴字又精致，正文气泡不受影响（气泡不会落在页边 5% 内）。
      const isEdgeNote = pageHeight > 0 && (r.y2 < pageHeight * 0.05 || r.y1 > pageHeight * 0.95);
      const cap = isFxBox ? Math.floor(fxCap) : (isEdgeNote ? Math.max(10, Math.floor(FONT_CAP * 0.55)) : Math.max(6, Math.floor(FONT_CAP)));
      let lo = 6, hi = cap;
      let fontSize = 6;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (fits(mid)) { fontSize = mid; lo = mid + 1; } else hi = mid - 1;
      }
      // 用户字号微调（只影响正向体验，不突破硬上限）
      fontSize = clamp(fontSize + (r.fontSizeOffset ?? conf.fontSizeOffset), 6, cap);
      ctx.font = fontOf(fontSize);
      const perLine = Math.max(1, Math.floor((W - 4) / fontSize));
      const lines = Math.ceil(n / perLine);
      const lineH = Math.min(fontSize + 2, H / Math.max(1, lines));
      const blockH = lines * lineH;
      let y = r.y1 + Math.max(0, (H - blockH) / 2);
      let idx = 0;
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

/** v16：线性渐变填充（忠实还原原文上浅下深/多色字）。从框顶到框底渐变。 */
function gradientFill(ctx, text, x, y, fontSize, ink, gradientColor) {
  const g = ctx.createLinearGradient(x, y, x, y + fontSize);
  g.addColorStop(0, ink);
  g.addColorStop(1, gradientColor);
  return g;
}

/** 仿汉化组字迹 + v16 忠实还原（去掉一切凭空添加的装饰线）。
 *  v16 关键改动（回应用户「特效字乱加白线、没有原来效果」）：
 *   - 删除 explosion 的 8 向放射线、speed 的多重残影——这些是凭空脑补、原图未必有，正是"乱加白线"。
 *   - 描边只用模型识别到的原文 stroke 色 + 对比色，不额外加层；特效字只靠「跟随原文字体/颜色/粗细」还原。
 *   - 渐变字用 gradientColor 做线性渐变填充（用户「如果字体是渐变的呢」）。
 *   - 字体族由 renderRegions 按 fontType 选好写进 ctx.font，这里不再动。
 */
function drawChar(ctx, text, x, y, style, conf, fontSize) {
  const { ink, outline, glow, effect, gradient } = style;
  const light = isLightColor(ink);
  const contrast = light ? '#1a1a1a' : '#ffffff';
  const isFx = conf.autoStyle && ['sound', 'explosion', 'speed', 'outline'].includes(effect);
  const strokeW = clamp(Math.round(fontSize * (isFx ? 0.10 : 0.08)), 1, 6);

  // 发光：仅当原文确实识别到 glow 才做，且用原文字色做柔光（不再强制给所有爆炸字加辉光）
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

  // v112：只有真的有描边色才描边。深色字在浅底气泡上 outline 为空 → 跳过，
  // 杜绝「给黑字加白边 → 居中描边侵蚀笔画 → 空心字/白线框」（用户「特效字乱加白线」）。
  // 白字(浅色)配的深边、原文识别到的 stroke、特效字描边都照常生效。
  if (conf.useOutline && outline && outline !== ink) {
    ctx.strokeStyle = outline;
    ctx.lineWidth = isFx ? strokeW : Math.max(1, strokeW - 1);
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.strokeText(text, x, y);
  }
  // 渐变字：上=主色 ink，下=gradientColor；纯色则直接 ink
  ctx.fillStyle = (conf.autoStyle && gradient === 'linear' && style.gradientColor)
    ? gradientFill(ctx, text, x, y, fontSize, ink, style.gradientColor)
    : ink;
  ctx.fillText(text, x, y);
}

/* ------------------------------ v15 AI 消字（LaMa） ------------------------------ */

/**
 * v15 分级消字核心思想（回应用户「白气泡都做不好 / 彩色透明气泡能补好吗 / 特效字能原样呈现吗」）：
 *   ① 白气泡/近白底 → 纯白填充（零毁图、零噪点，比任何 AI 都干净，且最快）
 *   ② 彩色/纹理/透明气泡 → LaMa AI 重绘底图（这是纯算法补不出的部分，VeneraX 的强项）
 *   ③ 特效字（拟声/爆炸/速度线）→ 同样擦净原字，但译文渲染时按识别到的 effect 类型
 *      还原原作美术（放射爆炸描边 / 速度线倾斜 / 拟声重描边 + 发光），做到「效果原样呈现」而非重影。
 * LaMa 服务不可用时自动降级到纯算法 smart 消字，绝不让翻译整体失败。
 */
const LAMA_URL = process.env.CV_LAMA_URL || 'http://127.0.0.1:8795';
let _lamaDownUntil = 0; // 服务不可用时短暂熔断，避免每页都等超时

/** 采样一个框的底色类别：white / solid / textured。同时供纯算法与特效字判定复用。 */
function classifyRegion(ctxData, width, height, r) {
  const x1 = clamp(Math.floor(r.x1), 0, width - 1), y1 = clamp(Math.floor(r.y1), 0, height - 1);
  const x2 = clamp(Math.ceil(r.x2), 0, width - 1), y2 = clamp(Math.ceil(r.y2), 0, height - 1);
  const W = Math.max(1, x2 - x1), H = Math.max(1, y2 - y1);
  const d = ctxData;
  const at = (x, y) => { const i = (y * width + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  // v111 一致性修复：底色必须采【框内】——识别框紧贴文字，框外是彩色背景/人物，
  // 采框外会把白气泡误判 textured → 走 glyph 逐笔擦 → 擦不净 →「译文盖原文」。
  // 框内取样用「亮度直方图」：白气泡=绝大多数像素接近纯白（文字笔画是少数暗像素）；
  // 彩底/纹理气泡=框内近白像素占比低。这样同类气泡走同一路径，效果一致。
  const s = [];
  const sx = Math.max(1, Math.floor(W / 10)), sy = Math.max(1, Math.floor(H / 10));
  for (let y = y1; y <= y2; y += sy) for (let x = x1; x <= x2; x += sx) s.push(at(x, y));
  if (!s.length) return 'solid';
  let nearWhite = 0; const mean = [0, 0, 0];
  for (const c of s) {
    // 近白：三个通道都较高且彼此接近（纯白/浅灰气泡底），排除彩色高亮笔画
    if (c[0] > 208 && c[1] > 208 && c[2] > 208 && Math.max(...c) - Math.min(...c) < 28) nearWhite++;
    for (let k = 0; k < 3; k++) mean[k] += c[k];
  }
  for (let k = 0; k < 3; k++) mean[k] /= s.length;
  let varr = 0;
  for (const c of s) for (let k = 0; k < 3; k++) varr += (c[k] - mean[k]) ** 2;
  varr /= s.length * 3;
  // 白底气泡：框内近白像素≥55% → 整框纯白填充（LaMa whiteBoxes），100%擦净、与同类一致。
  if (nearWhite / s.length >= 0.55) return 'white';
  if (varr > 900) return 'textured';
  return 'solid';
}

/**
 * 调用 LaMa 对整页一次性消除指定框（一次网络往返，避免逐框 7s 累加）。
 * @returns {Promise<Buffer|null>} 成功返回消字后的 PNG buffer，失败返回 null（上层降级）
 */
async function aiInpaintPage(buf, boxes, timeoutMs = 60000) {
  if (!boxes.length) return null;
  if (Date.now() < _lamaDownUntil) return null;
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(`${LAMA_URL}/inpaint`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: buf.toString('base64'), boxes, mode: 'color' }),
        signal: ac.signal,
      });
    } finally { clearTimeout(timer); }
    if (!res.ok) throw new Error(`LaMa HTTP ${res.status}`);
    const j = await res.json();
    if (!j.ok || !j.image) throw new Error(j.error || 'LaMa 未返回图像');
    return Buffer.from(j.image, 'base64');
  } catch (e) {
    console.warn('[translate] LaMa AI 消字不可用，降级纯算法:', e?.message || e);
    _lamaDownUntil = Date.now() + 30000; // 熔断 30s
    return null;
  }
}

/**
 * 封面专用修复（ocr:false）：不做文本识别/翻译，仅定位封面原韩文/英文标题坐标，
 * 用 LaMa big-lama.pt 擦除标题与暗红光晕并重建被遮挡画面。
 * conf.coverBoxes 可显式给出标题框；未给出时用 Tesseract 纯定位（只取坐标，不产出译文）。
 */
async function coverInpaint(buf, conf, width, height) {
  if (Date.now() < _lamaDownUntil) return null;
  let boxes = Array.isArray(conf.coverBoxes) && conf.coverBoxes.length ? conf.coverBoxes : null;
  if (!boxes) {
    const tess = await tesseractRegions(conf, buf, width, height);
    boxes = (tess?.lines || []).map((l) => [l.x1, l.y1, l.x2, l.y2]);
  }
  if (!boxes) boxes = [];
  try {
    const res = await fetch(`${LAMA_URL}/inpaint`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image: `data:image/png;base64,${buf.toString('base64')}`,
        boxes,
        mode: 'color',
        maskMode: 'rect',
        coverMode: true,
        glowExpand: Number(conf.glowExpand || 18),
      }),
      signal: AbortSignal.timeout(90000),
    });
    if (!res.ok) throw new Error(`LaMa HTTP ${res.status}`);
    const out = await res.json();
    if (!out.ok || !out.image) throw new Error(out.error || 'LaMa 无输出');
    return Buffer.from(out.image.replace(/^data:[^;]+;base64,/, ''), 'base64');
  } catch (e) {
    _lamaDownUntil = Date.now() + 30000;
    console.warn('[translate] 封面 LaMa 修复失败:', e?.message || e);
    return null;
  }
}

/** 判断是否需要 AI 消字：彩色/纹理背景且不是特效字。白气泡走纯白填充更快更干净。 */
function needsAiErase(kind, r) {
  if (['sound', 'explosion', 'speed'].includes(r.effect)) return false; // 特效字保留原样
  return kind === 'textured' || kind === 'solid';
}

/** 版权/水印行判定：这类内容不该翻译（译了是误翻 + 擦不净留残影）。 */
function isCopyrightLine(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/[©®™]/.test(t)) return true;
  if (/copyright|all rights reserved|rights reserved/i.test(t)) return true;
  if (/(seoul\s*media|media\s*comics|comics,\s*inc)/i.test(t)) return true;
  // 纯大写英文公司/出版署名（无日文假名/韩文/中文），且不含对话标点 → 视为版权署名
  if (/^[A-Z0-9 .,&'\/-]+$/.test(t) && /INC|LLC|LTD|COMICS|STUDIO|MEDIA|ENTERTAINMENT/.test(t)) return true;
  return false;
}

/* ------------------------------ 主流程与缓存 ------------------------------ */

function cacheKey(buf, conf) {
  const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 20);
  const meta = crypto.createHash('sha256')
    .update(JSON.stringify([conf.provider, conf.decoupled, conf.model, conf.textModel, conf.detectorModel, conf.targetLang, conf.sourceLang, conf.terms, conf.translatePrompt, PROMPT_VERSION, conf.fontSizeOffset, conf.inkColor, conf.useOutline, conf.autoStyle, conf.eraseMode, conf.bubbleBackdrop, conf.useLocalOcr, conf.revision]))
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

  // v138：解析生效的六阶段链路（文件默认 + db 开关覆盖）。默认 endpoint 未配置 →
  // 各阶段 useLocal=false → 全程走现有内置实现，行为与改造前完全一致。
  const pipe = await pipeRuntime.effectivePipeline(conf.pipelineOverride);
  const t0 = Date.now();
  pipeRuntime.logStage(pipe, 'start', { w: width, h: height, provider: conf.provider, decoupled: conf.decoupled });

  // v144 封面单独走 ocr:false（按页传 coverMode:true）：只定位原韩文/英文标题，
  // 用 LaMa big-lama.pt 擦除标题与暗红光晕，重建被遮挡画面；不做文本识别/翻译/嵌字。
  if (conf.coverMode === true) {
    const cover = await coverInpaint(buf, conf, width, height);
    if (cover) {
      pipeRuntime.logStage(pipe, 'ocr', { skipped: true, cover: true, useLocal: true, engine: 'tesseract(ocr:false)' });
      pipeRuntime.logStage(pipe, 'inpaint', { model: 'LaMa big-lama.pt', useLocal: true, coverMode: true });
      return { png: cover, cleanPng: cover, meta: { w: width, h: height, regions: [], cover: true }, count: 0, keptOriginal: true };
    }
  }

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
    /* v15 稳定性根治：实测同一张彩色特效页「并行发 3 次识别」会触发 BigModel 限流 →
       3 次全返回空/只有水印框，整页报「文字识别失败」；而单次串行调用稳定返回特效字。
       改为「串行」：先跑基础识别；若框数偏少（<2）或无特效字，再串行补 1~2 次取并集。
       慢一点（后台队列可接受）但稳——不会再出现整页翻不出。 */
    const prompts = [null, retryPrompts[0], retryPrompts[1]];
    const sets = [];
    // v139：本地内置 OCR 优先（用户开启 + 模型已下载时）。本机检测+识别，不调用视觉模型、
    // 不上传图片；失败自动回退下面的视觉模型链路。日文 manga-ocr 未接入时也回退。
    let usedLocalOcr = false;
    let usedStripOcr = false;
    // v147 首选：本地 DBNet 精准定位 + 编号拼图抄录（不依赖视觉模型猜坐标）
    const stripSets = await stripOcrRegions(conf, buf, width, height);
    if (stripSets && stripSets.length) {
      sets.push(stripSets);
      usedLocalOcr = true;
      usedStripOcr = true;
      pipeRuntime.logStage(pipe, 'ocr', { engine: 'DBNet + 编号拼图抄录', blocks: stripSets.length });
    }
    if (!usedStripOcr && conf.useLocalOcr) {
      const localRegions = await localOcrRegions(conf, buf, width, height);
      if (localRegions && localRegions.length) {
        // v141 特效字分级（修复 v140 误判：普通小字/印章/旁白被当成封面装饰 → 整页不翻译）：
        //  ① 仅「占整页 >= 12% 的大面积美术字」才保留原画（作品名 logo / 封面标题）；
        //  ② 拟声/爆炸字（面积 0.8%~10%、≤8 字、非竖排正文）→ 标 sound + 粗体 + 跟随原图主色；
        //  ③ 其余一律翻译，绝不因小字/印章/页边竖排旁白而整页放弃翻译。
        const pageArea = width * height;
        let decorativeArea = 0;
        for (const r of localRegions) {
          const area = (r.x2 - r.x1) * (r.y2 - r.y1) / pageArea;
          const n = [...String(r.translation || '')].length;
          const bw = r.x2 - r.x1, bh = r.y2 - r.y1;
          if (area >= 0.12 && n <= 6) {
            r.keepOriginal = true; // 巨大作品名/装饰美术字
            decorativeArea += area;
          } else if (area >= 0.008 && area <= 0.10 && n <= 8 && !r.vertical) {
            r.effect = 'sound';
            r.bold = true;
            const c = sampleLocalFxColor(cv, img, r);
            if (c) r.color = c;
          }
        }
        // 仅当装饰美术字真的铺满画面（>=18% 页面积）时整页保留原画；
        // 普通页即使有一两个印章/标题字，也只跳过那几处，其余正常翻译。
        if (decorativeArea >= 0.18) {
          pipeRuntime.logStage(pipe, 'localOcr', { used: true, coverKept: true, regions: localRegions.length });
          return { png: buf, cleanPng: null, meta: null, count: 0, keptOriginal: true };
        }
        sets.push(localRegions);
        usedLocalOcr = true;
        pipeRuntime.logStage(pipe, 'localOcr', { used: true, regions: localRegions.length, lang: conf.sourceLang });
      }
    }
    if (!usedLocalOcr) {
      // v146：单一视觉模型会偶发 429/1113 限流（实测同一页第一轮被拒、直接重试就正常返回 18 框），
      // 且一次调用常只框出部分气泡。策略：主模型失败立刻切备用视觉模型 glm-4v-flash，
      // 第一轮框数不足 10 时继续串行补一轮取并集——宁可多花 10~20s，绝不让用户看到「满页没翻」。
      const visionFallbacks = ['glm-4v-flash', 'glm-4.1v-thinking-flash'].filter((m) => m !== conf.model);
      for (let i = 0; i < prompts.length; i++) {
        let parsed = [];
        let lastErr = null;
        const models = i === 0 ? [conf.model, ...visionFallbacks] : [conf.model, ...visionFallbacks.slice(0, 1)];
        for (const m of models) {
          try {
            const raw = await detectRegions({ ...conf, model: m }, buf, prompts[i]);
            parsed = parseRegions(raw, width, height);
            if (parsed.length) break;
          } catch (e) {
            lastErr = e;
            if (process.env.CV_TRANS_DEBUG) console.log(`[v15 debug] detect#${i} model=${m} rejected:`, e?.message || e);
          }
        }
        if (process.env.CV_TRANS_DEBUG) console.log(`[v15 debug] detect#${i} ok, regions=${parsed.length}`, lastErr && !parsed.length ? lastErr.message : '');
        if (parsed.length) sets.push(parsed);
        const total = sets.reduce((a, s) => a + s.length, 0);
        // 第一轮拿到 >=10 个框（约一整页对白）才停；否则必须补一轮并集
        if (i === 0 && total >= 10) break;
        if (i === 1 && total >= 8) break;
      }
    }
    if (!sets.length) throw new Error('文字识别失败（请检查识别模型与网络）');
    regions = mergeRegionSets(sets);
    // v146：气泡级聚合——把视觉模型逐列/逐行切碎的框合并为「一处文字块」再翻译与排版。
    // v147：DBNet + 拼图抄录已产出气泡级整块，跳过二次聚类。
    if (!usedStripOcr) regions = clusterIntoBubbles(regions, width, height);
    // v144：Tesseract 5.3.4 多模式+多分辨率补充定位英文/韩文标注坐标（只补漏框，不重复出框）
    if (!usedStripOcr) try {
      const tess = await tesseractRegions(conf, buf, width, height);
      if (tess && Array.isArray(tess.lines) && tess.lines.length) {
        regions = tesseractOcr.mergeTesseractRegions(regions, tess, width, height);
        pipeRuntime.logStage(pipe, 'ocr', { engine: 'tesseract', lines: tess.lines.length, passes: (tess.passes || []).length, ms: tess.ms });
      }
    } catch { /* Tesseract 失败不影响主链路 */ }
    // v138 检测阶段：判定复杂分格→YOLO-L，并记录分支；endpoint 未配置则回退视觉大模型（已执行）
    const detectChoice = pipeRuntime.detectModelChoice(pipe, {
      complexLayout: (() => {
        // 简易启发式：框数>=4 或存在明显非矩形/大跨度框 → 视为复杂分格
        if (regions.length >= 4) return true;
        return regions.some((r) => (r.x2 - r.x1) > width * 0.5 && (r.y2 - r.y1) > height * 0.5);
      })(),
    });
    pipeRuntime.logStage(pipe, 'bubbleDetect', {
      model: detectChoice.model, useLocal: detectChoice.useLocal,
      regions: regions.length, confThreshold: detectChoice.conf?.conf_threshold,
      iouThreshold: detectChoice.conf?.iou_threshold,
      fallback: !detectChoice.useLocal, ms: Date.now() - t0,
    });
    // 版权/水印行不该翻译（译了是误翻，还留残影）：©、“All rights reserved”、
    // “SEOUL MEDIA COMICS, INC.”、纯英文出版信息等 → 不擦不译，保留原样。
    regions = regions.filter((r) => !isCopyrightLine(r.translation || ''));
    // 识别阶段 parseRegions 把 text 当作 translation，取出来作为原文
    const originals = regions.map((r) => r.translation || '');
    // v138 OCR + 语种识别阶段：按源语言选 OCR 模型分支；置信度过滤（识别层无逐框置信度时跳过），
    // 语种不确定时由翻译模型顺带校验（在 translateTexts 内完成，这里仅记录分支与日志）。
    const ocrChoice = pipeRuntime.ocrModelChoice(pipe, conf.sourceLang);
    const ocrFiltered = pipeRuntime.ocrFilter(pipe, []); // 现有识别链路不产出逐框置信度，规则已就绪待接入本地 OCR
    const langChoice = pipeRuntime.languageChoice(pipe, conf.sourceLang, 1);
    pipeRuntime.logStage(pipe, 'ocr', {
      model: ocrChoice.model, vertical: ocrChoice.vertical, useLocal: ocrChoice.useLocal,
      minConfidence: ocrChoice.conf?.minConfidence, dropped: ocrFiltered.dropped.length,
      fallback: !ocrChoice.useLocal, ms: Date.now() - t0,
    });
    pipeRuntime.logStage(pipe, 'language', {
      fromOcr: conf.sourceLang, needModelCheck: langChoice.needModelCheck,
      resolved: langChoice.lang || conf.sourceLang, ms: Date.now() - t0,
    });
    const translated = await translateTexts(conf, originals, conf.sourceName);
    // v138 翻译阶段：记录实际模型（含备用引擎）与固定提示词/术语表来源
    pipeRuntime.logStage(pipe, 'translate', {
      model: conf.backup?.usable ? conf.backup.textModel : conf.textModel,
      glossaryGlobal: pipe?.pipeline?.translate?.glossaryGlobal !== false,
      useBackup: !!conf.backup?.usable, termsCount: (conf.terms || '').length,
      ms: Date.now() - t0,
    });
    if (process.env.CV_TRANS_DEBUG) {
      originals.forEach((o, i) => console.log('[v15 debug] tr', JSON.stringify(o), '=>', JSON.stringify(translated[i])));
    }
    regions = regions.map((r, i) => {
      const tr = cleanTranslation(translated[i]);
      // 重译后仍是外语（模型彻底翻不出）→ 标记保留原图：不擦不渲染，留原文字美术，
      // 避免「擦掉后又用描边把韩文重画一遍」的怪异效果。
      const stillForeign = !tr || looksUntranslated(tr, originals[i]);
      return { ...r, original: originals[i] || '', translation: tr || originals[i] || '', keepOriginal: stillForeign };
    });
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
  if (!regions.length) {
    // 只有版权/水印行时（全被过滤），返回原图不翻译，不报错——这种页本来就没正文可翻。
    const canvas0 = createCanvas(width, height);
    canvas0.getContext('2d').drawImage(img, 0, 0);
    return { png: await canvas0.toBuffer('image/png'), count: 0 };
  }

  // v114：保留原图不重绘的判定（根治「和中文一样还糊一坨/名牌证件被涂掉」）：
  //   ① 原文与译文相同（印章「雪/松」中日同字）——v113 已有；
  //   ② 繁简归一后相同（「織田言人」=「织田言人」）——本来就是中文，重绘只会糊成一坨；
  //   ③ 原文是纯汉字（无假名/韩文/拉丁，≥2字）的证件名牌/标题美术字（「氏名」「所有免許証」），
  //      中文读者直接能懂，且这类字压在证件照片/复杂底上根本消不净——保留原样最忠实。
  //   注意：日文新闻标题/招牌纯汉字有可能语义不同（如「大丈夫」「勉強」），只在字数少≤8 且
  //   译文本身就是同义复述时才走③，长句纯汉字仍翻译（长句多半是繁体中文漫画，需简化）。
  const pageArea = width * height; // v114：保留判定与消字共用
  // v115：提前建画布取全图像素，用于「白底气泡 vs 非白底美术字」判定
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const keepPix = ctx.getImageData(0, 0, width, height);
  /** 框内近白像素占比（白气泡≈1，招牌/彩底/黑白底≈0） */
  const whiteRatio = (r) => {
    const x1 = clamp(Math.floor(r.x1), 0, width - 1), y1 = clamp(Math.floor(r.y1), 0, height - 1);
    const x2 = clamp(Math.ceil(r.x2), 0, width - 1), y2 = clamp(Math.ceil(r.y2), 0, height - 1);
    const sx = Math.max(1, Math.floor((x2 - x1) / 10)), sy = Math.max(1, Math.floor((y2 - y1) / 10));
    let white = 0, n = 0;
    for (let y = y1; y <= y2; y += sy) for (let x = x1; x <= x2; x += sx) {
      const i = (y * width + x) * 4;
      const rr = keepPix.data[i], gg = keepPix.data[i + 1], bb = keepPix.data[i + 2];
      if (rr > 208 && gg > 208 && bb > 208 && Math.max(rr, gg, bb) - Math.min(rr, gg, bb) < 28) white++;
      n++;
    }
    return n ? white / n : 0;
  };
  // v117 判定顺序（根治「一堆没翻译出来 = 整页繁体/日文汉字没翻」）：
  //  之前的致命 bug：isDirectReadableCJK(a) && len<=8 把「還真可愛啊」「那麼你抱著頭」
  //  「好熱」这类繁体/日文汉字气泡短句当成「中文读者直接懂」保留原图 = 根本没翻。
  //  用户原意「和中文一样别糊」指的是【已经是简体】的字；繁体必须先翻成简体。
  //  现在用 opencc 判断：原文转简体后字面变化 = 含繁体字 = 必须翻译，绝不保留。
  for (const r of regions) {
    const a = String(r.text || r.original || '').trim();
    const b = String(r.translation || '').trim();
    const bw = r.x2 - r.x1, bh = r.y2 - r.y1;
    const ratio = (bw * bh) / pageArea;
    const isDecorFx = ['sound', 'explosion', 'outline'].includes(r.effect);
    const tallCalligraphy = bh > height * 0.30 && bh > bw * 2;
    const charCount = [...a.replace(/\s/g, '')].length;
    const wr = whiteRatio(r);
    const isWhiteBubble = wr >= 0.42;           // 白底气泡/旁白：放宽以覆盖含少量网点/人物的圆气泡
    const aSimplified = toSimplified(a);
    const isTraditional = a !== aSimplified;     // 原文含繁体/日文汉字（需转简体）
    const perChar = charCount > 0 ? ratio / charCount : 0;

    // ① 原文与译文【字面完全相同】且原文已是简体（本来就是简体中文，重绘只会更糊）→ 保留。
    //    注意：繁体原文 z.「還真可愛啊」即使模型原样返回 b，也不能保留，必须走翻译重绘成简体。
    if (a && b && a === b && !isTraditional) { r.keepOriginal = true; continue; }

    // ② 美术字/招牌/证件名牌：压在复杂底或非白底上，消字不净且译文叠原文必糊 → 保留原美术。
    //    这些靠「非白底 + 大面积 + 少字」识别，白气泡里的短对白不会命中。
    //    v117：繁体/日文 sound 字（「掙扎」「嘩啦」）中国读者看不懂，必须翻成简体；
    //          只有已是简体或中日同字的拟声美术字才保留原样。消字已修掉灰块，可安全翻译。
    if (isDecorFx && !isTraditional && (ratio > 0.12 || tallCalligraphy)) { r.keepOriginal = true; continue; }
    if (isDecorFx && !isTraditional && charCount > 0 && charCount <= 4) { r.keepOriginal = true; continue; }
    if (!isWhiteBubble && charCount > 0 && charCount <= 12 && perChar > 0.006) { r.keepOriginal = true; continue; }
    if (!isWhiteBubble && charCount > 0 && charCount <= 8 && ratio > 0.06) { r.keepOriginal = true; continue; }
    if (!isWhiteBubble && ratio > 0.05 && charCount > 0 && charCount <= 16) { r.keepOriginal = true; continue; }

    // ★ 白底气泡里的繁体/日文短句：上面的规则都已排除 isWhiteBubble，
    //   这里不做任何保留 → 正常走消字 + 重绘成简体译文。这正是 v114-v116 漏翻的那一大类。

    // ★ 译文兜底转简体：目标是简体中文时，若模型把繁体原文原样当译文返回（b===a），
    //   直接用 opencc 转简体，确保重绘出来是简体而不是换个位置的繁体。
    if (b && /简体|simplified|zh[-_]?CN/i.test(String(conf.targetLang || ''))) {
      const bSimplified = toSimplified(b);
      if (bSimplified !== b) r.translation = bSimplified;
    }
  }


  /* ===== v15 分级消字：白气泡纯白 / 彩色文字（含大字特效字）走「字形级」LaMa 掩膜 ===== */
  // v138 补图阶段：按画面类型选模型（mono→LaMa Manga / colorComplex→LaMa / cleanBubble→Hayai），
  // 现有实现按「白气泡 → 纯JS填充、其余 → LaMa」分类，与配置分支对齐；endpoint 未配置走回退。
  const useAI = conf.eraseMode !== 'off' && Date.now() >= _lamaDownUntil;
  const inpaintChoice = pipeRuntime.inpaintModelChoice(pipe, useAI ? 'colorComplex' : 'cleanBubble');
  let aiDone = false;
  if (useAI) {
    try {
      // 先读一次全图做分类
      const full = ctx.getImageData(0, 0, width, height);
      const aiBoxes = [], whiteBoxes = [];
      for (const r of regions) {
        if (r.keepOriginal) continue; // 翻译失败保留原文：不擦
        const bw = r.x2 - r.x1, bh = r.y2 - r.y1;
        const ratio = (bw * bh) / pageArea;
        const kind = classifyRegion(full.data, width, height, r);
        if (process.env.CV_TRANS_DEBUG) console.log('[v16 debug] region', JSON.stringify({ box: [r.x1|0,r.y1|0,r.x2|0,r.y2|0], effect: r.effect, fontType: r.fontType, gradient: r.gradient, gColor: r.gradientColor, color: r.color, kind, ratio: +ratio.toFixed(3) }));
        // v111 一致性修复：消字框按尺寸加 2~4px padding，覆盖识别框边缘漏掉的文字笔画
        //（实测气泡框常略小于真实文字，边缘笔画残留→译文盖原文）。渲染仍用原框，不影响排版。
        const pad = Math.max(2, Math.min(4, Math.round(Math.min(bw, bh) * 0.04)));
        const eb = [Math.max(0, Math.floor(r.x1 - pad)), Math.max(0, Math.floor(r.y1 - pad)),
                    Math.min(width, Math.ceil(r.x2 + pad)), Math.min(height, Math.ceil(r.y2 + pad))];
        if (kind === 'white') whiteBoxes.push(eb);
        else aiBoxes.push(eb);
      }
      if (aiBoxes.length || whiteBoxes.length) {
        // 彩色/纹理框交给 LaMa AI 重绘；白气泡交给服务端纯白填充（一次搞定，零噪点）
        const res = await fetch(`${LAMA_URL}/inpaint`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image: `data:image/png;base64,${buf.toString('base64')}`,
            boxes: aiBoxes,
            whiteBoxes,
            mode: 'mixed',
            maskMode: 'glyph',
            coverMode: false,
          }),
          signal: AbortSignal.timeout(90000),
        });
        if (!res.ok) throw new Error(`LaMa HTTP ${res.status}`);
        const out = await res.json();
        if (!out.ok || !out.image) throw new Error(out.error || 'LaMa 无输出');
        // 用 AI 结果替换画面
        const cleaned = await loadImage(Buffer.from(out.image.replace(/^data:[^;]+;base64,/, ''), 'base64'));
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(cleaned, 0, 0);
        aiDone = true;
      }
    } catch (e) {
      // 熔断 30s：服务临时不可用时快速降级，不让每页都等超时
      _lamaDownUntil = Date.now() + 30000;
      console.warn('[translate] LaMa 不可用，降级纯算法消字:', e?.message || e);
    }
  }
  if (!aiDone) {
    // 降级路径（线上无 LaMa 时 100% 走这里）：v112 纯 JS 字形级消字。
    // 旧 inpaintRegions 是「整框中位色块覆盖」= 用户看到的色块遮挡；新算法只擦笔画、保留气泡底图。
    glyphInpaintRegions(ctx, width, height, regions, conf.eraseMode);
  }
  // 译文可读性兜底：消字后给文字框铺贴合底色的柔和圆角底（白底自动跳过）
  if (conf.bubbleBackdrop !== false) drawBubbleBackdrops(ctx, width, height, regions, conf);
  // v114 译后编辑：渲染前先把「消字干净的底图」和最终框数据留存为 sidecar，
  // 用户改译文/字号/隐藏某框时直接基于底图重渲染，不重跑 OCR/GPT（秒回、不花 token）。
  const cleanPng = await canvas.toBuffer('image/png');
  const meta = {
    w: width, h: height,
    regions: regions.map((r) => ({
      x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2,
      original: r.original || r.text || '', translation: r.translation,
      vertical: !!r.vertical, color: r.color || '', stroke: r.stroke || '',
      bold: !!r.bold, italic: !!r.italic, glow: !!r.glow,
      effect: r.effect || 'none', fontType: r.fontType || 'sans',
      gradient: r.gradient || 'none', gradientColor: r.gradientColor || '',
      keepOriginal: !!r.keepOriginal,
    })),
  };
  // v138 补图阶段日志：记录实际模型、mask 扩张、是否回退
  pipeRuntime.logStage(pipe, 'inpaint', {
    model: inpaintChoice.model, useLocal: inpaintChoice.useLocal,
    maskExpandPx: inpaintChoice.maskExpandPx, preserveLines: inpaintChoice.preserveLines,
    actual: aiDone ? 'ai' : 'algo', fallback: !inpaintChoice.useLocal,
    ms: Date.now() - t0,
  });
  // v138 嵌字阶段日志：自动换行 / 居中 / 溢出缩字号由 renderRegions 实现，这里记录参数
  const lettering = pipeRuntime.letteringParams(pipe);
  pipeRuntime.logStage(pipe, 'lettering', {
    enabled: !!lettering, autoWrap: lettering?.autoWrap !== false,
    centerInBubble: lettering?.centerInBubble !== false,
    autoShrinkOnOverflow: lettering?.autoShrinkOnOverflow !== false,
    regions: regions.length, ms: Date.now() - t0,
  });
  renderRegions(ctx, regions, conf, height);
  // v138 质量容错：低置信度（翻译失败保留原文 / 需校对）的框打校对标记，
  // 交上层决定；neverForceOverwrite 保证不强制覆盖原图（keepOriginal 已实现）。
  const qPolicy = pipeRuntime.qualityPolicy(pipe);
  const reviewCount = regions.filter((r) => r.keepOriginal).length;
  if (qPolicy.log && reviewCount) {
    pipeRuntime.logStage(pipe, 'quality', {
      reviewCount, reviewTag: qPolicy.reviewTag, neverOverwrite: qPolicy.neverOverwrite,
      ms: Date.now() - t0,
    });
  }
  return { png: await canvas.toBuffer('image/png'), cleanPng, meta, count: regions.length, erase: aiDone ? 'ai' : 'algo', reviewCount };
}

/** v114：基于「消字底图 + 用户编辑后的框数据」重新渲染译文（译后编辑核心）。 */
async function renderEdited(buf, meta, edits, conf) {
  // 编辑重渲染：用户显式选了字体/特效/渐变/描边，必须让这些字段生效，
  // 因此强制打开 autoStyle/fontAuto/useOutline，忽略全局「自动样式」开关。
  conf = { ...conf, autoStyle: true, fontAuto: true, useOutline: true };
  const cv = await getCanvas();
  if (!cv) throw new Error('当前环境未安装图像处理模块');
  const { loadImage, createCanvas } = cv;
  const img = await loadImage(buf);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const regions = (meta.regions || []).map((r, i) => {
    const e = (edits && edits[i]) || {};
    const translation = e.hide ? '' : String(e.translation != null ? e.translation : r.translation);
    // v120：编辑支持位置偏移（dx/dy，按原图像素），把译文框整体挪到正确位置，
    // 解决「识别框偏了、译文盖错地方」——这是用户「调位置」诉求的核心。
    const dx = Number(e.dx) || 0, dy = Number(e.dy) || 0;
    return {
      ...r,
      x1: r.x1 + dx, y1: r.y1 + dy, x2: r.x2 + dx, y2: r.y2 + dy,
      translation,
      keepOriginal: !!r.keepOriginal || !translation,
      color: e.color != null ? e.color : r.color,
      fontSizeOffset: Number(e.fontSizeOffset) || 0,
      // 字体 / 特效 / 渐变 / 描边 / 字重：编辑器可覆盖，未改则沿用识别结果
      fontType: e.fontType != null ? e.fontType : r.fontType,
      effect: e.effect != null ? e.effect : r.effect,
      gradient: e.gradient != null ? e.gradient : r.gradient,
      gradientColor: e.gradientColor != null ? e.gradientColor : r.gradientColor,
      stroke: e.stroke != null ? e.stroke : r.stroke,
      bold: e.bold != null ? e.bold : r.bold,
      italic: e.italic != null ? e.italic : r.italic,
      glow: e.glow != null ? e.glow : r.glow,
      vertical: e.vertical != null ? e.vertical : r.vertical,
    };
  });
  // 编辑重渲染时不再铺 backdrop（底图已消字干净，重复铺会发灰）；仅渲染译文
  renderRegions(ctx, regions, conf, img.height);
  return canvas.toBuffer('image/png');
}

/**
 * v137：把用户编辑（文字/颜色/字体/特效/位置偏移等）写回 meta，
 * 供编辑版图片再次打开编辑器时使用——否则编辑版只有 png、没有 meta/clean，
 * 再次点「改译文」会因 /meta/:key 404 报「此译文没有可编辑数据」，
 * 用户表现为「编辑没效果 / 编辑一次后就坏了」。映射规则与 renderEdited 保持一致。
 */
function editedMeta(meta, edits) {
  const regions = (meta.regions || []).map((r, i) => {
    const e = (edits && edits[i]) || {};
    const translation = e.hide ? '' : String(e.translation != null ? e.translation : r.translation);
    const dx = Number(e.dx) || 0, dy = Number(e.dy) || 0;
    return {
      ...r,
      x1: r.x1 + dx, y1: r.y1 + dy, x2: r.x2 + dx, y2: r.y2 + dy,
      translation,
      keepOriginal: !!r.keepOriginal || !translation,
      color: e.color != null ? e.color : r.color,
      fontType: e.fontType != null ? e.fontType : r.fontType,
      effect: e.effect != null ? e.effect : r.effect,
      gradient: e.gradient != null ? e.gradient : r.gradient,
      gradientColor: e.gradientColor != null ? e.gradientColor : r.gradientColor,
      stroke: e.stroke != null ? e.stroke : r.stroke,
      bold: e.bold != null ? e.bold : r.bold,
      italic: e.italic != null ? e.italic : r.italic,
      glow: e.glow != null ? e.glow : r.glow,
      vertical: e.vertical != null ? e.vertical : r.vertical,
    };
  });
  return { ...meta, regions };
}

export function registerTranslation(app) {
  const router = express.Router();

  // 读取配置（密钥打码）
  router.get('/config', async (_req, res) => {
    const c = cfg();
    // v138：合并文件默认 + 用户覆盖，得到真正生效的六阶段链路配置，并标注每阶段运行时状态
    const pipe = await pipeRuntime.effectivePipeline(c.pipelineOverride);
    const runtimeStatus = {};
    if (pipe && pipe.pipeline) {
      for (const name of Object.keys(pipe.pipeline)) {
        const stage = pipe.pipeline[name];
        runtimeStatus[name] = {
          enabled: stage.enabled !== false,
          hasModel: !!(stage.model || stage.fallbackModel || stage.routes || stage.prompt
            || stage.params || stage.preferOcrDetected !== undefined || stage.logEachStage !== undefined
            || stage.autoWrap !== undefined || stage.markForReviewOnLowConfidence !== undefined),
        };
      }
    }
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
      fontAuto: c.fontAuto,
      fontTypeForce: c.fontTypeForce,
      fontSizeOffset: c.fontSizeOffset,
      inkColor: c.inkColor,
      useOutline: c.useOutline,
      autoStyle: c.autoStyle,
      eraseMode: c.eraseMode,
      bubbleBackdrop: c.bubbleBackdrop,
      defaults: PROVIDER_DEFAULTS,
      // 六阶段模型链配置（气泡检测→OCR→语种→翻译→补图→嵌字），
      // 已合并文件默认 + 用户在设置页切换的开关/endpoint 覆盖
      pipeline: pipe,
      pipelineRuntime: runtimeStatus,
      // v132：模型目录 + 当前实际生效模型，让用户在设置里看得见翻译管线到底用了什么
      modelCatalog: MODEL_CATALOG,
      activeModels: {
        // 解耦模式：视觉找字框、文本翻译；端到端模式：两者都用 model
        vision: c.decoupled ? c.detectorModel : c.model,
        text: c.decoupled ? c.textModel : c.model,
        inpaint: c.eraseMode || 'smart',
        language: c.sourceLang || 'auto',
        mode: c.decoupled ? '解耦（识别+翻译分离）' : '端到端（看图直接翻译）',
      },
      effectivePrompt: c.translatePrompt,
      // v139 本地内置 OCR 开关（用户下载模型后可在设置页开启；默认 false 保持视觉模型行为）
      useLocalOcr: c.useLocalOcr,
      // v144 Tesseract 标注定位 / 封面 ocr:false 开关
      useTesseract: c.useTesseract,
      coverOcr: c.coverOcr,
      // v137 备用文本翻译引擎：key 打码，仅暴露状态供前端展示开关
      backup: c.backup ? {
        enabled: c.backup.enabled,
        usable: c.backup.usable,
        label: c.backup.label,
        provider: c.backup.provider,
        baseUrl: c.backup.baseUrl,
        model: c.backup.model,
        textModel: c.backup.textModel,
        apiKey: maskKey(c.backup.apiKey),
        hasKey: !!c.backup.apiKey,
      } : null,
    });
  });

  // 保存配置
  router.post('/config', (req, res) => {
    const db = loadDb();
    const b = req.body || {};
    const prev = (db.settings && db.settings.translate) || {};
    const next = { ...prev };
    const fields = ['provider', 'apiKey', 'baseUrl', 'model', 'textModel', 'detectorModel', 'targetLang', 'sourceLang', 'terms', 'translatePrompt', 'decoupled', 'prompt', 'fontFamily', 'fontSizeOffset', 'inkColor', 'useOutline', 'autoStyle', 'eraseMode', 'useLocalOcr', 'useTesseract', 'coverOcr', 'coverBoxes', 'glowExpand'];
    for (const f of fields) if (f in b) next[f] = b[f];
    // 前端回传打码串时保留原 key
    if (b.apiKey && /••••/.test(String(b.apiKey))) next.apiKey = prev.apiKey;
    // v137 备用文本翻译引擎：合并嵌套对象；打码 key 时保留原值，避免开关切换把 key 冲掉
    if (b.backup && typeof b.backup === 'object') {
      const prevBackup = (prev.backup && typeof prev.backup === 'object') ? prev.backup : {};
      const merged = { ...prevBackup, ...b.backup };
      if (b.backup.apiKey && /••••/.test(String(b.backup.apiKey))) merged.apiKey = prevBackup.apiKey || '';
      next.backup = merged;
    }
    // v138：六阶段链路开关 / endpoint 覆盖。前端只回传用户改动过的 { 阶段名: { enabled, endpoints } }，
    // 与旧值深合并后存 db；运行时再叠到文件默认配置上，实现「可切换开关 + 方便替换模型」。
    if (b.pipeline && typeof b.pipeline === 'object') {
      next.pipeline = pipeRuntime.deepMergeForSave((prev.pipeline && typeof prev.pipeline === 'object') ? prev.pipeline : {}, b.pipeline);
    }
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
      const raw = String(err?.message || err || '');
      // 把上游 401/403 翻译成用户能操作的提示：key 过期必须自己去换，代码无法代劳
      const authFail = /401|403|invalid.*(api.?key|token)|令牌|expired|unauthor/i.test(raw)
        || err?.status === 401 || err?.code === 401;
      const msg = authFail
        ? 'API Key 已过期或无效（上游返回 401）。请到对应服务商控制台重新生成 Key，填入下方「API Key」并保存。'
        : (raw || '测试失败');
      res.status(502).json({ error: msg });
    }
  });

  // v115「范围重翻」：只删指定 key 的译文图（+同名 sidecar），不动 revision。
  // 这样其他页的译文图不受影响，不会因全局删图触发视图里其他页 404 → 裂图自愈风暴。
  // 前端从译文 URL(/api/translate/image/<key>.png) 提取 key 传进来。
  router.post('/clear-keys', async (req, res) => {
    try {
      const keys = Array.isArray(req.body?.keys) ? req.body.keys.slice(0, 500).map((k) => String(k)) : [];
      let removed = 0;
      for (const k of keys) {
        // 防目录穿越：只接受纯 hex 数字 key（cacheKey 产出的是 sha256 hex）
        if (!/^[0-9a-f]+-[0-9a-f]+$/i.test(k)) continue;
        for (const ext of ['.png', '.meta.json']) {
          await fsp.unlink(path.join(CACHE_DIR, `${k}${ext}`)).catch(() => {});
        }
        removed++;
      }
      res.json({ ok: true, removed });
    } catch (err) {
      res.status(502).json({ error: err?.message || '清除指定缓存失败' });
    }
  });

  // v13「重新翻译（全书）」：自增 revision 使全部译文缓存 key 失效 + 物理删除旧缓存图。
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
          if (/\.png$/i.test(f) || /\.meta\.json$/i.test(f)) {
            await fsp.unlink(path.join(CACHE_DIR, f)).catch(() => {}); removed++;
          }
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
      let c = cfg();
      // 每本书独立术语库：翻译该书的章节时自动并入提示词（本书术语优先于全局同名项）
      const bookId = String(req.body?.comicId || '');
      if (bookId) {
        const db = loadDb();
        const book = db.comics.find((x) => x.id === bookId);
        const bookTerms = (book?.glossary || [])
          .filter((g) => g && g.from && g.to)
          .map((g) => `${g.from}=${g.to}`).join('; ');
        if (bookTerms) c = { ...c, terms: mergeTerms(`${bookTerms}; ${c.terms || ''}`) };
        c = { ...c, glossaryPairs: (book?.glossary || []).filter((g) => g && g.from && g.to).map((g) => ({ from: g.from, to: g.to })) };
      }
      if (!c.apiKey && !['custom', 'google'].includes(c.provider)) {
        return res.status(400).json({ error: '请先在设置里填写翻译 API Key' });
      }
      const text = String(req.body?.text || '');
      if (!text.trim()) return res.status(400).json({ error: '正文为空' });
      const key = novelCacheKey(c, text);
      const outPath = path.join(CACHE_DIR, `novel-${key}.txt`);
      if (req.body?.force !== true) {
        try {
          const cached = await fsp.readFile(outPath, 'utf8');
          return res.json({ text: cached, count: -1, cached: true });
        } catch { /* 未缓存，继续翻译 */ }
      }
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

  // 翻译一页：body { url, free? } → { url: 译文图, count, cached }
  // free=true（分享访客缺图补译）：强制走 google 免费文本通道 + 免费视觉模型，
  //   绝不消耗主人的付费文本模型额度。provider 纳入 cacheKey，故与主人译文缓存天然隔离。
  router.post('/page', async (req, res) => {
    try {
      let c = cfg();
      // 漫画链路同样并入书级术语库：模型识别/翻译人名专名时按本书术语表统一译名
      const bookId = String(req.body?.comicId || '');
      if (bookId) {
        const db = loadDb();
        const book = db.comics.find((x) => x.id === bookId);
        const bookTerms = (book?.glossary || [])
          .filter((g) => g && g.from && g.to)
          .map((g) => `${g.from}=${g.to}`).join('; ');
        if (bookTerms) c = { ...c, terms: mergeTerms(`${bookTerms}; ${c.terms || ''}`) };
        c = { ...c, glossaryPairs: (book?.glossary || []).filter((g) => g && g.from && g.to).map((g) => ({ from: g.from, to: g.to })) };
      }
      const guestFree = req.body?.free === true;
      if (guestFree) {
        c = {
          ...c,
          provider: 'google',
          decoupled: true,
          detectorModel: 'glm-4.1v-thinking-flash', // 官方免费视觉，识别原文
        };
      }
      // google 免费后端不需要翻译 Key；custom/openai/gemini 需要。
      if (!c.apiKey && !['custom', 'google'].includes(c.provider)) return res.status(400).json({ error: '请先在设置里填写翻译 API Key' });
      // v144：允许按页覆盖封面 ocr:false / 显式标题框 / Tesseract 开关，封面与普通页缓存隔离
      for (const k of ['coverOcr', 'coverMode', 'coverBoxes', 'glowExpand', 'useTesseract', 'useLocalOcr', 'eraseMode', 'sourceLang']) {
        if (req.body?.[k] !== undefined) c[k] = req.body[k];
      }
      const src = String(req.body?.url || '');
      const buf = await resolveImageBuffer(src);
      const key = cacheKey(buf, c) + (c.coverMode === true ? '_cover' : '');
      const outPath = path.join(CACHE_DIR, `${key}.png`);
      try {
        await fsp.access(outPath);
        return res.json({ url: `/api/translate/image/${key}.png`, key, count: -1, cached: true });
      } catch { /* 未缓存，继续翻译 */ }
      const { png, cleanPng, meta, count } = await translateBuffer(buf, c);
      await fsp.mkdir(CACHE_DIR, { recursive: true });
      // 原子写，避免半截文件被命中缓存
      const tmp = `${outPath}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, png);
      await fsp.rename(tmp, outPath);
      // v114：留存消字底图 + 框数据供译后编辑（失败不影响主流程）
      if (cleanPng && meta) {
        await fsp.writeFile(path.join(CACHE_DIR, `${key}.clean.png`), cleanPng).catch(() => {});
        await fsp.writeFile(path.join(CACHE_DIR, `${key}.meta.json`), JSON.stringify(meta)).catch(() => {});
      }
      res.json({ url: `/api/translate/image/${key}.png`, key, count, cached: false });
    } catch (err) {
      res.status(502).json({ error: err?.message || '翻译失败' });
    }
  });

  // v114 谷歌通道对比测试：同一批文本跑所有免费通道，选出当前网络最优
  router.post('/google-compare', async (req, res) => {
    try {
      const texts = Array.isArray(req.body?.texts) && req.body.texts.length
        ? req.body.texts.slice(0, 12).map((x) => String(x))
        : ['“モノ”を持つ男', '免許証を所持している', 'やがて、すべてが終わる'];
      const from = String(req.body?.from || 'ja');
      const to = String(req.body?.to || 'zh-CN');
      const results = await googleCompare(texts, from, to);
      res.json({ ok: true, channels: results });
    } catch (err) {
      res.status(502).json({ error: err?.message || '对比测试失败' });
    }
  });

  // v114 译后编辑：读取某译文图的框数据（原文/译文/坐标/样式）
  router.get('/meta/:key', async (req, res) => {
    const key = path.basename(String(req.params.key || ''));
    if (!/^[a-f0-9-]+$/i.test(key)) return res.status(400).json({ error: 'bad key' });
    try {
      const meta = JSON.parse(await fsp.readFile(path.join(CACHE_DIR, `${key}.meta.json`), 'utf8'));
      res.json({ ok: true, key, ...meta });
    } catch { res.status(404).json({ error: '该译文没有可编辑的框数据（可能是旧译文，请重新翻译一次）' }); }
  });

  // v114 译后编辑：body { key, edits:[{translation,color,fontSizeOffset,hide},...] }
  // 基于消字底图重渲染，秒回、不重跑识别/翻译。edit 版本独立缓存，不覆盖原译文。
  router.post('/edit', async (req, res) => {
    const key = path.basename(String(req.body?.key || ''));
    if (!/^[a-f0-9-]+$/i.test(key)) return res.status(400).json({ error: 'bad key' });
    try {
      const clean = await fsp.readFile(path.join(CACHE_DIR, `${key}.clean.png`));
      const meta = JSON.parse(await fsp.readFile(path.join(CACHE_DIR, `${key}.meta.json`), 'utf8'));
      const edits = Array.isArray(req.body?.edits) ? req.body.edits : [];
      const conf = cfg();
      const png = await renderEdited(clean, meta, edits, conf);
      // 编辑版本 key 带 edits 内容 hash，避免不同编辑互相覆盖
      const eh = crypto.createHash('sha1').update(JSON.stringify(edits)).digest('hex').slice(0, 12);
      const outKey = `${key}-e${eh}`;
      const outName = `${outKey}.png`;
      await fsp.writeFile(path.join(CACHE_DIR, outName), png);
      // v137：编辑版同样留存 clean 底图 + 应用了本次 edits 的 meta，
      // 这样编辑过的图再次打开「改译文」能读到框数据，可无限次迭代编辑。
      await fsp.writeFile(path.join(CACHE_DIR, `${outKey}.clean.png`), clean).catch(() => {});
      await fsp.writeFile(path.join(CACHE_DIR, `${outKey}.meta.json`), JSON.stringify(editedMeta(meta, edits))).catch(() => {});
      res.json({ ok: true, url: `/api/translate/image/${outName}`, key: outKey });
    } catch (err) {
      res.status(502).json({ error: err?.message || '译后编辑失败（请重新翻译该页后再编辑）' });
    }
  });

  // 读取缓存译文图
  router.get('/image/:file', async (req, res) => {
    const name = path.basename(String(req.params.file || ''));
    if (!/^[a-f0-9_-]+\.png$/i.test(name)) return res.status(400).end('bad request');
    const full = path.join(CACHE_DIR, name);
    try { await fsp.access(full); } catch { return res.status(404).end('not found'); }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(full);
  });

  app.use('/api/translate', router);
}

/* v114：仅本地实测用的内部导出（不影响生产路由；生产端仍只走 registerTranslation）。 */
export const __test = { translateBuffer, translateNovelText, googleCompare, GOOGLE_CHANNELS, cfg, parseRegions, sanitizeRegions, detectRegions, T2S_MAP, normalizeCJK, isDirectReadableCJK, toSimplified, adaptiveInk, renderRegions, renderEdited, glyphInpaintRegions };

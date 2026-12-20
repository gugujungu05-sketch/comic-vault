/**
 * 漫画翻译六阶段模型链的「运行时」：把 translate-pipeline.json 从静态配置
 * 变成可执行的分支判断 + 模型调用 + 日志 + 容错逻辑。
 *
 * 设计原则（务必保持）：
 *  1. 本地模型（检测/YOLO/OCR/补图）需部署推理服务并填写 endpoint 才生效；
 *     未配置 / 调用失败 / 置信度不达标时，一律回退到 translate.js 现有内置实现，
 *     因此默认配置下现有翻译行为完全不变。
 *  2. 每一步都把「用了哪个模型、返回了什么、耗时、是否回退」写入日志，
 *     便于排查与后续替换模型（单点改配置即可）。
 *  3. 低置信度不强制覆盖原图——通过返回的 review 标记交给上层决定保留原图。
 */
import fsp from 'node:fs/promises';
import path from 'node:path';

const CFG_PATH = path.join(path.dirname(new URL(import.meta.url).pathname), 'translate-pipeline.json');
const LOG_PATH = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data', 'translations', 'pipeline.log');

let _cfgCache = null;
let _cfgMtime = 0;

/** 读取配置（带 mtime 缓存，改文件即时生效，无需重启） */
export async function loadPipeline() {
  try {
    const st = await fsp.stat(CFG_PATH);
    if (_cfgCache && st.mtimeMs === _cfgMtime) return _cfgCache;
    const raw = await fsp.readFile(CFG_PATH, 'utf8');
    _cfgCache = JSON.parse(raw);
    _cfgMtime = st.mtimeMs;
    return _cfgCache;
  } catch {
    return _cfgCache || null;
  }
}

/** 深合并：把用户的开关 / endpoint 覆盖叠到文件默认配置上（导出供 config POST 保存用） */
export function deepMergeForSave(base, override) {
  return deepMerge(base, override);
}

function deepMerge(base, override) {
  if (!override || typeof override !== 'object') return base;
  const out = Array.isArray(base) ? [...base] : { ...(base || {}) };
  for (const [k, v] of Object.entries(override)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else if (v !== undefined && v !== null && v !== '') {
      out[k] = v;
    }
  }
  return out;
}

/**
 * 取得「最终生效」的链路配置：文件默认 + db 覆盖。
 * db.settings.translate.pipeline 保存用户在设置页切换的开关 / endpoint。
 */
export async function effectivePipeline(dbOverride) {
  const base = await loadPipeline();
  if (!base) return null;
  let ov = dbOverride || null;
  // 兼容两种保存层级：前端存完整配置对象 {version,pipeline:{...}}；
  // 老数据/手工脚本可能只存阶段映射 {lettering:{...}}，这里提升一层再合并。
  if (ov && !ov.pipeline && !ov.version) {
    const known = Object.keys(base.pipeline || {});
    if (Object.keys(ov).some((k) => known.includes(k))) ov = { pipeline: ov };
  }
  return deepMerge(base, ov);
}

/** 某阶段是否启用（同时要求配置存在） */
export function stageEnabled(pipe, name) {
  return !!(pipe && pipe.pipeline && pipe.pipeline[name] && pipe.pipeline[name].enabled !== false);
}

/** 某阶段本地服务是否已配置 endpoint（未配置=走回退） */
export function hasEndpoint(stage, modelName) {
  const eps = stage?.endpoints;
  if (!eps) return '';
  if (modelName && eps[modelName]) return String(eps[modelName]);
  const first = Object.values(eps).find((v) => typeof v === 'string' && v.trim());
  return first ? String(first) : '';
}

/**
 * 通用本地模型调用。失败 / 超时返回 null（上层据此回退），绝不抛错打断翻译。
 * 约定本地推理服务接受 JSON POST，返回 JSON；不同模型服务的字段由 adapter 决定。
 */
export async function callLocalModel(endpoint, payload, timeoutMs = 30000) {
  if (!endpoint) return null;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/* ---------- 各阶段分支判断（纯函数，供 translate.js 决策用） ---------- */

/** 检测：复杂分格 / 异形气泡 → YOLO-L；否则主检测器 */
export function detectModelChoice(pipe, { complexLayout = false } = {}) {
  const stage = pipe?.pipeline?.bubbleDetect;
  if (!stageEnabled(pipe, 'bubbleDetect')) return { model: null, useLocal: false };
  const wantFallback = complexLayout && stage.fallbackTrigger === 'complexLayout';
  const model = wantFallback ? stage.fallbackModel : stage.model;
  const endpoint = hasEndpoint(stage, model);
  return { model, useLocal: !!endpoint, endpoint, conf: stage.params };
}

/** OCR：按语种选择模型；日文竖排 manga-ocr，其余 PaddleOCR-VL Manga */
export function ocrModelChoice(pipe, lang) {
  const stage = pipe?.pipeline?.ocr;
  if (!stageEnabled(pipe, 'ocr')) return { model: null, useLocal: false };
  const isJa = /ja|jpn|japanese|日/i.test(String(lang || ''));
  const route = isJa ? stage.routes?.ja : (stage.routes?.['ko|zh|en|mixed'] || stage.routes?.ja);
  const model = route?.model || stage.model || 'PaddleOCR-VL Manga';
  const endpoint = hasEndpoint(stage, model);
  return { model, vertical: !!route?.vertical, useLocal: !!endpoint, endpoint, conf: stage.params };
}

/** OCR 结果过滤：置信度低于阈值丢弃并标可疑 */
export function ocrFilter(pipe, regions) {
  const stage = pipe?.pipeline?.ocr;
  const params = stage?.params || {};
  const min = Number(params.minConfidence) || 0.55;
  const drop = params.dropBelowThreshold !== false;
  const mark = params.markSuspicious !== false;
  const kept = [], dropped = [];
  for (const r of regions || []) {
    const conf = Number(r.conf ?? r.confidence ?? 1);
    if (conf < min && drop) {
      if (mark) dropped.push({ ...r, suspicious: true, ocrConfidence: conf });
    } else {
      kept.push(r);
    }
  }
  return { kept, dropped };
}

/** 语种识别：优先 OCR 结果，不确定则回退（由上层调翻译模型校验） */
export function languageChoice(pipe, ocrLang, ocrConfidence = 1) {
  const stage = pipe?.pipeline?.language;
  if (!stageEnabled(pipe, 'language')) return { lang: ocrLang || 'auto', needModelCheck: false };
  const uncertain = !ocrLang || /mixed|auto|unknown/i.test(String(ocrLang)) || ocrConfidence < 0.6;
  const needModelCheck = uncertain && stage.fallbackToTranslationModel !== false;
  return {
    lang: needModelCheck ? null : ocrLang,
    needModelCheck,
    preferOcrDetected: stage.preferOcrDetected !== false,
    labels: stage.labels || [],
  };
}

/** 补图：按画面类型选模型 */
export function inpaintModelChoice(pipe, kind) {
  const stage = pipe?.pipeline?.inpaint;
  if (!stageEnabled(pipe, 'inpaint')) return { model: null, useLocal: false };
  let route = stage.routes?.cleanBubble;
  if (kind === 'mono') route = stage.routes?.mono || route;
  else if (kind === 'color' || kind === 'colorComplex') route = stage.routes?.colorComplex || route;
  const model = route?.model || stage.model;
  const endpoint = hasEndpoint(stage, model);
  return {
    model,
    useLocal: !!endpoint,
    endpoint,
    maskExpandPx: stage.params?.maskExpandPx || [8, 15],
    preserveLines: stage.params?.preserveOriginalLines !== false,
  };
}

/** 嵌字：排版参数（translate.js 的 renderRegions 已实现自动换行/居中/溢出缩字号） */
export function letteringParams(pipe) {
  const stage = pipe?.pipeline?.lettering;
  if (!stageEnabled(pipe, 'lettering')) return null;
  return stage.params || {};
}

/** 容错：低置信度是否标记校对、是否禁止覆盖原图 */
export function qualityPolicy(pipe) {
  const stage = pipe?.pipeline?.quality;
  if (!stage) return { markReview: false, neverOverwrite: true, log: false };
  return {
    markReview: stage.markForReviewOnLowConfidence !== false,
    reviewTag: stage.reviewTag || '人工校对',
    neverOverwrite: stage.neverForceOverwrite !== false,
    log: stage.logEachStage !== false,
    saveModelResponse: stage.saveModelResponse !== false,
  };
}

/* ---------- 日志：每步保存模型返回信息 ---------- */

let _logQueue = Promise.resolve();
/** 追加一条阶段日志（串行写，避免并发写乱；失败静默） */
export function logStage(pipe, stage, detail) {
  const policy = qualityPolicy(pipe);
  if (!policy.log) return;
  const rec = {
    ts: new Date().toISOString(),
    stage,
    ...detail,
  };
  const line = JSON.stringify(rec) + '\n';
  _logQueue = _logQueue.then(async () => {
    try {
      await fsp.mkdir(path.dirname(LOG_PATH), { recursive: true });
      // 日志上限 2MB：超过则截断保留后半，避免长期运行无限膨胀
      try {
        const st = await fsp.stat(LOG_PATH);
        if (st.size > 2 * 1024 * 1024) {
          const buf = await fsp.readFile(LOG_PATH, 'utf8');
          await fsp.writeFile(LOG_PATH, buf.slice(buf.length / 2));
        }
      } catch { /* 文件不存在，忽略 */ }
      await fsp.appendFile(LOG_PATH, line, 'utf8');
    } catch { /* 日志失败绝不影响翻译 */ }
  });
}

/** 组合「校对标记」：低置信度时给 region 打标，交上层决定是否保留原图 */
export function markForReview(region, reason, pipe) {
  const policy = qualityPolicy(pipe);
  if (!policy.markReview) return region;
  return { ...region, needsReview: true, reviewTag: policy.reviewTag, reviewReason: reason || 'low-confidence' };
}

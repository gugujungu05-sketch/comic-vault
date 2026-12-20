/**
 * 本地 ONNX 推理引擎：文字检测 + OCR（参考 VeneraX translation_pipeline）
 *
 * 只在模型已通过 translation-models.js 下载到本地时可用；任何加载/推理失败
 * 返回 null，由上层 translate.js 回退到现有智谱视觉链路（默认行为不变）。
 *
 * 流程（与 VeneraX 一致，检测+OCR 全在本机，只有识别文字发给翻译 LLM）：
 *   1. detectText(buf): PP-OCRv5 det.onnx → 文本框多边形 → 轴对齐 box
 *   2. recognize(buf, box, lang): CTC rec.onnx + dict（中/英/韩）或 manga-ocr（日）
 *
 * 依赖：onnxruntime-node（CPU EP）、sharp（图像预处理）。均为可选动态加载，
 * 缺失时 getEngine() 返回 null，不影响服务启动。
 */
import path from 'node:path';
import { installedModelPaths, isModelInstalled } from './translation-models.js';

let _ort = null, _sharp = null, _tried = false;
async function deps() {
  if (_tried) return { ort: _ort, sharp: _sharp };
  _tried = true;
  try { _ort = await import('onnxruntime-node'); } catch { _ort = null; }
  try { _sharp = (await import('sharp')).default || (await import('sharp')); } catch { _sharp = null; }
  return { ort: _ort, sharp: _sharp };
}

/** 引擎是否可用（至少检测器已安装且依赖齐全） */
export async function engineAvailable() {
  if (!(await isModelInstalled('text_detector_v5'))) return false;
  const { ort, sharp } = await deps();
  return !!(ort && sharp);
}

/* ---------- 图像预处理工具 ---------- */

/** 把图片缩放到长边 limit、短边为 32 倍数，返回 { data:Float32Array(NCHW), w, h, scaleW, scaleH } */
async function preprocessDetect(sharp, buf, limit = 960) {
  const meta = await sharp(buf).metadata();
  const iw = meta.width, ih = meta.height;
  // 检测用较小图（实测 960 足够定位气泡文字，快且省内存）
  const scale = Math.min(1, limit / Math.max(iw, ih));
  let w = Math.max(32, Math.round(iw * scale / 32) * 32);
  let h = Math.max(32, Math.round(ih * scale / 32) * 32);
  const { data, info } = await sharp(buf)
    .resize(w, h, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  // NHWC uint8 → NCHW float32，BGR 顺序（PaddleOCR 约定），归一化 /255
  const chw = new Float32Array(3 * h * w);
  const px = info.channels;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const src = (y * w + x) * px;
      const r = data[src] / 255, g = data[src + 1] / 255, b = data[src + 2] / 255;
      chw[0 * h * w + y * w + x] = (r - 0.485) / 0.229;
      chw[1 * h * w + y * w + x] = (g - 0.456) / 0.224;
      chw[2 * h * w + y * w + x] = (b - 0.406) / 0.225;
    }
  }
  return { data: chw, w, h, iw, ih, scaleX: iw / w, scaleY: ih / h };
}

/* ---------- 文本框提取（DBNet 简化后处理） ---------- */

/** 从概率图阈值化后，用行扫描法提取矩形文字区域（漫画气泡文字足够） */
function boxesFromProb(prob, w, h, threshold = 0.3, minArea = 12) {
  // 二值化
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < bin.length; i++) bin[i] = prob[i] >= threshold ? 1 : 0;
  // 连通域标记（4 邻接，BFS）
  const seen = new Uint8Array(w * h);
  const boxes = [];
  const stack = [];
  for (let i = 0; i < bin.length; i++) {
    if (!bin[i] || seen[i]) continue;
    stack.length = 0;
    stack.push(i);
    seen[i] = 1;
    let minX = w, minY = h, maxX = 0, maxY = 0, count = 0;
    while (stack.length) {
      const p = stack.pop();
      const x = p % w, y = (p / w) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      count++;
      const nb = [];
      if (x > 0) nb.push(p - 1);
      if (x < w - 1) nb.push(p + 1);
      if (y > 0) nb.push(p - w);
      if (y < h - 1) nb.push(p + w);
      for (const q of nb) if (bin[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
    }
    const bw = maxX - minX + 1, bh = maxY - minY + 1;
    if (count >= minArea && bw >= 3 && bh >= 3) {
      // 过滤明显过大的整页块（通常是背景误检）
      if (bw * bh < w * h * 0.5) boxes.push({ x: minX, y: minY, w: bw, h: bh, count });
    }
  }
  return boxes;
}

/* ---------- 文本检测主入口 ---------- */

let _detectSession = null;
async function getDetectSession(ort) {
  if (_detectSession) return _detectSession;
  const paths = await installedModelPaths('text_detector_v5');
  if (!paths) return null;
  _detectSession = await ort.InferenceSession.create(paths['det.onnx'], { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
  return _detectSession;
}

/**
 * 检测图片中的文字框。成功返回 [{x1,y1,x2,y2,conf,vertical}]（原始像素坐标）；失败返回 null。
 */
export async function detectText(buf, { threshold = 0.3, limit = 960 } = {}) {
  const { ort, sharp } = await deps();
  if (!ort || !sharp || !(await isModelInstalled('text_detector_v5'))) return null;
  try {
    const pp = await preprocessDetect(sharp, buf, limit);
    const session = await getDetectSession(ort);
    if (!session) return null;
    const tensor = new ort.Tensor('float32', pp.data, [1, 3, pp.h, pp.w]);
    const out = await session.run({ [session.inputNames[0]]: tensor });
    const raw = Object.values(out)[0].data;
    // 输出是 [1,1,H,W] 概率图（DBNet 未 sigmoid 的话值域较大，做 sigmoid 归一）
    const outH = out[session.outputNames[0]].dims?.[2] || pp.h / 4;
    const outW = out[session.outputNames[0]].dims?.[3] || pp.w / 4;
    const prob = new Float32Array(outW * outH);
    for (let i = 0; i < prob.length; i++) {
      const v = raw[i];
      // sigmoid（若已在 0-1 也无害）
      prob[i] = v >= 0 && v <= 1 ? v : 1 / (1 + Math.exp(-v));
    }
    const boxes = boxesFromProb(prob, outW, outH, threshold);
    // 映射回原始像素坐标
    const sx = pp.scaleX * (pp.w / outW), sy = pp.scaleY * (pp.h / outH);
    return boxes.map((b) => ({
      x1: Math.max(0, Math.round(b.x * sx)),
      y1: Math.max(0, Math.round(b.y * sy)),
      x2: Math.round((b.x + b.w) * sx),
      y2: Math.round((b.y + b.h) * sy),
      conf: Math.min(1, b.count / (b.w * b.h) + 0.5),
      vertical: b.h > b.w * 1.25,
    }));
  } catch {
    return null;
  }
}

/* ---------- CTC 文字识别（中/英/韩，简化 greedy 解码） ---------- */

const _recSessions = new Map();
async function getRecSession(ort, id) {
  if (_recSessions.has(id)) return _recSessions.get(id);
  const paths = await installedModelPaths(id);
  if (!paths?.['rec.onnx'] || !paths?.['dict.txt']) return null;
  const dict = await (await import('node:fs/promises')).readFile(paths['dict.txt'], 'utf8');
  const chars = dict.split(/\r?\n/);
  const s = await ort.InferenceSession.create(paths['rec.onnx'], { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
  const entry = { session: s, chars };
  _recSessions.set(id, entry);
  return entry;
}

/**
 * 识别一个文本框内的文字（CTC greedy）。lang: zh|en|ko。失败返回 null。
 */
export async function recognizeLine(buf, box, lang = 'zh') {
  const { ort, sharp } = await deps();
  if (!ort || !sharp) return null;
  // 语言 → 已下载模型的 id（中文用 v5 简繁模型）
  const ID_BY_LANG = { ja: 'ocr_ja', zh: 'ocr_zh_v5', en: 'ocr_en', ko: 'ocr_ko' };
  const id = ID_BY_LANG[String(lang).toLowerCase()];
  if (!id) return null;
  if (lang === 'ja') return null; // 日文 manga-ocr 单独在 recognizeJapanese 实现
  if (!(await isModelInstalled(id))) return null;
  try {
    const entry = await getRecSession(ort, id);
    if (!entry) return null;
    const meta = await sharp(buf).metadata();
    const iw = meta.width, ih = meta.height;
    // 检测框略小于实际文字，向外扩 8% 再裁剪；竖排文字左右扩、上下扩
    const bw0 = Math.max(1, box.x2 - box.x1), bh0 = Math.max(1, box.y2 - box.y1);
    const px = Math.max(2, Math.round(bw0 * 0.08)), py = Math.max(2, Math.round(bh0 * 0.08));
    const x1 = Math.max(0, box.x1 - px), y1 = Math.max(0, box.y1 - py);
    const bw = Math.min(iw - x1, bw0 + px * 2), bh = Math.min(ih - y1, bh0 + py * 2);
    const imgH = id === 'ocr_ko' ? 32 : 48;
    // 按高度缩放，宽度按比例（PaddleOCR rec 输入高度固定，宽度自适应）
    const targetW = Math.max(imgH, Math.round(bw * imgH / bh));
    const crop = await sharp(buf)
      .extract({ left: x1, top: y1, width: bw, height: bh })
      .resize(targetW, imgH, { fit: 'fill' })
      .removeAlpha().raw().toBuffer();
    const chw = new Float32Array(3 * imgH * targetW);
    for (let i = 0; i < imgH * targetW; i++) {
      const r = crop[i * 3] / 255, g = crop[i * 3 + 1] / 255, b = crop[i * 3 + 2] / 255;
      chw[0 * imgH * targetW + i] = (r - 0.5) / 0.5;
      chw[1 * imgH * targetW + i] = (g - 0.5) / 0.5;
      chw[2 * imgH * targetW + i] = (b - 0.5) / 0.5;
    }
    const tensor = new ort.Tensor('float32', chw, [1, 3, imgH, targetW]);
    const s = entry.session;
    const out = await s.run({ [s.inputNames[0]]: tensor });
    const outTensor = Object.values(out)[0];
    const logits = outTensor.data;
    const T = outTensor.dims?.[1] || 25;
    const C = outTensor.dims?.[2] || (logits.length / T); // 含 blank 的实际类别数
    // PaddleOCR 系列：输出 C+1 类，blank=第 0 类，字符索引 = argmax - 1。
    // manga-ocr 等不同模型 blank 位置可能不同，这里按 PaddleOCR 约定（本引擎的 CTC 模型均属此类）。
    const blank = 0;
    // CTC greedy：每时间步取 argmax，合并连续重复，去 blank，字符索引减 1
    let prev = -1, text = '';
    for (let t = 0; t < T; t++) {
      let best = 0, bv = -Infinity;
      for (let c = 0; c < C; c++) { const v = logits[t * C + c]; if (v > bv) { bv = v; best = c; } }
      if (best !== blank && best !== prev && entry.chars[best - 1]) text += entry.chars[best - 1];
      prev = best;
    }
    return text ? { text, conf: 0.8, lang } : null;
  } catch {
    return null;
  }
}

export const __test = { preprocessDetect, boxesFromProb, engineAvailable, detectText, recognizeLine };

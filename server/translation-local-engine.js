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

/** 合并同一行/同一列被字间距切碎的相邻框：DBNet 对漫画竖排字常把每 1~2 字检成独立小框，
 *  直接送 OCR 会输出「怪次盗」「活劇」「堂々」等断句。按主轴相邻 + 副轴重叠度聚合。 */
function mergeNearbyBoxes(boxes) {
  const out = boxes.map((b) => ({ ...b }));
  let changed = true;
  for (let pass = 0; pass < 4 && changed; pass++) {
    changed = false;
    for (let i = 0; i < out.length && !changed; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i], b = out[j];
        const aV = a.h > a.w * 1.25, bV = b.h > b.w * 1.25;
        if (aV !== bV) continue;
        if (aV) {
          // 竖排：同列（x 重叠），y 相邻
          const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
          const minW = Math.min(a.w, b.w);
          const gap = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
          // 收紧竖排合并：只合并同一列内被字间距切断的片段，绝不跨气泡/跨列粘连
          if (ox >= minW * 0.62 && gap <= Math.min(a.h, b.h, 26) * 0.85) {
            const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
            out[i] = { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y, count: a.count + b.count };
            out.splice(j, 1);
            changed = true;
            break;
          }
        } else {
          // 横排：同行（y 重叠），x 相邻
          const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
          const minH = Math.min(a.h, b.h);
          const gap = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
          if (oy >= minH * 0.45 && gap <= Math.max(a.w, b.w) * 0.6) {
            const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
            out[i] = { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y, count: a.count + b.count };
            out.splice(j, 1);
            changed = true;
            break;
          }
        }
      }
    }
  }
  return out.filter((b) => b.w >= 4 && b.h >= 4);
}

/* ---------- 文本检测主入口 ---------- */

const _detectSessions = new Map();
async function getDetectSession(ort, id = 'text_detector_v5') {
  if (_detectSessions.has(id)) return _detectSessions.get(id);
  const paths = await installedModelPaths(id);
  if (!paths) return null;
  const s = await ort.InferenceSession.create(paths['det.onnx'], { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
  _detectSessions.set(id, s);
  return s;
}

/**
 * 检测图片中的文字框。成功返回 [{x1,y1,x2,y2,conf,vertical}]（原始像素坐标）；失败返回 null。
 */
export async function detectText(buf, { threshold = 0.14, limit = 1600, detector = null, merge = true } = {}) {
  const { ort, sharp } = await deps();
  if (!ort || !sharp) return null;
  const detId = detector || (await isModelInstalled('det_v5_server') ? 'det_v5_server' : 'text_detector_v5');
  if (!(await isModelInstalled(detId))) return null;
  try {
    const pp = await preprocessDetect(sharp, buf, limit);
    const session = await getDetectSession(ort, detId);
    if (!session) return null;
    const tensor = new ort.Tensor('float32', pp.data, [1, 3, pp.h, pp.w]);
    const resp = await session.run({ [session.inputNames[0]]: tensor });
    const raw = Object.values(resp)[0].data;
    // 输出是 [1,1,H,W] 概率图（DBNet 未 sigmoid 的话值域较大，做 sigmoid 归一）
    const outH = resp[session.outputNames[0]].dims?.[2] || pp.h / 4;
    const outW = resp[session.outputNames[0]].dims?.[3] || pp.w / 4;
    const prob = new Float32Array(outW * outH);
    for (let i = 0; i < prob.length; i++) {
      const v = raw[i];
      // sigmoid（若已在 0-1 也无害）
      prob[i] = v >= 0 && v <= 1 ? v : 1 / (1 + Math.exp(-v));
    }
    const rawBoxes = boxesFromProb(prob, outW, outH, threshold);
    const boxes = merge ? mergeNearbyBoxes(rawBoxes) : rawBoxes;
    // 映射回原始像素坐标
    const sx = pp.scaleX * (pp.w / outW), sy = pp.scaleY * (pp.h / outH);
    const out = boxes.map((b) => ({
      x1: Math.max(0, Math.round(b.x * sx)),
      y1: Math.max(0, Math.round(b.y * sy)),
      x2: Math.round((b.x + b.w) * sx),
      y2: Math.round((b.y + b.h) * sy),
      conf: Math.min(1, b.count / (b.w * b.h) + 0.5),
      vertical: b.h > b.w * 1.25,
    }));
    // 阅读顺序：竖排按右→左列，横排按上→下、左→右；同一行带内按 x 排，避免字乱序
    out.sort((a, b) => {
      if (a.vertical && b.vertical) return b.x1 - a.x1 || a.y1 - b.y1;
      if (Math.abs(a.y1 - b.y1) < 24) return a.x1 - b.x1;
      return a.y1 - b.y1;
    });
    return out;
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
/** 按语言选择已安装的最佳 CTC 识别器（全部为 PP-OCRv5/v3 同架构，blank=0） */
async function pickRecognizer(lang) {
  const order = {
    ja: ['ocr_ja_v5', 'ocr_zh_v5'],
    zh: ['ocr_zh_v5', 'ocr_ja_v5'],
    ko: ['ocr_ko_v5', 'ocr_ko', 'ocr_ja_v5'],
    en: ['ocr_en', 'ocr_zh_v5'],
  }[String(lang || 'zh').toLowerCase()] || ['ocr_zh_v5'];
  for (const id of order) if (await isModelInstalled(id)) return id;
  return null;
}

/** 对单条横向图像做 CTC 识别 */
async function recHorizontal(sharp, ort, entry, rawBuf, imgH = 48) {
  const meta = await sharp(rawBuf).metadata();
  const bw = meta.width, bh = meta.height;
  const targetW = Math.max(imgH, Math.min(1400, Math.round(bw * imgH / bh)));
  const crop = await sharp(rawBuf).resize(targetW, imgH, { fit: 'fill' }).removeAlpha().raw().toBuffer();
  const chw = new Float32Array(3 * imgH * targetW);
  for (let i = 0; i < imgH * targetW; i++) {
    chw[i] = (crop[i * 3] / 255 - 0.5) / 0.5;
    chw[imgH * targetW + i] = (crop[i * 3 + 1] / 255 - 0.5) / 0.5;
    chw[2 * imgH * targetW + i] = (crop[i * 3 + 2] / 255 - 0.5) / 0.5;
  }
  const out = await entry.session.run({ [entry.session.inputNames[0]]: new ort.Tensor('float32', chw, [1, 3, imgH, targetW]) });
  const outTensor = Object.values(out)[0];
  const logits = outTensor.data;
  const T = outTensor.dims?.[1] || 25;
  const C = outTensor.dims?.[2] || (logits.length / T);
  let prev = -1, text = '';
  for (let t = 0; t < T; t++) {
    let best = 0, bv = -Infinity;
    for (let c = 0; c < C; c++) { const v = logits[t * C + c]; if (v > bv) { bv = v; best = c; } }
    if (best !== 0 && best !== prev && entry.chars[best - 1]) text += entry.chars[best - 1];
    prev = best;
  }
  return text.replace(/[ \t]+/g, ' ').trim();
}

/**
 * 竖排逐字直立识别（v141 关键修复）。
 * 日漫竖排的汉字/假名是「直立、自上而下」排布的。旧实现把整列旋转 -90° 后送横向 CTC，
 * 模型看到的是横躺的汉字 → 大量错字、漏字、乱序（如「ちごめんねく肩のは…」）。
 * 新实现：按 y 投影切出每个直立单字 → 过滤振り仮名（假名注音，字高明显小于主字）→
 * 每字直立送 CTC → 按上到下顺序拼接，从根源消除「字乱序」。
 */
async function recognizeVertical(sharp, ort, entry, buf, box, imgH = 48) {
  const meta = await sharp(buf).metadata();
  const iw = meta.width, ih = meta.height;
  const bw0 = Math.max(1, box.x2 - box.x1), bh0 = Math.max(1, box.y2 - box.y1);
  const x1 = Math.max(0, box.x1), y1 = Math.max(0, box.y1);
  const bw = Math.min(iw - x1, bw0), bh = Math.min(ih - y1, bh0);
  if (bw < 6 || bh < 12) return '';
  // 窄长列（<18px 宽、>60px 高）是日文竖排的「振り仮名」注音列，非正文，直接跳过，
  // 避免把「しょゆうめんきょしょう」误认成「上う上L上」造成译文乱序。
  if (bw < 18 && bh > 60) return '';
  const { data, info } = await sharp(buf)
    .extract({ left: x1, top: y1, width: bw, height: bh })
    .flatten({ background: '#ffffff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  const rows = new Int32Array(bh);
  let ink = 0;
  for (let y = 0; y < bh; y++) {
    let c = 0;
    for (let x = 0; x < bw; x++) {
      const i = (y * bw + x) * ch;
      if (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114 < 185) c++;
    }
    rows[y] = c; ink += c;
  }
  if (ink < 16) return '';
  const segs = [];
  let start = -1, gap = 0;
  for (let y = 0; y < bh; y++) {
    if (rows[y] > 0) { if (start < 0) start = y; gap = 0; }
    else if (start >= 0) {
      gap++;
      if (gap >= 2) { if (y - gap - start >= 5) segs.push([start, y - gap - 1]); start = -1; gap = 0; }
    }
  }
  if (start >= 0 && bh - 1 - start >= 5) segs.push([start, bh - 1]);
  if (!segs.length) return '';
  // 粗黑美术字/粗体对白常因笔画紧贴而整列粘连成 1 个超长段 → 按估计字宽等距再切分
  const splitLong = (list) => {
    const outS = [];
    const step = Math.max(14, Math.min(Math.round(bw * 1.05), 36));
    for (const [a, b] of list) {
      const h = b - a + 1;
      if (h > step * 1.7) {
        for (let p = a; p <= b; p += step) outS.push([p, Math.min(b, p + step - 1)]);
      } else outS.push([a, b]);
    }
    return outS;
  };
  const cut = splitLong(segs);
  const heights = cut.map((s) => s[1] - s[0] + 1).sort((a, b) => a - b);
  const hMed = heights[Math.floor(heights.length * 0.7)] || heights[heights.length - 1];
  const minH = Math.max(6, Math.floor(hMed * 0.55)); // 过滤振り仮名/小标点
  const tiles = [];
  for (const [a, b] of cut) {
    const h = b - a + 1;
    if (h < minH) continue;
    let minX = bw, maxX = 0;
    for (let y = a; y <= b; y++) {
      for (let x = 0; x < bw; x++) {
        const i = (y * bw + x) * ch;
        if (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114 < 185) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
        }
      }
    }
    const cw = maxX - minX + 1;
    if (cw < 4) continue;
    // 主字近似正方形（宽≈字高）；右侧多出的窄条是「振り仮名」读音标注，截掉以免污染识别
    const cwMain = Math.min(cw, Math.max(6, Math.round(h * 1.15)));
    tiles.push({ left: x1 + minX, top: y1 + a, width: cwMain, height: h });
  }
  if (!tiles.length) return '';
  // v145「竖排转横排」：把每个直立字块横着拼成一行，再一次性送横排 CTC 识别。
  // 旧版逐字直立识别把每个字单独喂给整行模型 → 韩文音节被认成数字/拉丁、日文错字乱序；
  // 横排拼接保留语言上下文（CTC blank / 相邻字约束），韩文竖排与日文竖排都显著更稳。
  const cell = imgH;
  const pad = 4;
  // 逐块 resize 到统一字高后水平拼接，保证字形尺度一致、CTC 可读整行
  const parts = [];
  for (const t of tiles) {
    const tile = await sharp(buf)
      .extract({ left: t.left, top: t.top, width: t.width, height: t.height })
      .resize(cell, cell, { fit: 'contain', background: '#ffffff' })
      .flatten({ background: '#ffffff' }).png().toBuffer();
    parts.push({ input: tile, left: pad + parts.length * (cell + pad), top: 0 });
  }
  const rowBuf = await sharp({ create: { width: parts.length * (cell + pad) + pad, height: cell, channels: 3, background: '#ffffff' } })
    .composite(parts).png().toBuffer();
  return String(await recHorizontal(sharp, ort, entry, rowBuf, imgH) || '').trim();
}

/** 识别单个文本框（横排 / 竖排逐字直立）。 */
export async function recognizeLine(buf, box, lang = 'zh') {
  const { ort, sharp } = await deps();
  if (!ort || !sharp) return null;
  const id = await pickRecognizer(lang);
  if (!id) return null;
  try {
    const entry = await getRecSession(ort, id);
    if (!entry) return null;
    const meta = await sharp(buf).metadata();
    const iw = meta.width, ih = meta.height;
    const bw0 = Math.max(1, box.x2 - box.x1), bh0 = Math.max(1, box.y2 - box.y1);
    const pad = Math.max(2, Math.round(Math.min(bw0, bh0) * 0.12));
    const x1 = Math.max(0, box.x1 - pad), y1 = Math.max(0, box.y1 - pad);
    const bw = Math.min(iw - x1, bw0 + pad * 2), bh = Math.min(ih - y1, bh0 + pad * 2);
    if (bw < 4 || bh < 4) return null;
    const vertical = box.vertical ?? (bh > bw * 1.25);
    const imgH = id === 'ocr_ko' ? 32 : 48;
    let text;
    if (vertical) {
      text = await recognizeVertical(sharp, ort, entry, buf, { ...box, x1, y1, x2: x1 + bw, y2: y1 + bh }, imgH);
    } else {
      const strip = await sharp(buf).extract({ left: x1, top: y1, width: bw, height: bh })
        .flatten({ background: '#ffffff' }).removeAlpha().toBuffer();
      text = await recHorizontal(sharp, ort, entry, strip, imgH);
    }
    return text ? { text, conf: 0.8, lang } : null;
  } catch {
    return null;
  }
}

/** 把同一气泡/对白块里的竖排列聚合为一个块：
 *  日漫气泡常按「右列→左列」排布，DBNet 把每列单独检出；逐列翻译会打乱语序，
 *  逐列消字还会把气泡切成条纹。这里按相邻列距 + y 重叠聚合成块，
 *  块内按右→左逐列识别并拼接，输出一个完整气泡框。 */
function groupIntoBlocks(boxes) {
  const v = boxes.filter((b) => b.vertical).sort((a, b) => b.x1 - a.x1);
  const h = boxes.filter((b) => !b.vertical).sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
  const blocks = [];
  // 竖排：合并相邻列（x 中心距 <= 42px 且 y 重叠 >= 35%）
  const vGroups = [];
  for (const b of v) {
    const cx = (b.x1 + b.x2) / 2;
    let target = null;
    for (const g of vGroups) {
      // 链式聚合：与组内任意一列相邻即归入同一气泡（避免长对白被拆成两段重复译文）。
      // 列距必须接近单列宽度（<= 1.7×列宽）且 y 高度接近，防止把相邻两格/两个气泡的列粘连 → 字乱序。
      const bh = b.y2 - b.y1;
      // 竖排同气泡列的「列高相近」比「列宽接近」更可靠：粗体大字列与细体列宽可差 2 倍，
      // 但同处一个气泡的竖列高度基本一致、y 大幅重叠；相邻气泡/白框的高度或 y 位置通常不同。
      const nearCol = g.cols.some((c) => {
        const ch = Math.max(8, c.y2 - c.y1);
        const dist = Math.abs(cx - (c.x1 + c.x2) / 2);
        return Math.abs(bh - ch) <= Math.max(bh, ch) * 0.35 && dist <= Math.min(70, Math.max(48, Math.min(bh, ch) * 0.34));
      });
      const oy = Math.min(b.y2, g.y2) - Math.max(b.y1, g.y1);
      const overlap = oy / Math.max(1, Math.min(b.y2 - b.y1, g.y2 - g.y1));
      if (nearCol && overlap >= 0.55) { target = g; break; }
    }
    if (target) {
      target.cols.push(b);
      target.x1 = Math.min(target.x1, b.x1); target.y1 = Math.min(target.y1, b.y1);
      target.x2 = Math.max(target.x2, b.x2); target.y2 = Math.max(target.y2, b.y2);
    } else {
      vGroups.push({ cols: [b], x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 });
    }
  }
  for (const g of vGroups) {
    g.cols.sort((a, b) => b.x1 - a.x1); // 右→左
    blocks.push({ ...g, vertical: true });
  }
  // 横排：同行相邻合并
  const hGroups = [];
  for (const b of h) {
    let target = null;
    for (const g of hGroups) {
      const oy = Math.min(b.y2, g.y2) - Math.max(b.y1, g.y1);
      const overlap = oy / Math.max(1, Math.min(b.y2 - b.y1, g.y2 - g.y1));
      const gap = Math.max(0, b.x1 - g.x2);
      if (overlap >= 0.45 && gap <= Math.max(30, (b.y2 - b.y1) * 0.8)) { target = g; break; }
    }
    if (target) {
      target.cols.push(b);
      target.x1 = Math.min(target.x1, b.x1); target.y1 = Math.min(target.y1, b.y1);
      target.x2 = Math.max(target.x2, b.x2); target.y2 = Math.max(target.y2, b.y2);
    } else {
      hGroups.push({ cols: [b], x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 });
    }
  }
  for (const g of hGroups) {
    g.cols.sort((a, b) => a.x1 - b.x1);
    blocks.push({ ...g, vertical: false });
  }
  blocks.sort((a, b) => a.y1 - b.y1 || b.x1 - a.x1);
  return blocks;
}

/** 一站式本地识别整页：检测 → 气泡聚合 → 逐列 OCR → 阅读顺序输出，供 translate.js 使用 */
export async function localOcrPage(buf, lang = 'ja', opts = {}) {
  const boxes = await detectText(buf, opts);
  if (!boxes || !boxes.length) return null;
  const blocks = groupIntoBlocks(boxes);
  const out = [];
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, blocks.length) }, async () => {
    while (cursor < blocks.length) {
      const blk = blocks[cursor++];
      if ((blk.x2 - blk.x1) < 10 && (blk.y2 - blk.y1) < 10) continue;
      let text = '';
      for (const col of blk.cols) {
        if ((col.x2 - col.x1) < 8 && (col.y2 - col.y1) < 8) continue;
        const rec = await recognizeLine(buf, col, lang);
        if (rec?.text) text += rec.text;
      }
      text = text.trim();
      if (text.replace(/[^\p{L}\p{N}]/gu, '').length >= 1) {
        out.push({
          x1: blk.x1, y1: blk.y1, x2: blk.x2, y2: blk.y2,
          text, conf: 0.8, vertical: !!blk.vertical,
        });
      }
    }
  }));
  // 气泡级去重：同一气泡可能被 DBNet 检出两组相邻/重叠竖列，若不去重会出现两套译文叠字
  const dedup = [];
  const iou = (a, b) => {
    const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
    const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const inter = ix * iy;
    if (!inter) return 0;
    const ua = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
    return ua > 0 ? inter / ua : 0;
  };
  for (const r of out.sort((a, b) => b.text.length - a.text.length)) {
    let dup = false;
    for (const e of dedup) {
      const cx = (r.x1 + r.x2) / 2, cy = (r.y1 + r.y2) / 2;
      const areaR = (r.x2 - r.x1) * (r.y2 - r.y1);
      const areaE = (e.x2 - e.x1) * (e.y2 - e.y1);
      // 仅当小框完整落在已保留框内、或高度重叠时才判定为重复，避免误删相邻气泡
      const inside = cx >= e.x1 && cx <= e.x2 && cy >= e.y1 && cy <= e.y2 && areaR < areaE * 0.6;
      if (iou(r, e) > 0.45 || inside) { dup = true; break; }
    }
    if (!dup) dedup.push(r);
  }
  // 剔除极小噪点框（如 "L" 7×10px），避免模型对噪声产生幻觉译文 → 叠字
  const clean = dedup.filter((r) => (r.x2 - r.x1) >= 10 && (r.y2 - r.y1) >= 10 && (r.x2 - r.x1) * (r.y2 - r.y1) >= 120);
  return clean.length ? clean.sort((a, b) => a.y1 - b.y1 || b.x1 - a.x1) : null;
}

export const __test = { preprocessDetect, boxesFromProb, mergeNearbyBoxes, engineAvailable, detectText, recognizeLine, localOcrPage };

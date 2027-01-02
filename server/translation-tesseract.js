/**
 * Tesseract OCR 5.3.4 标注定位引擎（eng / chi_sim / osd）
 *
 * 用途：对漫画插图做「多模式（PSM 3/6/11/12）× 多分辨率（1x/2x/3x）」OCR，
 * 精确定位原图英文 / 韩文罗马字 / 中文标注坐标，补齐 PP-OCRv5 在插画美术字上的漏检。
 * 封面可传 { ocr: false } 跳过 OCR（只交给 LaMa 擦除标题与暗红光晕，保留原画面）。
 *
 * 依赖系统 tesseract 5.3.4 与 /usr/share/tesseract-ocr/5/tessdata/{eng,chi_sim,osd}.traineddata。
 * 任何失败返回 null，由上层按原链路继续，绝不阻断翻译。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const exec = promisify(execFile);
const TESS_BIN = process.env.CV_TESSERACT_BIN || 'tesseract';
const DEFAULT_LANGS = ['eng', 'chi_sim+eng', 'kor+eng'];
const DEFAULT_PSMS = [6, 11, 3]; // 均匀块 / 稀疏文本 / 全自动+OSD
const DEFAULT_SCALES = [1, 2, 3]; // 大图自动按 4200px 边长降档；常规插图跑满 3 档
let _status = null;

function run(args, timeout = 25000) {
  return exec(TESS_BIN, args, { timeout, maxBuffer: 16 * 1024 * 1024 });
}

export async function tesseractStatus() {
  if (_status) return _status;
  try {
    const [ver, langs] = await Promise.all([
      run(['--version'], 5000),
      run(['--list-langs'], 5000),
    ]);
    const version = String(ver.stdout || '').split('\n')[0].trim();
    const available = String(langs.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
    _status = {
      ok: true, version,
      langs: available,
      hasEng: available.includes('eng'),
      hasChiSim: available.includes('chi_sim'),
      hasKor: available.includes('kor'),
      hasOsd: available.includes('osd'),
    };
  } catch (e) {
    _status = { ok: false, error: e?.message || 'tesseract 不可用', langs: [] };
  }
  return _status;
}

/** 解析 Tesseract TSV 输出为带坐标的文本行 */
function parseTsv(tsv, scale, minConf = 25) {
  const lines = String(tsv || '').split(/\r?\n/);
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    if (cols.length < 12) continue;
    const level = Number(cols[1]);
    if (level !== 5 && level !== 4) continue; // 5=文本行, 4=词
    const conf = Number(cols[10]);
    const text = String(cols[11] || '').trim();
    if (!text || !Number.isFinite(conf) || conf < minConf) continue;
    const left = Number(cols[6]) / scale, top = Number(cols[7]) / scale;
    const width = Number(cols[8]) / scale, height = Number(cols[9]) / scale;
    if (!(width > 0 && height > 0)) continue;
    out.push({
      x1: Math.round(left), y1: Math.round(top),
      x2: Math.round(left + width), y2: Math.round(top + height),
      text, conf: Math.round(conf), level,
      angle: Number(cols[5]) || 0,
    });
  }
  return out;
}

function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const inter = ix * iy;
  const ua = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
  return ua > 0 ? inter / ua : 0;
}

/** 多轮结果合并去重：同一区域保留置信度更高、文本更完整的行 */
function dedupe(cands) {
  cands.sort((a, b) => (b.conf * Math.min(60, b.text.length)) - (a.conf * Math.min(60, a.text.length)));
  const out = [];
  for (const c of cands) {
    const dup = out.find((x) => iou(x, c) > 0.45 || (
      x.text.toLowerCase() === c.text.toLowerCase() && iou(x, c) > 0.2
    ));
    if (dup) {
      if (c.text.length > dup.text.length && iou(dup, c) > 0.7) {
        dup.text = c.text;
        dup.conf = Math.max(dup.conf, c.conf);
      }
      dup.hits = (dup.hits || 1) + 1;
      dup.conf = Math.max(dup.conf, c.conf);
      continue;
    }
    out.push({ ...c, hits: 1 });
  }
  return out;
}

/**
 * 多模式 + 多分辨率 OCR，返回原图坐标系下的标注行/坐标。
 * @param {Buffer} buf 原始图片
 * @param {object} opts { ocr:false 封面跳过, langs, psms, scales, minConf, sourceLang }
 */
export async function annotateWithTesseract(buf, opts = {}) {
  const t0 = Date.now();
  if (opts.ocr === false) return { ok: true, skipped: true, lines: [], ms: 0, passes: [] };
  const st = await tesseractStatus();
  if (!st.ok || !st.hasEng) return null;
  let sharp;
  try { sharp = (await import('sharp')).default; } catch { return null; }
  try {
    const meta = await sharp(buf).metadata();
    const W = meta.width || 0, H = meta.height || 0;
    if (!W || !H) return null;
    const langs = Array.isArray(opts.langs) && opts.langs.length
      ? opts.langs.filter((l) => (!l.includes('chi_sim') || st.hasChiSim) && (!l.includes('kor') || st.langs.includes('kor')))
      : DEFAULT_LANGS.filter((l) => (!l.includes('chi_sim') || st.hasChiSim) && (!l.includes('kor') || st.langs.includes('kor')));
    const psms = Array.isArray(opts.psms) && opts.psms.length ? opts.psms : DEFAULT_PSMS;
    // 超大图限制最大边长，避免 3x 后超过 Tesseract / 内存承受范围
    const maxEdge = Math.max(W, H);
    const scales = (Array.isArray(opts.scales) && opts.scales.length ? opts.scales : DEFAULT_SCALES)
      .map((s) => Math.max(1, Math.min(s, Math.floor(4200 / Math.max(1, maxEdge)) || 1)));
    const uniqScales = [...new Set(scales)];
    const minConf = Number(opts.minConf ?? 30);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cv-tess-'));
    const cands = [];
    const passes = [];
    let osd = null;
    try {
      for (const scale of uniqScales) {
        const scaled = scale === 1 ? buf
          : await sharp(buf).resize({ width: Math.round(W * scale), height: Math.round(H * scale), fit: 'fill' }).png().toBuffer();
        const imgPath = path.join(tmpDir, `s${scale}.png`);
        await fs.writeFile(imgPath, scaled);
        for (const psm of psms) {
          // OSD 只跑一次原图，用于判定整体方向/脚本
          if (!osd && scale === 1 && st.hasOsd && psm === 3) {
            try {
              const { stdout } = await run([imgPath, 'stdout', '--psm', '0', '-l', 'osd'], 12000);
              osd = String(stdout || '').trim().split('\n').filter(Boolean);
            } catch { /* 忽略 OSD 失败 */ }
          }
          for (const lang of langs) {
            try {
              const { stdout } = await run([imgPath, 'stdout', 'tsv', '-l', lang, '--psm', String(psm)], 25000);
              const got = parseTsv(stdout, scale, minConf);
              cands.push(...got);
              passes.push({ scale, psm, lang, lines: got.length });
            } catch { /* 单轮超时/失败不影响其它组合 */ }
          }
        }
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
    // 只保留行级（level 5），词级仅用于给同一行补坐标
    const rows = dedupe(cands.filter((c) => c.level === 5));
    const words = cands.filter((c) => c.level === 4);
    for (const r of rows) {
      const inRow = words.filter((wd) => wd.x1 >= r.x1 - 8 && wd.x2 <= r.x2 + 8 && wd.y1 >= r.y1 - 8 && wd.y2 <= r.y2 + 8);
      if (inRow.length > 1) {
        r.x1 = Math.min(r.x1, ...inRow.map((x) => x.x1));
        r.y1 = Math.min(r.y1, ...inRow.map((x) => x.y1));
        r.x2 = Math.max(r.x2, ...inRow.map((x) => x.x2));
        r.y2 = Math.max(r.y2, ...inRow.map((x) => x.y2));
      }
      // 坐标裁到图内
      r.x1 = Math.max(0, Math.min(W, r.x1));
      r.y1 = Math.max(0, Math.min(H, r.y1));
      r.x2 = Math.max(r.x1 + 1, Math.min(W, r.x2));
      r.y2 = Math.max(r.y1 + 1, Math.min(H, r.y2));
    }
    return { ok: true, skipped: false, lines: rows, words, osd, passes, ms: Date.now() - t0 };
  } catch (e) {
    console.warn('[tesseract] 识别失败:', e?.message || e);
    return null;
  }
}

/** 把 Tesseract 定位到的标注框融合进已有 regions（去重、避免与 PP-OCRv5 重叠） */
export function mergeTesseractRegions(regions, tess, width, height, minAreaRatio = 0.00005) {
  if (!tess || !Array.isArray(tess.lines) || !tess.lines.length) return regions;
  const out = regions.map((r) => ({ ...r }));
  const area = width * height;
  for (const l of tess.lines) {
    // v146：Tesseract 只补「横排拉丁/数字标注」（英文署名、罗马字、编号）。
    // 它读不懂竖排日文/韩文：实测会把竖排台词逐列误读成「那么」「偶数」「你半分就好吧」
    // 等错词并生成碎竖框，和视觉框重叠后就是用户看到的叠字/乱序/糊成一团。
    const txt = String(l.text || '').trim();
    if (!/[A-Za-z0-9]{2,}/.test(txt)) continue;
    if (/[\u3040-\u30ff\uac00-\ud7af\u4e00-\u9fff]/.test(txt)) continue;
    const bw = l.x2 - l.x1, bh = l.y2 - l.y1;
    if (bh > bw * 1.6 && bw < 90) continue; // 窄高竖列一律不采信
    if (Number(l.conf || 0) < 65) continue;
    const rArea = bw * bh;
    if (rArea / area < minAreaRatio) continue;
    const dup = out.find((x) => iou(x, l) > 0.35);
    if (dup) {
      // 已有框命中：只补原文（若为空），不重复出框
      if (!dup.original && !dup.translation && l.text) {
        dup.original = l.text;
        dup.translation = l.text;
        dup.tesseract = true;
      }
      continue;
    }
    out.push({
      x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2,
      original: l.text, translation: l.text,
      conf: l.conf / 100, tesseract: true,
      vertical: false, effect: 'none',
    });
  }
  return out;
}

export const __test = { parseTsv, dedupe, iou, mergeTesseractRegions, tesseractStatus, annotateWithTesseract };

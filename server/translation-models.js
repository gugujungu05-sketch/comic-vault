/**
 * 本地内置 OCR / 检测模型仓库（参考 VeneraX 的 translation_models.dart）
 *
 * 目标：让用户在设置页「一键下载」模型即可用本地推理，不必自己找模型地址、
 * 也不必部署任何推理 HTTP 服务。模型权重文件落在 data/translation_models/<id>/。
 *
 * 设计边界（与 VeneraX 一致）：
 *  - 检测 + OCR 在本机 onnxruntime 推理；只有「识别出的文字」才发给翻译 LLM。
 *  - 所有模型 URL 内置本文件，带 hf-mirror 镜像 fallback 链（国内 HuggingFace 直连不可达）。
 *  - 下载带 SHA256 校验（VeneraX 声明了 digest 的组件）与大小校验，失败可重试。
 *  - 模型未下载 / 推理失败时，翻译链路自动回退到现有智谱视觉链路，行为不变。
 *
 * 模型权重均为 Apache-2.0 / 各发布方许可；分发时须保留上游许可与署名（见 README）。
 */
import express from 'express';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './store.js';

const MODELS_DIR = path.join(DATA_DIR, 'translation_models');
const HF_OFFICIAL = 'https://huggingface.co';
const HF_MIRROR = 'https://hf-mirror.com';

/**
 * 模型清单。url 中 {hf} 会在下载时按镜像候选依次替换。
 * files: { name, urls[], size?, sha256? }
 */
const MODEL_CATALOG = [
  {
    id: 'text_detector_v5',
    label: '文字检测（PP-OCRv5）',
    purpose: 'detector',
    desc: '所有语言共用的文字区域检测器，输出文本框。约 4.8 MB。',
    files: [
      {
        name: 'det.onnx',
        size: 4826518,
        sha256: 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d',
        urls: [
          '{hf}/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/df0bd9dee2bc627e80a2a1798ccab35a332e22d6/inference.onnx',
        ],
      },
    ],
  },
  {
    id: 'ocr_ja',
    label: '日文识别（Manga OCR）',
    purpose: 'recognizer',
    lang: 'ja',
    desc: '日文漫画识别（TrOCR 架构，实验性）。编码器/解码器/词表约 460 MB；实测 ONNX 导出对图像敏感度不足，推荐改用「日文识别增强 PP-OCRv5 Server」。',
    files: [
      { name: 'encoder.onnx', urls: ['{hf}/mayocream/manga-ocr-onnx/resolve/main/encoder_model.onnx'] },
      { name: 'decoder.onnx', urls: ['{hf}/mayocream/manga-ocr-onnx/resolve/main/decoder_model.onnx'] },
      { name: 'vocab.txt', urls: ['{hf}/mayocream/manga-ocr-onnx/resolve/main/vocab.txt'] },
    ],
  },
  {
    id: 'ocr_zh_v5',
    label: '中文识别（PP-OCRv5 简繁）',
    purpose: 'recognizer',
    lang: 'zh',
    desc: '简体 + 繁体中文识别，18000 字。约 16 MB。',
    files: [
      {
        name: 'rec.onnx',
        urls: [
          'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/master/onnx/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile.onnx',
          '{hf}/webnn/PP-OCRv5-ONNX/resolve/main/ch_PP-OCRv5_rec.onnx',
        ],
      },
      {
        name: 'dict.txt',
        urls: [
          'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/a8474288ad53c0f439c272b786c5fa6240f0cf27/ppocr/utils/dict/ppocrv5_dict.txt',
          'https://cdn.jsdelivr.net/gh/PaddlePaddle/PaddleOCR@a8474288ad53c0f439c272b786c5fa6240f0cf27/ppocr/utils/dict/ppocrv5_dict.txt',
          '{hf}/webnn/PP-OCRv5-ONNX/resolve/main/ch_PP-OCRv5_dict.txt',
        ],
      },
    ],
  },
  {
    id: 'ocr_en',
    label: '英文识别（PP-OCRv3）',
    purpose: 'recognizer',
    lang: 'en',
    desc: '英文识别。约 9 MB。',
    files: [
      { name: 'rec.onnx', urls: ['{hf}/SWHL/RapidOCR/resolve/main/PP-OCRv3/en_PP-OCRv3_rec_infer.onnx'] },
      {
        name: 'dict.txt',
        urls: [
          'https://cdn.jsdelivr.net/gh/PaddlePaddle/PaddleOCR@v2.7.0/ppocr/utils/en_dict.txt',
          'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/v2.7.0/ppocr/utils/en_dict.txt',
        ],
      },
    ],
  },
  {
    id: 'ocr_ko',
    label: '韩文识别（PP-OCR mobile v2）',
    purpose: 'recognizer',
    lang: 'ko',
    desc: '韩文识别。约 8 MB。',
    files: [
      { name: 'rec.onnx', urls: ['{hf}/SWHL/RapidOCR/resolve/main/PP-OCRv1/korean_mobile_v2.0_rec_infer.onnx'] },
      {
        name: 'dict.txt',
        urls: [
          'https://cdn.jsdelivr.net/gh/PaddlePaddle/PaddleOCR@v2.7.0/ppocr/utils/dict/korean_dict.txt',
          'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/v2.7.0/ppocr/utils/dict/korean_dict.txt',
        ],
      },
    ],
  },
  {
    id: 'ocr_ja_v5',
    label: '日文识别增强（PP-OCRv5 Server · 中日通用）',
    purpose: 'recognizer',
    lang: 'ja',
    desc: 'PP-OCRv5 高精度识别器，单模型覆盖日文假名/汉字/简体/繁体/英文。约 81 MB，比 manga-ocr 小 5 倍且推理更快，适合漫画竖排旋转后识别。',
    files: [
      { name: 'rec.onnx', urls: ['{hf}/monkt/paddleocr-onnx/resolve/main/languages/chinese/rec.onnx'] },
      { name: 'dict.txt', urls: ['{hf}/monkt/paddleocr-onnx/resolve/main/languages/chinese/dict.txt'] },
    ],
  },
  {
    id: 'ocr_ko_v5',
    label: '韩文识别增强（PP-OCRv5 Server）',
    purpose: 'recognizer',
    lang: 'ko',
    desc: 'PP-OCRv5 韩文高精度识别器，覆盖韩文/英文/数字。约 13 MB。',
    files: [
      { name: 'rec.onnx', urls: ['{hf}/monkt/paddleocr-onnx/resolve/main/languages/korean/rec.onnx'] },
      { name: 'dict.txt', urls: ['{hf}/monkt/paddleocr-onnx/resolve/main/languages/korean/dict.txt'] },
    ],
  },
  {
    id: 'det_v5_server',
    label: '文字检测增强（PP-OCRv5 Server）',
    purpose: 'enhancement',
    desc: '可选：高精度文字检测器，对漫画小字/竖排/艺术字定位更完整。约 84 MB；未下载时使用 4.8 MB 的 mobile 检测器。',
    files: [
      { name: 'det.onnx', urls: ['{hf}/monkt/paddleocr-onnx/resolve/main/detection/v5/det.onnx'] },
    ],
  },
  {
    id: 'rt_detr',
    label: '气泡检测增强（RT-DETR INT8）',
    purpose: 'enhancement',
    desc: '可选：异形对话框/分格的气泡检测增强，约 11 MB。关闭不影响基础文字检测。',
    files: [
      {
        name: 'detector-v4-s_int8.onnx',
        size: 11120765,
        sha256: '5fe9e4f576e49d4e7e8b0e029d6d3cdc252abd4694113e1cae120e62c931ea79',
        urls: [
          '{hf}/ogkalu/comic-text-and-bubble-detector/resolve/16e8a622f91fabc6b5b65c96d32d1183f8843546/detector-v4-s_int8.onnx',
        ],
      },
    ],
  },
  {
    id: 'tesseract_ocr',
    label: 'Tesseract OCR 5.3.4（英文 / 简中 / 方向检测）',
    purpose: 'recognizer',
    lang: 'en|zh',
    desc: '插图多模式（PSM 3/6/11/12）× 多分辨率（1x/2x/3x）OCR，精确定位原图英文/韩文标注坐标；封面走 ocr:false 仅做 LaMa 修复。已装于 /usr/share/tesseract-ocr/5/tessdata/。',
    files: [
      {
        name: 'eng.traineddata', size: 4113088,
        systemPath: '/usr/share/tesseract-ocr/5/tessdata/eng.traineddata',
        urls: ['https://github.com/tesseract-ocr/tessdata_fast/raw/4.1.0/eng.traineddata'],
      },
      {
        name: 'chi_sim.traineddata', size: 2469156,
        systemPath: '/usr/share/tesseract-ocr/5/tessdata/chi_sim.traineddata',
        urls: ['https://github.com/tesseract-ocr/tessdata_fast/raw/4.1.0/chi_sim.traineddata'],
      },
      {
        name: 'osd.traineddata', size: 10562727,
        systemPath: '/usr/share/tesseract-ocr/5/tessdata/osd.traineddata',
        urls: ['https://github.com/tesseract-ocr/tessdata/raw/4.1.0/osd.traineddata'],
      },
      {
        name: 'kor.traineddata', size: 1677415,
        systemPath: '/usr/share/tesseract-ocr/5/tessdata/kor.traineddata',
        urls: ['https://github.com/tesseract-ocr/tessdata_fast/raw/4.1.0/kor.traineddata'],
      },
    ],
  },
  {
    id: 'lama_big',
    label: 'LaMa 图像修复（big-lama.pt · 197 MB）',
    purpose: 'inpaint',
    desc: 'TorchScript big-lama.pt + simple-lama-inpainting 0.1.2，擦除原文与封面暗红光晕并重建被遮挡画面；服务 scripts/lama_server.py（8795）。已装于 /root/.cache/torch/hub/checkpoints/。',
    files: [
      {
        name: 'big-lama.pt', size: 205669692,
        sha256: '344c77bbcb158f17dd143070d1e789f38a66c04202311ae3a258ef66667a9ea9',
        systemPath: '/root/.cache/torch/hub/checkpoints/big-lama.pt',
        urls: ['{hf}/1038lab/Lama/resolve/main/big-lama.pt', 'https://github.com/enesmsahin/simple-lama-inpainting/releases/download/v0.1.0/big-lama.pt'],
      },
    ],
  },
];

/* ---------- 路径与状态 ---------- */
function modelDir(id) {
  // 防目录穿越：id 必须来自清单
  return path.join(MODELS_DIR, path.basename(String(id || '')));
}
function filePath(id, name, forWrite = false) {
  const m = MODEL_CATALOG.find((x) => x.id === id);
  const f = m && Array.isArray(m.files) ? m.files.find((x) => x.name === name) : null;
  // 系统级已安装模型（Tesseract traineddata / torch.hub big-lama.pt）优先直接复用，
  // 避免重复下载；未安装时下载到 data/translation_models/<id>/。
  if (!forWrite && f && f.systemPath) {
    try { if (fs.statSync(f.systemPath).isFile()) return f.systemPath; } catch { /* 回落到项目目录 */ }
  }
  return path.join(modelDir(id), path.basename(String(name || '')));
}

/** 单文件完整性：存在、非空、有 size 则大小相等 */
async function fileComplete(id, file) {
  try {
    const st = await fsp.stat(filePath(id, file.name));
    if (!st.isFile() || st.size <= 0) return false;
    if (file.size && st.size !== file.size) return false;
    return true;
  } catch {
    return false;
  }
}

/** 对每个文件返回状态；组件 installed = 所有文件齐全 */
async function modelStatus(m) {
  const files = [];
  let bytes = 0;
  for (const f of m.files) {
    const p = filePath(m.id, f.name);
    let size = 0;
    try {
      const st = await fsp.stat(p);
      if (st.isFile()) size = st.size;
    } catch { /* 不存在 */ }
    bytes += size;
    files.push({ name: f.name, size: size || null, expected: f.size || null, complete: await fileComplete(m.id, f) });
  }
  return {
    id: m.id,
    label: m.label,
    purpose: m.purpose,
    lang: m.lang || null,
    desc: m.desc,
    installed: files.every((f) => f.complete),
    bytes,
    files,
  };
}

export async function listModels() {
  await fsp.mkdir(MODELS_DIR, { recursive: true }).catch(() => {});
  const list = [];
  for (const m of MODEL_CATALOG) list.push(await modelStatus(m));
  return list;
}

/** 某组件是否已安装（供推理引擎快速判断） */
export async function isModelInstalled(id) {
  const m = MODEL_CATALOG.find((x) => x.id === id);
  if (!m) return false;
  for (const f of m.files) if (!(await fileComplete(id, f))) return false;
  return true;
}

/** 已安装模型的本地文件路径映射（供推理引擎加载） */
export async function installedModelPaths(id) {
  const m = MODEL_CATALOG.find((x) => x.id === id);
  if (!m) return null;
  const out = {};
  for (const f of m.files) {
    if (!(await fileComplete(id, f))) return null;
    out[f.name] = filePath(id, f.name);
  }
  return out;
}

/* ---------- 下载 ---------- */
const _active = new Map(); // id -> { state, progress, ... }

function expandUrls(file) {
  const hosts = [HF_MIRROR, HF_OFFICIAL]; // 国内优先镜像
  const out = [];
  for (const tpl of file.urls) {
    if (tpl.includes('{hf}')) {
      for (const h of hosts) out.push(tpl.replaceAll('{hf}', h));
    } else {
      out.push(tpl);
    }
  }
  return out;
}

async function sha256Of(p) {
  const h = crypto.createHash('sha256');
  const stream = fs.createReadStream(p);
  for await (const chunk of stream) h.update(chunk);
  return h.digest('hex');
}

/** 用候选 URL 链下载单个文件到临时文件，成功后原子改名；带大小/SHA256 校验 */
async function downloadFile(id, file, onProgress) {
  const dest = filePath(id, file.name, true);
  const tmp = dest + '.part';
  const urls = expandUrls(file);
  const errors = [];
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  for (const url of urls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15 * 60 * 1000); // 15 分钟上限
      let res;
      try {
        res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
      } finally {
        clearTimeout(timer);
      }
      if (!res || !res.ok) throw new Error(`HTTP ${res?.status || 'no response'}`);

      const total = Number(res.headers.get('content-length')) || file.size || 0;
      const hash = file.sha256 ? crypto.createHash('sha256') : null;
      const started = Date.now();
      let received = 0;
      // 流式落盘 + 背压处理：400MB 级模型不再把整文件缓冲在内存里，
      // 同时每个 chunk 实时回报 percent / speed / eta 给设置页进度条。
      const out = fs.createWriteStream(tmp);
      try {
        for await (const chunk of res.body) {
          received += chunk.length;
          if (hash) hash.update(chunk);
          if (!out.write(chunk)) {
            await new Promise((resolve, reject) => {
              out.once('drain', resolve);
              out.once('error', reject);
            });
          }
          if (onProgress) {
            const speed = received / Math.max(1, Date.now() - started) * 1000;
            onProgress({
              received, total,
              percent: total ? Math.min(100, Math.round(received / total * 100)) : 0,
              speed: Math.round(speed),
              etaSec: total > received ? Math.ceil((total - received) / Math.max(1, speed)) : 0,
            });
          }
        }
        await new Promise((resolve, reject) => {
          out.once('error', reject);
          out.end(resolve);
        });
      } catch (e) {
        out.destroy();
        throw e;
      }
      if (file.size && received !== file.size) throw new Error(`size mismatch ${received} != ${file.size}`);
      if (hash && hash.digest('hex') !== file.sha256) throw new Error('sha256 mismatch');
      await fsp.rename(tmp, dest);
      return { ok: true, url, bytes: received };
    } catch (e) {
      errors.push(`${new URL(url).host}: ${e.message}${e.cause?.message ? ' (' + e.cause.message + ')' : ''}`);
      await fsp.unlink(tmp).catch(() => {});
    }
  }
  return { ok: false, error: errors.join(' | ') || 'all sources failed' };
}

/** 下载一个组件的全部文件（串行，避免抢占带宽） */
export async function downloadModel(id, onEvent = () => {}) {
  const m = MODEL_CATALOG.find((x) => x.id === id);
  if (!m) return { ok: false, error: 'unknown model' };
  if (_active.has(id)) return { ok: false, error: 'already downloading' };
  const task = {
    state: 'downloading', file: '', received: 0, total: 0,
    percent: 0, speed: 0, etaSec: 0, fileIndex: 0, totalFiles: m.files.length, error: null,
  };
  _active.set(id, task);
  try {
    let idx = 0;
    for (const f of m.files) {
      idx++;
      if (await fileComplete(id, f)) continue; // 已完整则跳过（断点续传粒度=文件）
      task.file = f.name;
      task.fileIndex = idx;
      const r = await downloadFile(id, f, (p) => {
        task.received = p.received;
        task.total = p.total;
        task.percent = p.percent;
        task.speed = p.speed;
        task.etaSec = p.etaSec;
        onEvent({ id, type: 'progress', file: f.name, ...p });
      });
      if (!r.ok) {
        task.state = 'error';
        task.error = `${f.name}: ${r.error}`;
        return { ok: false, error: task.error };
      }
    }
    task.state = 'done';
    onEvent({ id, type: 'done' });
    return { ok: true, status: await modelStatus(m) };
  } finally {
    // 保留短暂完成态供前端轮询，30 秒后清除
    setTimeout(() => _active.delete(id), 30000).unref?.();
  }
}

export function downloadState(id) {
  return _active.get(id) || null;
}

export async function deleteModel(id) {
  if (!MODEL_CATALOG.some((x) => x.id === id)) return { ok: false, error: 'unknown model' };
  await fsp.rm(modelDir(id), { recursive: true, force: true });
  return { ok: true };
}

/* ---------- Express 路由 ---------- */
export function registerTranslationModels(app) {
  const router = express.Router();

  router.get('/models', async (_req, res) => {
    try {
      const models = await listModels();
      const states = {};
      for (const m of models) {
        const s = downloadState(m.id);
        if (s) states[m.id] = s;
      }
      res.json({ ok: true, models, states });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e.message || e) });
    }
  });

  router.get('/models/:id', async (req, res) => {
    const m = MODEL_CATALOG.find((x) => x.id === req.params.id);
    if (!m) return res.status(404).json({ ok: false, error: 'unknown model' });
    res.json({ ok: true, model: await modelStatus(m), state: downloadState(m.id) });
  });

  // 触发下载（异步后台跑，前端轮询 /models/:id 拿进度）
  router.post('/models/:id/download', async (req, res) => {
    const id = req.params.id;
    if (!MODEL_CATALOG.some((x) => x.id === id)) return res.status(404).json({ ok: false, error: 'unknown model' });
    // 不 await 整个下载，立即返回
    downloadModel(id).catch(() => {});
    res.json({ ok: true, started: true, id });
  });

  router.delete('/models/:id', async (req, res) => {
    try {
      res.json(await deleteModel(req.params.id));
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e.message || e) });
    }
  });

  app.use('/api/translate', router);
}

export const __test = { MODEL_CATALOG, expandUrls, modelStatus, downloadFile };

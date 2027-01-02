#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""LaMa AI 消字常驻服务（Flask, 默认 8795）。模型只加载一次，批量消字秒级返回。

优先后端：simple-lama-inpainting 0.1.2 + big-lama.pt（197MB TorchScript），
权重默认 /root/.cache/torch/hub/checkpoints/big-lama.pt（与 SimpleLama 的 torch.hub 缓存一致）。
备选后端：modelscope iic/cv_fft_inpainting_lama（仅当 simple-lama-inpainting 不可用时）。

接口：POST /inpaint  {image:<base64|dataURL>, boxes:[[x1,y1,x2,y2],...],
                      whiteBoxes:[...], mode:'color'|'white'|'mixed',
                      maskMode:'glyph'|'rect', coverMode:bool, glowExpand:int}
返回：{ok:true, image:<base64 PNG>, backend, ms}
健康：GET /health -> {ok:true, ready:bool, backend, model}
"""
import os
import sys
import base64
import logging
import warnings
import time
import numpy as np
import cv2

warnings.filterwarnings('ignore')
logging.getLogger('modelscope').setLevel(logging.ERROR)

from flask import Flask, request, jsonify
from PIL import Image

DEFAULT_CHECKPOINT = '/root/.cache/torch/hub/checkpoints/big-lama.pt'
CHECKPOINT = os.environ.get('LAMA_MODEL', DEFAULT_CHECKPOINT)
os.environ.setdefault('LAMA_MODEL', CHECKPOINT)

app = Flask(__name__)
_backend = None
_model = None
_ready = False
_backend_name = 'none'


def get_pipeline():
    """懒加载并缓存模型；优先 big-lama.pt TorchScript。"""
    global _backend, _model, _ready, _backend_name
    if _ready:
        return _backend
    # 1) simple-lama-inpainting 0.1.2 + big-lama.pt（用户指定方案）
    try:
        import torch
        from simple_lama_inpainting import SimpleLama
        if not os.path.exists(CHECKPOINT):
            raise FileNotFoundError('LaMa 权重不存在: ' + CHECKPOINT)
        app.logger.info('加载 big-lama.pt (simple-lama-inpainting 0.1.2): %s', CHECKPOINT)
        _model = SimpleLama(device=torch.device('cpu'))
        _backend = 'big-lama'
        _backend_name = 'big-lama'
        _ready = True
        app.logger.info('big-lama.pt 加载完成')
        return _backend
    except Exception as e:
        app.logger.warning('simple-lama-inpainting 不可用，尝试 modelscope 备选: %s', e)

    # 2) modelscope 备选（旧部署）
    try:
        model_dir = os.environ.get(
            'CV_LAMA_MODEL',
            os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                         'models', 'ms', 'models', 'iic--cv_fft_inpainting_lama', 'snapshots', 'master'),
        )
        from modelscope.pipelines import pipeline
        from modelscope.utils.constant import Tasks
        app.logger.info('加载 modelscope LaMa: %s', model_dir)
        _model = pipeline(Tasks.image_inpainting, model=model_dir)
        _backend = 'modelscope'
        _backend_name = 'modelscope'
        _ready = True
        return _backend
    except Exception as e:
        app.logger.error('LaMa 模型均不可用: %s', e)
        return None


def draw_boxes(mask, lst, w, h, expand=0):
    for box in lst:
        if not isinstance(box, (list, tuple)) or len(box) != 4:
            continue
        x1, y1 = max(0, int(box[0]) - expand), max(0, int(box[1]) - expand)
        x2, y2 = min(w - 1, int(box[2]) + expand), min(h - 1, int(box[3]) + expand)
        if x2 > x1 and y2 > y1:
            cv2.rectangle(mask, (x1, y1), (x2, y2), 255, -1)


def glyph_mask(rgb, mask, boxes, w, h):
    """字形级掩膜：只标出框内与底色差异大的文字笔画，保留原背景（火焰/渐变/网点）。"""
    for box in boxes:
        if not isinstance(box, (list, tuple)) or len(box) != 4:
            continue
        x1, y1 = max(0, int(box[0])), max(0, int(box[1]))
        x2, y2 = min(w - 1, int(box[2])), min(h - 1, int(box[3]))
        if x2 - x1 < 4 or y2 - y1 < 4:
            continue
        patch = rgb[y1:y2, x1:x2].astype(np.int32)
        ph, pw = patch.shape[:2]
        flat = patch.reshape(-1, 3)
        bg = np.median(flat, axis=0)
        dist = np.sqrt(((patch - bg) ** 2).sum(axis=2))
        hist, _ = np.histogram(dist.ravel(), bins=128, range=(0, 256))
        hist = hist.astype(np.float64)
        total = hist.sum()
        otsu_thr = 38.0
        if total > 0:
            w0 = np.cumsum(hist)
            wb = hist * np.arange(128)
            msum = np.cumsum(wb)
            mT = msum[-1]
            denom = w0 * (128 - w0)
            denom[denom == 0] = 1
            var_between = (mT * w0 - msum) ** 2 / denom
            k = int(np.argmax(var_between))
            otsu_thr = (k + 0.5) * 2.0
        thr = max(34.0, min(otsu_thr, 110.0))
        glyph = (dist > thr).astype(np.uint8) * 255
        ksz = 5 if min(ph, pw) < 70 else 9
        glyph = cv2.morphologyEx(glyph, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
        glyph = cv2.dilate(glyph, np.ones((ksz, ksz), np.uint8), iterations=2)
        mask[y1:y2, x1:x2] = np.maximum(mask[y1:y2, x1:x2], glyph)


def auto_cover_title_boxes(rgb, w, h):
    """封面 ocr:false 自动定位：不识别文字，按红/金高饱和标题特效定位标题框（含暗红光晕区域）。
    只保留画面中部/下部的大块连通域，避开顶部装饰色条与边角小徽章。"""
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    H, S, V = cv2.split(hsv)
    red = (((H <= 14) | (H >= 170)) & (S >= 150) & (V >= 90)).astype(np.uint8) * 255
    gold = ((H >= 16) & (H <= 40) & (S >= 150) & (V >= 120)).astype(np.uint8) * 255
    mask = cv2.bitwise_or(red, gold)
    # 只取下半部左侧标题区，避开顶部红黑装饰条与右侧人物
    roi = np.zeros_like(mask)
    roi[int(h * 0.50):int(h * 0.96), 0:int(w * 0.65)] = 255
    mask = cv2.bitwise_and(mask, roi)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask, 8)
    area = w * h
    cands = []
    for i in range(1, n):
        x, y, bw, bh, a = stats[i]
        if a < area * 0.005 or bw < 30 or bh < 30:
            continue
        cands.append((a, x, y, x + bw, y + bh))
    if not cands:
        return []
    cands.sort(reverse=True)
    _, x1, y1, x2, y2 = cands[0]
    return [[max(0, x1 - 8), max(0, y1 - 8), min(w, x2 + 8), min(h, y2 + 8)]]


def red_glow_mask(rgb, boxes, w, h, expand):
    """封面专用：擦除原韩文/英文标题周围的暗红光晕，避免只擦字留一圈红影。"""
    if not boxes or expand <= 0:
        return np.zeros((h, w), dtype=np.uint8)
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    H, S, V = cv2.split(hsv)
    # 暗红光晕只在标题框的紧邻外扩区域里检测，避免把整片红背景都当光晕擦掉
    red = (((H <= 14) | (H >= 166)) & (S >= 130) & (V >= 55)).astype(np.uint8) * 255
    red = cv2.morphologyEx(red, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    red = cv2.dilate(red, np.ones((5, 5), np.uint8), iterations=1)
    glow = np.zeros((h, w), dtype=np.uint8)
    for box in boxes:
        if not isinstance(box, (list, tuple)) or len(box) != 4:
            continue
        x1, y1 = max(0, int(box[0]) - expand), max(0, int(box[1]) - expand)
        x2, y2 = min(w, int(box[2]) + expand), min(h, int(box[3]) + expand)
        if x2 > x1 and y2 > y1:
            glow[y1:y2, x1:x2] = red[y1:y2, x1:x2]
    return glow


def run_lama(out_rgb, mask):
    backend = get_pipeline()
    if backend == 'big-lama':
        # SimpleLama 输入 RGB ndarray，输出 RGB PIL Image（无需 R/B 翻转）
        res = _model(Image.fromarray(out_rgb), Image.fromarray(mask))
        # SimpleLama 内部会把输入 pad 到 8 的倍数（如 500→504），输出需裁回原尺寸，
        # 否则 out[mask>0] = r[mask>0] 因尺寸不匹配抛 IndexError → 整页降级纯算法消字。
        h, w = out_rgb.shape[:2]
        return np.asarray(res.convert('RGB'), dtype=np.uint8)[:h, :w]
    # modelscope 备选：返回 BGR，需翻回 RGB（历史颜色修复）
    result = _model({'img': Image.fromarray(out_rgb), 'mask': Image.fromarray(cv2.cvtColor(mask, cv2.COLOR_GRAY2RGB))})
    r = result.get('output_img') if isinstance(result, dict) else result
    r = np.asarray(r.convert('RGB') if isinstance(r, Image.Image) else r, dtype=np.uint8)
    if r.ndim == 3 and r.shape[2] == 3:
        r = r[:, :, ::-1].copy()
    h, w = out_rgb.shape[:2]
    return r[:h, :w]


@app.route('/health')
def health():
    return jsonify({'ok': True, 'ready': _ready, 'backend': _backend_name,
                    'model': CHECKPOINT if _backend_name == 'big-lama' else None})


@app.route('/warmup', methods=['POST'])
def warmup():
    b = get_pipeline()
    return jsonify({'ok': bool(b), 'backend': _backend_name})


@app.route('/inpaint', methods=['POST'])
def inpaint_route():
    t0 = time.time()
    try:
        req = request.get_json(force=True)
        img_field = str(req.get('image', ''))
        if img_field.startswith('data:'):
            img_field = img_field.split(',', 1)[-1]
        raw = base64.b64decode(img_field)
        arr = np.frombuffer(raw, np.uint8)
        bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if bgr is None:
            return jsonify({'ok': False, 'error': '无法解码图片'})
        h, w = bgr.shape[:2]
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        boxes = req.get('boxes', [])
        white_boxes = req.get('whiteBoxes', [])
        mode = req.get('mode', 'color')
        cover_mode = bool(req.get('coverMode', False))
        glow_expand = int(req.get('glowExpand', 18 if cover_mode else 0))
        if cover_mode and not boxes and mode != 'white':
            boxes = auto_cover_title_boxes(rgb, w, h)
            app.logger.info('封面自动定位标题框: %s', boxes)

        # 白气泡：直接纯白填充（比 LaMa 更干净）
        out = rgb.copy()
        if white_boxes:
            wm = np.zeros((h, w), dtype=np.uint8)
            draw_boxes(wm, white_boxes, w, h)
            out[wm > 0] = (255, 255, 255)

        if mode != 'white' and boxes:
            mask = np.zeros((h, w), dtype=np.uint8)
            if req.get('maskMode') == 'glyph':
                glyph_mask(rgb, mask, boxes, w, h)
            else:
                draw_boxes(mask, boxes, w, h, expand=glow_expand if cover_mode else 0)
            # 封面标题暗红光晕并入掩膜（重建被遮挡画面）
            if cover_mode and glow_expand > 0:
                mask = np.maximum(mask, red_glow_mask(rgb, boxes, w, h, glow_expand))
            if np.any(mask > 0):
                r = run_lama(out, mask)
                out[mask > 0] = r[mask > 0]

        ok, buf = cv2.imencode('.png', cv2.cvtColor(out, cv2.COLOR_RGB2BGR))
        if not ok:
            return jsonify({'ok': False, 'error': 'PNG 编码失败'})
        return jsonify({
            'ok': True,
            'image': base64.b64encode(buf.tobytes()).decode('ascii'),
            'backend': _backend_name,
            'ms': int((time.time() - t0) * 1000),
        })
    except Exception as e:
        app.logger.exception('inpaint 失败')
        return jsonify({'ok': False, 'error': str(e)})


if __name__ == '__main__':
    get_pipeline()
    port = int(os.environ.get('CV_LAMA_PORT', '8795'))
    app.run(host='127.0.0.1', port=port, threaded=False)

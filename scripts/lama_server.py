#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""LaMa AI 消字常驻服务（Flask, 默认 8795）。模型只加载一次，后续批量消字毫秒级。

启动：python3 scripts/lama_server.py
接口：POST /inpaint  {image:<base64>, boxes:[[x1,y1,x2,y2],...], mode:'color'|'white'}
返回：{ok:true, image:<base64 PNG>}  健康：GET /health -> {ok:true, ready:bool}
"""
import os
import sys
import json
import logging
import warnings
import numpy as np
import cv2

warnings.filterwarnings('ignore')
logging.getLogger('modelscope').setLevel(logging.ERROR)

from flask import Flask, request, jsonify

MODEL_DIR = os.environ.get(
    'CV_LAMA_MODEL',
    os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                 'models', 'ms', 'models', 'iic--cv_fft_inpainting_lama', 'snapshots', 'master'),
)

app = Flask(__name__)
_pipeline = None
_ready = False


def get_pipeline():
    global _pipeline, _ready
    if _pipeline is None:
        from modelscope.pipelines import pipeline
        from modelscope.utils.constant import Tasks
        app.logger.info('加载 LaMa 模型: %s', MODEL_DIR)
        _pipeline = pipeline(Tasks.image_inpainting, model=MODEL_DIR)
        _ready = True
        app.logger.info('LaMa 模型加载完成')
    return _pipeline


@app.route('/health')
def health():
    return jsonify({'ok': True, 'ready': _ready})


@app.route('/inpaint', methods=['POST'])
def inpaint_route():
    try:
        req = request.get_json(force=True)
        import base64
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
        boxes = req.get('boxes', [])        # 彩色/纹理框 → LaMa 重绘
        white_boxes = req.get('whiteBoxes', [])  # 白气泡框 → 纯白填充
        mode = req.get('mode', 'color')

        def draw(mask, lst):
            for box in lst:
                if not isinstance(box, (list, tuple)) or len(box) != 4:
                    continue
                x1, y1 = max(0, int(box[0])), max(0, int(box[1]))
                x2, y2 = min(w - 1, int(box[2])), min(h - 1, int(box[3]))
                if x2 > x1 and y2 > y1:
                    cv2.rectangle(mask, (x1, y1), (x2, y2), 255, -1)

        # 白气泡：直接纯白填充（比 LaMa 更干净）
        out = rgb.copy()
        if white_boxes:
            wm = np.zeros((h, w), dtype=np.uint8)
            draw(wm, white_boxes)
            out[wm > 0] = (255, 255, 255)

        if mode == 'white' or not boxes:
            pass  # 只有白气泡，没有彩色框要重绘
        else:
            from PIL import Image
            mask = np.zeros((h, w), dtype=np.uint8)
            if req.get('maskMode') == 'glyph':
                # ★字形级掩膜（回答「彩色透明气泡能否补好底图」的关键技术）：
                # 整框重绘会让 LaMa 把大面积色彩「脑补」成别的色块（实测火焰区补出蓝天空）。
                # 改为只把框内「与底色差异大的文字笔画像素」标进 mask，让 LaMa 只补笔画那几根线，
                # 保留字与字之间的真实背景（火焰/渐变/网点原样不动）。
                for box in boxes:
                    if not isinstance(box, (list, tuple)) or len(box) != 4:
                        continue
                    x1, y1 = max(0, int(box[0])), max(0, int(box[1]))
                    x2, y2 = min(w - 1, int(box[2])), min(h - 1, int(box[3]))
                    if x2 - x1 < 4 or y2 - y1 < 4:
                        continue
                    patch = rgb[y1:y2, x1:x2].astype(np.int32)
                    ph, pw = patch.shape[:2]
                    # v111 一致性修复：底色从「框内四边环带」改「框内整体中位色」。
                    # 旧算法从边框估底色，但识别框紧贴文字时边框常压到笔画/背景，底色估错→阈值飘。
                    # 框内中位色对「文字占少数、底色占多数」稳定，各类气泡一致。
                    flat = patch.reshape(-1, 3)
                    bg = np.median(flat, axis=0)
                    dist = np.sqrt(((patch - bg) ** 2).sum(axis=2))
                    # 阈值改用 Otsu 类间方差最大化：自动分离「底色像素」与「文字笔画」两个峰，
                    # 不受文字占比影响（旧 percentile(52) 在小字/细长框取到背景色→擦不净又误擦）。
                    # 缩放到 0-255 求 Otsu，再还原；dist 通常为 0~200，除以 1.6 覆盖量程。
                    hist, _ = np.histogram(dist.ravel(), bins=128, range=(0, 256))
                    hist = hist.astype(np.float64)
                    total = hist.sum()
                    otsu_thr = 38.0
                    if total > 0:
                        # ★修复致命变量名冲突：这里的累计权重局部变量绝不能叫 w，
                        #   否则会覆盖函数顶部的「图片宽度 w」(h,w=bgr.shape[:2])，
                        #   导致 glyph 循环处理第 2 个框时 min(w-1, int(box[2])) 拿到 numpy 数组
                        #   → ValueError: truth value of an array ... is ambiguous → 整页 LaMa 消字失败、
                        #   全部降级成色块遮挡（用户「底图没补/色块直接挡」的真正根因）。
                        w0 = np.cumsum(hist)
                        wb = hist * np.arange(128)
                        msum = np.cumsum(wb)
                        mT = msum[-1]
                        denom = w0 * (128 - w0)
                        denom[denom == 0] = 1
                        varBetween = (mT * w0 - msum) ** 2 / denom
                        k = int(np.argmax(varBetween))
                        otsu_thr = (k + 0.5) * 2.0  # 128 bin / 256 量程 → 每 bin=2
                    thr = max(34.0, min(otsu_thr, 110.0))  # 保底防误擦、封顶防漏擦
                    glyph = (dist > thr).astype(np.uint8) * 255
                    # 形态学：闭运算连笔画 + 膨胀把描边并进 mask（擦不净→青白糊块的根因）。
                    # 膨胀核随框尺寸自适应：小字圆圈用 5x5、大字用 9x9，避免小框被过度扩张毁底图。
                    ksz = 5 if min(ph, pw) < 70 else 9
                    glyph = cv2.morphologyEx(glyph, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
                    glyph = cv2.dilate(glyph, np.ones((ksz, ksz), np.uint8), iterations=2)
                    mask[y1:y2, x1:x2] = np.maximum(mask[y1:y2, x1:x2], glyph)
            else:
                draw(mask, boxes)
            if np.any(mask > 0):
                mask3 = cv2.cvtColor(mask, cv2.COLOR_GRAY2RGB)
                result = get_pipeline()({'img': Image.fromarray(out), 'mask': Image.fromarray(mask3)})
                r = result.get('output_img') if isinstance(result, dict) else result
                if isinstance(r, Image.Image):
                    r = np.asarray(r.convert('RGB'), dtype=np.uint8)
                else:
                    r = np.asarray(r, dtype=np.uint8)
                # ★关键修复（2026-12-12 实测）：LaMa 输出是 BGR，若当 RGB 用会把橙红火焰补成蓝块
                # （实测同一点：原橙 RGB(227,160,32) → 补成蓝 RGB(32,160,227)，R/B 完全互换）。
                # 这里把模型输出 R↔B 换回，颜色才与底图一致。
                if r.ndim == 3 and r.shape[2] == 3:
                    r = r[:, :, ::-1].copy()
                # 只把重绘区域贴回，框外保持原图（防止 LaMa 全图偏色）
                out[mask > 0] = r[mask > 0]

        ok, buf = cv2.imencode('.png', cv2.cvtColor(out, cv2.COLOR_RGB2BGR))
        if not ok:
            return jsonify({'ok': False, 'error': 'PNG 编码失败'})
        return jsonify({'ok': True, 'image': base64.b64encode(buf.tobytes()).decode('ascii')})
    except Exception as e:
        app.logger.exception('inpaint 失败')
        return jsonify({'ok': False, 'error': str(e)})


if __name__ == '__main__':
    # 启动即预热模型，避免首次翻译卡 7s
    try:
        get_pipeline()
    except Exception as e:
        app.logger.error('模型预热失败（首次调用会重试）: %s', e)
    port = int(os.environ.get('CV_LAMA_PORT', '8795'))
    app.run(host='127.0.0.1', port=port, threaded=False)

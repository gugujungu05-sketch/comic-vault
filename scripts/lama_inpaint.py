#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""LaMa AI 消字服务（stdin/stdout JSON 协议，供 Node 翻译管线调用）。

输入 JSON:
  {"image": "<base64 原图>", "boxes": [[x1,y1,x2,y2], ...], "mode": "color"|"white"}
输出 JSON:
  {"ok": true, "image": "<base64 消字后 PNG>"}  或  {"ok": false, "error": "..."}

设计要点（2026-12-12 实测教训）：
- 模型 iic/cv_fft_inpainting_lama，权重本地 models/ms，离线可跑。
- mask 只覆盖文字框本身，绝不外扩到人物/背景——外扩越大越容易重画出噪点。
- 白气泡框（mode=white）不走 LaMa，直接OpenCV纯白填充即可（更快更干净，零毁图风险）。
- LaMa 只处理 mode=color（彩色/纹理背景上的文字），这是纯算法补不出的部分。
"""
import os
import sys
import json
import base64
import logging
import warnings
import numpy as np
import cv2

warnings.filterwarnings('ignore')
# modelscope 的 INFO 日志默认打到 stdout，会污染 JSON 协议；压到 ERROR 并强制走 stderr
logging.getLogger('modelscope').setLevel(logging.ERROR)
for _h in logging.getLogger().handlers:
    try: _h.setStream(sys.stderr)
    except Exception: pass
# 兜底：重定向 stdout，第三方库任何 print 都进 stderr，最后用 real_stdout 输出 JSON
_real_stdout = sys.stdout
sys.stdout = sys.stderr

MODEL_DIR = os.environ.get(
    'CV_LAMA_MODEL',
    os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                 'models', 'ms', 'models', 'iic--cv_fft_inpainting_lama', 'snapshots', 'master'),
)

_pipeline = None


def get_pipeline():
    global _pipeline
    if _pipeline is None:
        from modelscope.pipelines import pipeline
        from modelscope.utils.constant import Tasks
        _pipeline = pipeline(Tasks.image_inpainting, model=MODEL_DIR)
    return _pipeline


def inpaint(image_b64, boxes, mode='color'):
    raw = base64.b64decode(image_b64)
    arr = np.frombuffer(raw, np.uint8)
    bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if bgr is None:
        raise ValueError('无法解码图片')
    h, w = bgr.shape[:2]
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)

    # 构造 mask：黑色背景(0=保留)，文字框填白(255=重绘)
    mask = np.zeros((h, w), dtype=np.uint8)
    for box in boxes:
        if not isinstance(box, (list, tuple)) or len(box) != 4:
            continue
        x1, y1, x2, y2 = [int(v) for v in box]
        x1, y1 = max(0, x1), max(0, y1)
        x2, y2 = min(w - 1, x2), min(h - 1, y2)
        if x2 <= x1 or y2 <= y1:
            continue
        cv2.rectangle(mask, (x1, y1), (x2, y2), 255, -1)

    # 白气泡模式：纯白填充（LaMa 对白底反而可能引入灰噪点，没必要）
    if mode == 'white':
        rgb[mask > 0] = (255, 255, 255)
        out = rgb
    else:
        # LaMa pipeline 要求 PIL.Image 或路径字符串（不接受 ndarray）
        from PIL import Image
        pil_img = Image.fromarray(rgb)
        # mask：pipeline 约定白=待擦除区域，3 通道 RGB
        mask3 = cv2.cvtColor(mask, cv2.COLOR_GRAY2RGB)
        pil_mask = Image.fromarray(mask3)
        result = get_pipeline()({'img': pil_img, 'mask': pil_mask})
        out = result.get('output_img') if isinstance(result, dict) else result
        if out is None:
            raise ValueError('LaMa 返回空结果')
        if isinstance(out, Image.Image):
            out = np.asarray(out.convert('RGB'), dtype=np.uint8)
        else:
            out = np.asarray(out, dtype=np.uint8)
            if out.ndim == 3 and out.shape[2] == 3 and out.shape[-1] != 3:
                out = np.transpose(out, (1, 2, 0))

    ok, buf = cv2.imencode('.png', cv2.cvtColor(out, cv2.COLOR_RGB2BGR))
    if not ok:
        raise ValueError('PNG 编码失败')
    return base64.b64encode(buf.tobytes()).decode('ascii')


def main():
    try:
        req = json.loads(sys.stdin.read())
        image = req.get('image', '')
        boxes = req.get('boxes', [])
        mode = req.get('mode', 'color')
        result = inpaint(image, boxes, mode)
        _real_stdout.write(json.dumps({'ok': True, 'image': result}, ensure_ascii=False))
    except Exception as e:
        _real_stdout.write(json.dumps({'ok': False, 'error': str(e)}, ensure_ascii=False))


if __name__ == '__main__':
    main()

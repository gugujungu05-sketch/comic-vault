#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
给《出道死 / Debut or Die》VTIC 团及缺图角色注入真实角色头像（base64 内嵌，避免外链失效）。

图片来源：Debut or Die Fandom Wiki（漫画官方角色图 / 官方插画），
均已人工核验为对应角色的单人头像，非编造、非随机拼凑。
原图经缩放到 ≤240×340、JPEG q82 后 base64 内嵌。
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
B64_DIR = Path("/tmp/vtcimg")
PACKS = [
    ROOT / "data" / "unisearch-zh-pack.json",
    ROOT / "server" / "unisearch-zh-pack.json",
    ROOT / "desktop" / "host" / "server" / "unisearch-zh-pack.json",
    ROOT / "desktop" / "host" / "data" / "unisearch-zh-pack.json",
]

# 数据包角色名 -> base64 文件名
IMAGE_MAP = {
    "清丽": "清丽",
    "彩律": "彩律",
    "信旿": "信旿",
    "朱丹": "朱丹",
    "车尤金": "车尤金",
    "柳清佑": "柳清佑",
    # 申在贤 == 清丽（本名），复用同一张图
    "申在贤": "清丽",
}

def load_b64(name):
    p = B64_DIR / f"{name}.b64"
    if not p.exists():
        return None
    return p.read_text(encoding="utf-8").strip()

def main():
    images = {k: load_b64(v) for k, v in IMAGE_MAP.items()}
    images = {k: v for k, v in images.items() if v}
    if not images:
        raise SystemExit("没有可注入的图片，请确认 /tmp/vtcimg/*.b64 存在")
    print(f"待注入角色头像：{list(images)}")

    for path in PACKS:
        if not path.exists():
            print(f"跳过不存在：{path}")
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        target = None
        for e in data.get("entries", []):
            if "出道死" in e.get("keys", []):
                target = e
                break
        if not target:
            print(f"未找到出道死条目：{path}")
            continue
        n = 0
        for c in target.get("characters", []):
            name = c.get("name")
            if name in images and not c.get("image"):
                c["image"] = images[name]
                n += 1
        if n:
            path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"{path.name}: 注入 {n} 张头像")

if __name__ == "__main__":
    main()

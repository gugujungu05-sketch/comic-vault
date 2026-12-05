#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
补全《怪谈上班 / 괴담출근》角色：在原有 8 个前期角色基础上，
补入漫画正文与角色维基中有明确出处的重要/后期角色。

资料来源（真实，非编造）：
- 漫画第 16 话正文（一漫汉化）：李子贤科长（员工D，代号"蜥蜴"）、银河代理、
  白赦贤（室友，山羊面具）、高英恩、白思宪、朴敏成主任。
- 漫画第 40 话正文（微信公众号汉化）：郭在江研究科长、姜部长、李在宪科长。
- en.namu.wiki 角色页（등장인물 / Gwak Je-gang）：柳在官、李星海、姜以学、
  扈裕源、银河济、崔耀元（崔特工）、李虚云等后期角色及其登场话数。
- 新浪/微博剧情介绍：布朗（脱口秀怪谈主持人，附身粉色小兔）。

无可靠来源的生日/血型/CV 一律留空，绝不编造。
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PACKS = [
    ROOT / "data" / "unisearch-zh-pack.json",
    ROOT / "server" / "unisearch-zh-pack.json",
    ROOT / "desktop" / "host" / "server" / "unisearch-zh-pack.json",
    ROOT / "desktop" / "host" / "data" / "unisearch-zh-pack.json",
]

NEW_CHARS = [
    {
        "name": "李子贤",
        "original": "이자현 / Lee Ja-hyun",
        "alias": "员工D、蜥蜴科长",
        "role": "主要角色",
        "cv": "",
        "desc": "白日梦株式会社现场勘探D组科长。<《黑暗探查录》中最著名的白日梦角色之一，曾在「周二问答秀」里用AAA电池打出天秀操作。真面目是戴蜥蜴头面具的帅哥，被金率音误看成真的爬行动物脑袋。",
        "image": "",
        "short": "蜥蜴科长",
        "group": "白日梦株式会社 · 现场勘探D组",
        "roleDetail": "D组直属上司，代号「蜥蜴」",
        "followUp": "第16话正式登场，带D组执行任务，是金率音在新人期最重要的上级。",
    },
    {
        "name": "银河代理",
        "original": "은하 / Eunha",
        "alias": "银河",
        "role": "主要角色",
        "cv": "",
        "desc": "白日梦株式会社现场勘探D组代理，金率音的直属上司。爱抽烟、嘴上刻薄却很护短，总是替新人扛下高层压力。第40话盲人之宅任务中，为带金率音一起进入怪谈，特意不读手册等着他。",
        "image": "",
        "short": "银河代理",
        "group": "白日梦株式会社 · 现场勘探D组",
        "roleDetail": "D组代理，金率音直属上司",
        "followUp": "贯穿第一季，是D组的精神支柱之一。",
    },
    {
        "name": "白赦贤",
        "original": "백석현 / Baek Seok-hyun",
        "alias": "",
        "role": "主要角色",
        "cv": "",
        "desc": "金率音的室友，戴山羊面具的白日梦员工。第40话盲人之宅展览会怪谈里，险些被机械追杀，被躲在通风口的金率音伸手救下，两人由此结下患难交情。",
        "image": "",
        "short": "",
        "animal": "山羊",
        "group": "白日梦株式会社",
        "roleDetail": "金率音室友，山羊面具员工",
        "followUp": "第40话起戏份增多，是金率音在公司的少数可信赖同僚。",
    },
    {
        "name": "柳在官",
        "original": "유재관 / Yoo Jae-gwan",
        "alias": "",
        "role": "重要角色",
        "cv": "",
        "desc": "灾害管理局一方的核心人物。与崔耀元（崔特工）、李星海一同行动，为追查「职员先生」（金率音）的下落来到地山村。第242话曾抓住崔特工衣领，质问他连名字都没有却要举行献祭仪式。",
        "image": "",
        "short": "",
        "group": "灾害管理局",
        "roleDetail": "灾害管理局探员",
        "followUp": "后期（第224话后）登场，与金率音、崔耀元一同进入世光特别市。",
    },
    {
        "name": "李星海",
        "original": "이성해 / Lee Sung-hae",
        "alias": "",
        "role": "重要角色",
        "cv": "",
        "desc": "与姜以学、柳在官、崔耀元有旧交的关键人物。第239话回忆中，收到以「李康宪」身份联系的崔耀元，被请求协助打探「职员先生」的踪迹；后以金色野花帮助众人定位金率音所在方向。",
        "image": "",
        "short": "",
        "group": "灾害管理局关联",
        "roleDetail": "掌握关键线索的关联者",
        "followUp": "第238—249话核心剧情参与者，随队进入世光特别市。",
    },
    {
        "name": "姜以学",
        "original": "강이학 / Kang Yi-hak",
        "alias": "",
        "role": "重要角色",
        "cv": "",
        "desc": "后期关键线索人物。第224话中崔耀元把金银珠宝饰品交给他，询问是否认识「鹿」（金率音）；第239话李星海回忆里，崔耀元也向他打探过金率音下落。",
        "image": "",
        "short": "",
        "roleDetail": "掌握「鹿」线索的人物",
        "followUp": "第224、239话登场，是串联金率音身份谜团的关键节点。",
    },
    {
        "name": "崔耀元",
        "original": "최요원 / Choi Yo-won",
        "alias": "崔特工",
        "role": "重要角色",
        "cv": "",
        "desc": "灾害管理局特工，已失去本来的名字，被称「崔特工」。第243话谎称带金率音回白日梦，把他骗入简易玻璃牢笼投入水井；其「鬼怪灯笼」与金率音持有的愉快研究所职员证共同开启通往世光特别市的路。第248话被绳索勒颈「死亡」，后揭示是梦境、本体幸存。",
        "image": "",
        "short": "崔特工",
        "group": "灾害管理局",
        "roleDetail": "灾害管理局特工，已失去本名",
        "followUp": "第224—249话核心推动者，与柳在官、李星海长期搭档。",
    },
    {
        "name": "扈裕源",
        "original": "호유원 / Ho Yu-won",
        "alias": "",
        "role": "重要角色",
        "cv": "",
        "desc": "后期登场的重要人物。第240话「只剩下两个庭院的箱子」怪谈中，让柳在官和金率音卷入其中；第242话崔耀元试图以他为祭品召唤神灵打破箱子，被柳在官阻止。他的呼唤曾唤醒行为异常的金率音。",
        "image": "",
        "short": "",
        "roleDetail": "「箱子」怪谈关键人物",
        "followUp": "第240—243话登场，与金率音的异常状态密切相关。",
    },
]

def main():
    touched = 0
    for path in PACKS:
        if not path.exists():
            print(f"跳过不存在：{path}")
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        target = None
        for e in data.get("entries", []):
            if any(k == "怪谈上班" for k in e.get("keys", [])):
                target = e
                break
        if not target:
            print(f"未找到怪谈上班条目：{path}")
            continue
        chars = target.setdefault("characters", [])
        have = {c.get("name") for c in chars}
        added = 0
        for c in NEW_CHARS:
            if c["name"] in have:
                continue
            chars.append(dict(c))
            added += 1
        if added:
            path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            touched += 1
        print(f"{path.name}: 新增 {added} 人，现有 {len(chars)} 人")
    print(f"完成，更新 {touched} 份数据包")

if __name__ == "__main__":
    main()

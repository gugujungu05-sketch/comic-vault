#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""为中文包 14 部作品注入「作品意象 + 角色人设关键词」元数据。

目标：角色介绍弹窗的视觉主题/动效真正贴合角色设定与作品内容，
而不是按角色名 hash 随机取色。全部基于作品真实内容人工编写，不翻译、不编造剧情。

字段：
- entry.motif      : 作品意象 id（前端据此切换背景纹样/粒子/动效节奏）
- entry.palette    : {primary, deep, glow, soft} 专属配色
- entry.vibe       : 一句作品氛围文案（弹窗页脚展示）
- entry.fx         : 主氛围特效类型
- character.traits : 该角色人设关键词数组（弹窗以标签形式逐个飞入）
"""
import json, sys

# 作品意象配置（严格基于作品真实内容）
MOTIF = {
    "怪谈上班": dict(
        motif="ghost-office", fx="static-noise",
        palette=dict(primary="#5ee0c8", deep="#1f6f78", glow="#7ff5e0", soft="#e3fbf6"),
        vibe="白日梦株式会社 · 怪谈横行的诡异职场",
    ),
    "不出道就完蛋了": dict(
        motif="idol-stage", fx="spotlight",
        palette=dict(primary="#ff7ab8", deep="#b83a78", glow="#ffb0d4", soft="#ffeaf3"),
        vibe="不出道就会死 · 娱乐圈生存战",
    ),
    "葬送的芙莉莲": dict(
        motif="elf-magic", fx="motes",
        palette=dict(primary="#a9c8ff", deep="#5566b8", glow="#cfe0ff", soft="#eef3ff"),
        vibe="精灵魔法使 · 追忆与时间之旅",
    ),
    "咒术回战": dict(
        motif="curse-energy", fx="rune",
        palette=dict(primary="#9b7bff", deep="#5b3bb8", glow="#c4aaff", soft="#f0eaff"),
        vibe="咒力交锋 · 祓除诅咒的战斗",
    ),
    "间谍过家家": dict(
        motif="spy-family", fx="sparkle",
        palette=dict(primary="#ffcf5c", deep="#b8862a", glow="#ffe39a", soft="#fff8e2"),
        vibe="伪装家庭 · 谍报与日常的温柔喜剧",
    ),
    "药屋少女的呢喃": dict(
        motif="apothecary", fx="petal",
        palette=dict(primary="#f0a6c0", deep="#a84e72", glow="#ffc9dc", soft="#fff0f5"),
        vibe="后宫药师 · 推理与 medicinal 谜案",
    ),
    "蓝色监狱": dict(
        motif="blue-prison", fx="sprint",
        palette=dict(primary="#4db8ff", deep="#1f6bb8", glow="#8fd8ff", soft="#e8f6ff"),
        vibe="蓝色监狱 · 天才前锋的生存试炼",
    ),
    "我推的孩子": dict(
        motif="idol-stage", fx="spotlight",
        palette=dict(primary="#ff8fa3", deep="#b83a5a", glow="#ffc0cc", soft="#ffedf1"),
        vibe="演艺圈 · 爱与谎言的复仇剧",
    ),
    "电锯人": dict(
        motif="chainsaw-dark", fx="blood-spark",
        palette=dict(primary="#ff5a4d", deep="#a82a24", glow="#ff9a8f", soft="#ffeeeb"),
        vibe="公安恶魔猎人 · 血与市井的狂想",
    ),
    "辉夜大小姐想让我告白": dict(
        motif="student-council", fx="petal",
        palette=dict(primary="#ff9fb0", deep="#b8436a", glow="#ffc6d2", soft="#fff0f4"),
        vibe="秀知院学园 · 头脑恋爱攻防战",
    ),
    "迷宫饭": dict(
        motif="dungeon-cooking", fx="ember",
        palette=dict(primary="#ffb35c", deep="#b86a24", glow="#ffd59a", soft="#fff4e6"),
        vibe="地下城 · 冒险与美食的奇妙日常",
    ),
    "更衣人偶坠入爱河": dict(
        motif="cosplay-craft", fx="sparkle",
        palette=dict(primary="#ff9ec4", deep="#b83a7a", glow="#ffc8de", soft="#fff0f7"),
        vibe="人偶与Cosplay · 手作与心动的青春",
    ),
    "排球少年": dict(
        motif="volleyball-court", fx="sprint",
        palette=dict(primary="#ff9f43", deep="#b8661f", glow="#ffc48a", soft="#fff3e6"),
        vibe="乌野高中 · 向上的排球青春",
    ),
    "进击的巨人": dict(
        motif="titan-wall", fx="ember",
        palette=dict(primary="#c9a24d", deep="#7a5a1f", glow="#e8cc8a", soft="#f8f0dd"),
        vibe="墙内人类 · 自由与巨人的史诗",
    ),
}

# 角色人设关键词（基于 desc 真实内容提炼，每个角色 3-5 个）
TRAITS = {
    "怪谈上班": {
        "金率音": ["死鱼眼三无", "怕鬼", "怪谈维基狂热粉", "社畜", "最强新人王"],
        "白思勋": ["同期同事", "冷静可靠", "白日梦员工"],
        "高英恩": ["白日梦员工", "怪谈应对", "干练"],
        "朴敏成": ["白日梦员工", "怪谈事件", "谨慎"],
        "李在勋": ["白日梦员工", "怪谈事件", "观察力"],
        "恩哈杰": ["白日梦员工", "怪谈事件", "神秘"],
        "郭在江": ["白日梦员工", "怪谈事件", "老练"],
        "布朗": ["关键存在", "怪谈关联", "谜团"],
    },
    "不出道就完蛋了": {
        "柳建佑": ["29岁穿越", "不出道就死", "状态栏", "偶像练习生"],
        "朴炆旲": ["偶像", "舞台", "对手"],
        "裴世珍": ["偶像", "娱乐圈", "竞争者"],
    },
    "葬送的芙莉莲": {
        "芙莉莲": ["精灵魔法使", "漫长寿命", "追忆辛美尔", "魔法收集的狂热"],
        "菲伦": ["人类魔法使", "芙莉莲弟子", "冷静能干"],
        "修塔尔克": ["战士", "胆小却可靠", "斩魔之斧"],
        "辛美尔": ["勇者", "芙莉莲的回忆", "温柔"],
    },
    "咒术回战": {
        "虎杖悠仁": ["宿傩宿主", "体育万能", "善良", "咒术高专"],
        "伏黑惠": ["十种影法术", "阴影使", "冷静", "咒术高专"],
        "五条悟": ["最强咒术师", "六眼", "无下限", "教师"],
        "钉崎野蔷薇": ["芻灵咒法", "锤与钉", "泼辣", "咒术高专"],
        "宿傩": ["两面宿傩", "特级咒灵", "残忍", "宿命"],
    },
    "间谍过家家": {
        "劳埃德·福杰": ["黄昏", "顶尖间谍", "伪装精神科医生", "父亲"],
        "约尔·福杰": ["荆棘公主", "杀手", "伪装市政厅职员", "母亲"],
        "阿尼亚·福杰": ["超能力者", "读心术", "小女儿", "花生"],
        "贝姬·布莱克贝尔": ["名门千金", "阿尼亚好友", "军事迷"],
        "达米安·德斯蒙德": ["政治家的儿子", "校园对手", "星星"],
    },
    "药屋少女的呢喃": {
        "猫猫": ["后宫药师", "毒物与药理", "擅长推理", "猫一样的好奇心"],
        "壬氏": ["美貌宦官", "后宫要职", "神秘身世"],
        "皇帝": ["一国之君", "后宫谜案", "威严"],
    },
    "蓝色监狱": {
        "洁世一": ["天才前锋", "蓝色监狱", "空间认知", "进球执念"],
        "凪诚士郎": ["天才", "超凡控球", "懒散", "蓝色监狱"],
        "糸师凛": ["天才中场", "冷酷", "蓝色监狱", "洁的对手"],
        "御影玲王": ["富家子弟", "足球天才的发掘者", "凪的搭档"],
    },
    "我推的孩子": {
        "星野爱久爱海": ["阿库亚", "前世是医生", "复仇", "演员"],
        "星野露比": ["露比", "前世是患者", "偶像", "追踪", "荧幕"],
        "有马佳奈": ["天才童星", "演技派", "营业笑容"],
        "黑川茜": ["实力派女演员", "真实与演技", "阿库亚搭档"],
        "星野爱": ["偶像", "B小町", "爱与谎言", "母亲"],
    },
    "电锯人": {
        "电次": ["电锯人", "恶魔猎人", "贫困出身", "单纯欲望", "公安"],
        "帕瓦": ["血之魔人", "自称最强", "猫奴", "麻烦制造机"],
        "玛奇玛": ["支配恶魔", "公安长官", "谜一样的目的", "支配欲"],
        "早川秋": ["公安恶魔猎人", "枪之魔人", "复仇", "认真"],
        "岸边": ["公安王牌", "神秘", "猫"],
    },
    "辉夜大小姐想让我告白": {
        "四宫辉夜": ["四宫财团千金", "学生会长", "天才", "恋爱攻防"],
        "白银御行": ["学生会长", "贫苦出身", "努力型天才", "恋爱攻防"],
        "藤原千花": ["学生会书记", "天然呆", "欢乐气氛制造机"],
        "石上优": ["学生会会计", "毒舌", "低调"],
    },
    "迷宫饭": {
        "莱欧斯·托登": ["战士", "魔法大学", "吃怪物的狂热", "迷宫探索"],
        "玛露西尔·多纳托": ["魔法使", "精灵", "常识人", "法琳的姐姐"],
        "森西": ["矮人战士", "料理达人", "迷宫老手"],
        "奇尔查克·蒂姆斯": ["盗贼", "陷阱专家", "吐槽担当"],
        "法琳·托登": ["妹妹", "被龙吞噬", "魔法使"],
    },
    "更衣人偶坠入爱河": {
        "喜多川海梦": ["辣妹", "Cosplay 爱好者", "阳光", "五条的女友"],
        "五条新菜": ["人偶匠人", "雏人偶", "内向认真", "女装大佬"],
        "乾纱寿叶": ["Cosplay 界前辈", "温柔", "身材"],
        "乾心寿": ["纱寿叶妹妹", "造型师", "摄影师"],
    },
    "排球少年": {
        "日向翔阳": ["乌野高中", "小个子主攻手", "超强弹跳", "积极"],
        "影山飞雄": ["天才二传手", "球场上的王者", "冷酷", "精准传球"],
        "月岛萤": ["高中锋", "理性毒舌", "拦网高手"],
        "西谷夕": ["自由人", "守护神", "热血"],
        "泽村大地": ["乌野队长", "可靠", "接应"],
    },
    "进击的巨人": {
        "三笠·阿克曼": ["阿克曼族", "立体机动装置", "最强士兵", "艾伦的羁绊"],
        "艾伦·耶格尔": ["进击的巨人", "复仇", "自由", "调查兵团"],
        "利威尔": ["人类最强士兵", "阿克曼", "调查兵团兵长", "洁癖"],
        "阿尔敏·阿诺德": ["参谋", "智慧", "超大型巨人", "艾伦的挚友"],
        "莱纳·布朗": ["铠之巨人", "马莱战士", "双重身份", "愧疚"],
    },
}


def norm(s):
    return str(s or "").strip()


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "data/unisearch-zh-pack.json"
    with open(path, encoding="utf-8") as f:
        data = json.load(f)

    injected = 0
    traits_hit = 0
    for e in data["entries"]:
        title = norm(e.get("titleZh"))
        cfg = MOTIF.get(title)
        if not cfg:
            print(f"[警告] 未配置意象: {title}")
            continue
        e["motif"] = cfg["motif"]
        e["palette"] = cfg["palette"]
        e["vibe"] = cfg["vibe"]
        e["fx"] = cfg["fx"]
        injected += 1
        tmap = TRAITS.get(title, {})
        for c in (e.get("characters") or []):
            name = norm(c.get("name"))
            traits = tmap.get(name)
            if traits:
                c["traits"] = traits
                traits_hit += 1

    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))

    print(f"注入作品意象 {injected} 部, 角色人设标签 {traits_hit} 个")


if __name__ == "__main__":
    main()

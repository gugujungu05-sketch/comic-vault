#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""补全中文数据包角色的结构化资料字段。

在保留原有 name/original/alias/role/cv/desc/traits/image 基础上，新增：
- short      : 常用简称（圈内/读者惯用短称），单独一栏展示，不混进主标题
- aliasStd   : 圈内通用/通行中文译名（当原名译法有分歧时给出更通用者）
- birthday   : 生日（仅填公开可查的真实日期，未知留空，不编造）
- bloodType  : 血型（同上）
- age        : 年龄/年龄段（作品内设定）
- animal     : 动物塑（作品/读者社群公认的动物意象，如怪谈上班的动物代号）
- group      : 所属团体/阵营（如 VITC、白日梦公司外勤组）
- roleDetail : 角色定位补充说明（身份/职务）
- followUp   : 后续登场/后期发展简述（不剧透关键反转，只作指引）

全部基于作品公开资料与读者圈通用译名整理，不编造具体剧情。
"""
import json, sys, copy

# ---------------------------------------------------------------------------
# 深度补全：用户点名的两部（怪谈上班 / 出道死）。基于公开资料与圈内通用译名。
# ---------------------------------------------------------------------------
DEEP = {
    "怪谈上班": {
        "金率音": dict(short="率音", aliasStd="金率音（又译金索音）", birthday="", bloodType="",
                    animal="鹿（小鹿）", group="白日梦公司 · 外勤组", roleDetail="新人社员 / 怪谈维基《黑暗探查录》狂热粉",
                    followUp="同期最强新人王，多次凭对怪谈世界的记忆破关；『深渊／Braun』篇章与关键存在布朗有重要互动。"),
        "白思勋": dict(short="思勋", aliasStd="白思勋", birthday="", bloodType="",
                    animal="毒蛇（Viper）/ 山羊", group="白日梦公司 · 外勤组", roleDetail="金率音同期同事兼宿舍室友，后任外勤 H 组科长",
                    followUp="极端利己、生存本能极强，能力出众，是主角的重要对手兼长期同僚。"),
        "高英恩": dict(short="英恩", aliasStd="高英恩", animal="", group="白日梦公司 · 外勤组", roleDetail="金率音同期同事，外勤组成员", followUp=""),
        "朴敏成": dict(short="敏成", aliasStd="朴敏成", animal="", group="白日梦公司 · 外勤组", roleDetail="金率音同期同事，外勤组成员", followUp=""),
        "李在勋": dict(short="在勋科长", aliasStd="李在勋", animal="蜥蜴科长", group="白日梦公司 · 管理层", roleDetail="白日梦公司科长",
                    followUp="外表冷淡如『人机』，实为团队最可靠的人物，后期成为主角团定海神针。"),
        "恩哈杰": dict(short="恩哈杰", aliasStd="恩哈杰", animal="", group="白日梦公司", roleDetail="戴面具上班的员工", followUp=""),
        "郭在江": dict(short="在江", aliasStd="郭在江", animal="", group="白日梦公司 · 研究部门", roleDetail="研究员，戴眼镜、脸上有痣", followUp=""),
        "布朗": dict(short="Braun", aliasStd="布朗", animal="", group="", roleDetail="能力强大的怪谈相关存在",
                   followUp="『深渊／Braun』篇章的核心角色，与主角有关键互动，读者人气极高。"),
    },
    "不出道就完蛋了": {
        "柳建佑": dict(short="建佑", aliasStd="柳建佑（魂穿后顶替朴炆旲的身份）", birthday="", bloodType="",
                    animal="", group="偶像股份公司 → TeSTAR", roleDetail="29岁公务员考生穿越者，占朴炆旲之身",
                    followUp="凭状态栏一路冲击出道，逐步揭开『成为朴炆旲』的谜团；第二、三季持续担任核心。"),
        "朴炆旲": dict(short="炆旲", aliasStd="朴炆旲", animal="", group="TeSTAR（出道后）", roleDetail="柳建佑所占身体的原主人，选秀练习生", followUp=""),
        "裴世珍": dict(short="世珍", aliasStd="裴世珍（又译裴世进）", animal="", group="TeSTAR", roleDetail="选秀实力派练习生", followUp=""),
        "李世珍": dict(short="世珍", aliasStd="李世振（이세진）", animal="", group="TeSTAR", roleDetail="选秀练习生", followUp=""),
        "金来彬": dict(short="来彬", aliasStd="金来彬", animal="", group="TeSTAR", roleDetail="选秀练习生，人气担当", followUp=""),
        "孙雅贤": dict(short="雅贤", aliasStd="孙雅贤（又译宣雅炫，선아현）", animal="", group="TeSTAR", roleDetail="选秀练习生", followUp=""),
    },
}

# 出道死新增：VITC 团重要角色（公开 Wiki 资料）+ TeSTAR 后续登场角色
NEW_CHARS = {
    "不出道就完蛋了": [
        dict(name="清丽", original="Cheongryeo / 청려", alias="青黎", role="重要角色", cv="",
             desc="LeTi 娱乐旗下顶级男团 VITC 的队长兼主舞。经历过无数次人生回溯，为打造最强团体反复改写成员选择，是贯穿主线幕后关键人物。",
             short="清丽", aliasStd="清丽（又译青黎）", animal="", group="VITC（队长 · 主舞）", roleDetail="VITC 队长 / 主舞，轮回者",
             followUp="以无数次回归改写选秀与团体格局，与柳建佑在后续剧情中多次交锋。",
             traits=["轮回者", "VITC队长", "幕后操盘", "主舞"], image=""),
        dict(name="彩律", original="Chaeyul / 채율", alias="", role="重要角色", cv="",
             desc="VITC 的中心（Center），团体人气与实力的核心之一。",
             short="彩律", aliasStd="彩律", animal="", group="VITC（Center）", roleDetail="VITC 中心位",
             followUp="VITC 历代 lineup 中的恒定成员。", traits=["VITC", "Center", "顶级偶像"], image=""),
        dict(name="信旿", original="Sinoh / 신오", alias="信晤", role="重要角色", cv="",
             desc="VITC 的主 Rapper，团体说唱担当。",
             short="信旿", aliasStd="信旿（又译信晤）", animal="", group="VITC（主 Rapper）", roleDetail="VITC 主 Rapper",
             followUp="VITC 固定成员之一。", traits=["VITC", "主Rapper"], image=""),
        dict(name="朱丹", original="Judan / 주단", alias="", role="重要角色", cv="",
             desc="VITC 的主唱兼忙内（老幺），年纪最小却唱功出众。",
             short="朱丹", aliasStd="朱丹", animal="", group="VITC（主唱 · 忙内）", roleDetail="VITC 主唱 / 忙内",
             followUp="早期曾被清丽排除在出道名单外，后在柳建佑劝说下回归。", traits=["VITC", "主唱", "忙内"], image=""),
        dict(name="비한", original="Bihan / 비한", alias="崔泰俊", role="重要角色", cv="",
             desc="VITC 前主唱，因在团体鼎盛期卷入刑事案件被起诉而退团。",
             short="비한", aliasStd="비한（Bihan，又译崔泰俊）", animal="", group="VITC（前主唱 · 已退团）", roleDetail="VITC 前主唱",
             followUp="退团后在选秀节目『Wise』以练习生身份再登场，最终被淘汰并彻底淡出。",
             traits=["VITC前主唱", "退团", "争议人物"], image=""),
    ],
}

# 通用简称：从中文名里取惯用短称（后 2-3 字 / 去除标点）
def auto_short(name):
    s = str(name or "").strip()
    s = s.replace("·", "").replace(" ", "")
    if not s:
        return ""
    return s[-2:] if len(s) > 3 else s


def enrich(c, deep=None, work_title=""):
    if deep is None:
        # 未深度补全的作品：只补有把握的结构化字段，生日/血型留空，不编造
        deep = {}
    c.setdefault("short", auto_short(c.get("name")))
    c.setdefault("aliasStd", c.get("alias") or "")
    c.setdefault("birthday", deep.get("birthday", ""))
    c.setdefault("bloodType", deep.get("bloodType", ""))
    c.setdefault("age", deep.get("age", ""))
    c.setdefault("animal", deep.get("animal", ""))
    c.setdefault("group", deep.get("group", ""))
    c.setdefault("roleDetail", deep.get("roleDetail", ""))
    c.setdefault("followUp", deep.get("followUp", ""))
    if deep.get("short"):
        c["short"] = deep["short"]
    if deep.get("aliasStd"):
        c["aliasStd"] = deep["aliasStd"]
    return c


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "data/unisearch-zh-pack.json"
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    stat_added = 0
    for e in data["entries"]:
        title = str(e.get("titleZh") or "").strip()
        deepmap = DEEP.get(title, {})
        chars = e.get("characters") or []
        known = {str(c.get("name") or "").strip() for c in chars}
        for c in chars:
            key = str(c.get("name") or "").strip()
            enrich(c, deepmap.get(key, {}), title)
        # 新增角色
        for nc in NEW_CHARS.get(title, []):
            if nc["name"] in known:
                continue
            enrich(nc, {}, title)
            chars.append(nc)
            stat_added += 1
        e["characters"] = chars
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(f"补全角色资料字段完成，新增角色 {stat_added} 个 -> {path}")


if __name__ == "__main__":
    main()

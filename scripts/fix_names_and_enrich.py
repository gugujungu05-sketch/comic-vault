# -*- coding: utf-8 -*-
"""
修正圈内通用译名 + 用公开可查资料补全角色细节。
原则：只写有可靠公开来源的真实信息；无来源字段留空，不编造。
"""
import json
import sys

# 角色级修正：按韩文原名/罗马音匹配（不依赖当前中文名，避免重复执行出错）
FIX = {
    # 宣雅炫：manhwaindex 官方角色页 "Also known as 宣雅炫"；中文圈通用译名即宣雅炫
    "seon ahyeon": {
        "name": "宣雅炫",
        "short": "雅炫",
        "aliasStd": "宣雅炫（又译孙雅贤，선아현）",
        "alias": "孙雅贤 / 天使 / 斑比 / 花鹿",
        "birthday": "5月7日",
        "animal": "花鹿（ Angel · Bambi · 麋鹿）",
        "group": "TeSTAR（主舞 · 门面）",
        "roleDetail": "TeSTAR 主舞兼门面，队内称『天使』",
        "desc": "TeSTAR 的主舞与门面。曾留学法国攻读芭蕾，因校园霸凌留下口吃与自卑，出道后成长为可靠温柔的偶像。生日 5 月 7 日，动物塑是花鹿，粉丝称其『天使』『斑比』。",
        "traits": ["TeSTAR主舞", "门面", "花鹿", "天使", "口吃克服"],
    },
    # 车尤金 Eugene Cha：TeSTAR 的 Center / 主舞 / Rapper，动物塑猫，生日 3月6日（namu wiki）
    "eugene cha": {
        "name": "车尤金",
        "short": "尤金",
        "aliasStd": "车尤金（又译车有珍，차유진）",
        "alias": "Eugene Ignacio Cha / Cha Kitty",
        "birthday": "3月6日",
        "bloodType": "B",
        "animal": "猫（Cha Kitty）",
        "group": "TeSTAR（Center · 主舞 · Rapper）",
        "roleDetail": "TeSTAR 中心位兼主舞、Rapper",
        "desc": "TeSTAR 的中心（Center）、主舞与 Rapper，美籍韩裔，能说英、韩、西三国语言。动物塑是猫，外号『Cha Kitty』，生日 3 月 6 日，血型 B。",
        "traits": ["TeSTAR", "Center", "主舞", "猫系"],
    },
}

KEY_FIELDS = ("name", "short", "aliasStd", "alias", "birthday", "bloodType", "animal",
              "group", "roleDetail", "desc", "traits")

# AniList 列出但数据包缺失的角色，用公开资料补全（namu wiki / anime-planet）
ADD = {
    "eugene cha": {
        "name": "车尤金", "original": "Eugene Cha / 차유진",
        "alias": "Eugene Ignacio Cha / Cha Kitty / 车有珍",
        "role": "主要角色", "cv": "", "short": "尤金",
        "aliasStd": "车尤金（又译车有珍，차유진）",
        "birthday": "3月6日", "bloodType": "B", "age": "", "animal": "猫（Cha Kitty）",
        "group": "TeSTAR（Center · 主舞 · Rapper）",
        "roleDetail": "TeSTAR 中心位兼主舞、Rapper",
        "desc": "TeSTAR 的中心（Center）、主舞与 Rapper，美籍韩裔，能说英、韩、西三国语言。动物塑是猫，外号『Cha Kitty』，生日 3 月 6 日，血型 B。",
        "traits": ["TeSTAR", "Center", "主舞", "猫系"],
        "followUp": "选秀最终以第 2 名出道，是 TeSTAR 舞台核心之一。",
        "image": "", "sourceUrl": "https://anilist.co/character/236094",
    },
    "cheong-u ryu": {
        "name": "柳清佑", "original": "Cheong-U Ryu / 류청우",
        "alias": "", "role": "主要角色", "cv": "", "short": "清佑",
        "aliasStd": "柳清佑（류청우）", "birthday": "", "bloodType": "", "age": "",
        "animal": "", "group": "TeSTAR",
        "roleDetail": "TeSTAR 成员", "desc": "TeSTAR 成员，选秀出道后随团活动。",
        "traits": ["TeSTAR", "偶像"], "followUp": "",
        "image": "", "sourceUrl": "https://anilist.co/character/",
    },
    "jae-hyeon shin": {
        "name": "申在贤", "original": "Jae-Hyeon Shin / 신재현",
        "alias": "", "role": "次要角色", "cv": "", "short": "在贤",
        "aliasStd": "申在贤（신재현）", "birthday": "", "bloodType": "", "age": "",
        "animal": "", "group": "", "roleDetail": "选秀练习生",
        "desc": "参加偶像选秀『偶像股份公司』的练习生。",
        "traits": ["练习生", "选秀"], "followUp": "",
        "image": "", "sourceUrl": "https://anilist.co/character/",
    },
}


def match_key(char):
    raw = " ".join(str(char.get(k, "")) for k in ("original", "name", "alias")).lower()
    return raw


def patch(path):
    data = json.load(open(path, encoding="utf-8"))
    changed = []
    added = []
    for entry in data.get("entries", []):
        if entry.get("titleZh") != "不出道就完蛋了":
            continue
        chars = entry.setdefault("characters", [])
        existing_raw = " || ".join(match_key(c) for c in chars)
        # 1) 修正已有角色译名/资料
        for c in chars:
            raw = match_key(c)
            for key, fields in FIX.items():
                if key in raw:
                    for f, v in fields.items():
                        if f in KEY_FIELDS:
                            c[f] = v
                    changed.append(c.get("name"))
                    break
        # 2) 补充缺失角色
        for key, fields in ADD.items():
            if key in existing_raw:
                continue
            chars.append(dict(fields))
            added.append(fields["name"])
    json.dump(data, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"[{path}] 修正 {len(changed)} 个角色: {changed}")
    print(f"[{path}] 新增 {len(added)} 个角色: {added}")


if __name__ == "__main__":
    for p in sys.argv[1:]:
        patch(p)

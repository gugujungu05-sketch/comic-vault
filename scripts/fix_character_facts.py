#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""角色资料纠错：只保留有据可查的事实，清除编造内容。
1) 裴世珍/李世珍 A-B 区分的因果写反了——按 TV Tropes/Bangumi 真实资料改正：
   裴世珍原名李世珍(Lee Sejin A)，为切断与犯罪父亲关系改随母姓「裴」；李世珍是 Lee Sejin B(大世珍)。
2) 移除所有角色的 followUp「后续登场」字段——多为无来源编造，用户明确「别瞎造」。
"""
import json, os

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COPIES = [
    os.path.join(BASE, 'server/unisearch-zh-pack.json'),
    os.path.join(BASE, 'data/unisearch-zh-pack.json'),
    os.path.join(BASE, 'desktop/host/server/unisearch-zh-pack.json'),
    os.path.join(BASE, 'desktop/release/linux-unpacked/resources/app.asar.unpacked/host/server/unisearch-zh-pack.json'),
]

# 修正后的真实简介（来源：TV Tropes Debut or Die / Bangumi 角色页 / MitsuHub）
BAE_DESC = (
    "TeSTAR 成员，选秀《Idol Inc.》（Relisted! Idol Incorporated）出道组的实力派。"
    "生日 2 月 7 日，身高 177cm，血型 O 型，队内动物意象是仓鼠。"
    "原名李世珍（Lee Sejin A）——因为父亲是罪犯，他改随母姓「裴」，而「裴世珍」原本是粉丝给他的昵称，改姓后正好沿用。"
    "故事里有两位李世珍：他是 A，另一位李世珍（Lee Sejin B）是唯一保留原姓的那个，外号「大世珍」。"
    "曾是童星，因家庭与经纪公司压榨一度停演；外表冷峻、实力稳定，随团出道后是 TeSTAR 歌声与舞台的中坚。"
)
LEE_DESC = (
    "TeSTAR 的主舞，选秀决赛第 6 名出道。生日 8 月 1 日，身高 187cm，是团里最高的成员，血型 O 型，队内动物意象是熊。"
    "故事里有两位李世珍：他是「李世珍 B」，另一位（Lee Sejin A）后来改随母姓成了裴世珍；"
    "他是唯一保留李世珍这个名字的人，队内为区分叫他「大世珍」（큰세진）。"
    "此前曾被 GY-ROP 在出道前刷下；人气与实力兼具，性格温和沉稳，是被大家依赖的兄长型角色。"
)

def fix(data):
    removed_followup = 0
    fixed_sejin = 0
    for entry in data.get('entries', []):
        for c in entry.get('characters', []):
            # 清除编造的「后续登场」
            if c.get('followUp'):
                c.pop('followUp', None)
                removed_followup += 1
            name = c.get('name', '')
            if name == '裴世珍':
                c['desc'] = BAE_DESC
                c['aliasStd'] = '裴世珍（原名李世珍 Lee Sejin A；又译裵世进）'
                c['alias'] = '裵世进（배세진 / Se-Jin Bae）；原名李世珍（이세진 / Lee Sejin）'
                fixed_sejin += 1
            elif name == '李世珍':
                c['desc'] = LEE_DESC
                c['aliasStd'] = '李世珍（又译李世振，이세진 / Lee Sejin B，外号大世珍）'
                c['alias'] = '李世振（이세진 / Se-Jin Lee）'
                fixed_sejin += 1
    return removed_followup, fixed_sejin

def main():
    first = COPIES[0]
    with open(first, encoding='utf-8') as f:
        data = json.load(f)
    removed, fixed = fix(data)
    print(f'清除 followUp 编造字段: {removed} 处；修正 Sejin 姓名由来: {fixed} 人')
    for path in COPIES:
        if not os.path.exists(path):
            print('跳过不存在:', path)
            continue
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        print('写入:', path)

if __name__ == '__main__':
    main()

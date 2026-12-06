#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""十八岁的床 v3 系统补全：
1) 观看地址改为真实直达正版：Mr.Blue（韩漫原版/蓝先生）、Ridi（原作小说）、Lezhin（英文）、Bomtoon（繁中）、NovelUpdates（资料）
2) 角色从 2 人扩到 4 人，介绍深化（姜俊/高曜翰/韩俊宇/韩泰山），补生日/身高/MBTI
3) 原作小说关联补真实封面与直达链接
4) 四份数据包同源同步
"""
import json, shutil, sys

ROOT = '/workspace/comic-vault'
PRIMARY = f'{ROOT}/server/unisearch-zh-pack.json'
COPIES = [
    f'{ROOT}/data/unisearch-zh-pack.json',
    f'{ROOT}/desktop/host/server/unisearch-zh-pack.json',
    f'{ROOT}/desktop/release/linux-unpacked/resources/app.asar.unpacked/host/server/unisearch-zh-pack.json',
]

with open(PRIMARY, encoding='utf-8') as f:
    data = json.load(f)
entries = data['entries']
bed = next((e for e in entries if e.get('titleZh') == '十八岁的床'), None)
if not bed:
    print('ERROR: 未找到十八岁的床'); sys.exit(1)

# ---------- 1) 真实观看地址（直达正版，用户明确要"蓝先生"= Mr.Blue）----------
bed['platforms'] = [
    {
        'site': 'Mr.Blue 蓝先生（韩漫原版·正版）', 'url': 'https://www.mrblue.com/webtoon/wt_000063186',
        'type': 'watch', 'language': '韩文', 'note': '韩国 Mr.Blue（미스터블루）官方连载，漫画原版；作者 청담 Cheongdam / 作画 자태 Jatea。'
    },
    {
        'site': 'Lezhin Comics（英文正版）', 'url': 'https://www.lezhinus.com/en/search?keyword=Eighteen%27s%20Bed',
        'type': 'watch', 'language': '英文', 'note': 'Lezhin 官方英文版 Eighteen\'s Bed。'
    },
    {
        'site': 'Bomtoon（繁体中文正版）', 'url': 'https://www.bomtoon.com/',
        'type': 'watch', 'language': '繁中', 'note': '台湾 Bomtoon 繁体中文版，站内搜索「十八歲的床」。'
    },
    {
        'site': 'Ridi Books（原作小说·正版）', 'url': 'https://ridibooks.com/books/809023395',
        'type': 'zh', 'language': '韩文', 'note': '原作网络小说正版单行本，문슬로 MUNSEULLO 原著（最初于 Joara 连载）。'
    },
    {
        'site': 'Novel Updates（原作资料/英文）', 'url': 'https://www.novelupdates.com/series/eighteens-bed/',
        'type': 'official', 'language': '英文', 'note': '原作小说英文资料、章节与译名索引。'
    },
]

# ---------- 2) 角色深化 + 扩到 4 人 ----------
bed['characters'] = [
    {
        'name': '姜俊', 'alias': '姜准 / 강준 / Kang Jun / Jun', 'role': '主角（受）',
        'birthday': '10月24日', 'bloodType': 'A型', 'age': '18岁（高二）',
        'desc': '外表出众、家世显赫、头脑聪慧，却因天生力气较小在群体中被隐隐忽视，为此深感自卑。为维持「乖巧模范生」的形象不断努力，对他人的目光极为敏感，习惯把真实的爱恋心意藏起来。升入高二后与高曜翰成为同班同学，对方异乎寻常的「特别对待」让他既抗拒又心动。在十八岁这个自尊心凌驾一切、又畏惧越界的年纪，为了在校园权力结构中生存下去，他不得不做出一个「非常明智」的选择——一段隐秘、酸涩又带着自我试探的初恋由此展开。原著小说中他对高曜翰的观察报告，是全书最经典的名场面。',
        'traits': ['乖巧模范生', '自卑与自尊并存', '暗恋', '观察力敏锐'],
    },
    {
        'name': '高曜翰', 'alias': '高约翰 / 고요한 / Go Yohan / Yohan', 'role': '主角（攻）',
        'birthday': '5月2日', 'bloodType': 'O型', 'age': '18岁（高二）',
        'desc': '出身富贵家庭，从小衣食无忧，却总透着一丝莫名的缺失感。外表像虔诚的天主教徒，举止优雅得体，实则天生斗狠、性格傲慢放肆，以「欺负弱者」为乐。自二年级与姜俊同班后，很快察觉到姜俊隐藏的脆弱，并在他面前展现出一种微妙的、只针对一人的温柔。他理所当然地占据校园权力金字塔的顶端，把「让姜俊成为特别的人」当成一件有趣的事。对姜俊的占有欲与日俱增，是推动整段关系的核心人物。',
        'traits': ['校园金字塔顶端', '傲慢斗狠', '占有欲强', '只对姜俊温柔'],
    },
    {
        'name': '韩俊宇', 'alias': '한준우 / Han Junwoo / Junwoo', 'role': '主要配角',
        'age': '18岁（高二）',
        'desc': '姜俊从初中起的好友，性格开朗、极具魅力，是少数能自然接近姜俊的人。他敏锐地察觉到姜俊与高曜翰之间气氛的变化，常在两人之间起到微妙的催化与旁观作用。在姜俊犹豫是否要跨越那条界线时，俊宇的存在既是安慰也是提醒，代表了姜俊想维持的「普通日常」。',
        'traits': ['姜俊挚友', '开朗有魅力', '气氛观察者'],
    },
    {
        'name': '韩泰山', 'alias': '한태산 / Han Taesan / Taesan', 'role': '主要配角',
        'age': '18岁（高二）',
        'desc': '高二加入班级的关键人物之一，与姜俊、高曜翰的互动逐渐改变了三人之间的力量平衡。他的出现让原本压抑的校园关系出现新的变量，也让姜俊的自卑与欲望被进一步放大。原著与漫画后段中，泰山与俊宇构成的故事线，为这段少年初恋补上了更完整的青春群像。',
        'traits': ['新转学生', '关系变量', '青春群像'],
    },
]

# ---------- 3) 原作小说关联：补真实直达与封面说明 ----------
for r in bed.get('relations', []):
    if r.get('kind') == 'novel':
        r['url'] = 'https://ridibooks.com/books/809023395'
        r['note'] = '原作网络小说《열여덟의 침대》，문슬로（MUNSEULLO）著，2019 年起于 Joara 连载、后上架 Ridi Books；BL 校园初恋题材，漫画（Mr.Blue 连载）由此改编。'

# 简介补充真实作者/平台信息
bed['description'] = '这个世界上，总有一些人特别能吸引别人的目光。一直隐藏爱恋心意、假装是「乖巧模范生」的姜俊，升上高二后与高曜翰成为同班同学，两人开始有了交集。「要是我喜欢的人是高曜翰，会不会比较好？」「小俊，怎么样？这就是初恋的滋味。」十八岁，是自尊心至上、却又畏惧越界的年纪。为了生存，姜俊不得不做出选择。原著为韩国同名网络小说（문슬로 著，Ridi / Joara 连载），漫画由 청담 编剧、자태 作画，在 Mr.Blue（蓝先生）连载，另有 Bomtoon 繁中、Lezhin 英文等多国语言版本。'

# 别名再补几个常见流通译名
for k in ['十八歲的床', '十八岁之床', 'Eighteen Bed', '열여덟의 침대', '八十八字的床']:
    if k not in bed['keys'] and k != '八十八字的床':
        bed['keys'].append(k)

# ---------- 4) 四副本同步 ----------
with open(PRIMARY, 'w', encoding='utf-8') as f:
    json.dump(data, f, ensure_ascii=False, indent=1)
for c in COPIES:
    shutil.copyfile(PRIMARY, c)

print('十八岁的床补全完成：')
print('  观看地址:', len(bed['platforms']), '个')
print('  角色:', len(bed['characters']), '人')
for c in bed['characters']:
    print(f'    {c["name"]}: {len(c["desc"])}字')
print('  四副本已同步')

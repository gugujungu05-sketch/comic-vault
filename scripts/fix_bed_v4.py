#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""十八岁的床 v4 事实纠正（用户强烈要求：不要再瞎编）：
1) 小说条目封面：relations[kind=novel].cover 用真实小说封面（NovelUpdates/CHIC NOVEL 版），
   消除"小说复用漫画封面"的 bug（universal-search.js 里 mainNovel.cover || hit.cover 会 fallback 到漫画封面）。
2) 四个角色介绍按真实剧情重写（来源：namu.wiki 角色条目 + 原作第一章中文译文 + 新浪BL指南 + 微信公众号剧情透）：
   - 姜俊：暗恋对象是韩俊宇（不是高曜翰！）；因力气小被排挤、自卑、维持模范生人设。
   - 韩俊宇：姜俊的单恋对象，家境好、打架厉害、面容英俊成熟；私生活混乱（初中起和女生交往、夜店一夜情），
     是彻头彻尾的混混/渣男；喜欢新转学生韩泰山，求而不得就狠狠折磨霸凌韩泰山；后来自己也被霸凌、被高曜翰 K.O.。
   - 高曜翰：富贵人家、自称虔诚天主教徒实则傲慢斗狠，以欺负弱者为乐，占据校园金字塔顶端；
     二年级起缠上姜俊、对他特别对待；最终 K.O. 韩俊宇。
   - 韩泰山：新转学生，身材娇小、长相柔和，家境普通、原本爱安静读书；被韩俊宇盯上并霸凌，
     后变得口吃（…）；姜俊出于算计帮他。
3) 角色关系按真实关系重写（原先"初中好友/故事线搭档/同班同学"全错）。
4) 角色图：当前网络拿不到可靠的官方单人角色图，绝不瞎配（避免用 AI 生成脸或错图冒充）。
   仅在能拿到真实单人图时注入；本脚本不写 image，保持诚实空缺。
"""
import json, base64, shutil, sys
from pathlib import Path

ROOT = Path('/workspace/comic-vault')
PRIMARY = ROOT / 'server' / 'unisearch-zh-pack.json'
COPIES = [
    ROOT / 'data' / 'unisearch-zh-pack.json',
    ROOT / 'desktop' / 'host' / 'server' / 'unisearch-zh-pack.json',
    ROOT / 'desktop' / 'host' / 'data' / 'unisearch-zh-pack.json',
    ROOT / 'desktop' / 'release' / 'linux-unpacked' / 'resources' / 'app.asar.unpacked' / 'host' / 'server' / 'unisearch-zh-pack.json',
]
NOVEL_COVER = Path('/tmp/e18/novel.jpg')

with open(PRIMARY, encoding='utf-8') as f:
    data = json.load(f)
bed = next((e for e in data['entries'] if e.get('titleZh') == '十八岁的床'), None)
if not bed:
    print('ERROR: 未找到十八岁的床'); sys.exit(1)

# ---------- 1) 真实小说封面（base64 内嵌，四副本同源，不依赖外链） ----------
novel_b64 = None
if NOVEL_COVER.exists():
    raw = NOVEL_COVER.read_bytes()
    novel_b64 = 'data:image/jpeg;base64,' + base64.b64encode(raw).decode()
    print(f'小说封面已读取: {len(raw)} 字节 -> base64 {len(novel_b64)}')
else:
    print('WARN: 未找到小说封面文件，跳过封面修复')

for r in bed.get('relations', []):
    if r.get('kind') == 'novel':
        r['cover'] = novel_b64 or r.get('cover', '')
        r['note'] = ('原作网络小说《열여덟의 침대》，문슬로（MUNSEULLO）著，'
                     '2016 年起于 Joara 连载、后上架 Ridi Books / CHIC NOVEL 出版单行本；'
                     'BL 校园题材。封面为 CHIC NOVEL 小说版官方封面，与 Mr.Blue 漫画封面不同。'
                     '漫画由 청담 编剧、자태 作画，在 Mr.Blue 连载。')

# ---------- 2) 角色介绍按真实剧情重写 ----------
bed['characters'] = [
    {
        'name': '姜俊', 'alias': '姜准 / 강준 / Kang Jun / Jun', 'role': '主角（受）',
        'birthday': '10月24日', 'bloodType': 'A型', 'age': '18岁（高二）',
        'desc': '外表出众、家世显赫、头脑聪明，却因天生力气小，在群体里被隐隐排挤，为此深深自卑。'
                '为了维持「乖巧模范生姜俊」的人设，他对别人的目光极度敏感，凡事都精于算计，把真实心意藏得死死的。'
                '他从一年级起就暗恋同班同学韩俊宇——是韩俊宇那双浅棕色的眼睛和独特气质把他牢牢勾住，'
                '他主动接近、成为韩俊宇的「朋友」，这份单恋从始至终没能说出口。'
                '升上高二后与高曜翰同班，高曜翰察觉到他的秘密，开始「特别对待」他。'
                '十八岁是自尊心凌驾一切、又畏惧越界的年纪，为了在校园的权力结构里活下去，姜俊做出了一个「非常明智」的选择。'
                '他嘴上总说自己是个坏人，实际上会第一个主动和被排挤的韩泰山说话、也在韩泰山求救时伸手帮他。',
        'traits': ['乖巧模范生', '自卑与自尊并存', '暗恋韩俊宇', '精于算计', '外冷内善'],
    },
    {
        'name': '高曜翰', 'alias': '高约翰 / 高耀汉 / 고요한 / Go Yohan / Yohan', 'role': '主角（攻）',
        'birthday': '5月2日', 'bloodType': 'O型', 'age': '18岁（高二）',
        'desc': '出身富贵家庭，从小不缺什么，却总透着一股说不清的缺失感，被形容为「绚烂的忧郁」、像蛇一样冷。'
                '他嘴上自称虔诚的天主教徒，实际上是个天生斗狠、傲慢放肆的狠角色，'
                '名言是「欺负别人比被欺负有趣多了」，成绩却一直很好。'
                '二年级和姜俊同班后，他看出姜俊藏着的脆弱，对这个「模范生」生出兴趣，'
                '在对方面前展现出一种只给一人的、微妙的温柔，一步步把姜俊拉进自己的世界。'
                '他理所当然地坐上校园权力金字塔的顶端，还把单恋韩俊宇的姜俊从韩俊宇手里抢了过来，'
                '最终 K.O. 了霸凌者韩俊宇。原著结局里，他为保护姜俊手指残疾、后背留下大片伤疤。',
        'traits': ['校园金字塔顶端', '傲慢斗狠', '占有欲强', '只对姜俊温柔', '混世魔王攻'],
    },
    {
        'name': '韩俊宇', 'alias': '한준우 / Han Junwoo / Junwoo', 'role': '关键配角（姜俊的单恋对象 · 霸凌者）',
        'age': '18岁（高二）',
        'desc': '姜俊从初中起的同班同学，也是姜俊一直说不出口的单恋对象。'
                '家里有钱、打架从没输过、长相英俊成熟——高中生年纪看着却像二十多岁。'
                '但他是个不折不扣的混混（양아치）：学生不该干的事样样都来，对读书毫无兴趣，'
                '从初三起就和女生交往、逛夜店、一夜情，把姜俊当「朋友」随意使唤（让他帮忙圆谎、替自己还债）。'
                '新转学生韩泰山出现后，他迷上了对方，求而不得就变本加厉地折磨、霸凌韩泰山，'
                '甚至为了韩泰山动手打姜俊。姜俊越陷越深，他的态度却始终暧昧又残忍。'
                '可他也不是永远站在顶端——后来他自己成了全班的霸凌对象，最后被高曜翰 K.O.。'
                '用读者的话说：姜俊看他那张脸一直换女伴，实在不值得，就是个渣男。',
        'traits': ['姜俊单恋对象', '混混/渣男', '私生活混乱', '霸凌韩泰山', '外表成熟英俊', '后被反噬'],
    },
    {
        'name': '韩泰山', 'alias': '한태산 / Han Taesan / Taesan', 'role': '主要配角（被霸凌的转学生）',
        'age': '18岁（高二）',
        'desc': '高二才转到班上的新同学，身材娇小、长相柔和，和家境富裕的其他人不同，他家境普通。'
                '本来只是个爱安静读书的平凡高中生，却从某个时候起被韩俊宇盯上，'
                '遭到对方明目张胆的骚扰和霸凌，受了不少伤，后来变得口吃（…）。'
                '讽刺的是，喜欢着韩俊宇的姜俊本该讨厌这个抢走韩俊宇注意力的人，'
                '却第一个主动和他说话、还在他求救时出手帮他——虽然这份帮忙带着精心的算计。'
                '他和韩俊宇那条线，把这段少年初恋里最灰暗的校园霸凌现实补完整了。',
        'traits': ['新转学生', '家境普通', '安静爱读书', '被韩俊宇霸凌', '口吃', '受姜俊暗中帮助'],
    },
]

# ---------- 3) 角色关系按真实剧情重写 ----------
bed['charRelations'] = [
    {'a': '姜俊', 'b': '韩俊宇', 'label': '姜俊单恋 · 从初中起的「朋友」', 'type': 'romance'},
    {'a': '韩俊宇', 'b': '韩泰山', 'label': '迷恋却求而不得 · 霸凌', 'type': 'rival'},
    {'a': '高曜翰', 'b': '姜俊', 'label': '特别对待 · 从韩俊宇手里抢走', 'type': 'romance'},
    {'a': '高曜翰', 'b': '韩俊宇', 'label': 'K.O. · 情敌/权力更替', 'type': 'rival'},
    {'a': '姜俊', 'b': '韩泰山', 'label': '暗中被帮助 · 带着算计', 'type': 'other'},
    {'a': '韩俊宇', 'b': '姜俊', 'label': '使唤姜俊圆谎还债 · 玩弄', 'type': 'other'},
]

# ---------- 4) 四副本同步 ----------
with open(PRIMARY, 'w', encoding='utf-8') as f:
    json.dump(data, f, ensure_ascii=False, indent=1)
for c in COPIES:
    if c.exists():
        shutil.copyfile(PRIMARY, c)
        print('同步:', c)
    else:
        print('跳过(不存在):', c)

print('\n修复完成：')
print('  小说封面:', '已写入' if novel_b64 else '未写入')
for c in bed['characters']:
    print(f'  {c["name"]}: {len(c["desc"])}字')
print('  关系数:', len(bed['charRelations']))

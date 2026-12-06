#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v2 中文数据包系统补全：
1) 十八岁的床：内嵌真实封面 + 补别名 + 补原作小说关联（小说分类不再空白）
2) 出道死短角色（彩律/信旿/朱丹/비한/清丽）按 NamuWiki 真实资料扩写
3) 四份数据包同源同步
"""
import base64, json, shutil, sys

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
by_title = {e.get('titleZh'): e for e in entries}

# ---------- 1) 十八岁的床：真实封面 + 别名 + 原作小说 ----------
bed = by_title.get('十八岁的床')
if not bed:
    print('ERROR: 未找到十八岁的床'); sys.exit(1)

with open('/tmp/cvimg/bed.jpg', 'rb') as f:
    bed['cover'] = 'data:image/jpeg;base64,' + base64.b64encode(f.read()).decode()

# 补更多通用/台版/流通译名别名
extra_keys = [
    '十八岁的床 BL', '十八歲的床 BL', '18歲的床', '十八岁的床漫画', '十八岁的床小说',
    'Eighteen Bed', 'Eighteen\'s Bed 十八岁的床', 'The Bed of Eighteen', '열여덟의 침대 웹툰',
    '十扒岁的床', '十八岁之床', '18岁之床',
]
for k in extra_keys:
    if k not in bed['keys']:
        bed['keys'].append(k)

# 补原作小说关联：让「小说」分类也能产出真实小说条目
if not any((r.get('kind') == 'novel') for r in bed.get('relations', [])):
    bed.setdefault('relations', []).append({
        'title': '十八岁的床（原作小说）',
        'displayTitle': '十八岁的床（原作小说）',
        'relation': '原作',
        'kind': 'novel',
        'note': '韩国同名网络小说，MUNSEULLO（문슬로）原著，Ridi / Joara 连载；BL 校园初恋题材，漫画由此改编。',
        'url': 'https://search.ridibooks.com/search?query=열여덟의 침대',
        'cover': '',
    })

# ---------- 2) 出道死短角色按真实资料扩写（NamuWiki / 萌娘百科）----------
DD = by_title.get('不出道就完蛋了')
if not DD:
    print('ERROR: 未找到出道死'); sys.exit(1)

enrich = {
    '彩律': (
        'VTIC（维特团）的中心（Center）与领舞，本名 진채율（Jin Chaeyul，陈彩律），生日 4 月 10 日，'
        '血型 O 型，家中有一名姐姐。从普通高中转入韩国艺术高中并毕业，现属 LeTi Entertainment 旗下。'
        '座右铭「忧虑短暂，感恩长久」，爱好露营与制作氛围灯，特长是吹口哨模仿麻雀叫声，MBTI 为 ESFP。'
        '官方状态窗能力：歌唱 C+（成长后 B+）、舞蹈 B（A）、外貌 A-（A+）、才艺 S-（S+）、'
        '特技「马戏团」A——因为他坚信「杂技就该有趣」，舞台适应力因此获得 +150% 加成。'
        '作为站在舞台正中央的门面，他以杂技型表演和旺盛的综艺感撑起团体的视觉焦点，'
        '与队长清丽共同构成 VTIC 顶级男团的双核心。说话带着前辈式的随意，'
        '常把后辈朴炆旲随口喊成「建佑呀」，转头又改口「月亮哥」，是团里公认的气氛制造机。'
    ),
    '信旿': (
        'VTIC（维特团）的主说唱担当，本名 오유신（Oh Yoo-shin，吴有信），中文圈又译「信晤」。'
        '与彩律、비한同龄，比队长清丽小一岁，是清丽在无数次人生回溯中反复确认下来的成员班底之一。'
        '负责团内几乎全部说唱段落，以强劲的节奏感、低沉声线和压迫性的舞台气场著称，'
        '是 VTIC 音乐风格中不可或缺的硬核元素。在 VTIC 与 TeSTAR 的正面对决中，'
        '他与彩律组成舞台锋线，多次用说唱环节压制对手；其自信甚至略带挑衅的台风，'
        '与彩律的综艺感形成互补。虽然戏份不及队长清丽，但作为顶级男团的固定主 rapper，'
        '他在每次回归的曲目里都承担奠定全曲气质的关键角色，是被读者反复提及的稳定输出点。'
    ),
    '朱丹': (
        'VTIC（维特团）的主唱兼老幺（忙内），本名 정우단（Jeong Woo-dan，郑宇丹）。'
        '年纪虽是团里最小，却拥有稳定而清亮的嗓音，是 VTIC 高音段落与情感主线的核心承担者。'
        '作为被清丽在无数次轮回中亲自挑中的成员，他从练习生时期就被按「顶级男团主唱」的标准打磨，'
        '既要在队长清丽的严苛要求下保持状态，也要在彩律、信旿等个性强烈的哥哥们中间找到自己的位置。'
        '作为忙内，他一面被成员们照顾、调侃，一面用一次次无可挑剔的现场证明自己并非靠关系上位。'
        '在 VTIC 与后辈团体 TeSTAR 的竞争叙事里，他与裴世珍、宣雅炫等主唱的对位，'
        '是粉丝讨论热度最高的话题之一。'
    ),
    '비한': (
        'VTIC（维特团）前主唱，本名 최태준（Choi Tae-jun，崔泰俊），比队长清丽小一岁，与彩律、信旿同龄。'
        '他并非靠天赋入选，而是清丽在无数次人生回溯中筛出的「唱得还行、年轻、听话」的人选——'
        '练习生第三年舞蹈仅 C+、声乐 A-，能力在团里垫底，却被硬捧到主唱位置。'
        '在团体人气最巅峰时，他因卷入刑事案件被起诉，引爆巨大丑闻后被踢出 VTIC。'
        '退团后其社交账号彻底注销、本人再无目击消息，朴炆旲据此判断这是清丽又一次「重启改命」的手笔。'
        '粉丝评价长期刻薄：「明明没实力却霸着主唱位」「被雪藏还要别人收拾烂摊子」。'
        '他后来以 LeTi 练习生身份在某期真人秀重新出现，却始终缺乏斗志、性格有问题，'
        '在生存赛阶段被柳建佑、柳清佑兄弟在实力和策略上双双击败而淘汰。'
        '淘汰后随即又爆出未成年饮酒吸烟视频，彻底身败名裂。他脑子不笨，但自尊心极强、以自我为中心、'
        '对他人判断力低下，被读者讥为「蔡瑞潭第二」，成为贯穿后期剧情的反面参照。'
    ),
    '清丽': (
        'VTIC（维特团）的队长兼主舞，本名申在贤（신재현 / Shin Jae-hyun），'
        '「青黎／清丽」是其舞台艺名，生日 11 月 27 日，比朴炆旲约大四岁。'
        '他是贯穿全书主线的轮回者，经历过无数次人生回溯，为打造「最强团体」反复改写成员选择——'
        '被他选中的人未必天赋最高，却一定「可控」。他的精神世界高度扭曲：遇事只推自己认为最有效率的解法，'
        '因为太习惯「重启只有好处」，其判断常常难以被当作普世价值接受；'
        '本想帮自己的行为，往往反过来刺伤朴炆旲和读者。'
        '朴炆旲手机里对他的备注，从第 170 章起由「VTIC 清丽前辈」改成了「VTIC 清女前辈」，'
        '许多读者干脆叫他「申清丽」。巧合的是，他频频出现在周五更新的章节（176、276、322、449 等），'
        '被戏称「周五男人」——作者白德洙最擅长在周末前断在最扣人心弦的地方。'
        '从第 541 章起揭示他已重启超过一百次，且仍清楚记得自己第一次登台的舞台。'
        '讽刺的是，身为网文里的轮回者，他对 webtoon、轻小说、网络社区等亚文化毫无兴趣，被读者笑称「麻瓜」。'
        '他还以语言学生身份入伍，被派往板门店 JSA 警备营。作为塑造极成功的配角，'
        '大量读者把 VTIC 或清丽本人列为本命；作品后半段 VTIC 与 TeSTAR 直接竞争时，'
        '评论区甚至掀起「为什么没有 VTIC 内容」的呼声。'
    ),
}

for c in DD['characters']:
    name = c.get('name')
    if name in enrich:
        old = len(c.get('desc', ''))
        c['desc'] = enrich[name]
        print(f'  扩写 {name}: {old} -> {len(c["desc"])} 字')

# 补译名别名：彩律/信晤/朱丹/비한 的常用别名进入检索键
alias_add = {
    '彩律': '彩律（채율 / Chae Yul，本名 진채율）',
    '信旿': '信晤 / 申悟（신오 / Sinoh，本名 오유신）',
    '朱丹': '朱丹（주단 / Judan，本名 정우단）',
    '비한': '비한（Bihan，崔泰俊 / 최태준）',
}
for c in DD['characters']:
    if c.get('name') in alias_add:
        c['alias'] = alias_add[c['name']]

# ---------- 写回 + 同步 ----------
with open(PRIMARY, 'w', encoding='utf-8') as f:
    json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
for cp in COPIES:
    shutil.copyfile(PRIMARY, cp)
print('已同步四份数据包')
print('十八岁的床 cover:', len(bed['cover']), '字节; relations:', len(bed['relations']))

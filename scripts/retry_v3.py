#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v3 增量重试：用多语言别名（罗马音/英文）重搜 AniList，补回中文名搜不到的条目。"""
import json, sys, os, time, importlib.util
sys.path.insert(0, '/workspace/comic-vault/scripts')
import anilist_direct as A
_spec = importlib.util.spec_from_file_location('V3', '/workspace/comic-vault/scripts/build-acgn-v3.py')
V3 = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(V3)
B = V3.B

# 中文名 → AniList 可识别的检索词（罗马音/英文/原名）
ALIAS = {
    '葬送的芙莉莲':'Sousou no Frieren', '电锯人':'Chainsaw Man', '东京喰种':'Tokyo Ghoul',
    '蓝色监狱':'Blue Lock', '孤独摇滚':'Bocchi the Rock', '迷宫饭':'Dungeon Meshi',
    '我推的孩子':'Oshi no Ko', '紫罗兰永恒花园':'Violet Evergarden',
    'Re:从零开始的异世界生活':'Re:Zero', '药屋少女的呢喃':'The Apothecary Diaries',
    '进击的巨人':'Attack on Titan', '鬼灭之刃':'Demon Slayer', '咒术回战':'Jujutsu Kaisen',
    '间谍过家家':'Spy x Family', '名侦探柯南':'Detective Conan', '死神':'Bleach',
    '火影忍者':'Naruto', '海贼王':'One Piece', '一拳超人':'One Punch Man',
    '辉夜大小姐想让我告白':'Kaguya-sama', '我的英雄学院':'My Hero Academia',
    '王者天下':'Kingdom', '链锯人':'Chainsaw Man',
    '我独自升级':'Solo Leveling', '某天成为公主':'The Princess Days',
    '女神降临':'True Beauty', '神之塔':'Tower of God', '看脸时代':'Lookism',
    '公爵的契约婚姻':'The Contractual Marriage of the Duke',
    '大贵族':'Noblesse', '高校之神':'The God of High School',
    '我的ID是江南美人':'My ID is Gangnam Beauty', '恶女是绅士':'Villainess is a Gentleman',
    '我的妻子是鬼魂':'My Wife is a Ghost', '僵尸传说':'Zombie Legend',
    '我的女儿是超人':'My Daughter is a Superhero',
    '蝙蝠侠':'Batman', '蜘蛛侠':'Spider-Man', '钢铁侠':'Iron Man', '美国队长':'Captain America',
    '复仇者联盟':'The Avengers', 'X战警':'X-Men', '神奇女侠':'Wonder Woman',
    '闪电侠':'The Flash', '绿箭侠':'Green Arrow', '死侍':'Deadpool', '金刚狼':'Wolverine',
    '小丑':'Joker', '行尸走肉':'The Walking Dead',
    '无敌少侠':'Invincible', '黑袍纠察队':'The Boys', 'V字仇杀队':'V for Vendetta',
    '守望者':'Watchmen', '地狱男爵':'Hellboy', '美国众神':'American Gods',
    '哥布林杀手':'Goblin Slayer', '约会大作战':'Date A Live',
    '某科学的超电磁炮':'A Certain Scientific Railgun', '灼眼的夏娜':'Shakugan no Shana',
    '魔法禁书目录':'A Certain Magical Index', '凉宫春日的忧郁':'The Melancholy of Haruhi Suzumiya',
    '精灵使的剑舞':'Blade Dance of the Elementalers',
    '全知读者视角':'Omniscient Reader', '地球上线':'Earth Online',
    '庆余年':'Joy of Life', '雪中悍刀行':'Snow Eagle Lord', '绝世唐门':'Douluo Dalu 2',
    '一人之下':'Under One Person', '狐妖小红娘':'Fox Spirit Matchmaker',
    '魔道祖师':'Mo Dao Zu Shi', '天官赐福':'Heaven Official Blessing',
    '斗罗大陆':'Douluo Dalu', '斗破苍穹':'Battle Through the Heavens',
    '完美世界':'Perfect World', '吞噬星空':'Swallowed Star',
    '画江湖之不良人':'The Legend of Bad Women', '秦时明月':'Qin’s Moon',
    '刺客伍六七':'Scissor Seven', '镇魂街':'Rakshasa Street', '少年歌行':'Hero Is Back',
    '凡人修仙传':'A Record of Mortal’s Journey to Immortality', '灵笼':'Ling Cage',
    '诡秘之主':'Lord of Mysteries', '三体':'The Three-Body Problem',
    '大鱼海棠':'Big Fish & Begonia', '白蛇：缘起':'White Snake',
    '哪吒之魔童降世':'Ne Zha', '非人哉':'Non-Human Half', '时光代理人':'Link Click',
}

D = B.OUT + '/acgn-library.json'
lib = json.load(open(D, encoding='utf-8'))
records = lib['档案']

def has(r): return bool(r.get('角色子档案'))

missing = [r for r in records if not has(r)]
print('待重试:', len(missing), flush=True)

fixed = 0
for i, r in enumerate(missing, 1):
    q = r['检索词']
    # 尝试别名 + 原名
    queries = [ALIAS.get(q, ''), q]
    new = None
    for alt in queries:
        if not alt: continue
        item = (r['品类'], alt, '', r.get('备注',''))
        cand = V3.build_one(item)
        if cand.get('角色子档案'):
            # 用原中文检索词作为主标题优先（保留中文）
            if q in ALIAS and cand.get('主标题'):
                cand['检索词'] = q
            new = cand; break
    if new:
        new.pop('_ok', None)
        r.clear(); r.update(new); fixed += 1
    if i % 10 == 0: print('  进度 %d/%d 补 %d' % (i, len(missing), fixed), flush=True)

ok_all = [r for r in records if has(r)]
bad_all = [r for r in records if not has(r)]
yes = [r for r in ok_all if r['简中正版判定'].get('key') == 'yes']
no_other = [r for r in ok_all if r['简中正版判定'].get('key') in ('no','other')]
none_all = [r for r in ok_all if r['简中正版判定'].get('key') in ('none','unknown')]
lib['统计'] = {'档案数':len(records),'成功':len(ok_all),'检索缺失':len(bad_all),
               '有简体正版':len(yes),'无简体正版有其他正版':len(no_other),'暂未查到任何正版':len(none_all),
               '有日配声优角色':sum(1 for r in ok_all for c in r.get('角色子档案',[]) if c.get('voiceActors'))}
lib['生成时间'] = time.strftime('%Y-%m-%d %H:%M:%S')
json.dump(lib, open(D,'w',encoding='utf-8'), ensure_ascii=False, indent=2)

missing_list = [{'品类':r['品类'],'作品':r.get('主标题') or r['检索词'],'缺失项':r.get('缺失标记') or []}
                for r in records if r.get('缺失标记')]
review = []
for r in records:
    t = r.get('主标题') or ''
    if any(k in t for k in ['第二季','第三季','～蛇足篇～',' 1',' 01']) or t.endswith('篇'):
        review.append({'类型':'同名/分卷条目','作品':t,'问题':'标题含季号/卷号','建议':'人工确认是否合并'})
json.dump({'缺失清单':missing_list,'暂无简体正版清单':[
    {'品类':r['品类'],'作品':r.get('主标题') or r['检索词'],'判定':r['简中正版判定'].get('label'),
     '其他正版':r['简中正版判定'].get('sites') or []} for r in ok_all if r['简中正版判定'].get('key') != 'yes'],
    '待人工复核':review}, open(B.OUT+'/reports.json','w',encoding='utf-8'), ensure_ascii=False, indent=2)
print('完成：补回 %d，最终 %d/%d' % (fixed, len(ok_all), len(records)))
print('统计:', lib['统计'])

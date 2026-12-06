#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ACGN 资料库最终构建器（本地中文包优先 + AniList 直连兜底 + MAL/VNDB 补角色）。
核心原则：中文优先、真实数据、不瞎编。
- 内置中文包/AniList 本地详情：中文角色名+中文简介+正版判定（用户手工校正数据得到保留）
- AniList GraphQL 直连：本地无角色/失败时兜底，用 i18n 词典中文化角色名
- MAL：动画日配声优兜底；VNDB：视觉小说独立存放
"""
import json, urllib.request, urllib.parse, ssl, concurrent.futures, os, time, re, sys, importlib.util
sys.path.insert(0, '/workspace/comic-vault/scripts')
import anilist_direct as A
_spec = importlib.util.spec_from_file_location('B', '/workspace/comic-vault/scripts/build-acgn-library.py')
B = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(B)

ROOT = '/workspace/comic-vault'; OUT = ROOT + '/data'
PICKS = B.PICKS  # 复用扩充后的 161 部清单
I18N = {}
try: I18N = json.load(open(OUT+'/unisearch-i18n-v2.json', encoding='utf-8'))
except Exception: pass
PACK = B.PACK_MAP
KANA = re.compile(r'[\u3040-\u30ff\uac00-\ud7af]')
CJK = re.compile(r'[\u4e00-\u9fff\uf900-\ufaff]')

# 中文名 → AniList 可识别检索词（本地失败时兜底用）
ALIAS = {
    '葬送的芙莉莲':'Sousou no Frieren','电锯人':'Chainsaw Man','东京喰种':'Tokyo Ghoul',
    '蓝色监狱':'Blue Lock','迷宫饭':'Dungeon Meshi','我推的孩子':'Oshi no Ko',
    '紫罗兰永恒花园':'Violet Evergarden','Re:从零开始的异世界生活':'Re:Zero',
    '药屋少女的呢喃':'The Apothecary Diaries','进击的巨人':'Attack on Titan',
    '鬼灭之刃':'Demon Slayer','咒术回战':'Jujutsu Kaisen','间谍过家家':'Spy x Family',
    '名侦探柯南':'Detective Conan','死神':'Bleach','火影忍者':'Naruto','海贼王':'One Piece',
    '一拳超人':'One Punch Man','辉夜大小姐想让我告白':'Kaguya-sama','我的英雄学院':'My Hero Academia',
    '王者天下':'Kingdom','链锯人':'Chainsaw Man','我独自升级':'Solo Leveling',
    '某天成为公主':'The Princess Days','女神降临':'True Beauty','神之塔':'Tower of God',
    '看脸时代':'Lookism','大贵族':'Noblesse','高校之神':'The God of High School',
    '蝙蝠侠':'Batman','蜘蛛侠':'Spider-Man','钢铁侠':'Iron Man','美国队长':'Captain America',
    '复仇者联盟':'The Avengers','X战警':'X-Men','神奇女侠':'Wonder Woman','闪电侠':'The Flash',
    '绿箭侠':'Green Arrow','死侍':'Deadpool','金刚狼':'Wolverine','行尸走肉':'The Walking Dead',
    '无敌少侠':'Invincible','黑袍纠察队':'The Boys','V字仇杀队':'V for Vendetta',
    '守望者':'Watchmen','地狱男爵':'Hellboy','美国众神':'American Gods',
    '哥布林杀手':'Goblin Slayer','约会大作战':'Date A Live',
    '某科学的超电磁炮':'A Certain Scientific Railgun','灼眼的夏娜':'Shakugan no Shana',
    '魔法禁书目录':'A Certain Magical Index','精灵使的剑舞':'Blade Dance of the Elementalers',
    '全知读者视角':'Omniscient Reader','地球上线':'Earth Online',
    '庆余年':'Joy of Life','雪中悍刀行':'Snow Eagle Lord','绝世唐门':'Douluo Dalu 2',
    '一人之下':'Under One Person','狐妖小红娘':'Fox Spirit Matchmaker','魔道祖师':'Mo Dao Zu Shi',
    '天官赐福':'Heaven Official Blessing','斗罗大陆':'Douluo Dalu','斗破苍穹':'Battle Through the Heavens',
    '完美世界':'Perfect World','吞噬星空':'Swallowed Star','刺客伍六七':'Scissor Seven',
    '镇魂街':'Rakshasa Street','凡人修仙传':'A Record of Mortal Journey to Immortality',
    '诡秘之主':'Lord of Mysteries','三体':'The Three-Body Problem',
    '大鱼海棠':'Big Fish and Begonia','哪吒之魔童降世':'Ne Zha','时光代理人':'Link Click',
}

def zh_name(name, name_original, meta):
    key = name_original or name or ''
    if meta and key in meta: return meta[key]
    for cand in (name_original, name):
        if cand and CJK.search(cand) and not KANA.search(cand): return cand
    return name or name_original or ''

def from_local(item):
    """用本地聚合 API（含中文包）构建档案。返回 rec 或 None。"""
    cat, q, prefer, note = item
    results = B.search(q)
    best = B.pick_best(results, q, prefer)
    if not best: return None
    d = B.detail(best.get('id') or '')
    if not d: return None
    chars = d.get('characters') or []
    if not chars: return None   # 无角色 → 交给 AniList 直连兜底
    links = [l for l in (d.get('links') or []) if B.is_official_link(l)]
    ss = d.get('simplifiedStatus') or {'key':'none','label':'⚠️暂未查到任何正版链路','sites':[]}
    titles = d.get('titles') or {}
    subtitle = str(d.get('subtitle') or '')
    pack_kind, pack_original = (subtitle.split(' · ',1) if ' · ' in subtitle else ('',''))
    native = d.get('nativeTitle') or titles.get('native') or pack_original or ''
    english = d.get('englishTitle') or titles.get('english') or ''
    romaji = titles.get('romaji') or ''
    pack = PACK.get(d.get('chineseTitle') or d.get('title') or '', {})
    native = native or pack.get('original') or ''
    author = d.get('authorZh') or (d.get('author') if isinstance(d.get('author'),str) else '') or pack.get('author') or ''
    artist = d.get('artistZh') or (d.get('artist') if isinstance(d.get('artist'),str) else '') or pack.get('artist') or ''
    sources = [d.get('source') or best.get('source','')] + (['内置中文数据包'] if d.get('zhPack') else [])
    # MAL 动画声优补全
    if cat in ('动画','美漫') and d.get('category') in ('anime', None):
        from mal_scrape import enrich
        mal_chars, _ = enrich([d.get('englishTitle') or '', d.get('title') or '', titles.get('romaji') or '', d.get('nativeTitle') or ''], 'anime', 22)
        if mal_chars:
            chars, _ = B.merge_mal_chars(chars, mal_chars)
            if 'MAL(角色+日配声优)' not in sources: sources.append('MAL(角色+日配声优)')
    missing = []
    if not links: missing.append('无正版阅览链接')
    if ss.get('key') in ('none','unknown'): missing.append('无简体正版')
    if not native: missing.append('缺日文/韩文原名')
    if not english: missing.append('缺英文标题')
    return {
        '品类':cat,'检索词':q,'备注':note,'主标题':d.get('chineseTitle') or d.get('title'),
        '别名库':{'日文原名':native,'英文标题':english,'罗马音':romaji,
                 '台版译名':titles.get('chinese') if titles.get('lang')=='zh-TW' else '',
                 '圈内俗称':' / '.join((d.get('synonyms') or [])[:6])},
        '作品类型':d.get('formatZh') or d.get('category') or d.get('kind') or pack_kind or '',
        '作者':author,'作画':artist,
        '制作组':' / '.join([s.get('name','') for s in (d.get('studios') or []) if isinstance(s,dict)]) or '',
        '声优':'','简介':(d.get('description') or '')[:600],
        '角色子档案':[{'name':c.get('name'),'nameOriginal':c.get('nameOriginal') or c.get('nativeName') or '',
                      'role':c.get('role') or '', 'description':(c.get('description') or '')[:400],
                      'voiceActors':[{'name':v.get('name')} for v in (c.get('voiceActors') or [])],
                      'image':bool(c.get('image'))} for c in chars[:26]],
        '连载状态':d.get('statusZh') or d.get('status') or '',
        '正版阅览链接集合':[{'site':l.get('site'),'url':l.get('url'),'language':l.get('language') or '',
                           'type':l.get('type'),'note':l.get('note') or ''} for l in links[:12]],
        '数据来源':list(dict.fromkeys(sources)),
        '简中正版判定':{'key':ss.get('key'),'label':ss.get('label'),'sites':ss.get('sites') or []},
        '缺失标记':missing,'charRelations':d.get('charRelations') or [],
    }

def from_anilist(item):
    """AniList 直连兜底：本地失败时用，i18n 中文化角色名。"""
    cat, q, prefer, note = item
    queries = [ALIAS.get(q,''), q]
    chosen = None
    for query in queries:
        if not query: continue
        for tp in (['ANIME','MANGA'] if cat in ('韩漫','条漫','轻小说','韩国网文','日系漫画') else ['ANIME']):
            rows = A.search(query, tp, per=10)
            b = A.pick(query if query==q else q, rows) or A.pick(query, rows)
            if b: chosen=(tp,b); break
        if chosen: break
    if not chosen: return None
    tp, b = chosen
    m = A.parse_detail(A.detail(b.get('id')))
    if not m: return None
    aid = 'anilist:%s' % b.get('id')
    i18 = I18N.get(aid) or {}
    meta = i18.get('metaMap') or {}
    native = m.get('nativeTitle') or ''
    zh_title = i18.get('title') or ''
    pack = PACK.get(zh_title) or PACK.get(q) or {}
    if not zh_title:
        zh_title = native if (native and CJK.search(native) and not KANA.search(native)) else (m.get('title') or q)
    chars = []
    for c in (m.get('characters') or []):
        nm = zh_name(c.get('name'), c.get('nameOriginal'), meta)
        vas = [{'name':zh_name(v.get('name'),v.get('nameOriginal'),meta)} for v in (c.get('voiceActors') or []) if v.get('name')]
        chars.append({'name':nm,'nameOriginal':c.get('nameOriginal') or c.get('name') or '',
                      'role':c.get('role') or '','description':'','voiceActors':vas,'image':bool(c.get('image'))})
    if not chars: return None
    # MAL 声优兜底
    if cat in ('动画','美漫') and tp=='ANIME':
        from mal_scrape import enrich
        mal_chars,_ = enrich([m.get('englishTitle') or '',m.get('title') or '',(m.get('titles') or {}).get('romaji') or ''],'anime',22)
        if mal_chars: chars,_ = B.merge_mal_chars(chars, mal_chars)
    links = [l for l in (m.get('links') or []) if B.is_official_link(l)]
    ss = {'key':'none','label':'⚠️暂未查到任何正版链路','sites':[]}
    # 本地详情补正版判定
    sapi,dapi = B.http(B.API+'/detail?id='+urllib.parse.quote(aid,safe=''),timeout=25)
    if sapi==200 and isinstance(dapi,dict):
        if dapi.get('simplifiedStatus'): ss = dapi['simplifiedStatus']
        for l in (dapi.get('links') or []):
            if B.is_official_link(l) and l not in links: links.append(l)
    missing = []
    if not links: missing.append('无正版阅览链接')
    if ss.get('key') in ('none','unknown'): missing.append('无简体正版')
    if not native: missing.append('缺日文/韩文原名')
    if not m.get('englishTitle'): missing.append('缺英文标题')
    return {
        '品类':cat,'检索词':q,'备注':note,'主标题':zh_title,
        '别名库':{'日文原名':native,'英文标题':m.get('englishTitle') or '',
                 '罗马音':(m.get('titles') or {}).get('romaji') or '',
                 '台版译名':'','圈内俗称':' / '.join((m.get('synonyms') or [])[:6])},
        '作品类型':m.get('format') or '','作者':pack.get('author') or '','作画':pack.get('artist') or '',
        '制作组':' / '.join([s.get('name','') for s in (m.get('studios') or []) if isinstance(s,dict)]),
        '声优':'','简介':(i18.get('desc') or m.get('description') or '')[:600],
        '角色子档案':[{'name':c.get('name'),'nameOriginal':c.get('nameOriginal') or '',
                      'role':c.get('role') or '','description':(c.get('description') or '')[:400],
                      'voiceActors':c.get('voiceActors') or [],'image':bool(c.get('image'))} for c in chars[:26]],
        '连载状态':m.get('status') or '',
        '正版阅览链接集合':[{'site':l.get('site'),'url':l.get('url'),'language':l.get('language') or '',
                           'type':l.get('type'),'note':l.get('note') or ''} for l in links[:12]],
        '数据来源':list(dict.fromkeys(['AniList']+(['内置中文数据包'] if zh_title in PACK else [])+(['本地中文词典'] if i18 else []))),
        '简中正版判定':{'key':ss.get('key'),'label':ss.get('label'),'sites':ss.get('sites') or []},
        '缺失标记':missing,'charRelations':[],
    }

def build_one(item):
    cat, q, prefer, note = item
    # 视觉小说走 VNDB
    if cat == '视觉小说' and q in B.VNDB_MAP:
        vid,en = B.VNDB_MAP[q]
        v = B.vndb_detail(vid)
        if v:
            return {'品类':cat,'检索词':q,'备注':note,'主标题':q,
                '别名库':{'日文原名':v['title'] or '', '英文标题':v.get('altTitle') or en,'罗马音':''},
                '作品类型':'视觉小说','连载状态':'已发行','简介':v['description'][:600],
                '角色子档案':v['characters'],'数据来源':['VNDB'],
                '简中正版判定':{'key':'none','label':'⚠️暂未查到任何正版链路','sites':[]},
                '缺失标记':['无简中正版链接','角色无中文译名（VNDB为罗马音）']}
    rec = from_local(item)
    if rec: return rec
    rec = from_anilist(item)
    if rec: return rec
    return {'品类':cat,'检索词':q,'备注':note,'主标题':'','数据来源':[],
            '简中正版判定':{'key':'none','label':'⚠️暂未查到任何正版链路','sites':[]},
            '缺失标记':['检索系统无命中（条目缺失）']}

def main():
    print('最终构建 %d 部（本地中文包优先 + AniList 兜底）…' % len(PICKS), flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as ex:
        records = list(ex.map(build_one, PICKS))
    ok = [r for r in records if r.get('角色子档案')]
    bad = [r for r in records if not r.get('角色子档案')]
    yes = [r for r in ok if r['简中正版判定'].get('key')=='yes']
    no_other = [r for r in ok if r['简中正版判定'].get('key') in ('no','other')]
    none_all = [r for r in ok if r['简中正版判定'].get('key') in ('none','unknown')]
    missing = [{'品类':r['品类'],'作品':r.get('主标题') or r['检索词'],'缺失项':r.get('缺失标记') or []}
               for r in records if r.get('缺失标记')]
    lib = {'生成时间':time.strftime('%Y-%m-%d %H:%M:%S'),
           '说明':'真实数据构建；本地中文包优先（保留中文角色/关系校正）+ AniList直连兜底 + MAL/VNDB；中文优先、只收官方正版入口',
           '可达源':['内置中文数据包(中文角色/关系/评论)','AniList(GraphQL直连)','MAL(动画日配声优真实抓取)','本地中文词典(标题/角色名/简介)','VNDB(视觉小说独立)','哔哩哔哩','豆瓣','Apple Books','腾讯动漫','MANGA Plus/VIZ/WEBTOON/Tapas(检索可达)'],
           '不可达源':['中文维基(网络不可达)','萌娘百科(403)','巴哈姆特(连接重置)','Namuwiki(网络不可达)','Comic Vine(403)','DC/Marvel Wiki(网络不可达)','ANN(403)','Anime-Planet(403)','Jikan(网络不可达)','Crunchyroll/Netflix(403)','快看(空壳)','起点(202反爬)','NovelList/Syosetu/KakaoPage(不可达)'],
           '统计':{'档案数':len(records),'成功':len(ok),'检索缺失':len(bad),
                   '有简体正版':len(yes),'无简体正版有其他正版':len(no_other),'暂未查到任何正版':len(none_all),
                   '有日配声优角色':sum(1 for r in ok for c in r.get('角色子档案',[]) if c.get('voiceActors'))},
           '档案':records}
    review = []
    for r in records:
        t = r.get('主标题') or ''
        if any(k in t for k in ['第二季','第三季','～蛇足篇～',' 1',' 01']) or t.endswith('篇'):
            review.append({'类型':'同名/分卷条目','作品':t,'问题':'标题含季号/卷号','建议':'人工确认是否合并'})
    json.dump(lib, open(OUT+'/acgn-library.json','w',encoding='utf-8'), ensure_ascii=False, indent=2)
    json.dump({'缺失清单':missing,'暂无简体正版清单':[
        {'品类':r['品类'],'作品':r.get('主标题') or r['检索词'],'判定':r['简中正版判定'].get('label'),
         '其他正版':r['简中正版判定'].get('sites') or []} for r in ok if r['简中正版判定'].get('key')!='yes'],
        '待人工复核':review}, open(OUT+'/reports.json','w',encoding='utf-8'), ensure_ascii=False, indent=2)
    print('统计:', lib['统计'])

if __name__ == '__main__':
    main()

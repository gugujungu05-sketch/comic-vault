#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ACGN 多源资料库构建器 v2（真实数据，不瞎编，覆盖 10 大品类上百部）。
- 中文优先源：内置中文数据包（角色/关系/正版入口）+ 本地聚合 API（AniList/B站/豆瓣/Apple/腾讯动漫）
- 全球综合库：AniList（并行）+ MAL 网页（动画角色+日配声优真实抓取）+ VNDB（视觉小说独立存放）
- 简中三态判定沿用服务端 simplifiedStatusOf 逻辑；只采集官方正版入口
- 输出：完整档案 JSON + 缺失资料清单 + 暂无简体正版清单
"""
import json, urllib.request, urllib.parse, ssl, concurrent.futures, os, time, re, sys
sys.path.insert(0, os.path.dirname(__file__))
import mal_scrape

CTX = ssl.create_default_context(); CTX.check_hostname = False; CTX.verify_mode = ssl.CERT_NONE
UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'}
API = 'http://127.0.0.1:8787/api/unisearch'
ROOT = '/workspace/comic-vault'
OUT = ROOT + '/data'
FINAL = '/workspace'

def http(url, data=None, timeout=30, headers=None):
    h = dict(UA); h.update(headers or {})
    try:
        body = None
        if data is not None:
            body = json.dumps(data, ensure_ascii=False).encode('utf-8'); h['Content-Type'] = 'application/json'
        req = urllib.request.Request(url, data=body, headers=h)
        with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
            raw = r.read().decode('utf-8', 'ignore')
            try: return r.status, json.loads(raw)
            except Exception: return r.status, raw
    except Exception as e:
        return 'ERR', str(e)[:120]

# ---------- 1) 候选作品：10 品类真实代表作（大幅扩充） ----------
# (品类, 检索词, 期望来源关键字, 备注)
PICKS = [
    # ===== 动画（22）=====
    ('动画','葬送的芙莉莲','AniList',''), ('动画','进击的巨人','AniList',''),
    ('动画','间谍过家家','AniList',''), ('动画','鬼灭之刃','AniList',''),
    ('动画','咒术回战','AniList',''), ('动画','孤独摇滚','AniList',''),
    ('动画','药屋少女的呢喃','AniList',''), ('动画','迷宫饭','AniList',''),
    ('动画','我推的孩子','AniList',''), ('动画','紫罗兰永恒花园','AniList',''),
    ('动画','Re:从零开始的异世界生活','AniList',''), ('动画','我的英雄学院','AniList',''),
    ('动画','一拳超人','AniList',''), ('动画','辉夜大小姐想让我告白','AniList',''),
    ('动画','电锯人','AniList',''), ('动画','海贼王','AniList',''),
    ('动画','名侦探柯南','AniList',''), ('动画','死神','AniList',''),
    ('动画','火影忍者','AniList',''), ('动画','东京喰种','AniList',''),
    ('动画','蓝色监狱','AniList',''), ('动画','排球少年','AniList',''),
    # ===== 日系漫画（20）=====
    ('日系漫画','海贼王','AniList',''), ('日系漫画','咒术回战','AniList',''),
    ('日系漫画','电锯人','AniList',''), ('日系漫画','蓝色监狱','AniList',''),
    ('日系漫画','排球少年','AniList',''), ('日系漫画','我推的孩子','AniList',''),
    ('日系漫画','辉夜大小姐想让我告白','AniList',''), ('日系漫画','葬送的芙莉莲','AniList',''),
    ('日系漫画','迷宫饭','AniList',''), ('日系漫画','药屋少女的呢喃','AniList',''),
    ('日系漫画','进击的巨人','AniList',''), ('日系漫画','我的英雄学院','AniList',''),
    ('日系漫画','一拳超人','AniList',''), ('日系漫画','东京喰种','AniList',''),
    ('日系漫画','鬼灭之刃','AniList',''), ('日系漫画','名侦探柯南','AniList',''),
    ('日系漫画','死神','AniList',''), ('日系漫画','火影忍者','AniList',''),
    ('日系漫画','链锯人','AniList',''), ('日系漫画','王者天下','AniList',''),
    # ===== 韩漫（22）=====
    ('韩漫','出道死','内置中文数据包','中文包主条目'), ('韩漫','怪谈上班','内置中文数据包','中文包别名'),
    ('韩漫','我独自升级','AniList',''), ('韩漫','某天成为公主','AniList',''),
    ('韩漫','女神降临','AniList',''), ('韩漫','神之塔','AniList',''),
    ('韩漫','看脸时代','AniList',''), ('韩漫','亲密伤害','内置中文数据包',''),
    ('韩漫','十八岁的床','内置中文数据包',''), ('韩漫','公爵的契约婚姻','AniList',''),
    ('韩漫','某天成为祭品公主','AniList',''), ('韩漫','我独自升级：重生','AniList',''),
    ('韩漫','深渊之诗','AniList',''), ('韩漫','夜Limited','AniList',''),
    ('韩漫','带来噩梦的女人','AniList',''), ('韩漫','皇女的后宫','AniList',''),
    ('韩漫','废柴的逆袭','AniList',''), ('韩漫','恶魔的契约','AniList',''),
    ('韩漫','Return of the Mount Hua Sect','AniList',''), ('韩漫','境界之轮回','AniList',''),
    ('韩漫','大贵族','AniList',''), ('韩漫','我的室友是九尾狐','AniList',''),
    # ===== 条漫（12）=====
    ('条漫','神之塔','AniList','Naver原作'), ('条漫','十八岁的床','内置中文数据包',''),
    ('条漫','亲密伤害','内置中文数据包',''), ('条漫','看脸时代','AniList',''),
    ('条漫','大贵族','AniList',''), ('条漫','高校之神','AniList',''),
    ('条漫','我的ID是江南美人','AniList',''), ('条漫','奇蛋物语','AniList',''),
    ('条漫','软糖人','AniList',''), ('条漫','毛骨悚然的画','AniList',''),
    ('条漫','死亡游戏','AniList',''), ('条漫','17713','AniList',''),
    # ===== 美漫（14）=====
    ('美漫','蝙蝠侠','哔哩哔哩','动画改编;Comic Vine不可达'), ('美漫','蜘蛛侠','哔哩哔哩','动画改编;Marvel Wiki不可达'),
    ('美漫','超人','哔哩哔哩','动画改编;DC Wiki不可达'), ('美漫','钢铁侠','哔哩哔哩','动画改编'),
    ('美漫','美国队长','哔哩哔哩','动画改编'), ('美漫','复仇者联盟','哔哩哔哩','动画改编'),
    ('美漫','X战警','哔哩哔哩','动画改编'), ('美漫','神奇女侠','哔哩哔哩','动画改编'),
    ('美漫','闪电侠','哔哩哔哩','动画改编'), ('美漫','绿箭侠','哔哩哔哩','动画改编'),
    ('美漫','死侍','哔哩哔哩','动画改编'), ('美漫','金刚狼','哔哩哔哩','动画改编'),
    ('美漫','小丑','AniList',''), ('美漫','行尸走肉','AniList',''),
    # ===== 欧美独立漫画（6，Comic Vine 403 如实标缺失）=====
    ('欧美独立漫画','无敌少侠','','检索缺失;Comic Vine 403不可达'),
    ('欧美独立漫画','黑袍纠察队','','检索缺失;Comic Vine 403不可达'),
    ('欧美独立漫画','V字仇杀队','AniList','动画改编'),
    ('欧美独立漫画','守望者','AniList','动画改编'),
    ('欧美独立漫画','地狱男爵','AniList','动画改编'),
    ('欧美独立漫画','美国众神','AniList','动画改编'),
    # ===== 国漫（20）=====
    ('国漫','一人之下','AniList',''), ('国漫','狐妖小红娘','AniList',''),
    ('国漫','非人哉','AniList',''), ('国漫','时光代理人','AniList',''),
    ('国漫','魔道祖师','AniList',''), ('国漫','天官赐福','AniList',''),
    ('国漫','斗罗大陆','AniList',''), ('国漫','斗破苍穹','AniList',''),
    ('国漫','完美世界','AniList',''), ('国漫','吞噬星空','AniList',''),
    ('国漫','画江湖之不良人','AniList',''), ('国漫','秦时明月','AniList',''),
    ('国漫','刺客伍六七','AniList',''), ('国漫','镇魂街','AniList',''),
    ('国漫','少年歌行','AniList',''), ('国漫','大鱼海棠','AniList',''),
    ('国漫','白蛇：缘起','AniList',''), ('国漫','哪吒之魔童降世','AniList',''),
    ('国漫','灵笼','AniList',''), ('国漫','凡人修仙传','AniList',''),
    # ===== 轻小说（18）=====
    ('轻小说','无职转生','AniList',''), ('轻小说','刀剑神域','AniList',''),
    ('轻小说','我的青春恋爱物语果然有问题','AniList',''), ('轻小说','Re:从零开始的异世界生活','AniList',''),
    ('轻小说','哥布林杀手','AniList',''), ('轻小说','为美好的世界献上祝福','AniList',''),
    ('轻小说','约会大作战','AniList',''), ('轻小说','魔法禁书目录','AniList',''),
    ('轻小说','某科学的超电磁炮','AniList',''), ('轻小说','灼眼的夏娜','AniList',''),
    ('轻小说','凉宫春日的忧郁','AniList',''), ('轻小说','龙族','内置中文数据包',''),
    ('轻小说','诡秘之主','AniList',''), ('轻小说','庆余年','AniList',''),
    ('轻小说','雪中悍刀行','AniList',''), ('轻小说','遮天','AniList',''),
    ('轻小说','三体','内置中文数据包',''), ('轻小说','精灵使的剑舞','AniList',''),
    # ===== 韩国网文（12）=====
    ('韩国网文','我独自升级','内置中文数据包','漫改+原作网文'), ('韩国网文','出道死','内置中文数据包','韩漫原作网文'),
    ('韩国网文','全知读者视角','AniList',''), ('韩国网文','地球上线','AniList',''),
    ('韩国网文','超品相师','AniList',''), ('韩国网文','最强弃少','AniList',''),
    ('韩国网文','重生之都市修仙','AniList',''), ('韩国网文','逆流而上','AniList',''),
    ('韩国网文','夜的命名术','AniList',''), ('韩国网文','绝世唐门','AniList',''),
    ('韩国网文','光明纪元','AniList',''), ('韩国网文','蛮荒记','AniList',''),
    # ===== 视觉小说（15，VNDB 真实源，独立存放）=====
    ('视觉小说','CLANNAD','vndb','VNDB真实源'), ('视觉小说','命运石之门','vndb','VNDB真实源'),
    ('视觉小说','Fate/stay night','vndb','VNDB真实源'), ('视觉小说','Little Busters','vndb','VNDB真实源'),
    ('视觉小说','AIR','vndb','VNDB真实源'), ('视觉小说','Kanon','vndb','VNDB真实源'),
    ('视觉小说','Summer Pockets','vndb','VNDB真实源'), ('视觉小说','Rewrite','vndb','VNDB真实源'),
    ('视觉小说','Muv-Luv Alternative','vndb','VNDB真实源'), ('视觉小说','Fate/hollow ataraxia','vndb','VNDB真实源'),
    ('视觉小说','沙耶之歌','vndb','VNDB真实源'), ('视觉小说','薄樱鬼','vndb','VNDB真实源'),
    ('视觉小说','剑为君舞','vndb','VNDB真实源'), ('视觉小说','智代After','vndb','VNDB真实源'),
    ('视觉小说','Fate/Zero','vndb','VNDB真实源'),
]

def search(q):
    for attempt in range(3):
        s, d = http(API + '/search?q=' + urllib.parse.quote(q) + '&category=all', timeout=40)
        if s == 200 and isinstance(d, dict) and (d.get('results') or []):
            return d.get('results') or []
        time.sleep(1 + attempt)
    return []

def _char_overlap(a, b):
    """中文/原名字符重叠率，用于剔除「看脸时代→老雜時代」这类错配。"""
    a = re.sub(r'[\s:：·～!！/]', '', str(a or ''))
    b = re.sub(r'[\s:：·～!！/]', '', str(b or ''))
    if not a or not b: return 0.0
    if a in b or b in a: return 1.0
    common = sum(1 for ch in set(a) if ch in b)
    return common / max(len(set(a)), 1)

def pick_best(results, q, prefer):
    if not results: return None
    def score(r):
        sc = 0
        ti = ' '.join([str(r.get('title') or ''), str(r.get('chineseTitle') or ''), ' '.join(r.get('synonyms') or [])])
        src = str(r.get('source') or '')
        title_only = str(r.get('title') or '') + str(r.get('chineseTitle') or '')
        # 强相关：标题/别名与检索词有实质重叠；完全不相关的（如 老雜時代 vs 看脸时代）直接淘汰
        ov = max(_char_overlap(q, r.get('chineseTitle')), _char_overlap(q, r.get('title')),
                 _char_overlap(q, ' '.join(r.get('synonyms') or [])))
        native = str(r.get('nativeTitle') or '')
        ov = max(ov, _char_overlap(q, native))
        if q in ti or ov >= 0.6: sc += 8
        elif ov < 0.34: sc -= 20   # 明显错配
        if '内置中文数据包' in src: sc += 8
        if prefer and prefer in src: sc += 5
        if r.get('source') in ('AniList','哔哩哔哩'): sc += 4
        if r.get('source') in ('豆瓣读书','豆瓣电影','Apple Books','Apple'): sc -= 6
        if any(k in title_only for k in ['选集','第2季','第3季','第二季','第三季','别谭','～前奏～',' 1',' 01','中配版']): sc -= 10
        if '内置中文数据包' in src and '小说' in title_only: sc -= 8
        if r.get('nativeTitle'): sc += 3
        return sc
    return sorted(results, key=score, reverse=True)[0]

def detail(id_):
    for attempt in range(3):
        s, d = http(API + '/detail?id=' + urllib.parse.quote(id_, safe=''), timeout=40)
        if s == 200 and isinstance(d, dict): return d
        time.sleep(1)
    return None

# ---------- 2) VNDB 视觉小说 ----------
VNDB_MAP = {
    'CLANNAD': ('v4','CLANNAD'), '命运石之门': ('v2002','STEINS;GATE'),
    'Fate/stay night': ('v11','Fate/stay night'), 'Little Busters': ('v5','Little Busters!'),
    'AIR': ('v36','AIR'), 'Kanon': ('v33','Kanon'),
    'Summer Pockets': ('v20424','Summer Pockets'), 'Rewrite': ('v751','Rewrite'),
    'Muv-Luv Alternative': ('v92','Muv-Luv Alternative'), 'Fate/hollow ataraxia': ('v50','Fate/hollow ataraxia'),
    '沙耶之歌': ('v97','Saya no Uta'), '薄樱鬼': ('v1715','Hakuouki ~Shinsengumi Kitan~'),
    '剑为君舞': ('v11472','Ken ga Kimi'), '智代After': ('v12',"Tomoyo After ~It's a Wonderful Life~"),
    'Fate/Zero': ('v15808','Fate/Zero'),
}
def vndb_detail(vid):
    s, d = http('https://api.vndb.org/kana/vn', {
        'filters': ['id','=',vid],
        'fields': 'id,title,alttitle,released,rating,description,va.character.name,va.character.original,va.staff.name',
        'results': 1}, headers={'Content-Type':'application/json'})
    if s == 200 and isinstance(d, dict) and d.get('results'):
        r = d['results'][0]
        chars = []
        for va in (r.get('va') or [])[:24]:
            c = va.get('character') or {}; st = va.get('staff') or {}
            nm = c.get('name') or c.get('original')
            if nm:
                chars.append({'name': nm, 'nameOriginal': c.get('original') or '', 'role': '角色',
                              'voiceActors': [{'name': st.get('name')}] if st.get('name') else [],
                              'description': '', 'image': '', 'source': 'VNDB'})
        return {'title': r.get('title'), 'altTitle': r.get('alttitle'),
                'released': r.get('released'), 'rating': r.get('rating'),
                'description': (r.get('description') or '').replace('[b]','').replace('[/b]','').strip(),
                'characters': chars, 'source': 'VNDB', 'id': vid}
    return None

# ---------- 正版链接合规过滤 ----------
BAD_DOMAINS = ['mangadex.org','freewebnovel.org','novelupdates.com','moegirl.org.cn',
               'baike.baidu.com','weibo.com','twitter.com','search.bilibili.com',
               'search.douban.com','douban.com','bgm.tv','manga-up.com','webcomicsapp.com']
GOOD_DOMAINS = ['bilibili.com','mangaplus.shueisha.co.jp','viz.com','piccoma.com',
                'shonenjump','kakao','naver.com','tapas.io','tappytoon.com','webtoons.com',
                'kakaowebtoon','manta.net','delitoon','yenpress.com','sunday-webry.com',
                'shonenmagazine.com','mangaplaza.com','comics.inkr.com','coolmic.me',
                'omoi.com','kmanga.kodansha.com','iq.com','netflix.com','crunchyroll.com',
                'hulu.com','disneyplus.com','youtube.com','bilinovel.com','mrblue.com',
                'lezhinus.com','bomtoon.com','ridibooks.com','qq.com','kuaikanmanhua.com',
                'webnovel.com','sevenseasentertainment.com','onoi.live','nicovideo.jp','ac.qq.com']
def is_official_link(l):
    url = str(l.get('url') or '')
    m = re.search(r'https?://([^/]+)', url)
    if not m: return False
    dom = m.group(1).lower()
    if any(b in dom for b in BAD_DOMAINS): return False
    return any(g in dom for g in GOOD_DOMAINS)

PACK_MAP = {}
try:
    _pack = json.load(open(ROOT+'/data/unisearch-zh-pack.json', encoding='utf-8'))
    for _e in _pack.get('entries', []):
        _sub = str(_e.get('subtitle') or '')
        _kind, _orig = (_sub.split(' · ', 1) + [''])[:2] if ' · ' in _sub else ('', _sub)
        PACK_MAP[_e.get('titleZh')] = {'original': _orig, 'kind': _kind,
            'author': _e.get('author') or '', 'artist': _e.get('artist') or '', 'publisher': _e.get('publisher') or ''}
except Exception:
    pass

def name_norm(s):
    """英文名归一化：去标点/空格/小写，用于 MAL ↔ AniList 角色匹配。"""
    return re.sub(r'[^a-z0-9]', '', str(s or '').lower())

def merge_mal_chars(chars, mal_chars):
    """用 MAL 的真实日配声优补给已有角色；MAL 独有的角色追加。"""
    if not mal_chars:
        return chars, 0
    added = 0
    by_norm = {name_norm(c.get('name')): c for c in chars}
    for mc in mal_chars:
        k = name_norm(mc.get('name'))
        hit = by_norm.get(k)
        if hit is None:
            # 部分匹配（AniList 用 "Gojou, Satoru"，MAL 也类似；或名/姓顺序不同）
            toks = [t for t in re.split(r'[^a-z0-9]+', k) if len(t) >= 3]
            for t in toks:
                for ek, ec in by_norm.items():
                    if t in ek or ek in t:
                        hit = ec; break
                if hit: break
        if hit:
            if not hit.get('voiceActors') and mc.get('voiceActors'):
                hit['voiceActors'] = mc['voiceActors']
                hit['source'] = 'AniList+MAL'
        else:
            if len(chars) < 26:
                nc = dict(mc)
                nc['description'] = '角色资料来自 MyAnimeList 公开信息，待中文补全。'
                chars.append(nc); by_norm[k] = nc; added += 1
    return chars, added

def build_one(item):
    cat, q, prefer, note = item
    rec = {'品类': cat, '检索词': q, '备注': note}
    if cat == '视觉小说' and q in VNDB_MAP:
        vid, en_title = VNDB_MAP[q]
        v = vndb_detail(vid)
        if v:
            zh_title = q
            rec.update({
                '主标题': zh_title,
                '别名库': {'日文原名': v['title'] or '', '英文标题': v.get('altTitle') or en_title, '罗马音': ''},
                '作品类型': '视觉小说', '连载状态': '已发行',
                '简介': v['description'][:600], '角色子档案': v['characters'],
                '数据来源': ['VNDB'],
                '简中正版判定': {'key':'none','label':'⚠️暂未查到任何正版链路','sites':[]},
                '缺失标记': ['无简中正版链接','角色无中文译名（VNDB为罗马音）'],
            })
            rec['_ok'] = True
            return rec
    results = search(q)
    best = pick_best(results, q, prefer)
    if not best:
        rec.update({'主标题':'', '数据来源':[], '简中正版判定':{'key':'none','label':'⚠️暂未查到任何正版链路','sites':[]},
                    '缺失标记':['检索系统无命中（条目缺失）'], '_ok':False})
        return rec
    d = detail(best.get('id') or '')
    if not d:
        rec.update({'主标题': best.get('title') or best.get('chineseTitle'), '数据来源':[best.get('source','')],
                    '简中正版判定':{'key':'unknown','label':'⚠️暂未查到任何正版链路','sites':[]},
                    '缺失标记':['详情接口无返回'], '_ok':False})
        return rec
    chars = d.get('characters') or []
    links_all = d.get('links') or []
    links = [l for l in links_all if is_official_link(l)]
    ss = d.get('simplifiedStatus') or {'key':'none','label':'⚠️暂未查到任何正版链路','sites':[]}
    titles = d.get('titles') or {}
    subtitle = str(d.get('subtitle') or '')
    pack_kind = ''; pack_original = ''
    if ' · ' in subtitle:
        pack_kind, pack_original = subtitle.split(' · ', 1)
    native = d.get('nativeTitle') or titles.get('native') or pack_original or ''
    english = d.get('englishTitle') or titles.get('english') or ''
    romaji = titles.get('romaji') or ''
    pack = PACK_MAP.get(d.get('chineseTitle') or d.get('title') or '', {})
    if pack:
        native = native or pack.get('original') or ''
        pack_kind = pack_kind or pack.get('kind') or ''
    author = d.get('authorZh') or (d.get('author') if isinstance(d.get('author'),str) else '') or pack.get('author') or ''
    artist = d.get('artistZh') or (d.get('artist') if isinstance(d.get('artist'),str) else '') or pack.get('artist') or ''
    missing = []
    sources = [d.get('source') or best.get('source','')] + (['内置中文数据包'] if d.get('zhPack') else [])

    # MAL 动画角色+日配声优补全（仅动画/国漫动画改编/美漫动画改编）
    if cat in ('动画','美漫') and d.get('category') in ('anime', None):
        q_titles = [d.get('englishTitle') or '', d.get('title') or '', titles.get('romaji') or '', d.get('nativeTitle') or '']
        mal_chars, mid = mal_scrape.enrich(q_titles, 'anime', limit=22)
        if mal_chars:
            chars, added = merge_mal_chars(chars, mal_chars)
            if 'MAL' not in sources: sources.append('MAL(角色+日配声优)')

    if not chars: missing.append('角色资料单薄/缺失')
    if not links: missing.append('无正版阅览链接')
    if ss.get('key') in ('none','unknown'): missing.append('无简体正版')
    if not native: missing.append('缺日文/韩文原名')
    if not english: missing.append('缺英文标题')
    rec.update({
        '主标题': d.get('chineseTitle') or d.get('title'),
        '别名库': {
            '日文原名': native, '英文标题': english, '罗马音': romaji,
            '台版译名': titles.get('chinese') if titles.get('lang') == 'zh-TW' else '',
            '圈内俗称': ' / '.join((d.get('synonyms') or [])[:6]),
        },
        '作品类型': d.get('formatZh') or d.get('category') or d.get('kind') or pack_kind or '',
        '作者': author, '作画': artist,
        '制作组': ' / '.join([s.get('name','') for s in (d.get('studios') or []) if isinstance(s,dict)]) or '',
        '声优': ' / '.join([p.get('name','') for p in (d.get('staff') or []) if isinstance(p,dict) and '声优' in str(p.get('role',''))]) or '',
        '简介': (d.get('description') or '')[:600],
        '角色子档案': [{'name':c.get('name'),'nameOriginal':c.get('nameOriginal') or c.get('nativeName') or '',
                      'aliasStd':c.get('aliasStd') or '', 'role':c.get('role') or '',
                      'description':(c.get('description') or '')[:400],
                      'voiceActors':[{'name':v.get('name')} for v in (c.get('voiceActors') or [])],
                      'image':bool(c.get('image'))} for c in chars[:26]],
        '连载状态': d.get('statusZh') or d.get('status') or '',
        '正版阅览链接集合': [{'site':l.get('site'),'url':l.get('url'),'language':l.get('language') or '',
                           'type':l.get('type'),'note':l.get('note') or ''} for l in links[:12]],
        '数据来源': list(dict.fromkeys(sources)),
        '简中正版判定': {'key':ss.get('key'),'label':ss.get('label'),'sites':ss.get('sites') or []},
        '缺失标记': missing, 'charRelations': d.get('charRelations') or [],
        '_ok': True,
    })
    return rec

def main():
    print('构建档案中（%d 部）…' % len(PICKS), flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        records = list(ex.map(build_one, PICKS))
    ok = [r for r in records if r.get('_ok')]
    bad = [r for r in records if not r.get('_ok')]
    for r in records: r.pop('_ok', None)
    yes = [r for r in ok if r['简中正版判定'].get('key') == 'yes']
    no_other = [r for r in ok if r['简中正版判定'].get('key') in ('no','other')]
    none_all = [r for r in ok if r['简中正版判定'].get('key') in ('none','unknown')]
    missing = []
    for r in records:
        m = r.get('缺失标记') or []
        if m: missing.append({'品类':r['品类'],'作品':r.get('主标题') or r['检索词'],'缺失项':m})
    library = {'生成时间': time.strftime('%Y-%m-%d %H:%M:%S'),
               '说明':'真实数据构建；中文优先、多源交叉；不可达源不硬接、不瞎编',
               '可达源':['内置中文数据包','AniList','MAL(动画角色+日配声优真实抓取)','哔哩哔哩','豆瓣','Apple Books','VNDB','腾讯动漫(简体正版)','MyWaifuList/Naver Webtoon/Tapas/WEBTOON/VIZ/MANGA Plus(检索可达)','SF轻小说/晋江(检索可达)'],
               '不可达源':['中文维基(网络不可达)','萌娘百科(403)','巴哈姆特(连接重置)','Namuwiki(网络不可达)','Comic Vine(403)','DC/Marvel Wiki(网络不可达)','ANN(403)','Anime-Planet(403)','Jikan/MAL API(网络不可达,改用MAL网页)','Crunchyroll/Netflix(403)','快看(空壳)','起点(202反爬)','NovelList/Syosetu/KakaoPage(不可达)'],
               '统计':{'档案数':len(records),'成功':len(ok),'检索缺失':len(bad),
                      '有简体正版':len(yes),'无简体正版有其他正版':len(no_other),'暂未查到任何正版':len(none_all),
                      '有日配声优角色':sum(1 for r in ok for c in r.get('角色子档案',[]) if c.get('voiceActors'))},
                '档案': records}
    review = []
    for r in records:
        t = r.get('主标题') or ''
        if any(k in t for k in ['第二季','第三季','～蛇足篇～',' 1',' 01']) or t.endswith('篇'):
            review.append({'类型':'同名/分卷条目','作品':t,'问题':'标题含季号/卷号/篇名，可能与正传重复','建议':'人工确认是否合并到正传主条目'})
        if r['品类'] in ('欧美独立漫画','美漫') and ('第一季' in t or '动画' in t):
            review.append({'类型':'媒介错配','作品':t,'问题':'检索到动画改编而非漫画原作；Comic Vine/DC/Marvel Wiki 403 不可达','建议':'人工补入漫画原作条目'})
    json.dump(library, open(OUT+'/acgn-library.json','w',encoding='utf-8'), ensure_ascii=False, indent=2)
    json.dump({'缺失清单':missing,'暂无简体正版清单':[
        {'品类':r['品类'],'作品':r.get('主标题') or r['检索词'],
         '判定':r['简中正版判定'].get('label'),'其他正版':r['简中正版判定'].get('sites') or []}
        for r in ok if r['简中正版判定'].get('key') != 'yes'],
        '待人工复核':review},
        open(OUT+'/reports.json','w',encoding='utf-8'), ensure_ascii=False, indent=2)
    print('统计:', library['统计'])
    print('输出:', OUT+'/acgn-library.json', OUT+'/reports.json')

if __name__ == '__main__':
    main()

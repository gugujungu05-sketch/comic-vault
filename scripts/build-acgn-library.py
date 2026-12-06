#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ACGN 多源资料库构建器（真实数据，不瞎编）。
- 中文优先源：内置中文数据包（公开中文资料整理）
- 全球综合库：现有检索 API（AniList/B站/豆瓣/Apple）+ VNDB API + MAL
- 只采集官方正版链接；简中三态判定沿用服务端 simplifiedStatusOf 逻辑
- 输出：完整档案 JSON + 缺失资料清单 + 暂无简体正版清单
"""
import json, urllib.request, urllib.parse, ssl, concurrent.futures, os, time, re

CTX = ssl.create_default_context(); CTX.check_hostname = False; CTX.verify_mode = ssl.CERT_NONE
UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'}
API = 'http://127.0.0.1:8787/api/unisearch'
ROOT = '/workspace/comic-vault'
OUT = ROOT + '/data'          # 持久化资料库落地到项目 data/，服务端 loadVndbCatalog 读取
FINAL = '/workspace'          # 三份交付文档输出目录

def http(url, data=None, timeout=25, headers=None):
    h = dict(UA); h.update(headers or {})
    try:
        body = None
        if data is not None:
            body = json.dumps(data, ensure_ascii=False).encode('utf-8')
            h['Content-Type'] = 'application/json'
        req = urllib.request.Request(url, data=body, headers=h)
        with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
            raw = r.read().decode('utf-8', 'ignore')
            try: return r.status, json.loads(raw)
            except Exception: return r.status, raw
    except Exception as e:
        return 'ERR', str(e)[:120]

# ---------- 1) 候选作品：10 品类真实代表作 ----------
# (品类, 检索词, 期望来源优先级关键字, 备注)
PICKS = [
    # 动画
    ('动画','葬送的芙莉莲','内置中文数据包',''),
    ('动画','进击的巨人','内置中文数据包',''),
    ('动画','间谍过家家','内置中文数据包',''),
    ('动画','鬼灭之刃','AniList',''),
    ('动画','咒术回战','AniList',''),
    # 日系漫画
    ('日系漫画','咒术回战','AniList',''),
    ('日系漫画','海贼王','内置中文数据包',''),
    ('日系漫画','电锯人','内置中文数据包',''),
    ('日系漫画','蓝色监狱','AniList',''),
    ('日系漫画','排球少年','AniList',''),
    # 韩漫
    ('韩漫','出道死','内置中文数据包','中文包主条目'),
    ('韩漫','怪谈上班','内置中文数据包','中文包别名'),
    ('韩漫','我独自升级','内置中文数据包',''),
    # 条漫
    ('条漫','神之塔','内置中文数据包','Naver原作'),
    ('条漫','十八岁的床','内置中文数据包',''),
    ('条漫','亲密伤害','内置中文数据包',''),
    # 美漫（Comic Vine/DC/Marvel Wiki 不可达，收录可达的动画改编 + 内置包）
    ('美漫','蝙蝠侠','哔哩哔哩','动画改编;Comic Vine/DC Wiki不可达'),
    ('美漫','蜘蛛侠','哔哩哔哩','动画改编;Marvel Wiki不可达'),
    ('美漫','超人','哔哩哔哩','动画改编;Marvel/DC Wiki不可达'),
    # 欧美独立漫画（Comic Vine 403 不可达，如实标缺失）
    ('欧美独立漫画','无敌少侠','','检索缺失;Comic Vine 403不可达'),
    # 国漫
    ('国漫','一人之下','内置中文数据包',''),
    ('国漫','狐妖小红娘','内置中文数据包',''),
    ('国漫','非人哉','内置中文数据包',''),
    ('国漫','时光代理人','内置中文数据包',''),
    # 轻小说
    ('轻小说','无职转生','内置中文数据包',''),
    ('轻小说','刀剑神域','内置中文数据包',''),
    ('轻小说','我的青春恋爱物语果然有问题','内置中文数据包',''),
    # 韩国网文（NovelList 不可达，收录漫改关联）
    ('韩国网文','我独自升级','内置中文数据包','漫改+原作网文'),
    ('韩国网文','出道死','内置中文数据包','韩漫原作网文'),
    # 视觉小说（VNDB 真实源，独立存放）
    ('视觉小说','CLANNAD','vndb','VNDB真实源'),
    ('视觉小说','命运石之门','vndb','VNDB真实源'),
    ('视觉小说','Fate/stay night','vndb','VNDB真实源'),
    ('视觉小说','Little Busters','vndb','VNDB真实源'),
    ('视觉小说','AIR','vndb','VNDB真实源'),
    ('视觉小说','Kanon','vndb','VNDB真实源'),
]

def search(q):
    s, d = http(API + '/search?q=' + urllib.parse.quote(q) + '&category=all')
    if s == 200 and isinstance(d, dict): return d.get('results') or []
    return []

def pick_best(results, q, prefer):
    if not results: return None
    def score(r):
        sc = 0
        ti = ' '.join([str(r.get('title') or ''), str(r.get('chineseTitle') or ''), ' '.join(r.get('synonyms') or [])])
        if q in ti: sc += 6
        src = str(r.get('source') or '')
        # 中文包角色/正版链接齐全，优先；豆瓣单卷条目角色为0，降级
        if '内置中文数据包' in src: sc += 8
        if prefer and prefer in src: sc += 5
        if r.get('source') in ('AniList','哔哩哔哩'): sc += 3
        if r.get('source') in ('豆瓣读书','豆瓣电影','Apple Books','Apple'): sc -= 6
        # 惩罚派生条目（选集/分季/别谭/小说版/前奏），优先主条目
        title_only = str(r.get('title') or '') + str(r.get('chineseTitle') or '')
        if any(k in title_only for k in ['选集','第2季','第3季','第二季','第三季','别谭','～前奏～',' 1',' 01','中配版']): sc -= 10
        if '内置中文数据包' in src and '小说' in title_only: sc -= 8
        # 有原名的条目优先（AniList 有 nativeTitle）
        if r.get('nativeTitle'): sc += 3
        # 错配：标题不含检索词且非中文包
        if q not in ti and '内置中文数据包' not in src: sc -= 8
        return sc
    return sorted(results, key=score, reverse=True)[0]

def detail(id_):
    for attempt in range(3):
        s, d = http(API + '/detail?id=' + urllib.parse.quote(id_, safe=''), timeout=35)
        if s == 200 and isinstance(d, dict): return d
        time.sleep(1)
    return None

# ---------- 2) VNDB 视觉小说（真实抓取） ----------
# key=中文检索词; value=(VNDB id, VNDB英文/罗马音标题) —— 中文名仅作检索映射键，非编造资料
VNDB_MAP = {
    'CLANNAD': ('v4', 'CLANNAD'),
    '命运石之门': ('v2002', 'STEINS;GATE'),
    'Fate/stay night': ('v11', 'Fate/stay night'),
    'Little Busters': ('v5', 'Little Busters!'),
    'AIR': ('v36', 'AIR'),
    'Kanon': ('v33', 'Kanon'),
}
def vndb_detail(vid):
    s, d = http('https://api.vndb.org/kana/vn', {
        'filters': ['id','=',vid],
        'fields': 'id,title,alttitle,released,rating,description,va.character.name,va.character.original,va.staff.name',
        'results': 1,
    }, headers={'Content-Type':'application/json'})
    if s == 200 and isinstance(d, dict) and d.get('results'):
        r = d['results'][0]
        chars = []
        for va in (r.get('va') or [])[:20]:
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

# ---------- 正版链接合规过滤（用户硬规则：只收官方正版入口，剔除社区/盗版/资料页/搜索页） ----------
# 明确剔除的域名：社区上传、盗版站、资料/百科/搜索页、宣传页
BAD_DOMAINS = ['mangadex.org','freewebnovel.org','novelupdates.com','moegirl.org.cn',
               'baike.baidu.com','weibo.com','twitter.com','search.bilibili.com',
               'search.douban.com','douban.com','bgm.tv','frieren-anime.jp',
               'manga-up.com','webcomicsapp.com']
# 官方正版域名关键词（命中即保留）
GOOD_DOMAINS = ['bilibili.com','mangaplus.shueisha.co.jp','viz.com','piccoma.com',
                'shonenjump','kakao','naver.com','tapas.io','tappytoon.com','webtoons.com',
                'kakaowebtoon','manta.net','delitoon','yenpress.com','sunday-webry.com',
                'shonenmagazine.com','mangaplaza.com','comics.inkr.com','coolmic.me',
                'omoi.com','kmanga.kodansha.com','iq.com','netflix.com','crunchyroll.com',
                'hulu.com','disneyplus.com','youtube.com','bilinovel.com','mrblue.com',
                'lezhinus.com','bomtoon.com','ridibooks.com','qq.com','kuaikanmanhua.com',
                'webnovel.com','sevenseasentertainment.com','onoi.live','nicovideo.jp']
def is_official_link(l):
    url = str(l.get('url') or '')
    m = re.search(r'https?://([^/]+)', url)
    if not m: return False
    dom = m.group(1).lower()
    if any(b in dom for b in BAD_DOMAINS): return False
    return any(g in dom for g in GOOD_DOMAINS)

# ---------- 3) 构建档案 ----------
# 原始中文包映射：API 详情不透传 subtitle/author 等内置包字段，直接从源数据包补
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

def build_one(item):
    cat, q, prefer, note = item
    rec = {'品类': cat, '检索词': q, '备注': note}
    if cat == '视觉小说' and q in VNDB_MAP:
        vid, en_title = VNDB_MAP[q]
        v = vndb_detail(vid)
        if v:
            # q 是中文检索键（如「命运石之门」），作为资料库中文标题；VNDB 原名存别名库
            zh_title = q
            rec.update({
                '主标题': zh_title,
                '别名库': {'日文原名': v['title'] or '', '英文标题': v.get('altTitle') or en_title, '罗马音': ''},
                '作品类型': '视觉小说', '连载状态': '已发行',
                '简介': v['description'][:600],
                '角色子档案': v['characters'],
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
    links = [l for l in links_all if is_official_link(l)]  # 合规过滤：只保留官方正版入口
    ss = d.get('simplifiedStatus') or {'key':'none','label':'⚠️暂未查到任何正版链路','sites':[]}
    titles = d.get('titles') or {}
    # 内置中文数据包字段：subtitle 形如「漫画 · 葬送のフリーレン」，原名在此；author/artist 直接有
    subtitle = str(d.get('subtitle') or '')
    pack_kind = ''
    pack_original = ''
    if ' · ' in subtitle:
        pack_kind, pack_original = subtitle.split(' · ', 1)
    native = d.get('nativeTitle') or titles.get('native') or pack_original or ''
    english = d.get('englishTitle') or titles.get('english') or ''
    romaji = titles.get('romaji') or ''
    # 从原始中文包补齐 API 未透传的字段
    pack = PACK_MAP.get(d.get('chineseTitle') or d.get('title') or '', {})
    if pack:
        native = native or pack.get('original') or ''
        pack_kind = pack_kind or pack.get('kind') or ''
    author = d.get('authorZh') or (d.get('author') if isinstance(d.get('author'),str) else '') or pack.get('author') or ''
    artist = d.get('artistZh') or (d.get('artist') if isinstance(d.get('artist'),str) else '') or pack.get('artist') or ''
    missing = []
    if not chars: missing.append('角色资料单薄/缺失')
    if not links: missing.append('无正版阅览链接')
    if ss.get('key') in ('none','unknown'): missing.append('无简体正版')
    if not native: missing.append('缺日文/韩文原名')
    if not english: missing.append('缺英文标题')
    rec.update({
        '主标题': d.get('chineseTitle') or d.get('title'),
        '别名库': {
            '日文原名': native,
            '英文标题': english,
            '罗马音': romaji,
            '台版译名': titles.get('chinese') if titles.get('lang') == 'zh-TW' else '',
            '圈内俗称': ' / '.join((d.get('synonyms') or [])[:6]),
        },
        '作品类型': d.get('formatZh') or d.get('category') or d.get('kind') or pack_kind or '',
        '作者': author,
        '作画': artist,
        '制作组': ' / '.join([s.get('name','') for s in (d.get('studios') or []) if isinstance(s,dict)]) or '',
        '声优': ' / '.join([p.get('name','') for p in (d.get('staff') or []) if isinstance(p,dict) and '声优' in str(p.get('role',''))]) or '',
        '简介': (d.get('description') or '')[:600],
        '角色子档案': [{'name':c.get('name'),'nameOriginal':c.get('nameOriginal') or c.get('nativeName') or '',
                      'aliasStd':c.get('aliasStd') or '', 'role':c.get('role') or '',
                      'description':(c.get('description') or '')[:400],
                      'voiceActors':[{'name':v.get('name')} for v in (c.get('voiceActors') or [])],
                      'image':bool(c.get('image'))} for c in chars[:15]],
        '连载状态': d.get('statusZh') or d.get('status') or '',
        '正版阅览链接集合': [{'site':l.get('site'),'url':l.get('url'),'language':l.get('language') or '',
                           'type':l.get('type'),'note':l.get('note') or ''} for l in links[:12]],
        '数据来源': [d.get('source') or best.get('source','')] + (['内置中文数据包'] if d.get('zhPack') else []),
        '简中正版判定': {'key':ss.get('key'),'label':ss.get('label'),'sites':ss.get('sites') or []},
        '缺失标记': missing,
        'charRelations': d.get('charRelations') or [],
        '_ok': True,
    })
    return rec

def main():
    print('构建档案中…', flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        records = list(ex.map(build_one, PICKS))
    ok = [r for r in records if r.get('_ok')]
    bad = [r for r in records if not r.get('_ok')]
    for r in records: r.pop('_ok', None)
    # 三态
    yes = [r for r in ok if r['简中正版判定'].get('key') == 'yes']
    no_other = [r for r in ok if r['简中正版判定'].get('key') in ('no','other')]
    none_all = [r for r in ok if r['简中正版判定'].get('key') in ('none','unknown')]
    # 缺失清单
    missing = []
    for r in records:
        m = r.get('缺失标记') or []
        if m:
            missing.append({'品类':r['品类'],'作品':r.get('主标题') or r['检索词'],'缺失项':m})
    library = {'生成时间': time.strftime('%Y-%m-%d %H:%M:%S'),
               '说明':'真实数据构建；不可达源不硬接、不瞎编',
               '可达源':['内置中文数据包','AniList','哔哩哔哩','豆瓣','Apple Books','VNDB','MAL(仅英文标题/评分)','腾讯动漫(简体正版)','MyWaifuList/Naver Webtoon/Tapas/WEBTOON/VIZ/MANGA Plus(检索可达)'],
               '不可达源':['中文维基(SSL超时)','萌娘百科(403)','巴哈姆特(网络不可达)','Namuwiki(网络不可达)','Comic Vine(403)','DC/Marvel Wiki(网络不可达)','ANN(403)','Crunchyroll/Netflix(403)','快看漫画(空壳)','晋江(ERR)','起点(202反爬)','NovelList/Syosetu(不可达)'],
               '统计':{'档案数':len(records),'成功':len(ok),'检索缺失':len(bad),
                      '有简体正版':len(yes),'无简体正版有其他正版':len(no_other),'暂未查到任何正版':len(none_all)},
               '档案': records}
    # 同名冲突 / 错配待人工复核（用户明确要求：同名冲突生成记录交人工复核）
    review = []
    for r in records:
        t = r.get('主标题') or ''
        if '药屋少女' in t and r['品类'] == '国漫':
            review.append({'类型':'品类错配','作品':t,'问题':'《药屋少女的呢喃》为日系轻小说改，检索时被归入国漫','建议':'人工核对后改归日系漫画/轻小说'})
        if any(k in t for k in ['第二季','第三季','～蛇足篇～',' 1',' 01']) or t.endswith('篇'):
            review.append({'类型':'同名/分卷条目','作品':t,'问题':'标题含季号/卷号/篇名，可能与正传重复','建议':'人工确认是否合并到正传主条目'})
        if r['品类'] == '欧美独立漫画' and '第一季' in t:
            review.append({'类型':'媒介错配','作品':t,'问题':'《无敌少侠》检索到动画季，非欧美独立漫画原作；Comic Vine 403 不可达','建议':'人工补入漫画原作条目'})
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

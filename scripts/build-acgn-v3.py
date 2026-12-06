#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ACGN 资料库最终构建器 v3（AniList 直连，稳定高命中）。
数据源：AniList GraphQL 直连(角色+日配声优+多语言标题+简介) + i18n-v2 中文词典(标题/角色名) +
        内置中文包(中文标题/作者/关系) + MAL(声优兜底) + VNDB(视觉小说独立) + 本地API(正版判定)。
真实数据，不瞎编；中文优先；只收官方正版入口。
"""
import json, urllib.request, urllib.parse, ssl, concurrent.futures, os, time, re, sys, importlib.util
sys.path.insert(0, '/workspace/comic-vault/scripts')
import anilist_direct as A
_spec = importlib.util.spec_from_file_location('B', '/workspace/comic-vault/scripts/build-acgn-library.py')
B = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(B)

ROOT = '/workspace/comic-vault'; OUT = ROOT + '/data'

# 复用 v2 的作品清单（去掉编造/冷门不可查的词）
PICKS = [p for p in B.PICKS if p[1] not in {
    '夜Limited','带来噩梦的女人','17713','软糖人','毛骨悚然的画','超品相师',
    '重生之都市修仙','逆流而上','夜的命名术','光明纪元','蛮荒记','深渊之诗',
}]
# 替换个别冷门为真实代表作
PICKS += [
    ('韩漫','恶女是绅士','AniList',''), ('韩漫','我的妻子是鬼魂','AniList',''),
    ('条漫','僵尸传说','AniList',''), ('条漫','我的女儿是超人','AniList',''),
    ('韩国网文','绝世唐门','AniList',''), ('韩国网文','全知读者视角','AniList',''),
]

# i18n 词典（标题+角色名中文映射）
I18N = {}
try: I18N = json.load(open(OUT+'/unisearch-i18n-v2.json', encoding='utf-8'))
except Exception: pass
PACK = B.PACK_MAP
KANA = re.compile(r'[\u3040-\u30ff\uac00-\ud7af]')
CJK = re.compile(r'[\u4e00-\u9fff\uf900-\ufaff]')

def zh_name(name, name_original, meta):
    """角色名中文优先：metaMap > native汉字 > 原名。"""
    key = name_original or name or ''
    if meta and key in meta: return meta[key]
    if name_original and CJK.search(name_original) and not KANA.search(name_original):
        return name_original
    if name and CJK.search(name) and not KANA.search(name): return name
    return name or name_original

def simplified_status_from_links(links, title):
    """简中三态判定：依据自有正版链接中的简中站点。"""
    sites = []
    zh_sites = ['哔哩哔哩','bilibili','哔哩漫画','快看','腾讯动漫','ac.qq.com','起点','QQ阅读','晋江','bilinovel']
    for l in links:
        s = str(l.get('site') or ''); u = str(l.get('url') or '')
        lang = str(l.get('language') or '')
        if any(z in s or z in u for z in zh_sites) or ('中文' in lang) or ('简' in lang):
            sites.append(s or u)
    # 参考本地 API 判定的 sites（更全）
    if sites: return {'key':'yes','label':'有简体正版','sites':list(dict.fromkeys(sites))[:8]}
    # 有其他正版链接
    valid = [l for l in links if B.is_official_link(l)]
    if valid: return {'key':'other','label':'无简体正版但有其他正版','sites':[l.get('site') for l in valid[:6]]}
    return {'key':'none','label':'⚠️暂未查到任何正版链路','sites':[]}

def build_one(item):
    cat, q, prefer, note = item
    rec = {'品类': cat, '检索词': q, '备注': note}
    # 视觉小说走 VNDB
    if cat == '视觉小说' and q in B.VNDB_MAP:
        vid, en = B.VNDB_MAP[q]
        v = B.vndb_detail(vid)
        if v:
            rec.update({'主标题': q, '别名库': {'日文原名': v['title'] or '', '英文标题': v.get('altTitle') or en, '罗马音': ''},
                '作品类型':'视觉小说','连载状态':'已发行','简介':v['description'][:600],
                '角色子档案':v['characters'],'数据来源':['VNDB'],
                '简中正版判定':{'key':'none','label':'⚠️暂未查到任何正版链路','sites':[]},
                '缺失标记':['无简中正版链接','角色无中文译名（VNDB为罗马音）'], '_ok':True})
            return rec
    # 判定查 ANIME 还是 MANGA
    mtype = 'ANIME' if cat in ('动画','美漫','欧美独立漫画','国漫') else 'MANGA'
    types = ['ANIME','MANGA'] if cat in ('韩漫','条漫','轻小说','韩国网文','日系漫画') else [mtype]
    chosen = None
    for tp in types:
        rows = A.search(q, tp, per=10)
        b = A.pick(q, rows)
        if b: chosen = (tp, b); break
    if not chosen:
        rec.update({'主标题':'','数据来源':[],'简中正版判定':{'key':'none','label':'⚠️暂未查到任何正版链路','sites':[]},
                    '缺失标记':['检索系统无命中（条目缺失）'],'_ok':False}); return rec
    tp, b = chosen
    mid = b.get('id')
    m = A.parse_detail(A.detail(mid))
    if not m:
        rec.update({'主标题':'','数据来源':['AniList'],'简中正版判定':{'key':'none','label':'⚠️暂未查到任何正版链路','sites':[]},
                    '缺失标记':['详情接口无返回'],'_ok':False}); return rec
    aid = 'anilist:%s' % mid
    i18 = I18N.get(aid) or {}
    meta = i18.get('metaMap') or {}
    # 中文标题：本地词典 > 内置包 > AniList native汉字 > 检索词
    zh_title = i18.get('title') or ''
    pack_entry = PACK.get(zh_title) or PACK.get(q) or {}
    native = m.get('nativeTitle') or ''
    if not zh_title:
        zh_title = native if (native and CJK.search(native) and not KANA.search(native)) else (m.get('title') or q)
    # 角色中文化
    chars = []
    for c in (m.get('characters') or []):
        nm = zh_name(c.get('name'), c.get('nameOriginal'), meta)
        vas = [{'name': zh_name(v.get('name'), v.get('nameOriginal'), meta), 'nameOriginal': v.get('nameOriginal') or ''}
               for v in (c.get('voiceActors') or []) if v.get('name')]
        chars.append({'name': nm, 'nameOriginal': c.get('nameOriginal') or c.get('name') or '',
                      'role': c.get('role') or '', 'description': c.get('description') or '',
                      'voiceActors': vas, 'image': bool(c.get('image')), 'source': 'AniList'})
    # MAL 动画声优兜底（AniList 没声优的角色）
    if cat in ('动画','美漫','欧美独立漫画') and tp == 'ANIME':
        from mal_scrape import enrich
        mal_chars, _ = enrich([m.get('englishTitle') or '', m.get('title') or '', (m.get('titles') or {}).get('romaji') or ''], 'anime', 22)
        if mal_chars:
            chars, added = B.merge_mal_chars(chars, mal_chars)
    # 正版链接 + 简中判定
    links = [l for l in (m.get('links') or []) if B.is_official_link(l)]
    # 结合本地 API 的 simplifiedStatus（更权威，含 B站/腾讯动漫）
    ss = simplified_status_from_links(m.get('links') or [], q)
    s_api, d_api = B.http(B.API + '/detail?id=' + urllib.parse.quote('anilist:%s' % mid, safe=''), timeout=25)
    if s_api == 200 and isinstance(d_api, dict) and d_api.get('simplifiedStatus'):
        ss = d_api['simplifiedStatus']
        # 本地详情里的正版链接也并进来
        for l in (d_api.get('links') or []):
            if B.is_official_link(l) and l not in links: links.append(l)
        # charRelations 从本地包补
    char_rel = (d_api.get('charRelations') or []) if (s_api == 200 and isinstance(d_api, dict)) else []
    # 简介中文优先
    desc = i18.get('desc') or m.get('description') or ''
    # 作者/作画/制作组
    studios = ' / '.join([s.get('name','') for s in (m.get('studios') or []) if isinstance(s,dict)])
    missing = []
    if not chars: missing.append('角色资料单薄/缺失')
    if not links: missing.append('无正版阅览链接')
    if ss.get('key') in ('none','unknown'): missing.append('无简体正版')
    if not native: missing.append('缺日文/韩文原名')
    if not m.get('englishTitle'): missing.append('缺英文标题')
    rec.update({
        '主标题': zh_title,
        '别名库': {'日文原名': native, '英文标题': m.get('englishTitle') or '',
                  '罗马音': (m.get('titles') or {}).get('romaji') or '',
                  '台版译名': '', '圈内俗称': ' / '.join((m.get('synonyms') or [])[:6])},
        '作品类型': m.get('format') or '', '作者': pack_entry.get('author') or '',
        '作画': pack_entry.get('artist') or '', '制作组': studios, '声优': '',
        '简介': desc[:600],
        '角色子档案': [{'name':c.get('name'),'nameOriginal':c.get('nameOriginal') or '',
                      'role':c.get('role') or '', 'description':(c.get('description') or '')[:400],
                      'voiceActors':c.get('voiceActors') or [], 'image':bool(c.get('image'))} for c in chars[:26]],
        '连载状态': m.get('status') or '',
        '正版阅览链接集合': [{'site':l.get('site'),'url':l.get('url'),'language':l.get('language') or '',
                           'type':l.get('type'),'note':l.get('note') or ''} for l in links[:12]],
        '数据来源': list(dict.fromkeys(['AniList'] + (['内置中文数据包'] if zh_title in PACK else []) + (['本地中文词典'] if i18 else []))),
        '简中正版判定': {'key':ss.get('key'),'label':ss.get('label'),'sites':ss.get('sites') or []},
        '缺失标记': missing, 'charRelations': char_rel, '_ok': True,
    })
    return rec

def main():
    print('v3 构建 %d 部（AniList 直连）…' % len(PICKS), flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        records = list(ex.map(build_one, PICKS))
    ok = [r for r in records if r.get('_ok') and r.get('角色子档案')]
    bad = [r for r in records if not (r.get('_ok') and r.get('角色子档案'))]
    for r in records: r.pop('_ok', None)
    yes = [r for r in ok if r['简中正版判定'].get('key') == 'yes']
    no_other = [r for r in ok if r['简中正版判定'].get('key') in ('no','other')]
    none_all = [r for r in ok if r['简中正版判定'].get('key') in ('none','unknown')]
    missing = [{'品类':r['品类'],'作品':r.get('主标题') or r['检索词'],'缺失项':r.get('缺失标记') or []}
               for r in records if r.get('缺失标记')]
    lib = {'生成时间': time.strftime('%Y-%m-%d %H:%M:%S'),
           '说明':'真实数据构建 v3；AniList GraphQL 直连 + MAL + VNDB + 中文词典；中文优先、只收官方正版入口',
           '可达源':['AniList(GraphQL直连,角色+日配声优+多语言标题)','MAL(动画角色+声优真实抓取)','内置中文数据包','本地中文词典(标题/角色名/简介)','VNDB(视觉小说独立)','哔哩哔哩','豆瓣','Apple Books','腾讯动漫','MANGA Plus/VIZ/WEBTOON/Tapas(检索可达)'],
           '不可达源':['中文维基(网络不可达)','萌娘百科(403)','巴哈姆特(连接重置)','Namuwiki(网络不可达)','Comic Vine(403)','DC/Marvel Wiki(网络不可达)','ANN(403)','Anime-Planet(403)','Jikan(网络不可达)','Crunchyroll/Netflix(403)','快看(空壳)','起点(202反爬)','NovelList/Syosetu/KakaoPage(不可达)'],
           '统计':{'档案数':len(records),'成功':len(ok),'检索缺失':len(bad),
                   '有简体正版':len(yes),'无简体正版有其他正版':len(no_other),'暂未查到任何正版':len(none_all),
                   '有日配声优角色':sum(1 for r in ok for c in r.get('角色子档案',[]) if c.get('voiceActors'))},
           '档案': records}
    review = []
    for r in records:
        t = r.get('主标题') or ''
        if any(k in t for k in ['第二季','第三季','～蛇足篇～',' 1',' 01']) or t.endswith('篇'):
            review.append({'类型':'同名/分卷条目','作品':t,'问题':'标题含季号/卷号，可能与正传重复','建议':'人工确认是否合并'})
    json.dump(lib, open(OUT+'/acgn-library.json','w',encoding='utf-8'), ensure_ascii=False, indent=2)
    json.dump({'缺失清单':missing,'暂无简体正版清单':[
        {'品类':r['品类'],'作品':r.get('主标题') or r['检索词'],'判定':r['简中正版判定'].get('label'),
         '其他正版':r['简中正版判定'].get('sites') or []} for r in ok if r['简中正版判定'].get('key') != 'yes'],
        '待人工复核':review}, open(OUT+'/reports.json','w',encoding='utf-8'), ensure_ascii=False, indent=2)
    print('统计:', lib['统计'])

if __name__ == '__main__':
    main()

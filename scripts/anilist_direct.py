#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AniList GraphQL 直连（POST），绕开本地聚合API的限流不稳定。
按标题搜索 ANIME/MANGA，抓完整角色+日配声优+多语言标题+简介+正版链接。
带 429 退避、结果缓存。"""
import urllib.request, urllib.error, json, ssl, time, threading

CTX = ssl.create_default_context(); CTX.check_hostname = False; CTX.verify_mode = ssl.CERT_NONE
UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
      'Content-Type': 'application/json', 'Accept': 'application/json'}
URL = 'https://graphql.anilist.co'
_lock = threading.Lock()
_cache = {}
_last = [0.0]
MIN_GAP = 0.35  # 控制速率，避免 429

SEARCH_Q = '''query($q:String,$type:MediaType,$per:Int){
 Page(page:1,perPage:$per){media(search:$q,type:$type,sort:[SEARCH_MATCH]){
  id type format status seasonYear title{romaji native english userPreferred}
  synonyms countryOfOrigin averageScore coverImage{large}
 }}}'''
DETAIL_Q = '''query($id:Int){
 Media(id:$id){
  id type format statusVersion:status version:status year:seasonYear
  title{romaji native english userPreferred} synonyms description(asHtml:false)
  countryOfOrigin averageScore popularity coverImage{large extraLarge}
  genres studios(isMain:true){nodes{name}} externalLinks{site url type language}
  characters(sort:[ROLE,RELEVANCE],perPage:30){edges{role
   node{name{full native} image{large} siteUrl dateOfBirth{year month day} gender bloodType age}
   voiceActors(language:JAPANESE,sort:[RELEVANCE]){name{full native} image{large}}
  }}
  relations{edges{relationType node{id title{romaji english native} type format coverImage{large} siteUrl}}}
 }
}'''

def _gql(query, variables, retries=4):
    body = json.dumps({'query': query, 'variables': variables}, ensure_ascii=False).encode('utf-8')
    for attempt in range(retries):
        with _lock:
            dt = time.time() - _last[0]
            if dt < MIN_GAP:
                time.sleep(MIN_GAP - dt)
            _last[0] = time.time()
        try:
            req = urllib.request.Request(URL, data=body, headers=UA)
            with urllib.request.urlopen(req, timeout=25, context=CTX) as r:
                d = json.loads(r.read().decode('utf-8', 'ignore'))
                if 'errors' in d and not d.get('data'):
                    msg = str(d['errors'])[:120]
                    if '429' in msg or 'limit' in msg.lower():
                        time.sleep(2 + attempt * 2); continue
                    return None
                return d.get('data')
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503):
                time.sleep(2 + attempt * 2); continue
            return None
        except Exception:
            time.sleep(1 + attempt); continue
    return None

def search(title, media_type='ANIME', per=8):
    key = ('s', title, media_type)
    if key in _cache: return _cache[key]
    data = _gql(SEARCH_Q, {'q': title, 'type': media_type, 'per': per})
    rows = (data or {}).get('Page', {}).get('media', []) or []
    _cache[key] = rows
    return rows

def _sim(a, b):
    import re
    a = re.sub(r'[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]', '', str(a or '').lower())
    b = re.sub(r'[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]', '', str(b or '').lower())
    if not a or not b: return 0.0
    if a in b or b in a: return 1.0
    common = sum(1 for ch in set(a) if ch in b)
    return common / max(len(set(a)), 1)

def pick(title, rows):
    """按标题相似度选最佳条目（要求实质匹配，避免错配）。"""
    if not rows: return None
    best, bs = None, -1
    for r in rows:
        t = r.get('title') or {}
        names = [t.get('romaji'), t.get('native'), t.get('english'), t.get('userPreferred')] + (r.get('synonyms') or [])
        sc = max(_sim(title, n) for n in names if n) if any(names) else 0
        if sc > bs: best, bs = r, sc
    return best if bs >= 0.34 else None

def detail(media_id):
    key = ('d', media_id)
    if key in _cache: return _cache[key]
    data = _gql(DETAIL_Q, {'id': int(media_id)})
    m = (data or {}).get('Media') if data else None
    _cache[key] = m
    return m

def parse_detail(m):
    """把 AniList Media 转成资料库需要的结构。"""
    if not m: return None
    t = m.get('title') or {}
    chars = []
    for e in (m.get('characters') or {}).get('edges', []) or []:
        c = e.get('node') or {}
        nm = c.get('name') or {}
        vas = []
        for v in (e.get('voiceActors') or []):
            vn = v.get('name') or {}
            vas.append({'name': vn.get('full') or vn.get('native') or '',
                        'nameOriginal': vn.get('native') or '', 'image': (v.get('image') or {}).get('large') or ''})
        dob = c.get('dateOfBirth') or {}
        birthday = ''
        if dob.get('year'): birthday = '%s-%02d-%02d' % (dob['year'], dob.get('month') or 1, dob.get('day') or 1)
        chars.append({'name': nm.get('full') or nm.get('native') or '', 'nameOriginal': nm.get('native') or '',
                      'role': '主要角色' if str(e.get('role','')).upper() == 'MAIN' else '重要配角',
                      'voiceActors': vas, 'image': (c.get('image') or {}).get('large') or '',
                      'sourceUrl': c.get('siteUrl') or '', 'birthday': birthday,
                      'description': '', 'source': 'AniList'})
    links = []
    for l in (m.get('externalLinks') or []):
        links.append({'site': l.get('site'), 'url': l.get('url'), 'type': l.get('type'),
                      'language': l.get('language'), 'note': ''})
    return {
        'id': 'anilist:%s' % m.get('id'),
        'title': t.get('userPreferred') or t.get('romaji') or '',
        'nativeTitle': t.get('native') or '', 'englishTitle': t.get('english') or '',
        'titles': {'romaji': t.get('romaji') or '', 'native': t.get('native') or '', 'english': t.get('english') or ''},
        'synonyms': m.get('synonyms') or [], 'description': (m.get('description') or '')[:900],
        'format': m.get('format') or '', 'category': str(m.get('type') or '').lower(),
        'status': m.get('status') or '', 'year': m.get('year'),
        'country': m.get('countryOfOrigin') or '', 'score': m.get('averageScore'),
        'cover': (m.get('coverImage') or {}).get('large') or '',
        'studios': [{'name': s.get('name')} for s in ((m.get('studios') or {}).get('nodes') or [])],
        'characters': chars, 'links': links, 'source': 'AniList',
    }

if __name__ == '__main__':
    rows = search('孤独摇滚', 'ANIME')
    b = pick('孤独摇滚', rows)
    print('pick:', b and b['title']['romaji'])
    if b:
        d = parse_detail(detail(b['id']))
        print('chars:', len(d['characters']), 'VA:', sum(1 for c in d['characters'] if c['voiceActors']))

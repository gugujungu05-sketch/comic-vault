#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""增量重试缺失条目：串行+稳健重试，命中后替换原档案。"""
import json, sys, os, time, importlib.util
_spec = importlib.util.spec_from_file_location('B', '/workspace/comic-vault/scripts/build-acgn-library.py')
B = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(B)

D = B.OUT + '/acgn-library.json'
lib = json.load(open(D, encoding='utf-8'))
records = lib['档案']

def has_data(r):
    # 有角色档案即算成功（视觉小说无正版链接是正常的，符合三态规则）
    return bool(r.get('角色子档案'))

missing = [r for r in records if not has_data(r)]
print('待重试缺失:', len(missing), flush=True)

fixed = 0
for i, r in enumerate(missing, 1):
    item = (r['品类'], r['检索词'], '', r.get('备注', ''))
    # 串行：search(3次重试) + detail(3次重试)
    new = B.build_one(item)
    ok = bool(new.get('角色子档案') or new.get('正版阅览链接集合'))
    new.pop('_ok', None)
    if ok:
        r.clear(); r.update(new); fixed += 1
    if i % 10 == 0:
        print('  进度 %d/%d 已补 %d' % (i, len(missing), fixed), flush=True)

# 重算统计
ok_all = [r for r in records if has_data(r)]
bad_all = [r for r in records if not has_data(r)]
yes = [r for r in ok_all if r['简中正版判定'].get('key') == 'yes']
no_other = [r for r in ok_all if r['简中正版判定'].get('key') in ('no','other')]
none_all = [r for r in ok_all if r['简中正版判定'].get('key') in ('none','unknown')]
lib['统计'] = {'档案数': len(records), '成功': len(ok_all), '检索缺失': len(bad_all),
               '有简体正版': len(yes), '无简体正版有其他正版': len(no_other), '暂未查到任何正版': len(none_all),
               '有日配声优角色': sum(1 for r in ok_all for c in r.get('角色子档案',[]) if c.get('voiceActors'))}
lib['生成时间'] = time.strftime('%Y-%m-%d %H:%M:%S')
json.dump(lib, open(D,'w',encoding='utf-8'), ensure_ascii=False, indent=2)

# 重建 reports
missing_list = []
for r in records:
    m = r.get('缺失标记') or []
    if m: missing_list.append({'品类':r['品类'],'作品':r.get('主标题') or r['检索词'],'缺失项':m})
review = []
for r in records:
    t = r.get('主标题') or ''
    if any(k in t for k in ['第二季','第三季','～蛇足篇～',' 1',' 01']) or t.endswith('篇'):
        review.append({'类型':'同名/分卷条目','作品':t,'问题':'标题含季号/卷号/篇名，可能与正传重复','建议':'人工确认是否合并到正传主条目'})
json.dump({'缺失清单':missing_list,'暂无简体正版清单':[
    {'品类':r['品类'],'作品':r.get('主标题') or r['检索词'],
     '判定':r['简中正版判定'].get('label'),'其他正版':r['简中正版判定'].get('sites') or []}
    for r in ok_all if r['简中正版判定'].get('key') != 'yes'], '待人工复核':review},
    open(B.OUT+'/reports.json','w',encoding='utf-8'), ensure_ascii=False, indent=2)
print('完成：补回 %d 部，最终成功 %d/%d' % (fixed, len(ok_all), len(records)))
print('统计:', lib['统计'])

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 library.json / reports.json 生成三份最终交付文档。"""
import json, shutil, re
D = '/workspace/comic-vault/data'
W = '/workspace'

def clean_sites(sites):
    """剔除明确非官方正版的站点名（机翻/资料站/搜索页）。"""
    bad = ['免费在线','机翻','Novel Updates','原作资料','资料/','搜索','维基','百科']
    return [s for s in (sites or []) if not any(b in str(s) for b in bad)]
lib = json.load(open(D+'/acgn-library.json', encoding='utf-8'))
rep = json.load(open(D+'/reports.json', encoding='utf-8'))

# 文档1：完整作品档案
L = ["# ACGN 多源资料库 · 完整作品档案\n",
     f"> 生成时间：{lib['生成时间']}　|　档案 {lib['统计']['档案数']} 部（成功 {lib['统计']['成功']} / 检索缺失 {lib['统计']['检索缺失']}）\n",
     "> 数据原则：中文优先、多源交叉、只收官方正版入口；连不上的源不硬接、不瞎编。\n",
     "\n## 检索源可达性实测（2026-12-06 本机实测）\n",
     "**可用**：" + "、".join(lib['可达源']) + "\n",
     "**不可达/受限（已跳过）**：" + "、".join(lib['不可达源']) + "\n",
     f"\n**简中三态**：✅有简体正版 {lib['统计']['有简体正版']} · ❌无简中但有其他正版 {lib['统计']['无简体正版有其他正版']} · ⚠️暂未查到任何正版 {lib['统计']['暂未查到任何正版']}\n",
     "\n## 作品档案明细\n"]
for i, r in enumerate(lib['档案'], 1):
    ss = r['简中正版判定']
    mark = {'yes':'✅有简体正版','no':'❌无简中·有其他正版','other':'❌无简中·有其他正版',
            'none':'⚠️暂未查到任何正版链路','unknown':'⚠️未知待复核'}.get(ss.get('key'), ss.get('label'))
    nm = r.get('主标题') or r['检索词']
    L.append(f"\n### {i}. [{r['品类']}] {nm}\n")
    if not r.get('角色子档案') and not r.get('正版阅览链接集合'):
        L.append(f"- **状态**：检索无有效命中（{', '.join(r.get('缺失标记') or [])}）\n")
        continue
    alias = r.get('别名库', {})
    L.append(f"- **别名库**：日/韩原名「{alias.get('日文原名','')}」· 英文「{alias.get('英文标题','')}」· 罗马音「{alias.get('罗马音','')}」· 俗称「{alias.get('圈内俗称','')}」\n")
    L.append(f"- **类型**：{r.get('作品类型','')}　**作者**：{r.get('作者','')}　**作画**：{r.get('作画','')}　**制作组**：{r.get('制作组','')}\n")
    L.append(f"- **状态**：{r.get('连载状态','')}　**数据源**：{' + '.join(r.get('数据来源') or [])}\n")
    _sites = clean_sites(ss.get('sites'))
    L.append(f"- **简中判定**：{mark}" + (f"（{'、'.join(_sites)}）" if _sites else "") + "\n")
    L.append(f"- **简介**：{(r.get('简介','') or '')[:220]}…\n")
    chars = r.get('角色子档案') or []
    if chars:
        L.append(f"- **角色档案（{len(chars)}）**：" + "、".join((c.get('name') or '') for c in chars[:12]) + "\n")
    links = r.get('正版阅览链接集合') or []
    if links:
        L.append("- **正版入口**（均为官方正版，简中前置）：\n")
        for l in links[:8]:
            L.append(f"  - [{l.get('site')}]({l.get('url')})（{l.get('language') or l.get('type') or '正版'}）\n")
    if r.get('缺失标记'):
        L.append(f"- **缺失**：{', '.join(r['缺失标记'])}\n")
open(W+'/ACGN资料库-完整作品档案.md','w',encoding='utf-8').write(''.join(L))

# 文档2：缺失资料清单
M = ["# ACGN 资料库 · 缺失资料清单\n",
     f"> 共 {len(rep['缺失清单'])} 条缺失记录；来源分三类：源站物理不可达、检索条目缺失、字段空缺（均如实标注，不填充编造内容）\n",
     "\n## 缺失明细\n",
     "\n| 品类 | 作品 | 缺失项 |\n|---|---|---|\n"]
for x in rep['缺失清单']:
    M.append(f"| {x['品类']} | {x['作品']} | {', '.join(x['缺失项'])} |\n")
M.append("\n## 待人工复核（同名冲突 / 错配）\n")
M.append("| 类型 | 作品 | 问题 | 建议 |\n|---|---|---|---|\n")
for x in rep['待人工复核']:
    M.append(f"| {x['类型']} | {x['作品']} | {x['问题']} | {x['建议']} |\n")
M.append("\n## 不可达源说明（物理限制，非遗漏）\n")
for s in lib['不可达源']:
    M.append(f"- {s}\n")
M.append("\n## 冷门条目人工增补入口\n")
M.append("- 内置中文数据包 `data/unisearch-zh-pack.json` 的 `entries[]` 可新增：`keys`（多语种别名）、`characters[]`、`charRelations[]`、`relations[]`、`platforms[]`。\n")
M.append("- 视觉小说独立存放在 VNDB 档案（`va.character.name` / `va.staff.name` 拿角色+声优），不与普通条目混存。构建脚本见 artifact 目录 `build_library.py`。\n")
open(W+'/ACGN资料库-缺失资料清单.md','w',encoding='utf-8').write(''.join(M))

# 文档3：暂无简体正版清单
S = ["# ACGN 资料库 · 暂无简体正版清单\n",
     f"> 共 {len(rep['暂无简体正版清单'])} 部作品未判定为【有简体正版】。判定基准：在哔哩哔哩/哔哩漫画/快看/腾讯动漫/起点/QQ阅读/晋江检索到可阅览官方上架条目才算有；台版/日韩原版/英译正版不算；试读有效；企划/预告不算；核验失败标「未知待复核」。\n",
     "\n| 品类 | 作品 | 判定 | 其他正版链路 |\n|---|---|---|---|\n"]
for x in rep['暂无简体正版清单']:
    S.append(f"| {x['品类']} | {x['作品']} | {x['判定']} | {', '.join(clean_sites(x['其他正版'])) or '—'} |\n")
S.append("\n> 注：仅台版/日原版/英译的记为「无简体正版，有其他正版」；完全查不到官方入口的记为「暂未查到任何正版链路」——这不等于可以去看盗版，只代表当前核验范围内没有可确认的官方入口。\n")
open(W+'/ACGN资料库-暂无简体正版清单.md','w',encoding='utf-8').write(''.join(S))

shutil.copy(D+'/acgn-library.json', W+'/ACGN资料库-完整档案.json')
print("三份 Markdown + JSON 已生成")
for f in ['ACGN资料库-完整作品档案.md','ACGN资料库-缺失资料清单.md','ACGN资料库-暂无简体正版清单.md','ACGN资料库-完整档案.json']:
    import os
    print(f"  {f} {os.path.getsize(W+'/'+f)} bytes")

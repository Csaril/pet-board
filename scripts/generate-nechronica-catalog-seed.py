#!/usr/bin/env python3
"""Генерирует server/modules/nechronica/catalog-seed.ts из Necronica - tools.xlsx."""
import json
import re
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'Necronica - tools.xlsx'
TARGET = ROOT / 'server' / 'modules' / 'nechronica' / 'catalog-seed.ts'

NS = {
    's': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
    'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
}

BASIC_SET_COUNTS: list[tuple[str, int]] = [
    ('Brain', 1),
    ('Eyeballs', 1),
    ('Jaw', 1),
    ('Fist', 1),
    ('Forearm', 1),
    ('Shoulder', 1),
    ('Spine', 1),
    ('Entrails', 2),
    ('Foot', 1),
    ('Bone', 2),
]

def normalize_value(raw: str, cell_type: str) -> str:
    value = raw.replace('\r\n', '\n').replace('\r', '\n').strip()
    if not value:
        return ''
    # Excel сохраняет целые числа в Range/Cost как 0.0 / 1.0
    if cell_type in ('', 'n') and re.fullmatch(r'-?\d+\.0+', value):
        return value.split('.', 1)[0]
    return value

def read_xlsx(path: Path) -> dict[str, list[tuple[int, dict[str, str]]]]:
    with zipfile.ZipFile(path) as z:
        shared: list[str] = []
        if 'xl/sharedStrings.xml' in z.namelist():
            root = ET.fromstring(z.read('xl/sharedStrings.xml'))
            for si in root.findall('s:si', NS):
                shared.append(''.join(t.text or '' for t in si.findall('.//s:t', NS)))
        wb = ET.fromstring(z.read('xl/workbook.xml'))
        rels = ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))
        relmap = {r.attrib['Id']: r.attrib['Target'] for r in rels}
        result: dict[str, list[tuple[int, dict[str, str]]]] = {}
        for sh in wb.findall('.//s:sheet', NS):
            name = sh.attrib['name']
            rid = sh.attrib['{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id']
            target = relmap[rid].lstrip('/')
            if not target.startswith('xl/'):
                target = 'xl/' + target
            sroot = ET.fromstring(z.read(target))
            rows: list[tuple[int, dict[str, str]]] = []
            for row in sroot.findall('.//s:sheetData/s:row', NS):
                cells: dict[str, str] = {}
                for c in row.findall('s:c', NS):
                    col = re.match(r'([A-Z]+)', c.attrib['r']).group(1)
                    t = c.attrib.get('t', '')
                    v = c.find('s:v', NS)
                    is_el = c.find('s:is', NS)
                    if t == 's' and v is not None:
                        val = normalize_value(shared[int(v.text)], 's')
                    elif t == 'inlineStr' and is_el is not None:
                        val = normalize_value(''.join(x.text or '' for x in is_el.findall('.//s:t', NS)), 's')
                    elif t == 'b' and v is not None:
                        val = 'TRUE' if v.text == '1' else 'FALSE'
                    elif v is not None:
                        val = normalize_value(v.text or '', t)
                    else:
                        val = ''
                    if val != '':
                        cells[col] = val
                if cells:
                    rows.append((int(row.attrib.get('r', 0)), cells))
            result[name] = rows
        return result

def slug(text: str) -> str:
    return re.sub(r'[^a-z0-9]+', '-', text.lower()).strip('-')

def parse_tier(raw: str) -> tuple[int, str]:
    m = re.fullmatch(r'Tier\s*([123])(?:\s*\((DoD)\))?', raw.strip(), flags=re.I)
    if not m:
        raise ValueError(f'Неизвестный Tier/тип: {raw!r}')
    return int(m.group(1)), ('dod' if m.group(2) else 'ordinary')

def parse_placement(raw: str) -> str:
    mapping = {'head': 'head', 'arms': 'arms', 'torso': 'torso', 'legs': 'legs', 'any': 'any'}
    key = raw.strip().lower()
    if key not in mapping:
        raise ValueError(f'Неизвестное расположение: {raw!r}')
    return mapping[key]

def parse_ability_type(raw: str) -> str:
    key = raw.strip().lower()
    if key in ('skills', 'class skill'):
        return 'ordinary'
    if key == 'special skill':
        return 'special'
    if key == 'dod':
        return 'dod'
    raise ValueError(f'Неизвестный тип способности: {raw!r}')

def require_fields(sheet: str, rnum: int, cells: dict[str, str], keys: str) -> None:
    missing = [k for k in keys if not cells.get(k, '').strip()]
    if missing:
        raise ValueError(f'{sheet} строка {rnum}: пустые столбцы {missing}')

def main() -> None:
    if not SOURCE.exists():
        raise SystemExit(f'Не найден файл: {SOURCE}')
    sheets = read_xlsx(SOURCE)

    groups: list[dict] = []
    group_ids: dict[tuple[str, str], str] = {}
    abilities: list[dict] = []
    body_presets: list[dict] = []
    seen_ids: set[str] = set()
    group_order: Counter[tuple[str, str]] = Counter()
    ability_order: Counter[str] = Counter()

    for sheet_name, kind in (('Позиции', 'position'), ('Классы', 'class')):
        for rnum, c in sheets[sheet_name][1:]:
            require_fields(sheet_name, rnum, c, 'ABCDEFG')
            gname = c['A']
            gkey = (kind, gname)
            if gkey not in group_ids:
                prefix = 'pos' if kind == 'position' else 'cls'
                gid = f'ncat2-p-{prefix}-{slug(gname)}'
                if gid in seen_ids:
                    raise ValueError(f'Дубликат ID группы: {gid}')
                seen_ids.add(gid)
                group_ids[gkey] = gid
                okey = ('player', kind)
                groups.append({
                    'id': gid, 'scope': 'player', 'kind': kind,
                    'name': gname, 'orderIndex': group_order[okey],
                })
                group_order[okey] += 1
            gid = group_ids[gkey]
            aid = f'{gid}-{slug(c["B"])}'
            if aid in seen_ids:
                raise ValueError(f'Дубликат ID способности ({sheet_name} R{rnum}): {aid}')
            seen_ids.add(aid)
            abilities.append({
                'id': aid, 'scope': 'player', 'groupId': gid,
                'type': parse_ability_type(c['C']),
                'name': c['B'], 'source': gname, 'abilityType': c['C'],
                'timing': c['D'], 'cost': c['E'], 'range': c['F'], 'effect': c['G'],
                'orderIndex': ability_order[gid],
            })
            ability_order[gid] += 1

    body_order: Counter[tuple[str, str, int]] = Counter()
    for sheet_name, category in (('ARM', 'armaments'), ('ENCH', 'enhancements'), ('MUT', 'mutations')):
        for rnum, c in sheets[sheet_name][1:]:
            require_fields(sheet_name, rnum, c, 'ABCDEFG')
            tier, btype = parse_tier(c['A'])
            placement = parse_placement(c['C'])
            bid = f'ncat2-p-{category[:3]}-t{tier}-{btype}-{slug(c["B"])}'
            if bid in seen_ids:
                raise ValueError(f'Дубликат ID части тела ({sheet_name} R{rnum}): {bid}')
            seen_ids.add(bid)
            okey = ('player', category, tier)
            body_presets.append({
                'id': bid, 'scope': 'player', 'category': category,
                'tier': tier, 'type': btype, 'placement': placement,
                'name': c['B'], 'timing': c['D'], 'cost': c['E'],
                'range': c['F'], 'effect': c['G'],
                'orderIndex': body_order[okey],
            })
            body_order[okey] += 1

    basic_ids_by_name: dict[str, str] = {}
    for index, (rnum, c) in enumerate(sheets['Basic Parts'][1:]):
        require_fields('Basic Parts', rnum, c, 'ABCDEF')
        placement = parse_placement(c['B'])
        if placement == 'any':
            raise ValueError(f'Basic Parts R{rnum}: базовая часть не может иметь placement=any')
        bid = f'ncat2-basic-{slug(c["A"])}'
        if bid in seen_ids:
            raise ValueError(f'Дубликат ID базовой части: {bid}')
        seen_ids.add(bid)
        basic_ids_by_name[c['A']] = bid
        body_presets.append({
            'id': bid, 'scope': 'shared', 'category': 'basic',
            'tier': None, 'type': 'ordinary', 'placement': placement,
            'name': c['A'], 'timing': c['C'], 'cost': c['D'],
            'range': c['E'], 'effect': c['F'],
            'orderIndex': index,
        })

    basic_set_quantities: dict[str, int] = {}
    for name, qty in BASIC_SET_COUNTS:
        if name not in basic_ids_by_name:
            raise ValueError(f'Не найдена базовая часть для набора: {name}')
        basic_set_quantities[basic_ids_by_name[name]] = qty

    header = """// Автогенерируется скриптом scripts/generate-nechronica-catalog-seed.py из Necronica - tools.xlsx.
// Не редактируйте вручную — перезапустите скрипт после обновления таблицы.
import type {
  NechronicaCatalogAbilityType,
  NechronicaCatalogBodyCategory,
  NechronicaCatalogBodyType,
  NechronicaCatalogGroupKind,
  NechronicaCatalogPlacement,
  NechronicaCatalogScope,
  NechronicaCatalogTier,
} from '../../../src/shared/nechronica-catalog.js';

export interface NechronicaSeedGroup {
  id: string;
  scope: NechronicaCatalogScope;
  kind: NechronicaCatalogGroupKind;
  name: string;
  orderIndex: number;
}

export interface NechronicaSeedAbility {
  id: string;
  scope: NechronicaCatalogScope;
  groupId: string;
  type: NechronicaCatalogAbilityType;
  name: string;
  source: string;
  abilityType: string;
  timing: string;
  cost: string;
  range: string;
  effect: string;
  orderIndex: number;
}

export interface NechronicaSeedBodyPreset {
  id: string;
  scope: NechronicaCatalogScope | 'shared';
  category: NechronicaCatalogBodyCategory;
  tier: NechronicaCatalogTier | null;
  type: NechronicaCatalogBodyType;
  placement: NechronicaCatalogPlacement;
  name: string;
  timing: string;
  cost: string;
  range: string;
  effect: string;
  orderIndex: number;
}
"""
    content = (
        header
        + f'\nexport const NECHRONICA_SEED_GROUPS: readonly NechronicaSeedGroup[] = {json.dumps(groups, ensure_ascii=False, indent=2)};\n'
        + f'\nexport const NECHRONICA_SEED_ABILITIES: readonly NechronicaSeedAbility[] = {json.dumps(abilities, ensure_ascii=False, indent=2)};\n'
        + f'\nexport const NECHRONICA_SEED_BODY_PRESETS: readonly NechronicaSeedBodyPreset[] = {json.dumps(body_presets, ensure_ascii=False, indent=2)};\n'
        + f'\nexport const NECHRONICA_BASIC_SET_QUANTITIES: Readonly<Record<string, number>> = {json.dumps(basic_set_quantities, ensure_ascii=False, indent=2)};\n'
    )
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_text(content, encoding='utf-8')
    print(f'OK: {TARGET.relative_to(ROOT)}')
    print(f'  groups={len(groups)}, abilities={len(abilities)}, bodyPresets={len(body_presets)}, basicSetTotal={sum(basic_set_quantities.values())}')

if __name__ == '__main__':
    main()
    
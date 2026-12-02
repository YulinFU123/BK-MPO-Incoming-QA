"""Read-only location fields derived from the selected station code."""
from functools import lru_cache
import re
import unicodedata

from . import tabular


LABELS = {
    'stationCampus': '工位园区',
    'stationBuilding': '工位楼栋',
    'stationLine': '工位产线',
    'stationFloor': '工位楼层',
    'stationNumber': '工位编号',
}
FIELD_INDEX = {field: index for index, field in enumerate(LABELS)}
HEADER_GROUPS = (
    frozenset(('工位',)),
    frozenset(('工位编码', '工位代码', 'workstation', 'workstationcode', 'stationcode')),
    frozenset(('报告工位', '责任工位', 'reportstation')),
)
CAMPUSES = {'HW': '洪湾'}
DASHES = str.maketrans({char: '-' for char in '‐‑‒–—−'})
CODE = re.compile(
    r'([A-Z]{1,8})([0-9]{1,8})-([A-Z0-9]{1,24})-((?:B)?[0-9]{1,4}F)'
    r'-([A-Z0-9]{1,32}(?:-[A-Z0-9]{1,32}){0,7})'
)


def binding(source):
    if source.get('kind') != 'defects':
        return None
    if '_stationBinding' in source:
        return source['_stationBinding']
    columns = source.get('columns', ())
    explicit = source.get('stationColumn')
    if explicit:
        return next((column for column in columns if column['id'] == explicit), None)
    for aliases in HEADER_GROUPS:
        matches = [column for column in columns if tabular.norm(column['label']) in aliases]
        if matches:
            return matches[0] if len(matches) == 1 else None
    return None


def prepared(source):
    if '_stationBinding' in source:
        return source
    return {**source, '_stationBinding': binding(source)}


def metadata(source):
    column = binding(source)
    return {'columnId': column['id'], 'label': column['label']} if column else None


def columns(source):
    return [{'id': field, 'label': label, 'type': 'text'} for field, label in LABELS.items()] if binding(source) else []


@lru_cache(maxsize=8192)
def _decode(text):
    text = unicodedata.normalize('NFKC', text).strip().translate(DASHES).upper()
    parts = CODE.fullmatch('-'.join(part.strip() for part in text.split('-')))
    if not parts:
        return ()
    campus, building, line, floor, suffix = parts.groups()
    return CAMPUSES.get(campus, campus), building + '栋', line, floor, suffix


def decode(raw):
    return _decode(raw) if isinstance(raw, str) and 0 < len(raw) <= 128 else ()


def value(row, field, source):
    column = binding(source)
    raw = row.get('values', {}).get(column['id']) if column else None
    parts = decode(raw)
    return parts[FIELD_INDEX[field]] if parts else ''

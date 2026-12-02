"""Read the displayed values of a pasted shift-production table."""
import csv
import io
import re
from pathlib import Path
from tempfile import TemporaryDirectory

from . import store, tabular

SHEET = '粘贴产量'
COLUMNS = ('日期', '在制工序', '班次', '实际产量')
SHIFTS = {'白班': '白班', '晚班': '晚班', '夜班': '晚班'}
HEADINGS = (
    {'日期', '业务日期', '生产日期'}, {'在制工序', '工序', '生产工序'},
    {'班次', '班别'}, {'当日产能有公式', '当日产能', '实际产量', '产量'},
)


def table_rows(text):
    if not isinstance(text, str) or not text.strip() or len(text) > 500000:
        raise ValueError('请粘贴含表头的产量表，每次最多50万字。')
    text = text.strip('\r\n\ufeff')
    if '\t' in text:
        return [[v.strip() for v in row] for row in csv.reader(io.StringIO(text), delimiter='\t')]
    lines = [line.strip() for line in text.splitlines()]
    if not any('|' in line for line in lines):
        raise ValueError('请从 Excel 连同表头复制单元格，或粘贴用竖线分列的表格。')
    rows = []
    for line in lines:
        cells = [v.strip() for v in line.removeprefix('|').removesuffix('|').split('|')]
        if cells and all(re.fullmatch(r':?-{3,}:?', cell) for cell in cells):
            continue
        rows.append(cells)
    return rows


def get(row, index):
    return row[index] if index is not None and index < len(row) else ''


def parse(text):
    rows = table_rows(text)
    if len(rows) > 10001:
        raise ValueError('请分次粘贴，每次最多一万行。')
    for header_at, header in enumerate(rows[:100]):
        names = [tabular.norm(cell) for cell in header]
        choices = [[i for i, name in enumerate(names) if name in accepted] for accepted in HEADINGS]
        if all(choices):
            break
    else:
        raise ValueError('未找到完整表头。请一起复制日期、在制工序、班次、当日产能四列。')
    body = rows[header_at + 1:]
    indices = []
    for name, candidates in zip(COLUMNS, choices):
        if len(candidates) > 1:
            candidates = [i for i in candidates if any(get(row, i) and row != header for row in body)]
        if len(candidates) > 1 and name in ('日期', '在制工序'):
            # Some shared monthly sheets repeat a merged presentation column
            # beside a fully populated copy. Accept only a consistent superset.
            full = max(candidates, key=lambda i: sum(bool(get(row, i)) for row in body))
            if all(not get(row, i) or get(row, i) == get(row, full) for row in body for i in candidates):
                candidates = [full]
        if len(candidates) != 1:
            raise ValueError(f'「{name}」有多个候选列，请只复制实际有值的那一列。')
        indices.append(candidates[0])
    date_col, process_col, shift_col, qty_col = indices
    # A copied chat table can omit the merged leading cells entirely.
    compact = indices == [0, 1, 3, 4] and names[2] == '目标'
    formula = '有公式' in names[qty_col]
    good = next((i for i, label in enumerate(names) if label in {'良品数量头', '良品数量'}), None)
    bad = next((i for i, label in enumerate(names) if label in {'不良数量头', '不良数量'}), None)
    parsed, seen = [], set()
    day = process = previous_shift = ''
    for n, row in enumerate(body, start=header_at + 2):
        if row == header or not any(row):
            day = process = previous_shift = ''
            continue
        try:
            if compact and get(row, shift_col) not in SHIFTS:
                if get(row, 0) in SHIFTS:
                    row = ['', '', ''] + row
                    if get(names, 5) == '差异':
                        row.insert(5, '')
                elif get(row, 2) in SHIFTS:
                    row = [''] + row
            shift = SHIFTS.get(get(row, shift_col))
            if not shift:
                raise ValueError('未识别白班或晚班，请检查列位置')
            raw_date = get(row, date_col)
            if raw_date:
                new_day = tabular.parse_date(raw_date)
                if new_day != day:
                    process = previous_shift = ''
                day = new_day
            if not day:
                raise ValueError('缺少日期，请连同当天第一行复制')
            named = get(row, process_col)
            if named:
                process = named
            elif not process or shift != '晚班' or previous_shift != '白班':
                raise ValueError('缺少工序，请连同对应工序的白班行复制')
            value = get(row, qty_col)
            if value.startswith('='):
                raise ValueError('当日产能是公式文字，请复制单元格显示的计算结果')
            quantity = tabular.number(value) if value else None
            if quantity == 0 and formula and bad is not None and good is not None and not (get(row, bad) or get(row, good)):
                quantity = None
            key = (day, process, shift)
            if key in seen:
                raise ValueError('日期、工序和班次重复，请保留一条确认后的数值')
            seen.add(key)
            parsed.append((*key, quantity))
            previous_shift = shift
        except (ValueError, OverflowError) as error:
            raise ValueError(f'第{n}行：{error}。') from error
    if not parsed:
        raise ValueError('表头下没有产量记录。')
    return parsed


def preview(rows):
    info = tabular.header_info([COLUMNS, *rows], 'production', 1)
    return {'rows': rows, 'columns': [{k: c[k] for k in ('id', 'label', 'type')} for c in info['columns']],
            'mapping': info['mapping'], 'schema': info['schema']}


def import_rows(db, source, rows, revision):
    if not store.is_pasted_production(source) or not source.get('confirmed') or source.get('updateMode') != 'append':
        raise ValueError('请先确认粘贴产量来源。')
    root = Path(db.execute('PRAGMA database_list').fetchone()[2]).parent
    with TemporaryDirectory(prefix='paste-', dir=root) as folder:
        path = Path(folder) / (SHEET + '.csv')
        with path.open('w', encoding='utf-8-sig', newline='') as handle:
            writer = csv.writer(handle)
            writer.writerow(COLUMNS)
            writer.writerows(rows)
        return store.import_files(db, {**source, 'folder': folder}, paste_revision=revision)

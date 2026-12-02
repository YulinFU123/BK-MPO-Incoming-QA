"""Explicit production-column binding; never infer actual output from a target/rate.

This adapter keeps the ordinary long-table import contract. Repeated, exact
headers are structural rows; incomplete business records still fail the file.
"""

from collections import Counter
import re

FILL_ROLES = ('date', 'process')
FORBIDDEN_KEYS = frozenset(('__proto__', 'constructor', 'prototype'))
MONTHLY_SHEET = re.compile(r'(?:[1-9]|1[0-2])月生产跟踪表')
MONTHLY_HEADERS = {
    'date': ('日期',), 'process': ('在制工序',), 'shift': ('班次',),
    'quantity': ('当日产能（有公式）', '当日产能'),
    'bad': ('不良数量（头）',), 'good': ('良品数量（头）',),
}


def normalize(value=None):
    if value is None:
        value = {}
    if not isinstance(value, dict) or value.get('layout', 'rows') != 'rows':
        raise ValueError('产量绑定目前支持逐行明细表，请选择生产跟踪表。')
    fill = value.get('fillDown', [])
    if not isinstance(fill, list) or any(x not in FILL_ROLES for x in fill):
        raise ValueError('只允许为产量日期和工序设置向下继承。')
    result = {'layout': 'rows', 'fillDown': [x for x in FILL_ROLES if x in fill]}
    result['missingQuantity'] = value.get('missingQuantity', 'reject')
    if result['missingQuantity'] not in ('reject', 'pending'):
        raise ValueError('空白产量处理方式无效。')
    for field in ('processAliases', 'shiftAliases'):
        aliases = value.get(field, {})
        if not isinstance(aliases, dict) or len(aliases) > 200:
            raise ValueError('产量名称对应最多200项。')
        cleaned = {}
        for key, target in aliases.items():
            if not isinstance(key, str) or not isinstance(target, str):
                raise ValueError('产量名称对应必须是文字。')
            key, target = key.strip(), target.strip()
            if not key or not target or len(key) > 160 or len(target) > 160 or key in FORBIDDEN_KEYS:
                raise ValueError('产量名称对应不能为空，且每项最多160字。')
            if key in cleaned:
                raise ValueError('产量名称对应存在重复原值。')
            cleaned[key] = target
        result[field] = cleaned
    return result


def active(value=None):
    binding = normalize(value)
    return bool(binding['fillDown'] or binding['processAliases'] or binding['shiftAliases'] or binding['missingQuantity'] != 'reject')


def repeated_header(raw, source, columns):
    from .tabular import norm
    labels = {column['id']: column['label'] for column in columns}
    fields = [source.get('mapping', {}).get(role) for role in ('date', 'process', 'shift', 'quantity')]
    fields = [field for field in fields if field]
    return len(fields) >= 3 and all(norm(raw.get(field)) == norm(labels.get(field)) for field in fields)


def monthly_columns(info, sheet):
    """Resolve a monthly sheet by its headings, preferring populated duplicate fields."""
    from .tabular import norm
    if not MONTHLY_SHEET.fullmatch(sheet or ''):
        return None
    result = {}
    for role, labels in MONTHLY_HEADERS.items():
        names = {norm(label) for label in labels}
        options = [column for column in info['columns'] if norm(column['label']) in names]
        if len(options) != 1:
            if role not in FILL_ROLES:
                return None
            options = [column for column in options if column['id'] == info['mapping'].get(role)]
            if len(options) != 1:
                return None
        result[role] = options[0]
    return result


def monthly_target(source):
    from .tabular import column_id
    quantity = source.get('mapping', {}).get('quantity')
    return bool(MONTHLY_SHEET.fullmatch(source.get('sheet') or '') and
                quantity in {column_id(label, 1) for label in MONTHLY_HEADERS['quantity']})


def monthly_cells(file, sheet, rows, first_row, layout, *, fill_columns=None):
    """Read formula flags and vertical merged groups only on the selected worksheet."""
    from pathlib import Path
    from xml.etree.ElementTree import iterparse
    from openpyxl.utils.cell import get_column_letter, range_boundaries
    from .tabular import display, workbook_directory
    empty, uncached, inherited = set(), set(), {}
    if Path(file).suffix.lower() != '.xlsx':
        return empty, uncached, inherited
    shift, qty, bad, good = (layout[role]['index'] for role in ('shift', 'quantity', 'bad', 'good'))
    candidates = {}
    quantity_letter = get_column_letter(qty + 1)
    for i, row in enumerate(rows[first_row:], first_row + 1):
        if shift >= len(row) or display(row[shift]) not in {'白班', '晚班', '夜班'}:
            continue
        value = row[qty] if qty < len(row) else None
        if not display(value):
            candidates[f'{quantity_letter}{i}'] = (i, uncached)
        elif type(value) in (int, float) and value == 0 and all(
                index >= len(row) or not display(row[index]) for index in (bad, good)):
            candidates[f'{quantity_letter}{i}'] = (i, empty)
    if not candidates and not fill_columns:
        return empty, uncached, inherited
    ns = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
    group_ranges = []
    with workbook_directory(file) as (reader, worksheets):
        with reader.archive.open(worksheets[sheet]) as stream:
            address = None
            for event, element in iterparse(stream, events=('start', 'end')):
                if event == 'start':
                    if element.tag == ns + 'c':
                        address = element.get('r')
                    elif element.tag == ns + 'f' and address in candidates:
                        row, collection = candidates[address]
                        collection.add(row)
                else:
                    if element.tag == ns + 'c':
                        address = None
                    elif element.tag == ns + 'mergeCell' and fill_columns:
                        left, top, right, bottom = range_boundaries(element.attrib['ref'])
                        col = left - 1
                        if (col in fill_columns and left == right and
                                first_row < top < bottom <= len(rows) and col < len(rows[top - 1])):
                            group_ranges.append((col, top, bottom))
                    element.clear()
    previous_end = {}
    for col, top, bottom in sorted(group_ranges):
        if top <= previous_end.get(col, 0):
            raise ValueError('日期或工序存在重叠的合并区域，请核对工作表。')
        previous_end[col] = bottom
        anchor = rows[top - 1][col]
        if display(anchor):
            for i in range(top + 1, bottom + 1):
                inherited[i, col] = anchor
    return empty, uncached, inherited


def add_hints(info, rows, *, file=None, sheet='', scan_formulas=True):
    """Prefer populated duplicate headings, retaining review status and all choices."""
    from .tabular import display, norm, parse_date
    records = [row for row in rows if any(display(x) for x in row)]
    metrics = {}
    for column in info['columns']:
        values = [row[column['index']] if column['index'] < len(row) else None for row in records]
        values = [value for value in values if norm(value) != norm(column['label'])]
        populated = sum(bool(display(value)) for value in values)
        valid_dates = 0
        for value in values:
            if display(value):
                try:
                    parse_date(value)
                    valid_dates += 1
                except (ValueError, TypeError, OverflowError):
                    pass
        metrics[column['id']] = {'populated': populated, 'validDates': valid_dates}
    for role in ('date', 'process'):
        current = next((c for c in info['columns'] if c['id'] == info['mapping'].get(role)), None)
        if current is None:
            continue
        duplicates = [c for c in info['columns'] if norm(c['label']) == norm(current['label'])]
        if len(duplicates) > 1:
            chosen = max(duplicates, key=lambda c: (
                metrics[c['id']]['validDates' if role == 'date' else 'populated'], -c['index']))
            info['mapping'][role] = chosen['id']
            info['confidence'][role] = 'review'
    shift_id = info['mapping'].get('shift')
    shift_col = next((c for c in info['columns'] if c['id'] == shift_id), None)
    shifts = sorted({display(row[shift_col['index']]) for row in records
                     if shift_col and shift_col['index'] < len(row)
                     and display(row[shift_col['index']])
                     and norm(row[shift_col['index']]) != norm(shift_col['label'])})
    info['productionHints'] = {
        'layout': 'rows', 'preferredMapping': dict(info['mapping']),
        'columnCoverage': metrics, 'shiftValues': shifts,
        'quantityNote': '请选择实际生产数量；目标、差异、良率、金额不能作为不良率分母。',
        'bindingNote': '同名表头建议使用每行完整的列。仅确有分组空白时启用日期或工序继承。',
    }
    recognized = monthly_columns(info, sheet)
    if recognized:
        first_row = info['headerRow']
        empty, uncached = set(), set()
        if file and scan_formulas:
            empty, uncached, _ = monthly_cells(file, sheet, [[]] * first_row + rows, first_row, recognized)
        qty, shift = (recognized[role]['index'] for role in ('quantity', 'shift'))
        info['productionHints']['monthlyTracking'] = {
            'recognized': True, 'sheet': sheet,
            **{role + 'Column': recognized[role]['id'] for role in ('date', 'process', 'shift', 'quantity')},
            'formulaBlankRows': len(empty), 'formulaCacheMissingRows': len(uncached),
            'emptyQuantityRows': sum(len(row) > shift and display(row[shift]) in {'白班', '晚班', '夜班'}
                                     and (len(row) <= qty or not display(row[qty])) for row in rows),
        }
        from openpyxl.utils.cell import get_column_letter
        capacity, bad, good = (get_column_letter(recognized[role]['index'] + 1) for role in ('quantity', 'bad', 'good'))
        info['productionHints']['formulaNote'] = (
            f'本表读取 {capacity} 列当日产能。公式为零且 {bad}/{good} 列不良与良品数量均未填写时视为未填。'
            '保留为待补需明确选择空白产量处理。公式没有可读取结果时，请在 Excel 保存计算结果后重试。')


def read_records(file, source, info, rows):
    from pathlib import Path
    from .tabular import ALIASES, display, filename_date, number, parse_date
    from . import shift_calendar

    binding = normalize(source.get('productionBinding'))
    mapping = source['mapping']
    columns = info['columns']
    monthly = monthly_columns(info, info['sheet'])
    uses_monthly_output = monthly and mapping.get('quantity') == monthly['quantity']['id']
    fill_columns = {c['id']: c['index'] for c in columns if c['id'] in {mapping.get(role) for role in FILL_ROLES}}
    formula_blank, formula_uncached, merged = (monthly_cells(file, info['sheet'], rows, info['headerRow'], monthly,
                                                            fill_columns=set(fill_columns.values()))
                                             if uses_monthly_output else (set(), set(), {}))
    calendar = shift_calendar.validate(source.get('calendar', {}))
    if calendar['mode'] == 'check-time' and calendar['timeColumn'] not in {c['id'] for c in columns}:
        raise ValueError('班次时间列不在当前文件中，请重新选择并确认规则。')
    if not mapping.get('quantity'):
        raise ValueError('请明确绑定实际产量列，不能将每行按1件产量处理。')
    fallback = filename_date(Path(file).name) if source.get('dateFromFilename') else None
    if not mapping.get('date') and not fallback:
        raise ValueError('缺少日期列，文件名也没有已确认的完整日期。')
    output, errors, previous = [], [], {}
    summary = Counter()
    for index, row in enumerate(rows[info['headerRow']:], start=info['headerRow'] + 1):
        if not any(display(x) for x in row):
            previous.clear()
            continue
        raw = {c['id']: row[c['index']] if c['index'] < len(row) else None for c in columns}
        if repeated_header(raw, source, columns):
            summary['skippedHeaderRows'] += 1
            previous.clear()
            continue
        effective = dict(raw)
        for field, col in fill_columns.items():
            if (index, col) in merged and not display(effective[field]):
                effective[field] = merged[index, col]
                summary['mergedCells'] += 1
        current_date = effective.get(mapping.get('date'))
        # Starting a new date block must not inherit yesterday's process.
        if display(current_date) and display(current_date) != display(previous.get('date')):
            previous.pop('process', None)
        for role in FILL_ROLES:
            column = mapping.get(role)
            value = effective.get(column)
            if display(value):
                previous[role] = value
            elif role in binding['fillDown'] and column and display(previous.get(role)):
                effective[column] = previous[role]
                summary['filledCells'] += 1
        try:
            get = lambda role: effective.get(mapping.get(role, ''))
            business = parse_date(get('date'), source.get('cutoff', 0), source.get('dateFormat', 'auto')) if mapping.get('date') else fallback
            missing_quantity = not display(get('quantity')) or index in formula_blank
            if missing_quantity and binding['missingQuantity'] != 'pending':
                detail = '公式虽为零，但不良与良品数量均未填写' if index in formula_blank else '实际产量为空'
                raise ValueError(detail + '；可在产量绑定中选择保留为待补充，不能用目标值代替')
            # SQLite's existing numeric column is retained. The explicit marker
            # makes this unavailable, never a real zero, for all rate calculations.
            quantity = 0 if missing_quantity else number(get('quantity'))
            canonical = {role: display(get(role)) for role in ALIASES if role not in ('date', 'quantity')}
            if missing_quantity:
                canonical['productionMissing'] = True
                summary['pendingQuantityRows'] += 1
                if index in formula_blank:
                    summary['unenteredFormulaRows'] += 1
                if index in formula_uncached:
                    summary['uncachedFormulaRows'] += 1
            if calendar['mode'] == 'check-time':
                business, canonical['shift'], note = shift_calendar.apply(effective, business, calendar, source.get('dateFormat', 'auto'))
                if note:
                    canonical['shiftNote'] = note
            if not canonical['process'] or not canonical['shift']:
                raise ValueError('产量缺少工序或班次；请选择完整列或明确启用分组继承')
            canonical['process'] = binding['processAliases'].get(canonical['process'], canonical['process'])
            canonical['shift'] = binding['shiftAliases'].get(canonical['shift'], canonical['shift'])
            # Preserve original cell values for traceability; canonical fields use the explicit binding.
            output.append({'date': business, 'quantity': quantity, **canonical, 'values': raw, 'row': index})
        except (ValueError, TypeError, OverflowError) as error:
            previous.clear()
            if len(errors) < 20:
                errors.append({'row': index, 'message': str(error)})
    if errors:
        raise ValueError('产量文件含无效行，未部分导入：' + '; '.join(
            f'第{x["row"]}行 {x["message"]}' for x in errors[:5]))
    info['productionImport'] = dict(summary)
    dates = sorted({r['date'] for r in output} or ({fallback} if fallback else set()))
    return output, info, dates


def shift_totals(records):
    """One confirmed imported value per process and shift, as in the daily rate report."""
    processes = {}
    for row in records:
        process = processes.setdefault(row['process'], {})
        shift = '晚班' if row['shift'] == '夜班' else row['shift']
        values = process.setdefault(shift, [])
        values.append(None if row.get('productionMissing') else row['quantity'])
    result = []
    for name, shifts in processes.items():
        counts = {}
        notes = []
        for shift in ('白班', '晚班'):
            values = shifts.get(shift, [])
            counts[shift] = values[0] if len(values) == 1 else None
            if len(values) > 1:
                notes.append(shift + '有多行产量')
        unknown = sorted(set(shifts) - {'白班', '晚班'})
        if unknown:
            notes.append('请绑定班次 ' + '、'.join(unknown))
        total = sum(counts.values()) if not notes and None not in counts.values() else None
        result.append({'process': name, 'day': counts['白班'], 'night': counts['晚班'],
                       'total': total, 'note': '，'.join(notes)})
    return result

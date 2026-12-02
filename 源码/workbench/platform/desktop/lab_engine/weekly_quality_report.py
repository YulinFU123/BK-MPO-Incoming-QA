"""Export the selected judgment week with linked rankings and detail rows."""
from collections import defaultdict
from datetime import date, timedelta
from io import BytesIO
from pathlib import Path

from . import analysis, judgment_calendar, responsibility_fields, station, store
from .quick_report import OPERATORS, ROLE_LABELS


LABELS = {'employee': '责任人', 'reason': '判定原因', 'process': '责任工序'}
RANKINGS = (('employee', 'reason'), ('reason', 'employee'), ('process', 'reason'))
DETAIL_SHEET = '不良明细'
MAX_PAIRS = 25000


def week_range(value):
    try:
        monday = date.fromisoformat(value)
        if value != monday.isoformat() or monday.weekday() != 0:
            raise ValueError
        return value, (monday + timedelta(days=6)).isoformat()
    except (TypeError, ValueError, OverflowError) as error:
        raise ValueError('请选择周一作为统计起始日。') from error


def append_text_row(sheet, values, row_number=None):
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE

    sheet.append([ILLEGAL_CHARACTERS_RE.sub('', value) if isinstance(value, str) else value
                  for value in values])
    row_number = row_number or sheet.max_row
    for index, value in enumerate(values, 1):
        if isinstance(value, str):
            sheet.cell(row_number, index).data_type = 's'


def internal_link(cell, sheet_name, address, tooltip):
    from openpyxl.styles import Font
    from openpyxl.utils import quote_sheetname
    from openpyxl.worksheet.hyperlink import Hyperlink

    cell.hyperlink = Hyperlink(
        ref=cell.coordinate, location=f'{quote_sheetname(sheet_name)}!{address}', tooltip=tooltip,
    )
    cell.font = Font(color='0563C1', underline='single')


def ranked(items, quantity):
    # Blank values remain in the totals but do not receive a named rank.
    ordered = sorted(items, key=lambda key: (not key, -quantity(items[key]), key.casefold(), key))
    previous = None
    rank = 0
    for position, key in enumerate(ordered, 1):
        amount = quantity(items[key])
        if amount != previous:
            rank = position
        yield rank if key else '—', key, items[key]
        previous = amount


def write_ranking(book, outer_label, inner_label, groups, metric, span, record_count, detail_locations):
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    sheet = book.create_sheet(f'{outer_label}-{inner_label}')
    link_column = 5 if outer_label == LABELS['employee'] else 2 if inner_label == LABELS['employee'] else None
    instructions = ' ｜ 点击蓝色判定原因查看明细' if link_column else ''
    sheet.append([f'{span[0]} 至 {span[1]} ｜ 判定业务周 ｜ {record_count:,} 条记录{instructions}'])
    sheet.merge_cells('A1:G1')
    title = sheet['A1']
    title.font = Font(color='163859', bold=True, size=12)
    title.alignment = Alignment(vertical='center')
    sheet.row_dimensions[1].height = 26
    sheet.append(['排名', outer_label, metric + '合计', '组内排名', inner_label, metric, '记录条数'])
    totals = {label: sum(pair[0] for pair in pairs.values()) for label, pairs in groups.items()}
    row_number = 3
    group_fill = PatternFill('solid', fgColor='EDF4FA')
    for rank, name, total in ranked(totals, lambda amount: amount):
        group_start = row_number
        for offset, (inner_rank, child, (quantity, records)) in enumerate(
                ranked(groups[name], lambda pair: pair[0])):
            append_text_row(sheet, [rank, name or '（未填写）', None if offset else total,
                                    inner_rank, child or '（未填写）', quantity, records], row_number)
            if link_column:
                key = (name, child) if link_column == 5 else (child, name)
                internal_link(sheet.cell(row_number, link_column), DETAIL_SHEET, detail_locations[key],
                              f'查看此行责任人和判定原因对应的 {records} 条记录')
            row_number += 1
        for column in range(1, 8):
            sheet.cell(group_start, column).fill = group_fill
        sheet.cell(group_start, 3).font = Font(color='163859', bold=True)
    for index, width in enumerate((10, 28, 18, 13, 32, 16, 14), 1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    style_table(sheet, 2)


def write_details(sheet, source, fields, judgment, groups, metric):
    from openpyxl.styles import PatternFill
    from openpyxl.utils import get_column_letter

    columns = {column['id']: column['label'] for column in source['columns']}
    key_fields = [judgment, fields['employee'], fields['process'], fields['reason']]
    quantity = source['mapping'].get('quantity')
    serial = source['mapping'].get('serial')
    originals = [field for field in dict.fromkeys((serial, *columns))
                 if field in columns and field not in (*key_fields, quantity)]
    header = ['业务日期', '判定时间', '责任人', '责任工序', '判定原因', metric]
    headers = [*header, *(columns[field] for field in originals)]
    sheet.append(['返回责任人排行', '返回判定原因排行'])
    internal_link(sheet['A1'], '责任人-判定原因', 'A1', '返回按责任人查看的汇总')
    internal_link(sheet['B1'], '判定原因-责任人', 'A1', '返回按判定原因查看的汇总')
    sheet.row_dimensions[1].height = 23
    append_text_row(sheet, headers, 2)
    last_col = get_column_letter(len(headers))
    locations = {}
    row_number = 3
    group_fill = PatternFill('solid', fgColor='EDF4FA')
    for key, records in groups.items():
        first = row_number
        for row in records:
            raw = row['values']
            append_text_row(sheet, [row['date'], *(raw.get(field) for field in key_fields),
                                    row['quantity'], *(raw.get(field) for field in originals)], row_number)
            row_number += 1
        for column in range(1, len(headers) + 1):
            sheet.cell(first, column).fill = group_fill
        locations[key] = f'A{first}:{last_col}{row_number - 1}'
    for index, width in enumerate([21, 24, 27, 23, 34, 15, *([22] * len(originals))], 1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    style_table(sheet, 2)
    return locations


def style_table(sheet, header_row):
    from openpyxl.styles import Alignment, Font, PatternFill

    sheet.freeze_panes = f'A{header_row + 1}'
    sheet.auto_filter.ref = f'A{header_row}:{sheet.cell(sheet.max_row, sheet.max_column).coordinate}'
    sheet.sheet_view.showGridLines = False
    sheet.row_dimensions[header_row].height = 25
    for cell in sheet[header_row]:
        cell.font = Font(bold=True, color='FFFFFF')
        cell.fill = PatternFill('solid', fgColor='163859')
        cell.alignment = Alignment(vertical='center')


def write_scope(book, source, query, span, fields, rows, metric, quantity, missing_dates, excluded_undated):
    from openpyxl.styles import Alignment

    sheet = book.create_sheet('统计范围')
    sheet.append(['项目', '内容'])
    labels = {**ROLE_LABELS, **station.LABELS,
              **{column['id']: column['label'] for column in source['columns']}}
    notes = [
        ('来源', source['name']),
        ('周一（业务日期）', span[0]),
        ('周日（业务日期）', span[1]),
        ('判定时间口径', judgment_calendar.DATE_LABEL),
        (metric, quantity),
        ('记录条数', len(rows)),
        ('已导入数据未见判定记录的业务日', '、'.join(missing_dates) or '无'),
        ('全来源缺少有效判定时间的记录条数', excluded_undated),
        ('忽略空白未判定', '是' if query.get('ignorePendingDecisions', True) else '否'),
        ('合计口径', f'每条记录的{metric}相加。分组合计仅在每组首行显示。'
                    f'筛选后的数量可按显示的「{metric}」核对。未填写保留在总量，位于已填项目之后。'),
        ('明细跳转', '点击蓝色判定原因可查看该行责任人和原因对应的原始记录。'
                     '链接按导出时的明细顺序定位，查看时请保留明细原有行序。'),
    ]
    if query.get('useUsualRules'):
        notes.append(('分析口径', '常用工序日报规则'))
    notes.extend((label + '读取列', labels[fields[role]]) for role, label in LABELS.items())
    notes.extend((labels.get(rule['field'], rule['field']),
                  ' '.join(filter(None, [OPERATORS.get(rule['op'], rule['op']),
                                        '、'.join(value or '（空白）' for value in rule['values'])])))
                 for rule in query.get('filters', ()))
    for label, value in notes:
        append_text_row(sheet, [label, value])
        sheet.cell(sheet.max_row, 2).alignment = Alignment(wrap_text=True, vertical='center')
    sheet.column_dimensions['A'].width = 35
    sheet.column_dimensions['B'].width = 80
    style_table(sheet, 1)


def export(db, source, body, template_map):
    from openpyxl import Workbook

    if source.get('kind') != 'defects' or not source.get('confirmed'):
        raise ValueError('请选择已确认的不良数据来源。')
    revision = body.get('revision')
    if revision != store.revision(db):
        raise ValueError('分析数据已更新，请重新查询后导出周报。')
    span = week_range(body.get('weekStart'))
    query = body.get('query', {})
    if (query.get('range'), query.get('start'), query.get('end')) != ('custom', *span):
        raise ValueError('导出范围必须是选定的一个完整业务周。')
    output = Path(body.get('output') or '')
    if not output.is_absolute() or output.suffix.lower() != '.xlsx':
        raise ValueError('请选择有效的 Excel 周报保存位置。')
    fields = responsibility_fields.resolve(source, body.get('config'), template_map)
    absent = [label for role, label in LABELS.items() if not fields.get(role)]
    judgment = judgment_calendar.column(source, template_map)
    if not judgment:
        absent.append('判定时间')
    if absent:
        raise ValueError('当前表缺少可识别的「' + '、'.join(absent) +
                         '」列。请在「每日导表配置 → 配置原表对应列」绑定后重新查询。')
    dataset = judgment_calendar.dataset(db, source, judgment)
    catalog, _, _, rows = analysis.core(db, source, query, dataset=dataset)
    if not rows:
        raise ValueError('这一周没有符合当前筛选的有效判定记录。请换一周或调整筛选。')
    if len(rows) > 1_048_574:
        raise ValueError('不良明细超过 Excel 单表行数上限，请增加筛选条件。')

    rankings = [defaultdict(dict) for _ in RANKINGS]
    pair_counts = [0] * len(RANKINGS)
    details = defaultdict(list)
    analysis.sort_details(rows, source, query)
    for row in rows:
        names = {key: responsibility_fields.value(row, field) for key, field in fields.items()}
        details[names['employee'], names['reason']].append(row)
        for i, (outer, inner) in enumerate(RANKINGS):
            pairs = rankings[i][names[outer]]
            child = names[inner]
            if child not in pairs:
                pair_counts[i] += 1
                if pair_counts[i] > MAX_PAIRS:
                    raise ValueError('该周分类组合超过 25,000 项，请缩小筛选范围。')
                pairs[child] = [0, 0]
            pair = pairs[child]
            pair[0] += row['quantity']
            pair[1] += 1

    if store.revision(db) != revision:
        raise ValueError('分析数据已更新，请重新查询后导出周报。')
    known = set(catalog['dates'])
    monday = date.fromisoformat(span[0])
    missing_dates = [day for n in range(7) if (day := (monday + timedelta(days=n)).isoformat()) not in known]
    quantity = sum(row['quantity'] for row in rows)
    metric = '不良件数' if source.get('unit') == 'units' else '不良数量'
    book = Workbook()
    book.remove(book.active)
    try:
        detail_sheet = book.create_sheet(DETAIL_SHEET)
        locations = write_details(detail_sheet, source, fields, judgment, details, metric)
        for (outer, inner), groups in zip(RANKINGS, rankings):
            write_ranking(book, LABELS[outer], LABELS[inner], groups, metric, span, len(rows), locations)
        write_scope(book, source, query, span, fields, rows, metric, quantity, missing_dates, dataset[2])
        book.move_sheet(detail_sheet, offset=len(book.worksheets) - 1)
        book.active = 0
        with BytesIO() as stream:
            book.save(stream)
            try:
                with output.open('xb') as file:
                    file.write(stream.getbuffer())
            except FileExistsError as error:
                raise ValueError('该文件已存在，请为周报选择新的文件名。') from error
    finally:
        book.close()
    return {'weekStart': span[0], 'weekEnd': span[1], 'fileName': output.name,
            'recordCount': len(rows), 'quantity': quantity, 'uncoveredDates': missing_dates}

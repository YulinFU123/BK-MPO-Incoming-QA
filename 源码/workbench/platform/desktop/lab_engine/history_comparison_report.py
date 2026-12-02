"""Export all three comparison periods over the applied BI filter scope."""
from collections import Counter, defaultdict
from io import BytesIO
from pathlib import Path

from . import history_comparison, judgment_calendar, responsibility_fields, store
from .quick_report import OPERATORS, ROLE_LABELS
from .weekly_quality_report import append_text_row, internal_link, style_table


SUMMARY = '分项历史对比'
DETAILS = '判定明细'
PERIODS = (('day', '日', '前一天'), ('week', '周', '上周同期'), ('month', '月', '上月同期'))
DIMENSIONS = ('employee', 'process', 'reason')
TOTAL = ('total', '', None)
MAX_SUMMARY_ROWS = 25_000
MAX_DETAIL_ROWS = 150_000


def indexes(scopes, fields):
    amounts = []
    detail_rows = {}
    memberships = defaultdict(list)
    for (_, short, _), scope in zip(PERIODS, scopes):
        bucket = []
        for side, caption in (('current', '本期'), ('previous', '上期')):
            quantity = Counter()
            for row in scope[side + 'Rows']:
                row_id = row['id']
                if row_id not in detail_rows:
                    employee, process, reason = (responsibility_fields.value(row, fields[dim]) for dim in DIMENSIONS)
                    keys = (('employee', employee, None), ('employee', employee, reason),
                            ('process', process, None), ('process', process, reason), ('reason', reason, None))
                    detail_rows[row_id] = (row, keys)
                _, keys = detail_rows[row_id]
                memberships[row_id].append(short + '·' + caption)
                quantity[TOTAL] += row['quantity']
                for key in keys:
                    quantity[key] += row['quantity']
            bucket.append(quantity)
        amounts.append(bucket)
    return amounts, detail_rows, memberships


def comparison_values(scopes, amounts, keys):
    return {
        key: [
            history_comparison.quantity_comparison(
                current.get(key, 0), previous.get(key, 0), scope['current'], scope['comparable'],
                show_previous=scope['showPrevious'])
            for scope, (current, previous) in zip(scopes, amounts)
        ]
        for key in keys
    }


def summary_order(values):
    parents, children = defaultdict(list), defaultdict(list)
    for key in values:
        dimension, group, reason = key
        if dimension == 'total':
            continue
        if reason is None:
            parents[dimension].append(key)
        else:
            children[dimension, group].append(key)

    def rank(key):
        label = key[1] if key[2] is None else key[2]
        quantities = tuple(-(entry['quantity'] or 0) for entry in values[key])
        return (*quantities, not label, label.casefold(), label)

    families = [*parents.values(), *children.values()]
    highlights = set()
    for family in families:
        for period in range(len(PERIODS)):
            positive = [(values[key][period]['change'], key) for key in family
                        if (values[key][period]['change'] or 0) > 0]
            strongest = sorted((amount for amount, _ in positive), reverse=True)[:3]
            if strongest:
                highlights.update((key, period) for amount, key in positive if amount >= strongest[-1])
    ordered = [TOTAL]
    for dimension in DIMENSIONS:
        for parent in sorted(parents[dimension], key=rank):
            ordered.append(parent)
            ordered.extend(sorted(children[parent[:2]], key=rank))
    return ordered, highlights


def range_label(coverage):
    span = coverage['start']
    if coverage['end'] != span:
        span += ' 至 ' + coverage['end']
    return f'{span}（{coverage["covered"]}/{coverage["days"]} 天）'


def filter_summary(source, query):
    labels = {**ROLE_LABELS, **{column['id']: column['label'] for column in source['columns']}}
    parts = []
    for rule in query.get('filters', ()):
        values = rule.get('values', ())
        visible = '、'.join(value or '（空白）' for value in values[:4])
        if len(values) > 4:
            visible += f' 等 {len(values)} 项'
        parts.append(' '.join(part for part in (
            labels.get(rule['field'], rule['field']), OPERATORS.get(rule['op'], rule['op']), visible)
            if part))
    sentence = '；'.join(parts) or '全部'
    return sentence if len(sentence) <= 235 else sentence[:234] + '…'


def write_summary(sheet, source, prepared, scopes, ordered, values, highlights):
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    end_column = 3 + len(PERIODS) * 4
    day = prepared['anchor'].isoformat()
    title = [SUMMARY, f'{source["name"]} ｜ 截至 {day} ｜ {judgment_calendar.DATE_LABEL} ｜ {prepared["metricLabel"]}']
    scope_notes = []
    for (_, short, previous), scope in zip(PERIODS, scopes):
        prior_label = scope['previousLabel'] or previous
        note = f'{short}比较　本期 {range_label(scope["current"])}　{prior_label} {range_label(scope["previous"])}'
        scope_notes.append('　'.join(part for part in (note, scope['comparisonReason'], scope['rangeNote']) if part))
    instruction = ('同一份数据按三种维度展示，勿跨维度相加。点击蓝色判定原因跳到对应记录。'
                   '红色标记该组增长件数前三，含并列。缺少覆盖时不计算涨跌。')
    filter_note = '筛选条件　' + filter_summary(source, prepared['query'])
    for row_number, label in enumerate([*title, *scope_notes, filter_note, instruction], 1):
        append_text_row(sheet, [label], row_number)
        sheet.merge_cells(start_row=row_number, start_column=1, end_row=row_number, end_column=end_column)
        cell = sheet.cell(row_number, 1)
        cell.font = Font(color='163859', size=15 if row_number == 1 else 10, bold=row_number == 1)
        cell.alignment = Alignment(wrap_text=True, vertical='center')
        sheet.row_dimensions[row_number].height = 26 if row_number in (1, 6) else 22
    header_row = sheet.max_row + 1
    headers = ['查看维度', '责任人或责任工序', '判定原因']
    for (_, short, previous), scope in zip(PERIODS, scopes):
        headers.extend((short + '·本期', short + '·上期' if scope['previousLabel'] else previous,
                        short + '·增减', short + '·涨跌幅'))
    append_text_row(sheet, headers, header_row)
    group_fill = PatternFill('solid', fgColor='E8F2FA')
    rise_fill = PatternFill('solid', fgColor='FCE8E6')
    rise_font = Font(bold=True, color='A9261C')
    positions = {}
    for key in ordered:
        dimension, group, reason = key
        axis = responsibility_fields.HEADINGS.get(dimension)
        if key == TOTAL:
            labels = ('筛选合计', None, None)
        elif dimension == 'reason':
            labels = (axis, None, group or '（未填写）')
        else:
            cause = (reason or '（未填写）') if reason is not None else None
            labels = (axis, group or '（未填写）', cause)
        row_number = sheet.max_row + 1
        stats = []
        for entry in values[key]:
            stats.extend((entry['quantity'], entry['previous'], entry['change'],
                          '新增' if entry['state'] == 'new' else
                          '—' if entry['state'] == 'unavailable' else entry['growth']))
        append_text_row(sheet, [*labels, *stats], row_number)
        if key == TOTAL or (dimension != 'reason' and reason is None):
            for cell in sheet[row_number]:
                cell.fill = group_fill
                cell.font = Font(color='163859', bold=True)
        for period, entry in enumerate(values[key]):
            base = 4 + period * 4
            for offset, name in enumerate(('quantity', 'previous', 'change')):
                amount = entry[name]
                if amount is None:
                    continue
                fmt = '#,##0' if amount == int(amount) else '#,##0.##'
                sheet.cell(row_number, base + offset).number_format = (
                    f'+{fmt};-{fmt};0' if offset == 2 else fmt)
            sheet.cell(row_number, base + 3).number_format = '+0.00%;-0.00%;0.00%'
            if (key, period) in highlights:
                for index in (base + 2, base + 3):
                    cell = sheet.cell(row_number, index)
                    cell.fill = rise_fill
                    cell.font = rise_font
        if labels[2] is not None:
            positions[key] = row_number
    for index, width in enumerate([14, 26, 33, *([13, 13, 12, 13] * len(PERIODS))], 1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    style_table(sheet, header_row)
    sheet.freeze_panes = f'D{header_row + 1}'
    return positions


def write_details(summary, sheet, source, prepared, ordered, positions, detail_rows, memberships):
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter

    append_text_row(sheet, ['返回分项历史对比', '点击每组的「返回本组」可回到对应判定原因。'], 1)
    internal_link(sheet['A1'], SUMMARY, 'A1', '返回分项历史对比')
    fields = prepared['fields']
    roles = [field for field in ('serial', 'product', 'workOrder')
             if source['mapping'].get(field) and source['mapping'][field] not in fields.values()]
    source_labels = {column['id']: column['label'] for column in source['columns']}
    extra_fields = list(dict.fromkeys(source['mapping'][field] for field in roles))
    headers = ['返回本组', '分组范围', '业务日期', '判定时间', '责任人', '责任工序', '判定原因',
               prepared['metricLabel'], '计入期间', '原文件', '原表行号',
               *(source_labels.get(field, field) for field in extra_fields)]
    append_text_row(sheet, headers, 2)
    last_col = get_column_letter(len(headers))
    style_fill = PatternFill('solid', fgColor='E8F2FA')
    locations = defaultdict(list)
    for row_id, (row, keys) in detail_rows.items():
        for key in keys:
            if key in positions:
                locations[key].append((row, memberships[row_id]))
    for key in ordered:
        if key not in positions:
            continue
        dimension, group, reason = key
        block = locations[key]
        first = sheet.max_row + 1
        name = responsibility_fields.HEADINGS[dimension] + ' · ' + (group or '（未填写）')
        if reason is not None:
            name += ' · ' + (reason or '（未填写）')
        block.sort(key=lambda item: (item[0]['date'], item[0]['file'], item[0]['row']))
        for offset, (row, periods) in enumerate(block):
            raw = row['values']
            append_text_row(sheet, [
                '返回本组' if offset == 0 else None, name, row['date'], raw.get(prepared['judgment']),
                *(raw.get(fields[dim]) for dim in DIMENSIONS), row['quantity'], '、'.join(periods),
                row['file'], row['row'], *(raw.get(field) for field in extra_fields),
            ], first + offset)
        for cell in sheet[first]:
            cell.fill = style_fill
        summary_row = positions[key]
        internal_link(sheet.cell(first, 1), SUMMARY, f'C{summary_row}', '返回本组判定原因')
        internal_link(summary.cell(summary_row, 3), DETAILS, f'A{first}:{last_col}{first + len(block) - 1}',
                      f'查看此分组对应的 {len(block)} 条判定记录')
        sheet.cell(first, 2).font = Font(color='163859', bold=True)
    widths = [19, 38, 15, 24, 24, 23, 32, 14, 38, 27, 12, *([23] * len(extra_fields))]
    for index, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    style_table(sheet, 2)


def save_workbook(book, output):
    with BytesIO() as stream:
        book.save(stream)
        try:
            file = output.open('xb')
        except FileExistsError as error:
            raise ValueError('该文件已存在，请选择新的文件名。') from error
        except OSError as error:
            raise ValueError('无法保存 Excel，请选择可写的文件夹。') from error
        try:
            with file:
                file.write(stream.getbuffer())
        except OSError as error:
            try:
                output.unlink(missing_ok=True)
            except OSError as cleanup:
                raise ValueError('Excel 写入失败，请检查磁盘空间并移除未写完的导出文件。') from cleanup
            raise ValueError('Excel 写入失败，请检查磁盘空间或改选文件夹。') from error


def export(db, source, body, template_map):
    from openpyxl import Workbook

    output = Path(body.get('output') or '')
    if not output.is_absolute() or output.suffix.lower() != '.xlsx':
        raise ValueError('请选择有效的 Excel 保存位置。')
    prepared = history_comparison.prepare(db, source, body, template_map)
    present = prepared['fields']
    missing = [label for field, label in responsibility_fields.HEADINGS.items() if not present[field]]
    if missing:
        raise ValueError('历史对比导出需要「' + '、'.join(missing) +
                         '」列。请在「每日导表配置」核对对应表头后重新查询。')
    scopes = [history_comparison.period_scope(db, source, prepared, period) for period, _, _ in PERIODS]
    amounts, detail_rows, memberships = indexes(scopes, present)
    keys = {TOTAL}
    for _, row_keys in detail_rows.values():
        keys.update(row_keys)
    if len(keys) > MAX_SUMMARY_ROWS or len(detail_rows) * 3 > MAX_DETAIL_ROWS:
        raise ValueError('历史对比表格超过导出容量。请缩小筛选范围后重新导出。')
    if store.revision(db) != prepared['revision']:
        raise ValueError('分析数据已更新，请重新查询后再导出。')
    values = comparison_values(scopes, amounts, keys)
    ordered, highlights = summary_order(values)
    book = Workbook()
    try:
        summary = book.active
        summary.title = SUMMARY
        positions = write_summary(summary, source, prepared, scopes, ordered, values, highlights)
        details = book.create_sheet(DETAILS)
        write_details(summary, details, source, prepared, ordered, positions, detail_rows, memberships)
        save_workbook(book, output)
    finally:
        book.close()
    return {'fileName': output.name, 'recordCount': len(detail_rows), 'comparisonRows': len(ordered) - 1}

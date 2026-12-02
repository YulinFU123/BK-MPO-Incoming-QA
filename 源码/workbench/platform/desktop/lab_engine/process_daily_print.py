"""Native Excel comparison sheets for the combined quality report."""

from itertools import zip_longest
from math import ceil
from xml.etree import ElementTree as ET

from openpyxl.utils import get_column_letter

from . import original_report as xlsx, process_personnel_matrix
from .daily_display import reason_labels


RANK_TITLE = '本日不良原因（数量从高到低）'
RANK_SEPARATOR = ' ｜ '
LINES_PER_ROW = 25
LINE_POINTS = 14
MIN_ROW_HEIGHT = 16
WIDE_LATIN_ALLOWANCE = {**dict.fromkeys('MWmw@%&', .51), **dict.fromkeys('DOQHNU', .25)}


def show(value):
    return '—' if value is None else value


def quantity_text(value):
    return '—' if value is None else f'{value:g}'


def summarize(title, report, scope):
    coverage = '' if comparison_complete(report) else '    — 表示无可确认数值'
    if report.get('spans'):
        (start, end), (prior, through) = report['spans']
        return (title, f'本期 {start} 至 {end}    上期 {prior} 至 {through}    判定时间 07:00 划分业务日',
                f"本期 {quantity_text(scope['today_total'])}{report['unit']} / {scope['today_people']} 人    "
                f"上期 {quantity_text(scope['previous_total'])}{report['unit']} / {scope['previous_people']} 人"
                + ('    日期覆盖不全，增减待核对' if coverage else ''))
    return (
        title,
        f"今日 {report['day']}    昨日 {report['previous_day']}    按判定时间 07:00 划分业务日{coverage}",
        f"今日 {quantity_text(scope['today_total'])}{report['unit']} / {scope['today_people']} 人    "
        f"昨日 {quantity_text(scope['previous_total'])}{report['unit']} / {scope['previous_people']} 人    "
        f"增减 {'—' if scope['delta'] is None else format(scope['delta'], '+g')}{report['unit']}",
    )


def prepare_sheet(widths, *, freeze_row=None):
    X, add, tag = xlsx.X, xlsx.add, xlsx.tag
    sheet = ET.Element(tag(X, 'worksheet'))
    add(add(sheet, X, 'sheetPr'), X, 'pageSetUpPr', fitToPage='1')
    view = add(add(sheet, X, 'sheetViews'), X, 'sheetView', workbookViewId=0, showGridLines='0')
    if freeze_row is not None:
        add(view, X, 'pane', xSplit=4, ySplit=freeze_row, topLeftCell=f'E{freeze_row + 1}',
            activePane='bottomRight', state='frozen')
    add(sheet, X, 'sheetFormatPr', defaultRowHeight='14')
    cols = add(sheet, X, 'cols')
    for index, width in enumerate(widths, 1):
        add(cols, X, 'col', min=index, max=index, width=width, customWidth='1')
    return sheet, add(sheet, X, 'sheetData')


def finish_sheet(parts, sheet, part, name, end_column, end_row, merges, *, fit_one):
    X, add = xlsx.X, xlsx.add
    if merges:
        node = add(sheet, X, 'mergeCells', count=len(merges))
        for reference in merges:
            add(node, X, 'mergeCell', ref=reference)
    add(sheet, X, 'printOptions', horizontalCentered='1')
    add(sheet, X, 'pageMargins', left='0.25', right='0.25', top='0.22', bottom='0.22', header='0.1', footer='0.1')
    add(sheet, X, 'pageSetup', paperSize='9', orientation='landscape', fitToWidth='1',
        fitToHeight='1' if fit_one else '0', blackAndWhite='0')
    parts[part] = xlsx.xml(sheet)
    escaped = name.replace("'", "''")
    return name, part, f"'{escaped}'!$A$1:${get_column_letter(end_column)}${end_row}"


def text_column(labels, minimum, maximum):
    units = max((process_personnel_matrix.font_width(str(label)) for label in labels if label), default=0)
    return min(maximum, max(minimum, round(units * 2 + 3)))


def wrapped_lines(text, column_width):
    if text is None:
        return 1
    width = max(1, (column_width - 3) * .44)
    return sum(max(1, ceil(process_personnel_matrix.font_width(line) / width))
               for line in str(text).split('\n'))


def wrapped_height(text, column_width):
    return min(409, max(MIN_ROW_HEIGHT, LINE_POINTS * wrapped_lines(text, column_width) + 2))


def staff_cell_height(value, column_width):
    """Keep single lines compact in the full-staff table, including mixed-width IDs."""
    text = '' if value is None else str(value)
    width = process_personnel_matrix.font_width(text) + sum(WIDE_LATIN_ALLOWANCE.get(char, 0) for char in text)
    if '\n' not in text and width <= (column_width - 1) * .50:
        return MIN_ROW_HEIGHT
    return wrapped_height(value, column_width)


def visible_text_parts(value, width):
    """Keep long lists printable within Excel's row height and text limits."""
    if not isinstance(value, str):
        yield value
        return
    while len(value) > 16000 or wrapped_lines(value, width) > LINES_PER_ROW:
        low, high = 1, min(len(value), 16000)
        while low < high:
            middle = (low + high + 1) // 2
            if wrapped_lines(value[:middle], width) <= LINES_PER_ROW:
                low = middle
            else:
                high = middle - 1
        boundary = max(value.rfind('、', 0, low), value.rfind('｜', 0, low), value.rfind('\n', 0, low))
        end = boundary + 1 if boundary >= low // 2 else low
        yield value[:end]
        value = value[end:]
    yield value


def write_visible_rows(data, start, values, roles, widths, formats, *, minimum=MIN_ROW_HEIGHT,
                       cell_height=wrapped_height):
    rows = zip_longest(*(visible_text_parts(value, width) for value, width in zip(values, widths, strict=True)))
    styles = [formats[role] if role else None for role in roles]
    points = 0
    for row, shown in enumerate(rows, start):
        height = max(minimum, *(cell_height(value, width) for value, width in zip(shown, widths, strict=True)))
        xlsx.write_row(data, row, shown, styles, str(height))
        points += height
    return row + 1, points


def write_top(data, labels, widths, formats):
    merges = []
    end = get_column_letter(len(widths))
    height = 0
    for row, (text, minimum) in enumerate(zip(labels, (27, 18, 19), strict=True), 1):
        points = max(minimum, wrapped_height(text, sum(widths)))
        xlsx.write_row(data, row, (text,), (formats['title' if row == 1 else 'metadata'],), str(points))
        merges.append(f'A{row}:{end}{row}')
        height += points
    return merges, height


def person_label(employee):
    name, identity = employee['name'], employee['employee_id']
    return f'{name}/{identity}' if identity else name


def reason_changes(changes, captions):
    if changes is None:
        return '—'
    if not changes:
        return '无变化'
    return '、'.join(f"{captions.get(reason, reason)} {'+' if change > 0 else '−'}{abs(change):g}"
                    for reason, change in sorted(changes.items(), key=lambda item: (-abs(item[1]), -item[1], item[0])))


def comparison_complete(report):
    complete = report.get('complete_days', ())
    return report['day'] in complete and report['previous_day'] in complete


def highest_increase(records, comparable):
    return max((item['delta'] or 0 for item in records), default=0) if comparable else 0


def change_style(entry, highest):
    return 'reasonTotal' if highest > 0 and entry['delta'] == highest else 'quantity'


def ranked_reasons(scope):
    return sorted((entry for entry in scope['reasons'] if entry['seen_today'] and entry['today'] is not None),
                  key=lambda entry: (-entry['today'], entry['reason'].casefold(), entry['reason']))


def rank_text(report, scope, reasons, captions):
    highest = highest_increase((entry for entry in reasons if entry['reason'] != '（判定原因为空）'),
                               comparison_complete(report))
    entries = [f"#{index} {captions[entry['reason']]} ×{entry['today']:g}"
               + ('［增量第一］' if highest > 0 and entry['delta'] == highest
                  and entry['reason'] != '（判定原因为空）' else '')
               for index, entry in enumerate(reasons, 1)]
    return RANK_SEPARATOR.join(entries) or ('—' if scope['today_total'] is None else '无本日不良原因记录')


def rank_rows(report, scope, reasons, captions, widths):
    width = sum(widths) * .96
    remaining = rank_text(report, scope, reasons, captions)
    # Reserve room for the longer continuation title when sizing each line.
    prefix_width = process_personnel_matrix.font_width(f'{RANK_TITLE}（续）  ')
    chunks = visible_text_parts(remaining, max(5, width - prefix_width / .44))
    return tuple(
        (f"{RANK_TITLE.replace('本日', '本期') if report.get('spans') else RANK_TITLE}{'（续）' if index else ''}  {chunk}", width)
        for index, chunk in enumerate(chunks)
    )


def write_ranking(data, ranks, column_count, formats):
    end = get_column_letter(column_count)
    height, merges = 0, []
    for number, (text, width) in enumerate(ranks, 4):
        points = wrapped_height(text, width)
        xlsx.write_row(data, number, (text, *((None,) * (column_count - 1))),
                       (formats['reason'],) * column_count, str(points))
        height += points
        merges.append(f'A{number}:{end}{number}')
    return merges, height


def write_brief(parts, report, name, label, scope, part, formats):
    people = [employee for employee in scope['employees'] if employee['seen_today']]
    yesterday_only = [employee for employee in scope['employees'] if not employee['seen_today']]
    yesterday_only.sort(key=lambda employee: (-(employee['previous'] or 0), person_label(employee)))
    reasons = ranked_reasons(scope)
    captions = reason_labels(item['reason'] for item in scope['reasons'])
    comparable = comparison_complete(report)
    highest = highest_increase((person for person in people if not person['unassigned']), comparable)
    reason_columns = len(reasons) <= 5
    current, previous = ('本期', '上期') if report.get('spans') else ('今日', '昨日')
    left = ('排名', '员工 / 工号', current, previous, '增减', '判定原因增减',
            *((f'#{index}' for index in range(1, len(reasons) + 1)) if reason_columns else (current + '原因及数量',)))
    person_width = text_column((person_label(person) for person in people), 15, 23)
    change_width = text_column((reason_changes(person['reason_deltas'], captions) for person in people), 18, 34)
    number_widths = tuple(text_column((quantity_text(person[key]) for person in people), 7, 20)
                          for key in ('today', 'previous', 'delta'))
    widths = (7, person_width, *number_widths, change_width,
              *((6,) * len(reasons) if reason_columns else (24,)))
    right = []
    if yesterday_only:
        previous_name_width = text_column((person_label(person) for person in yesterday_only), 14, 23)
        previous_change_width = text_column(
            (reason_changes(person['reason_deltas'], captions) for person in yesterday_only), 18, 29)
        widths += (1.5, previous_name_width, 8, previous_change_width)
        right.extend((
            ((None, f'仅{previous}有记录 · {len(yesterday_only)} 人', None, None), (None, 'heading', 'heading', 'heading')),
            ((None, '姓名 / 工号', previous, '判定原因增减'), (None, 'heading', 'heading', 'heading')),
        ))
        for employee in yesterday_only:
            right.append((
                (None, person_label(employee), show(employee['previous']),
                 reason_changes(employee['reason_deltas'], captions)),
                (None, 'reason', 'quantity', 'reason'),
            ))
    left_rows = [(left, ('heading',) * len(left))]
    for employee in people:
        counts = [employee['today_reasons'].get(item['reason'], 0) for item in reasons]
        if not reason_columns:
            counts = ['  '.join(f'#{i}×{amount:g}' for i, amount in enumerate(counts, 1) if amount)]
        changes = reason_changes(employee['reason_deltas'], captions)
        left_rows.append((
            (employee['rank'], person_label(employee), show(employee['today']),
             show(employee['previous']), show(employee['delta']), changes, *counts),
            ('quantity', 'reason', 'reasonTotal' if employee['rank'] == 1 else 'quantity', 'quantity',
             change_style(employee, highest if not employee['unassigned'] else 0), 'reason',
             *(('quantity',) * len(counts) if reason_columns else ('reason',))),
        ))

    sheet, data = prepare_sheet(widths)
    merges, title_height = write_top(data, summarize(label + '工序不良' + report.get('period_label', '日') + '报', report, scope), widths, formats)
    ranks = rank_rows(report, scope, reasons, captions, widths)
    rank_merges, rank_height = write_ranking(data, ranks, len(widths), formats)
    merges.extend(rank_merges)
    number = 4 + len(ranks)
    print_height = title_height + rank_height
    for index, (left_row, right_row) in enumerate(zip_longest(left_rows, right)):
        values, roles = left_row or ((None,) * len(left),) * 2
        right_values, right_roles = right_row or ((None,) * (len(widths) - len(left)),) * 2
        row_widths = widths
        if index == 0 and right:
            start = get_column_letter(len(left) + 2)
            end = get_column_letter(len(widths))
            merges.append(f'{start}{number}:{end}{number}')
            row_widths = (*widths[:-3], sum(widths[-3:]), *widths[-2:])
        number, points = write_visible_rows(data, number, values + right_values, roles + right_roles,
                                            row_widths, formats, minimum=21 if index <= 1 else MIN_ROW_HEIGHT)
        print_height += points
    return finish_sheet(parts, sheet, part, name, len(widths), number - 1, merges, fit_one=print_height <= 550)


def reason_counts(reasons, captions):
    return '、'.join(f'{captions.get(reason, reason)} ×{quantity:g}' for reason, quantity in
                    sorted(reasons.items(), key=lambda item: (-item[1], item[0])))


def staff_rows(report):
    unit = report['unit']
    comparable = comparison_complete(report)
    captions = reason_labels(item['reason'] for item in report['overall']['reasons'])
    for label, scope in report['processes'].items():
        # Keep subtotals as text so Excel sums only the employee values.
        today, previous, change = (f'{scope[key]:{spec}}{unit}' if scope[key] is not None else '—'
            for key, spec in (('today_total', 'g'), ('previous_total', 'g'), ('delta', '+g')))
        yield (label, None, '工序小计', None, today, previous, change, reason_changes(scope['reason_deltas'], captions),
               None, None), ('total',) * 10
        highest = highest_increase((person for person in scope['employees'] if not person['unassigned']), comparable)
        for employee in scope['employees']:
            today, previous = (reason_counts(employee[key], captions) for key in ('today_reasons', 'previous_reasons'))
            values = (label, employee['rank'], employee['name'], employee['employee_id'] or '—',
                      show(employee['today']), show(employee['previous']), show(employee['delta']),
                      reason_changes(employee['reason_deltas'], captions), today or '—', previous or '—')
            roles = ('reason', 'quantity', 'reason', 'reason',
                     'reasonTotal' if employee['rank'] == 1 else 'quantity', 'quantity',
                     change_style(employee, highest if not employee['unassigned'] else 0), 'reason', 'reason', 'reason')
            yield values, roles


def write_all_staff(parts, report, formats):
    current, previous = ('本期', '上期') if report.get('spans') else ('今日', '昨日')
    headers = ('责任工序', '工序内排名', '姓名', '工号', current, previous, '增减',
               '判定原因增减', current + '判定原因及数量', previous + '判定原因及数量')
    rows = list(staff_rows(report))
    limits = ((12, 21), (11, 12), (10, 18), (9, 15), (7, 11), (7, 11), (7, 11),
              (19, 40), (22, 43), (22, 43))
    widths = tuple(text_column((row[index] for row, _ in rows), minimum, maximum)
                   for index, (minimum, maximum) in enumerate(limits))
    end_column = get_column_letter(len(headers))
    scope = report['overall']
    reasons = ranked_reasons(scope)
    captions = reason_labels(item['reason'] for item in scope['reasons'])
    ranks = rank_rows(report, scope, reasons, captions, widths)
    header = 4 + len(ranks)
    tall_ranking = sum(wrapped_height(text, width) for text, width in ranks) > 140
    sheet, data = prepare_sheet(widths, freeze_row=3 if tall_ranking else header)
    merges, _ = write_top(data, summarize('全员统计', report, scope), widths, formats)
    rank_merges, _ = write_ranking(data, ranks, len(widths), formats)
    merges.extend(rank_merges)
    xlsx.write_row(data, header, headers, (formats['heading'],) * len(headers), '21')
    number = header + 1
    for values, roles in rows:
        number, _ = write_visible_rows(data, number, values, roles, widths, formats, cell_height=staff_cell_height)
    xlsx.add(sheet, xlsx.X, 'autoFilter', ref=f'A{header}:{end_column}{number - 1}')
    return finish_sheet(parts, sheet, 'xl/worksheets/staffComparison.xml', '全员统计', len(headers), number - 1,
                        merges, fit_one=False)

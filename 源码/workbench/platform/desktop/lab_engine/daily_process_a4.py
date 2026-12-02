"""Export one judgment-day chart per selected responsibility process."""

from collections import Counter
from datetime import date
from pathlib import Path
from zipfile import ZipFile

from . import analysis, builtin_daily_layout, daily_report_builder, judgment_calendar, original_report, reason_column_report
from . import responsibility_fields, store, tabular
from .daily_report_builder import process_name


MAX_PROCESSES = 24
OPTION_PAGE_SIZE = 200


def selection(spec):
    if not isinstance(spec, dict) or set(spec) != {'date', 'processValues'}:
        raise ValueError('请选择要打印的业务日与责任工序。')
    day = spec['date']
    try:
        selected = date.fromisoformat(day)
    except (ValueError, TypeError):
        raise ValueError('请选择有效的业务日期。') from None
    if selected.isoformat() != day:
        raise ValueError('请选择有效的业务日期。')
    processes = spec['processValues']
    if (not isinstance(processes, list) or not 1 <= len(processes) <= MAX_PROCESSES or
            any(not isinstance(value, str) or value != value.strip() or
                not 1 <= len(value) <= 512 for value in processes)):
        raise ValueError(f'请选择 1 到 {MAX_PROCESSES} 个责任工序。')
    if len(set(processes)) != len(processes):
        raise ValueError('责任工序选择重复，请重新勾选。')
    return selected, processes


def chart_groups(rows, fields, processes, *, group_by=None):
    # The combined report groups only after applying the page filters and
    # process/reason pairing. Standalone A4 still accepts original values.
    selected = {value: [] for value in processes}
    for row in rows:
        value = responsibility_fields.value(row, fields['process'])
        if group_by is not None:
            value = group_by(value)
        if value in selected:
            selected[value].append(row)
    groups, labels, omitted = [], [], []
    occurrences = [process_name(value) for value, matches in selected.items() if matches]
    for process, matches in selected.items():
        if not matches:
            omitted.append(process)
            continue
        label = process_name(process)
        labels.append(label)
        group = {'id': f'process-{len(groups) + 1}',
                 'name': label if occurrences.count(label) == 1 else process,
                 'process': process, 'records': [], 'series': []}
        for row in matches:
            reason = (responsibility_fields.value(row, fields['reason']) if fields['reason']
                      else tabular.display(row.get('defect')))
            record = [None] * len(original_report.HEADERS)
            record[original_report.OWNER] = responsibility_fields.value(row, fields['employee'])
            record[original_report.QUANTITY] = row['quantity']
            record[original_report.REASON] = reason
            group['records'].append(record)
            group['series'].append(reason or '（空白）')
        groups.append(group)
    return groups, list(dict.fromkeys(labels)), omitted


def check_source(db, source, request):
    if source.get('kind') != 'defects' or not source.get('confirmed'):
        raise ValueError('请选择已确认的不良数据源。')
    revision = request.get('revision')
    if type(revision) is not int or store.revision(db) != revision:
        raise ValueError('分析数据已更新，请重新查询后再导出。')


def uses_usual_rules(spec):
    if 'useUsualRules' not in spec:
        return False
    if spec['useUsualRules'] is not True:
        raise ValueError('常用工序规则参数无效。')
    return True


def report_rows(db, source, config, query, template_map, *, day=None, use_usual_rules=False):
    clock = judgment_calendar.column(source, template_map)
    fields = responsibility_fields.resolve(source, config, template_map)
    required = [('判定时间', clock), ('责任工序', fields['process']), ('责任人', fields['employee'])]
    if use_usual_rules:
        required.append(('判定原因', fields['reason']))
    missing = [label for label, field in required if not field]
    if missing:
        raise ValueError('请先在「配置原表对应列」绑定' + '、'.join(missing) + '。')
    dataset = judgment_calendar.dataset(db, source, clock)
    if day is not None:
        span = analysis.resolve_range(dataset[0], query)
        if not span or not span[0] <= day <= span[1]:
            raise ValueError('业务日超出当前分析范围，请重新选择。')
        query = {**query, 'range': 'custom', 'start': day, 'end': day}
    _, _, _, rows = analysis.core(db, source, query, dataset=dataset)
    if use_usual_rules:
        settings = config.get('dailyReports', {}).get(source['id'], {})
        builder = daily_report_builder.with_five_process_preset(
            {**settings, 'fiveProcessPreset': True}, source)['reportBuilder']
        columns = {'责任工序': fields['process'], '判定原因': fields['reason']}
        rows = [row for row in rows if daily_report_builder.five_rule(row, source, columns, builder)]
    return fields, [row for row in rows if responsibility_fields.value(row, fields['process'])]


def options(db, source, config, request, template_map):
    check_source(db, source, request)
    query = request.get('query')
    search, offset = request.get('search', ''), request.get('offset', 0)
    if not isinstance(query, dict) or not isinstance(search, str) or len(search) > 512 or (
            type(offset) is not int or not 0 <= offset <= 500000):
        raise ValueError('工序日报日期或筛选选项无效。')
    all_dates = query.get('range') == 'all' and not query.get('start') and not query.get('end') and not search
    one_day = query.get('range') == 'custom' and query.get('start') and query.get('start') == query.get('end')
    if not all_dates and not one_day:
        raise ValueError('请选择一个判定业务日或读取日期列表。')

    fields, rows = report_rows(db, source, config, query, template_map,
                               use_usual_rules=uses_usual_rules(request))
    if all_dates:
        counts = Counter(row['date'] for row in rows)
        days = sorted(counts, reverse=True)
        return {'dates': [{'date': day, 'count': counts[day]} for day in days[offset:offset + OPTION_PAGE_SIZE]],
                'moreDates': offset + OPTION_PAGE_SIZE < len(days)}
    counts = Counter(responsibility_fields.value(row, fields['process']) for row in rows)
    needle = search.casefold()
    names = sorted((value for value in counts if needle in value.casefold()),
                   key=lambda value: (value.casefold(), value))
    return {'values': [{'value': name, 'label': name, 'count': counts[name]}
                       for name in names[offset:offset + OPTION_PAGE_SIZE]],
            'total': len(names), 'rowCount': sum(counts[name] for name in names),
            'offset': offset, 'more': offset + OPTION_PAGE_SIZE < len(names)}


def export(db, source, config, request, template_map, *, sources=None):
    check_source(db, source, request)
    if request.get('template'):
        raise ValueError('工序 A4 使用内置版式。')
    spec = request['dailyA4']
    use_usual_rules = isinstance(spec, dict) and uses_usual_rules(spec)
    selected, processes = selection(
        {key: value for key, value in spec.items() if key != 'useUsualRules'} if use_usual_rules else spec)
    day = selected.isoformat()
    output = Path(request['output'])
    if output.suffix.lower() != '.xlsx':
        raise ValueError('请保存为 XLSX。')
    query = request.get('query')
    if not isinstance(query, dict):
        raise ValueError('请先应用分析日期和筛选条件。')
    fields, rows = report_rows(db, source, config, query, template_map, day=day,
                               use_usual_rules=use_usual_rules)
    groups, labels, omitted = chart_groups(rows, fields, processes)
    if not groups:
        raise ValueError('所选业务日和当前筛选下没有匹配的责任工序记录，请重选工序或调整筛选条件。')
    record_count = sum(len(group['records']) for group in groups)
    if record_count > original_report.MAX_ROWS:
        raise ValueError(f'工序 A4 最多 {original_report.MAX_ROWS:,} 条，请缩小筛选范围后导出。')
    title = f'{selected.month}月{selected.day}日 {"、".join(labels)}失效人员'
    with ZipFile(builtin_daily_layout.workbook()) as archive:
        template = reason_column_report.reference_template(archive, None, original_report.template_sheet_parts(archive))
        payload = reason_column_report.build_daily_a4(archive, template, groups, title)
    sheets = [reason_column_report.CUSTOM_DAILY_SHEET]
    from . import workbench_chart_sheet
    panels = workbench_chart_sheet.prepare(db, source, sources or {}, request, (day, day), template_map)
    payload = workbench_chart_sheet.append(payload, panels, sheets)
    original_report.write_new_workbook(output, payload)
    return {'recordCount': record_count, 'quantity': sum(
                record[original_report.QUANTITY] for group in groups for record in group['records']),
            'groups': {group['name']: len(group['records']) for group in groups},
            'sheets': sheets, 'fileName': output.name,
            'chartLayout': 'reason-columns', 'overviewChartCount': len(groups), 'totalChartPages': 1,
            'day': day, 'title': title, 'omittedProcesses': omitted}

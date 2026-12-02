"""Shared data slice for the configurable native Excel daily report."""

from collections import Counter, defaultdict
from datetime import date
import re

from . import analysis, original_report, store, tabular


PRESET = 'five-process-rules-v1'
MATERIAL_THREAD_PAIR = re.compile(r'少穿(?:[/／、或和]|物料)*多穿|多穿(?:[/／、或和]|物料)*少穿')
FIVE_RULES = (
    {'id': 'material', 'label': '物料穿错或少穿多穿', 'process': '剪线',
     'keywords': ('物料穿错', '穿错物料', '物料穿反', '物料少穿', '物料多穿', '多穿少穿', '少穿多穿')},
    {'id': 'parallel', 'label': '并纤反', 'process': '并带', 'keywords': ('并纤反',)},
    {'id': 'tube-reverse', 'label': '装管反', 'process': '装管', 'keywords': ('装管反',)},
    {'id': 'internal-break', 'label': '内断', 'process': '装管', 'keywords': ('内断', '插芯内部断纤')},
    {'id': 'shrink', 'label': '纤缩-无纤', 'process': '装管', 'keywords': ('纤缩', '无纤')},
)


def with_five_process_preset(settings, source=None):
    if not settings.get('fiveProcessPreset'):
        return settings
    saved = settings.get('usualProcessRules')
    if source and saved:
        available = {column['id'] for column in source.get('columns', ())}
        for rule in saved:
            if any(item['field'] not in available for item in rule.get('filters', ())):
                raise ValueError(f'规则「{rule["label"]}」使用的表头已变化，请重新选择该规则的筛选表头。')
    rules = ([{'id': rule['id'], 'label': rule['label'],
               'processes': tuple(dict.fromkeys(process_name(value) for value in rule['processKeywords'])),
               'keywords': tuple(rule['reasonKeywords']), 'filters': rule.get('filters', ())} for rule in saved] if saved else
             [{**rule, 'processes': (rule['process'],)} for rule in FIVE_RULES])
    processes = dict.fromkeys(process for rule in rules for process in rule['processes'])
    return {**settings, 'chartLayout': 'reason-columns', 'reportBuilder': {
        'usualRules': rules,
        'excludedProcessKeywords': tuple(word.casefold() for word in settings.get('excludedProcessKeywords', ())),
        'preset': PRESET, 'sheets': [{'id': rule['id'], 'chart': 'column', 'sort': 'quantity-desc'}
                                    for rule in rules],
        'processField': '', 'dailySheetIds': None, 'dailyRateIds': ['overall'],
        'processRules': [{'id': f'p{index}', 'label': name, 'defectKeywords': [name],
                          'productionKeywords': [name]} for index, name in enumerate(processes)],
    }}


def usual_reason_matches(rule, reason):
    if not rule['keywords']:
        return True
    actual = tabular.norm(reason)
    for keyword in rule['keywords']:
        word = tabular.norm(keyword)
        if not word:
            continue
        if word in actual:
            return True
        if MATERIAL_THREAD_PAIR.search(word) and (
                MATERIAL_THREAD_PAIR.sub('少穿多穿', word) in MATERIAL_THREAD_PAIR.sub('少穿多穿', actual)):
            return True
    return False


def process_excluded(value, builder):
    words = builder.get('excludedProcessKeywords')
    if not words:
        return False
    text = tabular.display(value).casefold()
    return any(word in text for word in words)


def five_rule(row, source, columns, builder):
    """Match a responsible process and its own finding on the same source row."""
    process_field = builder.get('processField') or columns.get('责任工序')
    reason_field = columns.get('判定原因')
    if not (process_field and reason_field):
        raise ValueError('常用工序日报需要绑定责任工序与判定原因。请在每日导表配置中核对表头。')
    values = row['values']
    raw_process = values.get(process_field)
    if process_excluded(raw_process, builder):
        return None
    process, reason = process_name(raw_process), values.get(reason_field)
    # Exact Chinese process text prevents, for example, 装管返修 entering 装管.
    for rule in builder['usualRules']:
        if (rule['processes'] and process not in rule['processes']) or not usual_reason_matches(rule, reason):
            continue
        if all(analysis.matches(values.get(item['field']), item) for item in rule.get('filters', ())):
            return rule
    return None


def chinese_name(value):
    return ''.join(re.findall(r'[\u3400-\u9fff]+', tabular.display(value)))

def process_name(value):
    # Preserve technical names such as 打3D while removing product and route affixes.
    parts = re.findall(r'[\u3400-\u9fff]+(?:[0-9]+[A-Za-z]+)?', tabular.display(value))
    return ''.join(parts).upper() or tabular.norm(value)


def field_label(value):
    return chinese_name(value) or tabular.display(value)


def sheet_label(sheet, index):
    names = dict.fromkeys(field_label(v) for v in sheet['values'])
    return sheet['name'] or (sheet.get('separator') or '、').join(names) or f'筛选结果{index + 1}'


def process_column(source, columns, builder):
    return builder.get('processField') or columns.get('责任工序') or source['mapping'].get('process')


def resolve_report_date(db, source, config, settings, request, template_map):
    """Check the requested report day and suggest an earlier day separately."""
    from . import combined_daily_report, daily_process_a4, judgment_calendar, responsibility_fields
    from .daily_template_report import valid_export_row

    daily_process_a4.check_source(db, source, request)
    anchor, scope = request.get('anchor'), request.get('reportScope')
    try:
        if date.fromisoformat(anchor).isoformat() != anchor:
            raise ValueError()
    except (TypeError, ValueError):
        raise ValueError('请选择有效的日报查找起始日期。') from None
    if scope not in ('daily', 'combined', 'a4', 'usualA4'):
        raise ValueError('请选择日报所用的筛选方案。')
    query = {**request['query'], 'range': 'all', 'start': '', 'end': ''}
    if scope in ('a4', 'usualA4'):
        fields, rows = daily_process_a4.report_rows(db, source, config, query, template_map,
                                                   use_usual_rules=scope == 'usualA4')
    elif scope == 'combined':
        _, fields, _, _, _, rows, _, _ = combined_daily_report.applied_scope(
            db, source, settings, {**request, 'query': query}, template_map)
    else:
        clock = judgment_calendar.column(source, template_map)
        if not clock:
            raise ValueError('请先绑定判定时间，再查找日报业务日。')
        fields = responsibility_fields.resolve(source, config, template_map)
        dataset = judgment_calendar.dataset(db, source, clock)
        _, _, _, rows = analysis.core(db, source, query, dataset=dataset)
        columns = original_report.resolve_columns(source, template_map)
        serial = columns.get('容器号') or source['mapping'].get('serial')
        rows = (row for row in rows if valid_export_row(row, serial))
        if settings.get('fiveProcessPreset'):
            raw_columns = {'责任工序': fields['process'], '判定原因': fields['reason']}
            rows = (row for row in rows if five_rule(row, source, raw_columns, settings['reportBuilder']))
    reason = fields['reason'] or source['mapping'].get('defect')
    record_count, earlier = 0, None
    for row in rows:
        day = row['date']
        if day > anchor or (reason and not responsibility_fields.value(row, reason)):
            continue
        if day == anchor:
            record_count += 1
        elif row['quantity'] > 0 and (earlier is None or day > earlier):
            earlier = day
    selected = anchor if record_count else None
    return {'requestedDate': anchor, 'date': selected, 'suggestedDate': earlier if not record_count else None,
            'recordCount': record_count,
            'weekStart': analysis.bucket(selected, 'week') if selected else None, 'weekEnd': selected}


def judgment_scope(db, source, query, span, base, template_map, builder=None, *, judgment_rows=None):
    """Apply all active filters to records on the actual 07:00 judgment date."""
    from .daily_template_report import judgment_candidates, decision_day, valid_export_row
    columns = original_report.resolve_columns(source, template_map)
    time_col, serial_col = columns.get('判定时间'), columns.get('容器号')
    if not time_col:
        raise ValueError('请在「配置原表对应列」绑定判定时间，再生成自定义日报。')
    opened = defaultdict(list)
    matched = defaultdict(list)
    if not span:
        return opened, matched
    candidates = (judgment_rows if judgment_rows is not None else
                  judgment_candidates(db, source, span, base, time_col))
    for row in analysis.decision_scope(candidates, source, query):
        day = row['date'] if judgment_rows is not None else decision_day(
            row, time_col, source.get('dateFormat', 'auto'))
        if day and span[0] <= day <= span[1] and valid_export_row(row, serial_col):
            opened[day].append({**row, 'date': day})
    for day, records in opened.items():
        filtered = analysis.filtered(records, source, query.get('filters', ()))
        if builder and builder.get('preset') == PRESET:
            filtered = [row for row in filtered if five_rule(row, source, columns, builder)]
        matched[day].extend(filtered)
    return opened, matched


def facet_values(db, source, query, template_map, field, search='', offset=0):
    if field not in {column['id'] for column in source['columns']}:
        raise ValueError('请选择有效报表表头。')
    _, span, base, _ = analysis.core(db, source, query)
    _, matched = judgment_scope(db, source, query, span, base, template_map)
    counts = Counter(tabular.display(analysis.value(record, field, source))
                     for daily_rows in matched.values() for record in daily_rows)
    text = search.casefold()
    keys = sorted((key for key in counts if key and text in key.casefold()), key=lambda key: (key.casefold(), key))
    values = [{'value': key, 'label': key, 'count': counts[key]} for key in keys[offset:offset + 200]]
    return {'values': values, 'total': len(keys), 'rowCount': sum(counts[key] for key in keys),
            'more': offset + 200 < len(keys), 'offset': offset}


def build_chart_input(source, rows, builder, project, columns=None):
    if builder.get('preset') == PRESET:
        groups = {rule['id']: {'id': rule['id'], 'name': rule['label'], 'records': [], 'series': []}
                  for rule in builder['usualRules']}
        included = set()
        for record in rows:
            rule = five_rule(record, source, columns, builder)
            if rule is None:
                continue
            projected = project(record)
            if projected is None:
                continue
            group = groups[rule['id']]
            group['records'].append(projected)
            group['series'].append(tabular.display(record['values'].get(columns['判定原因'])))
            included.add(record['id'])
        return list(groups.values()), included
    groups = []
    included = set()
    for index, specification in enumerate(builder['sheets']):
        wanted = set(specification['values'])
        field = specification['field']
        group = {'id': specification['id'], 'name': sheet_label(specification, index), 'records': [], 'series': []}
        for record in rows:
            value = tabular.display(analysis.value(record, field, source))
            if value not in wanted:
                continue
            projected = project(record)
            if projected is None:
                continue
            group['records'].append(projected)
            group['series'].append(value)
            included.add(record['id'])
        groups.append(group)
    return groups, included


def title_for(source, template_map, query, builder, matched, span):
    columns = original_report.resolve_columns(source, template_map)
    process = process_column(source, columns, builder)
    actual_days = sorted(day for day, records in matched.items() if records)
    day_key = actual_days[-1] if actual_days else span[1]
    day = date.fromisoformat(day_key)
    labels = []
    usual = builder.get('preset') == PRESET
    label_for = process_name if usual else field_label
    for rule in query.get('filters', []):
        if (rule['field'] == process or (rule['field'] == 'process' and process == source['mapping'].get('process'))) and rule['op'] in {'in', 'equals'}:
            labels.extend(label_for(value) for value in rule.get('values', ())
                          if not usual or not process_excluded(value, builder))
    if not labels and process:
        labels.extend(label_for(analysis.value(row, process, source)) for row in matched.get(day_key, ()))
    deduped = [label for label in dict.fromkeys(labels) if label]
    section = '、'.join(deduped[:5]) if deduped else '全部工序'
    if len(deduped) > 5:
        section += '等'
    return matched.get(day_key, []), f'{day.month}月{day.day}日{section}失效人员'

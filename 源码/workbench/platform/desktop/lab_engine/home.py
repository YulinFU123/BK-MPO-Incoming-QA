"""Read-only projection of the native BI store into the existing homepage DTO."""
from collections import Counter
from datetime import date, timedelta
from pathlib import Path
import importlib.util
import math
from . import analysis, grouping_semantics, judgment_calendar, manual_production, responsibility_fields, store, tabular

_spec = importlib.util.spec_from_file_location('_native_home_projection', Path(__file__).resolve().parents[1] / 'bi-home.py')
_projection = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_projection)


HOME_ROLES = {'process': 'process', 'issue': 'defect', 'employee': 'employee',
              'reporter': 'reporter', 'shift': 'shift'}
REPORT_PROCESS_HEADERS = {
    '报告工序', '报告制程', '报告工站', '报告站点', '报告工序名称', '报告工序类型',
    '报检工序', '报检制程', '报检工站', '报检站点', '报检工序名称', '报检工序类型',
    '报工工序', '上报工序', 'reportprocess', 'reportedprocess', 'reportprocessname',
    'reportprocesstype', 'reportworkflow', 'reportworkflowstep', 'reportworkflowstepname',
    'reportworkflowcategory', 'reportstation', 'workflowstepname', 'workflowcategoryname',
}
PRODUCT_PROCESS_HEADERS = {
    '产品类型', '产品系列', '产品类别', '产品平台', '产品', '产线',
    'product', 'producttype', 'productfamily', 'productline', 'productplatform',
    'processtypeincharge', 'connectortype',
}
RESPONSIBILITY_PROCESS_HEADERS = (
    {'责任工序', '责任制程'},
    {'workflowstepincharge', 'processincharge', 'processstepincharge',
     'operationincharge', 'responsibleprocess'},
    {'workflowcategoryincharge'},
)


def resolve_home_process(source, config, headings, saved, canonical_grouping):
    """Resolve just the homepage's dimension while leaving its data source intact."""
    canonical = source['mapping'].get('process', '')
    builder = config.get('dailyReports', {}).get(source['id'], {}).get('reportBuilder') or {}
    template = judgment_calendar.saved_map(config, source) or {}
    explicit = ''
    for field in (builder.get('processField'), template.get('责任工序')):
        if field in headings and headings[field] not in REPORT_PROCESS_HEADERS | PRODUCT_PROCESS_HEADERS:
            explicit = field
            break
    known_responsibility = set().union(*RESPONSIBILITY_PROCESS_HEADERS)
    automatic = explicit
    if not automatic and source.get('confirmed') and headings.get(canonical) in known_responsibility:
        automatic = canonical
    # A saved product dimension is already recognized as such in existing workspaces.
    if not automatic and canonical_grouping['kind'] == 'productType' and headings.get(canonical) not in REPORT_PROCESS_HEADERS:
        automatic = canonical
    ambiguous = False
    if not automatic:
        for aliases in RESPONSIBILITY_PROCESS_HEADERS:
            candidates = [field for field, label in headings.items() if label in aliases]
            if candidates:
                ambiguous = len(candidates) != 1
                if not ambiguous:
                    automatic = candidates[0]
                break
    if not automatic and not ambiguous and canonical in headings and headings[canonical] not in REPORT_PROCESS_HEADERS:
        automatic = canonical
    rejected = headings.get(saved) in REPORT_PROCESS_HEADERS
    effective = saved if saved in headings and not rejected else automatic
    if effective:
        accountable = effective == explicit or headings[effective] in known_responsibility
        return automatic, effective, accountable, rejected, ''
    reason = ('发现多个可能的责任工序表头，请在「首页分析表头」明确选择。' if ambiguous else
              '没有可用于首页分布的责任工序表头，请在「首页分析表头」选择。')
    return automatic, '', False, rejected, reason


def home_fields(source, config, rows, saved, linked, canonical_grouping):
    columns = {col['id']: col for col in source['columns']}
    headings = {field: tabular.norm(col['label']) for field, col in columns.items()}
    candidates = []
    for field, col in columns.items():
        examples = []
        for row in rows[:200]:
            text = tabular.display(row['values'].get(field))[:80]
            if text and text not in examples:
                examples.append(text)
            if len(examples) == 3:
                break
        candidates.append({'id': field, 'label': col['label'], 'examples': examples,
                           'allowedForProcess': headings[field] not in REPORT_PROCESS_HEADERS})
    automatic = {role: source['mapping'].get(key, '') for role, key in HOME_ROLES.items()}
    automatic['process'], process, accountable, rejected, process_reason = resolve_home_process(
        source, config, headings, saved.get('process'), canonical_grouping)
    if linked or not automatic['issue']:
        reason = responsibility_fields.resolve(source, config)['reason']
        if reason:
            automatic['issue'] = reason
    applied, missing = {}, []
    for role, col in saved.items():
        if role in HOME_ROLES:
            if role == 'process' and rejected:
                continue
            if col in columns:
                applied[role] = col
            else:
                missing.append(role)
    fields = {**automatic, **applied}
    fields['process'] = process
    canonical = source['mapping'].get('process', '')
    grouping = canonical_grouping
    if process != canonical:
        grouping = grouping_semantics.describe(
            {**source, 'mapping': {**source['mapping'], 'process': process}},
            (analysis.value(row, process, source) for row in rows),
        )
    grouping = {**grouping, 'label': '责任工序' if accountable else grouping['label'],
                'reason': process_reason}
    field_info = {'sourceId': source['id'], 'sourceName': source['name'],
                  'columns': candidates, 'automatic': automatic, 'saved': saved, 'effective': fields,
                  'missing': missing, 'rejected': ['process'] if rejected else []}
    if rejected:
        field_info['rejectedProcess'] = '原首页表头「' + columns[saved['process']]['label'] + '」是报告工序，已停用。'
    wrong_canonical = headings.get(canonical) in REPORT_PROCESS_HEADERS
    return fields, applied, field_info, grouping, wrong_canonical


def unavailable_rate(reason):
    return {'value': None, 'denominator': None, 'reason': reason}


def home_rate_query(query, selection, preference, exact_filter, overrides):
    """Translate the homepage's active selectors into the native BI query."""
    if str(query.get('search') or '').strip() or query.get('followup'):
        return None
    filters = dict(query.get('filters', {}))
    if preference.get('employee'):
        filters['employee'] = preference['employee']
    entries = [(role, value) for role, value in filters.items() if value]
    if exact_filter:
        entries.append((exact_filter['field'], exact_filter['value']))
    # A display-column override can change membership, so its value must not
    # be substituted for the canonical process/shift used to match production.
    if any(role in overrides for role, _ in entries):
        return None
    exact_rules = [{'field': 'serial' if role == 'serialNumber' else HOME_ROLES[role],
                    'op': 'equals', 'values': [value], 'caseSensitive': True}
                   for role, value in entries]
    selection = selection or {'ignorePendingDecisions': False}
    return {**selection, 'filters': [*selection.get('filters', ()), *exact_rules]}


def home_rate(db, source, production, rows, covered, result, query):
    if not source.get('confirmed') or source.get('unit') != 'units':
        return unavailable_rate('不良数量需确认为按件去重后才可计算不良率')
    if not production:
        return unavailable_rate('请在 BI 自由分析选择已确认的产量来源')
    if query is None:
        return unavailable_rate('当前筛选无法与产量口径匹配')
    start, end = (result['range'][key] for key in ('start', 'end'))
    first, last = date.fromisoformat(start), date.fromisoformat(end)
    period = [{'date': (first + timedelta(days=offset)).isoformat()}
              for offset in range((last - first).days + 1)]
    date_rules = []
    for rule in query.get('filters', ()):
        role = analysis.role(rule['field'], source)
        if role in ('date', 'week', 'month'):
            date_rules.append({**rule, 'field': role})
    expected_dates = {row['date'] for row in analysis.filtered(period, source, date_rules)}
    if not expected_dates <= covered:
        return unavailable_rate('本期不良数据覆盖不完整，无法计算不良率')
    base = [row for row in rows if start <= row['date'] <= end]
    selected = analysis.select_rows(base, source, query)
    quantity = sum(row['quantity'] for row in selected)
    if len(selected) != result['rowCount'] or not math.isclose(quantity, result['quantity'], rel_tol=1e-12, abs_tol=1e-9):
        return unavailable_rate('当前明细与产量匹配范围不一致，无法计算不良率')
    if any(not manual_production.eligible(row) or row.get('shiftNote') for row in selected):
        return unavailable_rate('当前不良明细有未匹配的工序或班次，无法计算不良率')
    try:
        context = analysis.rate_context(db, source, production, query, base, (start, end))
    except ValueError as error:
        # An invalid or remapped production source should not hide good defect data.
        return unavailable_rate(f'产量暂不可用：{error}')
    rate = analysis.compute_rate(selected, context)
    if rate['value'] is None:
        return unavailable_rate(rate['reason'])
    if not expected_dates <= {row['date'] for row in context['production']}:
        return unavailable_rate('本期部分业务日缺少对应实际产量，请核对产量覆盖')
    defects, output = Counter(), Counter()
    for row in selected:
        defects[manual_production.key(row)] += row['quantity']
    for row in context['production']:
        output[manual_production.key(row)] += row['quantity']
    if any(quantity > output[cohort] + .000001 for cohort, quantity in defects.items()):
        return unavailable_rate('部分日期、工序或班次的不良件数超过产量，请核对统计口径')
    return rate


def apply_shared_dates(query, shared, catalog):
    selection = shared['query']
    period = shared['period']
    span = analysis.resolve_range(catalog, selection)
    query.update(grain=period, periodOverview=False)
    if span:
        start, end = span
        query.update(start=start, end=end)
        if analysis.calendar_grain(selection['range']) == period:
            query.update(periodOverview=True, periodAnchor=end)
    return span


def apply_default_day(query):
    if not query.get('periodOverview') or query.get('grain') != 'day' or query.get('periodAnchor'):
        return False
    query['periodAnchor'] = judgment_calendar.calendar_yesterday()
    return True


def shared_info(source, shared, usual_scope=False):
    from .service import LABELS

    def filter_label(column):
        label = column['label']
        if label == '报告工序' or tabular.norm(label) not in REPORT_PROCESS_HEADERS:
            return label
        return '报告工序（' + label + '）'

    filter_fields = {col['id']: filter_label(col) for col in source['columns']}
    canonical_process = source['mapping'].get('process', '')
    if canonical_process in filter_fields:
        filter_fields['process'] = filter_fields[canonical_process]
    selection = shared['query']
    filters = [{**rule, 'label': filter_fields.get(rule['field'], LABELS.get(rule['field'], rule['field']))}
               for rule in selection.get('filters', [])]
    return {'period': shared['period'], 'conditions': len(filters), 'filters': filters,
            **({'useUsualRules': True} if usual_scope else {}),
            'ignorePendingDecisions': selection.get('ignorePendingDecisions', True)}


def project(db, config, body):
    sources = [s for s in config.get('sources', []) if s.get('kind') == 'defects']
    shared = config.get('sharedAnalysis')
    source = next((s for s in sources if shared and s['id'] == shared['sourceId']), None)
    if source is None:
        source = next((s for s in sources if s['id'] == config.get('activeSource')), None)
    if source is None and len(sources) == 1:
        source = sources[0]
    if source is None:
        return {'state': 'ambiguous' if sources else 'empty', 'channel': 'studio',
                'message': '请在BI自由分析选择要显示的数据源。' if sources else '此工作区尚未配置BI自由分析来源。'}
    catalog = store.catalog(db, source)
    query = dict(body['query'])
    linked = bool(shared and shared['sourceId'] == source['id'])
    usual_scope = linked and source['id'] in body.get('usualSources', ())
    follow_dates = (linked and query.get('followSharedAnalysis') and
                    not (body.get('biRange') or body.get('allDates')))
    if not catalog['files']:
        result = {'state': 'empty', 'channel': 'studio',
                  'message': '当前BI来源还没有导入文件，请进入BI自由分析读取下载目录。'}
        if follow_dates and apply_shared_dates(query, shared, catalog):
            result['range'] = {key: query[key] for key in ('start', 'end')}
        else:
            if not body.get('biRange') and not body.get('allDates'):
                apply_default_day(query)
            spans = _projection.overview_periods(query) if not body.get('biRange') else None
            if spans:
                result['range'] = {key: spans[-1][key] for key in ('start', 'end')}
        if follow_dates:
            result['sharedAnalysis'] = shared_info(source, shared, usual_scope)
            result['analysisLink'] = shared
        return result
    template_map = judgment_calendar.saved_map(config, source)
    if usual_scope:
        source = analysis.with_report_scope(source, {'useUsualRules': True}, config, template_map)
    judgment = judgment_calendar.optional_dataset(db, source, template_map)
    if judgment is not None:
        catalog, rows, _ = judgment
    else:
        rows = store.load_rows(db, source)
    rate_base = rows
    rate_grouping = grouping_semantics.from_rows(source, rows)
    available_count = len(rows)
    saved = body.get('homeColumns', {}).get(source['id'], {})
    fields, overrides, field_info, grouping, wrong_canonical = home_fields(
        source, config, rows, saved, linked, rate_grouping)
    canonical_process = source['mapping'].get('process', '')
    process_field = fields['process']
    available = {'start': catalog['start'], 'end': catalog['end']} if catalog['start'] else None
    preference = body.get('preference', {})
    exact_filter = body.get('biFilter')
    selection = None
    daily_overview = False
    default_daily = False
    period_mode = 'periodOverview' in query
    if period_mode and body.get('biRange'):
        # The trend supplies an exact calendar bucket, which can predate the
        # last BI publication. Keep the published filters across the drill.
        query.update(body['biRange'], periodOverview=False)
    if linked:
        selection = {**shared['query'], **({'useUsualRules': True} if usual_scope else {})}
        if follow_dates:
            apply_shared_dates(query, shared, catalog)
            daily_overview = query['periodOverview'] and selection['range'] in analysis.DAILY_CALENDAR_RANGES
            default_daily = daily_overview and selection['range'] == 'calendarDay'
        elif not period_mode:
            span = analysis.resolve_range(catalog, selection)
            if span:
                start, end = span
                if body.get('biRange'):
                    if body.get('biPeriod') == 'previous':
                        lo, hi = date.fromisoformat(start), date.fromisoformat(end)
                        start = (lo - timedelta(days=(hi - lo).days + 1)).isoformat()
                        end = (lo - timedelta(days=1)).isoformat()
                    start = max(start, body['biRange']['start'])
                    end = min(end, body['biRange']['end'])
                    if start > end:
                        return {'state': 'out-of-range', 'channel': 'studio', 'hasData': True,
                                'message': '明细日期不在当前工作台筛选范围内。'}
                query.update(start=start, end=end, grain=shared['period'])
        query.update(filters={}, search='')
        rows = analysis.select_rows(rows, source, selection)
        preference = {}
    if not follow_dates and not body.get('biRange') and not body.get('allDates'):
        daily_overview = apply_default_day(query)
        default_daily = daily_overview
    if body.get('allDates') and available and (not linked or period_mode) and not body.get('biRange'):
        query.update(available)
    supported = {'process', 'issue', 'shift', 'reporter', 'serialNumber'}
    unsupported = [k for k, v in query.get('filters', {}).items() if v and k not in supported]
    if unsupported:
        return {'state': 'unsupported-filter', 'channel': 'studio', 'hasData': True,
                'availableRange': available, 'availableRowCount': available_count, 'grouping': grouping, 'homeFields': field_info, 'message': '当前人工筛选不适用于BI：' + '、'.join(unsupported) + '。请清除这些条件；不会忽略条件后生成另一份数量。'}
    projected = []
    for r in rows:
        dimensions = {}
        for role, canonical in HOME_ROLES.items():
            if role == 'process':
                value = r.get(canonical, '') if process_field == canonical_process else r['values'].get(process_field)
                dimensions[role] = tabular.display(value) if process_field else ''
                continue
            column = overrides.get(role)
            if role == 'issue' and not column and fields.get(role) != source['mapping'].get('defect', ''):
                column = fields[role]
            dimensions[role] = tabular.display(analysis.value(r, column, source) if column else r.get(canonical, ''))
        projected.append({'id': str(r['id']), 'businessId': 'BI-' + str(r['id']), 'date': r['date'],
                          'sn': r.get('serial', ''), **dimensions, 'quantity': r['quantity'],
                          'status': '未提供人工处理状态', 'file': r['file'], 'sourceRow': r['row']})
    reporter_options = sorted({row['reporter'] for row in projected if row['reporter']})
    filters = query.get('filters', {})
    old_process = filters.get('process')
    if not linked and old_process and (wrong_canonical or 'process' in field_info['rejected']):
        if not any(row['process'] == old_process for row in projected):
            filters = {key: value for key, value in filters.items() if key != 'process'}
            query['filters'] = filters
            field_info['resetProcessFilter'] = old_process
    if filters.get('reporter'):
        projected = [r for r in projected if r['reporter'] == filters['reporter']]
    if filters.get('serialNumber'):
        projected = [r for r in projected if r['sn'] == filters['serialNumber']]
    covered = set(catalog['dates'])
    date_fallback = None
    selected_rows = None
    if default_daily and not body.get('exportRows') and query['periodAnchor'] not in covered:
        requested = query['periodAnchor']
        selected_rows = _projection.select_rows(projected, query, preference, exact_filter)
        latest = analysis.available_day((row['date'] for row in selected_rows), requested)
        if latest and latest != requested:
            query['periodAnchor'] = latest
            date_fallback = {'requestedDate': requested, 'date': latest}
    comparison_day = None
    if daily_overview:
        anchor = date.fromisoformat(query['periodAnchor'])
        previous, _ = analysis.comparison_range(anchor, anchor, 'calendarDay', covered)
        comparison_day = previous.isoformat()
    result = _projection.summarize(projected, covered, query,
                                   preference, 'studio', [], source['name'],
                                   bool(body.get('exportRows')), exact_filter,
                                   closed_through=judgment_calendar.last_completed_day() if judgment is not None else None,
                                   comparison_day=comparison_day, selected_rows=selected_rows)
    if date_fallback:
        result['dateFallback'] = date_fallback
    result.update({'hasData': True, 'sourceId': source['id'], 'sourceName': source['name'], 'grouping': grouping,
                   'availableRange': available, 'availableRowCount': available_count, 'homeFields': field_info,
                   'unitLabel': '件' if source.get('unit') == 'units' else '次',
                   'note': '来自本工作区BI自由分析，与录入不良分开统计。' +
                           (f'业务日按{judgment_calendar.DATE_LABEL}归属。' if judgment is not None else '') +
                           ('已确认为去重件数。' if source.get('unit') == 'units' else '当前不良数量未按产品件去重，不能当作唯一不良件数或据此计算真实不良率。')})
    production = next((s for s in config.get('sources', ()) if s['id'] == config.get('productionSource')
                       and s.get('kind') == 'production' and s.get('confirmed')), None)
    rate_query = home_rate_query(query, selection, preference, body.get('biFilter'), overrides)
    if wrong_canonical:
        result['rate'] = unavailable_rate('当前来源仍绑定报告工序，无法匹配责任工序产量，请核对来源映射后重新导入。')
    elif grouping['label'] == '责任工序' and process_field != canonical_process:
        result['rate'] = unavailable_rate('当前来源绑定的工序与首页责任工序不一致，请核对工序与产量对应后重新导入。')
    else:
        result['rate'] = home_rate(db, {**source, '_grouping': rate_grouping}, production,
                                   rate_base, covered, result, rate_query)
    if not process_field:
        result['processes'] = []
    result['options']['reporter'] = reporter_options
    if linked:
        result['sharedAnalysis'] = shared_info(source, shared, usual_scope)
        target_query = (selection if follow_dates and not body.get('biFilter')
                        else {**selection, **result['range'], 'range': 'custom'})
        can_link = True
        if body.get('biFilter'):
            rule = body['biFilter']
            role = rule['field']
            field = overrides.get(role)
            if role in ('process', 'issue'):
                field = fields[role]
            if role == 'process' and not field:
                can_link = False
            filters = selection.get('filters', [])
            exact = {'field': field or HOME_ROLES[role], 'op': 'in',
                     'values': [rule['value']], 'caseSensitive': True}
            if can_link and exact not in filters:
                can_link = len(filters) < 20 and len(rule['value']) <= 512
                if can_link:
                    target_query['filters'] = [*filters, exact]
        if can_link:
            result['analysisLink'] = {'sourceId': source['id'],
                                      'period': (shared['period'] if follow_dates or not period_mode
                                                 else query.get('grain', 'week')),
                                      'query': {key: value for key, value in target_query.items() if key != 'useUsualRules'}}
    result['revision']=store.digest({'data':result['revision'],'grouping':grouping, 'selection': shared if linked else None,
                                    'homeFields':fields, **({'usualScope': True} if usual_scope else {})})
    if result['state'] != 'available':
        result['state'] = 'out-of-range'
        result['message'] = ('此来源共' + str(len(rows)) + '条，业务日期为' + available['start'] + '至' + available['end'] + '；当前日期范围没有覆盖，请查看全部BI日期。') if available else 'BI文件已读入，但没有可确定的业务日期，请核对日期映射。'
    return result

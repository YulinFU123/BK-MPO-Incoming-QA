"""Daily people and rate worksheets for the native reason-grouped report."""

from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
import re

from . import analysis, grouping_semantics, manual_production, original_report, shift_calendar, store, tabular


DEFAULT_TITLE = '装管失效人员'
CUTOVER = timedelta(hours=7)


def default_rate_keywords():
    rules = [('物料穿错', [reason]) for reason in ('穿错物料', '物料穿反', '物料少穿', '多穿')]
    rules.extend((product + reason, [product, reason])
                 for reason, products in (('并纤反', ('MPO', 'MMC')), ('装管反', ('MPO', 'MMC', 'LCD')))
                 for product in products)
    rules.extend((product + '插芯内断纤', [product, '插芯', '断纤']) for product in ('MPO', 'MMC', 'LCD'))
    rules.extend((product + '纤缩/无纤', [product, reason])
                 for product in ('MPO', 'MMC', 'LCD') for reason in ('纤缩', '无纤'))
    rules.extend((product + ' PIN孔堵', [product, 'PIN孔堵']) for product in ('MPO', 'MMC'))
    return [{'label': label, 'keywords': words} for label, words in rules]


def decision_day(row, column, fmt):
    value = row['values'].get(column) if column else None
    # Excel datetime serials without a fraction may represent exactly midnight;
    # a bare text date has no explicit timestamp and is not substituted here.
    try:
        if isinstance(value, (int, float)) and not isinstance(value, bool) and 1 <= value < 100000:
            return (datetime(1899, 12, 30) + timedelta(days=value) - CUTOVER).date().isoformat()
        moment = shift_calendar.clock(value, fmt)
        return (moment - CUTOVER).date().isoformat() if moment is not None else None
    except (ValueError, TypeError, OverflowError):
        return None


def valid_export_row(row, sn_col):
    return not sn_col or bool(tabular.display(row['values'].get(sn_col)))


def groups_for_daily(rows, reason_col, settings, daily_group_hints=()):
    # The supplied daily worksheet intentionally covers four failure families.
    # Retain that population when it intersects the current result, while using
    # saved user groups to name/organize it. New-only reasons retain all rows.
    groups = settings.get('reasonGroups') or daily_group_hints or None
    wanted = {code for group in daily_group_hints for code in group['reasons']}
    scope = [row for row in rows if tabular.display(row['values'].get(reason_col)) in wanted]
    return scope or rows, groups


def counted_input(row, column):
    """Match the reference pivot's COUNT of nonempty original 数量 cells."""
    return None if not column else int(row['values'].get(column) not in (None, ''))


def keyword_totals(items, reason_col, quantity_col, rules):
    buckets = defaultdict(list)
    for rule in rules:
        buckets[rule['label']].append(tuple(key.casefold() for key in rule['keywords']))
    quantity = 0 if quantity_col else None
    relative = {label: 0 if quantity_col else None for label in buckets}
    for row in items:
        reason = tabular.display(row['values'].get(reason_col)).casefold()
        count = counted_input(row, quantity_col)
        if count is None:
            continue
        quantity += count
        for label, choices in buckets.items():
            if any(all(word in reason for word in words) for words in choices):
                relative[label] += count
    return quantity, relative


def usable_denominators(db, source, sources, settings, query, available, matched, span):
    """Use verified date/process/shift matches, never a partial raw total."""
    if not settings.get('includeRate') or not span:
        return {}
    typed = None
    if settings.get('productionMode') == 'manual':
        typed = manual_production.rows(settings.get('manualProduction', []))
        production = manual_production.SOURCE if typed else None
    else:
        production = sources.get(settings.get('productionId'))
        if not production or production.get('kind') != 'production' or not production.get('confirmed'):
            production = None
    if not production:
        return {}
    source = {**source, '_grouping': grouping_semantics.from_db(db, source)}
    scope = {**query, 'filters': [
        rule for rule in query.get('filters', [])
        if not (rule['field'] == source['mapping'].get('date') or analysis.role(rule['field'], source) in {'date', 'week', 'month'})
    ]}
    # The A3 population uses the original 数量 cell. Automatic matching requires
    # the source's confirmed 件数 plus a matching denominator for that same day.
    context = analysis.rate_context(db, source, production, scope, available, span,
                                    settings.get('rateBasis', 'same-scope'), manual_rows=typed)
    # Original index-date completeness does not prove completeness after a new
    # judgment 07:00 cut. Require an actually observed cohort in that same scope.
    observed = {manual_production.key(row) for row in available}
    context['complete'] = {manual_production.key(row) for row in context['production']
                           if manual_production.key(row) in observed}
    denominators = {}
    by_day = defaultdict(list)
    for row in context['production']:
        by_day[row['date']].append(row)
    for day, rows in matched.items():
        required = {cohort for cohort in context['manualRequired'] if cohort[0] == day} if typed is not None else None
        # Explicit per-day matching also prevents a 07:00/00:00 mismatch from
        # borrowing a denominator from a different business date.
        result = analysis.compute_rate(rows, {**context, 'production': by_day[day]}, required=required)
        denominators[day] = (result['denominator'] if result['value'] is not None else None, result['reason'])
    return denominators


def judgment_candidates(db, source, span, base, time_col):
    calendar = source.get('calendar', {})
    # A different mapped date may be many days away from the judgment, so only
    # a verified judgment-date index can safely restrict the database window.
    same_clock = (calendar.get('mode') != 'check-time' or calendar.get('dateBasis') == 'mapped'
                  or calendar.get('timeColumn') == time_col)
    if time_col and source['mapping'].get('date') == time_col and same_clock:
        start = (date.fromisoformat(span[0]) - timedelta(days=1)).isoformat()
        end = (date.fromisoformat(span[1]) + timedelta(days=1)).isoformat()
        loaded = store.load_rows(db, source, start, end)
    else:
        loaded = store.load_rows(db, source)
    # Both base and padding can contain a row, and the storage cache returns
    # caller-visible snapshots. Deduplicate by permanent row identity.
    return list({row['id']: row for row in [*base, *loaded]}.values())


def process_matches(value, keywords):
    text = tabular.display(value).casefold()
    return bool(text) and all(word.casefold() in text for word in keywords)


def process_rate_sections(db, source, sources, query, settings, span, opened, matched, columns, report):
    """Match independent scopes; a selected process never borrows factory output.

    Process aliases are resolved from the unfiltered judgment population plus
    explicit selected names, not from surviving defects. A coarse production
    alias spanning both sides of a filter cannot prove a denominator.
    """
    builder = settings['reportBuilder']
    process_column = builder.get('processField') or columns.get('责任工序') or source['mapping'].get('process')
    process_rules = builder.get('processRules', [])
    qty_column, reason_column = columns.get('数量'), columns.get('判定原因')
    rules = report['rules']
    production = None
    prows = []
    if settings.get('includeRate'):
        if settings.get('productionMode') == 'manual':
            production = manual_production.SOURCE
            prows = manual_production.rows(settings.get('manualProduction', []))
        else:
            production = sources.get(settings.get('productionId'))
            if production and production.get('kind') == 'production' and production.get('confirmed'):
                prows = store.load_rows(db, production, *span)
            else:
                production = None
    process_value = lambda row: tabular.display(row['values'].get(process_column)) if process_column else ''
    base_reason = ''
    if production is None:
        base_reason = '请选择并启用已确认的产量来源，或填写实际产量'
    elif source.get('unit') != 'units':
        base_reason = '数量尚未确认为去重件数，请核对计数口径后填写产量'
    elif not process_column:
        base_reason = '未指定不良数据中的实际工序列'
    elif not source['mapping'].get('shift') and source.get('calendar', {}).get('mode') != 'check-time':
        base_reason = '不良记录未指定班次，不能核对产量覆盖'
    blocked, process_filters, population_filters = [], [], []
    for filter_rule in query.get('filters', []):
        field = filter_rule['field']
        role = analysis.role(field, source)
        if field == process_column or (role == 'process' and process_column == source['mapping'].get('process')):
            process_filters.append(filter_rule)
            continue
        if analysis.is_defect_filter(field, source) or field == reason_column:
            if settings.get('rateBasis', 'same-scope') == 'selected-defects':
                continue
            blocked.append('不良项筛选')
        elif role == 'quantity':
            blocked.append('数量筛选')
        elif role == 'process' and process_column != source['mapping'].get('process'):
            blocked.append('与实际工序列不同的分类筛选')
        elif production and role and production.get('mapping', {}).get(role):
            prows = analysis.filtered(prows, production, [{**filter_rule, 'field': role}])
            population_filters.append(filter_rule)
        elif role in {'week', 'month'}:
            prows = analysis.filtered(prows, production or {}, [filter_rule])
            population_filters.append(filter_rule)
        else:
            blocked.append('产量未绑定的筛选字段')
    if blocked:
        base_reason = '当前范围含' + '、'.join(dict.fromkeys(blocked)) + '，不能匹配同范围产量'
    by_day = defaultdict(list)
    for row in prows:
        by_day[row['date']].append(row)

    calendar = source.get('calendar', {})
    full_day = (source.get('coverage') == 'daily_complete' and source.get('cutoff') == 7 and
                source['mapping'].get('date') == columns.get('判定时间') and
                (calendar.get('mode', 'column') == 'column' or calendar.get('dateBasis') == 'mapped'))
    observed_names = {process_value(row) for rows in opened.values() for row in rows if process_value(row)}
    known_names = set(observed_names)
    for filter_rule in process_filters:
        if filter_rule['op'] in {'in', 'equals'}:
            known_names.update(filter_rule.get('values', ()))

    def selected_name(name):
        return all(analysis.matches(name, item) for item in process_filters)

    def output_names(output):
        name = tabular.display(output.get('process'))
        aliases = {actual for actual in known_names if any(
            process_matches(actual, rule['defectKeywords']) and
            process_matches(name, rule['productionKeywords']) for rule in process_rules)}
        # An exact name must not hide a configured coarse alias spanning other
        # raw processes. Both constitute declared scope and are checked below.
        return aliases | ({name} if name in known_names else set())

    def paired(defect, output):
        return process_value(defect) in output_names(output)

    def denominator(day, available, selected, outputs, scope_reason=''):
        reason = base_reason or scope_reason
        if day not in opened:
            reason = '该业务日没有已观察的判定记录'
        if any(counted_input(row, qty_column) != row['quantity'] for row in selected):
            reason = '日报按数量非空计数，与已确认件数不同，请核对后填写实际产量'
        if any(row.get('productionMissing') for row in outputs):
            reason = '匹配产量包含待补数量'
        if any(not row.get('shift') or row.get('shift') == '未归班' for row in outputs):
            reason = '产量存在未归班记录'
        if any(not row.get('shift') or row.get('shift') == '未归班' for row in selected):
            reason = '存在未归班不良记录'
        serial_column = columns.get('容器号') or source['mapping'].get('serial')
        serials = [tabular.display(row['values'].get(serial_column)) for row in selected] if serial_column else []
        serials = [serial for serial in serials if serial]
        if len(serials) != len(set(serials)):
            reason = '同业务日有重复容器或 SN，数量非空计数不能确认为去重件数'
        covered = lambda defect, output: defect.get('shift') == output.get('shift') and paired(defect, output)
        if any(not any(covered(row, output) for output in outputs) for row in available):
            reason = '部分不良工序或班次缺少匹配产量'
        # Full-file coverage is usable only when its index already represents
        # this same judgment 07:00 day. An unrelated date index proves nothing.
        if not full_day and any(not any(covered(row, output) for row in available) for output in outputs):
            reason = '部分产量工序或班次没有同业务日完整不良覆盖'
        total = sum(row['quantity'] for row in outputs)
        count = sum(counted_input(row, qty_column) or 0 for row in selected)
        if not outputs:
            reason = '没有匹配产量'
        elif total <= 0:
            reason = '产量为零，无法计算不良率'
        elif count > total:
            reason = '不良计数超过匹配产量'
        # Ambiguous aliases remain blocking even when a later coverage check
        # happens to succeed. No partial total is exposed as editable certainty.
        if scope_reason:
            reason = scope_reason
        return (None, reason) if reason else (total, '')

    definitions = [('overall', '整体', None), *[(rule['id'], rule['label'], rule) for rule in process_rules]]
    sections = []
    for identity, label, rule in definitions:
        days = []
        for point in report['days']:
            day = point['date']
            date_filters = [item for item in population_filters
                            if analysis.role(item['field'], source) in {'date', 'week', 'month'}]
            day_selected = all(analysis.matches(analysis.value({'date': day}, item['field'], source), item)
                               for item in date_filters)
            available = analysis.filtered(opened.get(day, []), source, population_filters)
            available = [row for row in available if selected_name(process_value(row))]
            selected = matched.get(day, [])
            outputs, scope_reason = [], ''
            allowed_name = lambda name: selected_name(name) and (
                rule is None or process_matches(name, rule['defectKeywords']))
            for output in by_day[day]:
                if rule and not process_matches(output.get('process'), rule['productionKeywords']):
                    continue
                names = output_names(output)
                if process_filters and not names:
                    scope_reason = '部分产量工序无法对应当前工序筛选，请补充精确工序规则'
                inside = {name for name in names if allowed_name(name)}
                outside = names - inside
                if inside and outside:
                    scope_reason = '工序规则同时覆盖已选和未选工序，请细分产量规则'
                if process_filters or rule:
                    if inside or (rule and not process_filters and not names and full_day):
                        outputs.append(output)
                else:
                    # Overall output is not the sum of configured subgroups.
                    # Additional cohorts still require full-day coverage below.
                    outputs.append(output)
            if rule:
                available = [row for row in available if process_matches(process_value(row), rule['defectKeywords'])]
                selected = [row for row in selected if process_matches(process_value(row), rule['defectKeywords'])]
            if not day_selected or day not in opened or ((rule or process_filters) and not available and not full_day):
                quantity, counts = None, {}
            else:
                quantity, counts = keyword_totals(selected, reason_column, qty_column, rules)
            amount, reason = denominator(day, available, selected, outputs, scope_reason)
            if quantity is None:
                amount, reason = None, '该工序业务日缺少完整不良记录'
            days.append({'date': day, 'quantity': quantity, 'production': amount,
                         'rates': counts, 'rateReason': reason})
        sections.append({'id': identity, 'label': label, 'days': days, 'rules': rules})
    return {**report, 'days': sections[0]['days'], 'sections': sections,
            'dailyRateIds': list(builder.get('dailyRateIds', []))}


def usual_rate_scope(db, source, query, span, base, dataset, *, extend_week=True):
    """A single-day report includes its calendar week to date in the rate sheet."""
    if extend_week and span and span[0] == span[1]:
        monday = analysis.bucket(span[1], 'week')
        if monday != span[0]:
            query = {**query, 'range': 'custom', 'start': monday, 'end': span[1]}
            _, span, base, _ = analysis.core(db, source, query, dataset=dataset)
    return query, span, base


def grouped_usual_production_suggestions(db, source, query, settings, span, base, template_map):
    from .combined_daily_report import SHIFT_ALIASES, TOTAL_PRODUCTION_LABELS, permitted_processes, scope_days
    from .daily_report_builder import judgment_scope, process_name, process_excluded
    from .responsibility_fields import value

    columns = original_report.resolve_columns(source, template_map)
    process, reason = columns['责任工序'], columns['判定原因']
    pairing = settings['reportBuilder']
    opened, matched = judgment_scope(db, source, query, span, base, template_map, pairing)
    active = permitted_processes(source, query, base, {'reason': reason, 'process': process}, pairing)
    production_query = {**query, 'filters': [rule for rule in query.get('filters', ())
                                             if rule['field'] != reason and
                                             not analysis.is_defect_filter(rule['field'], source)]}
    rows = [row for day in opened.values() for row in day]
    scoped = [{**row, 'process': value(row, process)} for row in analysis.select_rows(rows, source, production_query)
              if process_name(value(row, process)) in active and not process_excluded(value(row, process), pairing)]
    selected = [{**row, 'process': value(row, process)} for day in matched.values() for row in day]
    result = manual_production.suggestions(scoped, selected)
    shift_rules = [rule for rule in query.get('filters', ()) if analysis.role(rule['field'], source) == 'shift']
    calendar = source.get('calendar', {})
    labels = (calendar.get('dayLabel', '白班'), calendar.get('nightLabel', '晚班'))
    shifts = ([shift for shift in labels if all(analysis.matches(shift, rule) for rule in shift_rules)]
              if shift_rules else ['全天'])
    existing = {(row['date'], SHIFT_ALIASES.get(row['shift'], row['shift']))
                for row in settings.get('manualProduction', [])
                if tabular.norm(row['process']) in TOTAL_PRODUCTION_LABELS}
    existing_days = {day for day, _ in existing}
    for day in scope_days(source, query, span):
        if not shift_rules and day in existing_days:
            continue
        amounts = Counter()
        for row in matched[day]:
            amounts[row.get('shift', '')] += row['quantity']
        for shift in shifts:
            if (day, SHIFT_ALIASES.get(shift, shift)) in existing:
                continue
            quantity = (sum(amounts.values()) if shift == '全天' else amounts[shift]) if day in opened else None
            result['cohorts'].append({'date': day, 'process': '总产量', 'shift': shift, 'quantity': quantity})
    if len(result['cohorts']) > manual_production.MAX_ROWS:
        raise ValueError(f'当前查询涉及超过 {manual_production.MAX_ROWS} 个日期、工序和班次组合，请缩小范围再手填产量。')
    result['cohorts'].sort(key=manual_production.key)
    return {**result, 'range': {'start': span[0], 'end': span[1]}}


def prepare_grouped_usual(db, source, sources, query, settings, span, base, template_map, *, dataset=None,
                          date_projected=False, extend_week=True):
    from .combined_daily_report import make_rates
    from .daily_report_builder import judgment_scope, title_for

    columns = original_report.resolve_columns(source, template_map)
    clock = columns['判定时间']
    fields = {'process': columns['责任工序'], 'reason': columns['判定原因']}
    pairing = settings['reportBuilder']
    rate_query, rate_span, rate_base = usual_rate_scope(db, source, query, span, base, dataset, extend_week=extend_week)
    _, rate_matched = judgment_scope(db, source, rate_query, rate_span, rate_base, template_map, pairing,
                                     judgment_rows=rate_base if date_projected else None)
    matched = {day: records for day, records in rate_matched.items() if span[0] <= day <= span[1]}
    rows = [row for records in matched.values() for row in records]
    people, title = title_for(source, template_map, query, pairing, matched, span)
    rate_rows = [row for records in rate_matched.values() for row in records]
    report = make_rates(db, source, sources, settings, rate_query, rate_base, rate_rows, rate_span, fields, clock,
                        None, pairing, [], allow_unassigned=True,
                        process_reason_detail=not extend_week or span[0] != span[1])
    return people, title, rows, report


def prepare(db, source, sources, query, settings, span, base, template_map, daily_group_hints,
            *, date_projected=False):
    columns = original_report.resolve_columns(source, template_map)
    time_col, reason_col, sn_col = (columns.get(key) for key in ('判定时间', '判定原因', '容器号'))
    fmt = source.get('dateFormat', 'auto')
    rules = settings.get('rateKeywords') or default_rate_keywords()
    if span is None:
        return None, '', None, None
    # Auxiliary sheets alone use the requested fixed judgment 07:00 boundary.
    # The caller keeps the existing query's main-table rows unchanged.
    scope = {**query, 'filters': [
        rule for rule in query.get('filters', [])
        if not (rule['field'] == time_col or analysis.role(rule['field'], source) in {'date', 'week', 'month'})
    ]}
    if settings.get('reportBuilder') is not None:
        from .daily_report_builder import judgment_scope
        opened, matched = judgment_scope(db, source, query, span, base, template_map, settings.get('reportBuilder'),
                                         judgment_rows=base if date_projected else None)
    else:
        # Legacy exports also accept templates without a judgment-time binding;
        # their optional supplement stays empty rather than blocking the export.
        opened, matched = defaultdict(list), defaultdict(list)
        dated_rows = []
        padded = judgment_candidates(db, source, span, base, time_col)
        for row in analysis.decision_scope(padded, source, scope):
            day = decision_day(row, time_col, fmt)
            if day is None or not span[0] <= day <= span[1] or not valid_export_row(row, sn_col):
                continue
            dated = {**row, 'date': day}
            dated_rows.append(dated)
            opened[day].append(dated)
        for row in analysis.select_rows(dated_rows, source, query):
            matched[row['date']].append(row)
    date_for_title = max(matched, default=span[1])
    day = date.fromisoformat(date_for_title)
    label = re.sub(r'^\s*(?:\d{4}年)?\d{1,2}月\d{1,2}日\s*', '', settings.get('dailyTitle', '')) or DEFAULT_TITLE
    daily_title = f'{day.month}月{day.day}日{label}'
    daily_rows = matched.get(date_for_title, [])
    daily_rows, daily_groups = groups_for_daily(daily_rows, reason_col, settings, daily_group_hints)
    all_days = []
    day, end = date.fromisoformat(span[0]), date.fromisoformat(span[1])
    while day <= end:
        all_days.append(day.isoformat())
        day += timedelta(days=1)
    # Include a genuine zero when the date has judgment records but no selected
    # reason. Dates with no observed judgment timestamp remain missing.
    for day in opened:
        matched.setdefault(day, [])
    denominators = ({} if settings.get('fiveProcessPreset') else
                    usable_denominators(db, source, sources, settings, scope,
                                        [row for day_rows in opened.values() for row in day_rows], matched, span))
    days = []
    for day in all_days:
        records = matched.get(day, [])
        quantity, rates = keyword_totals(records, reason_col, columns.get('数量'), rules) if day in opened else (None, {})
        denominator, reason = denominators.get(day, (None, '请填写该业务日实际产量'))
        if denominator is not None and (quantity is None or any(
                counted_input(row, columns.get('数量')) != row['quantity'] for row in records)):
            denominator, reason = None, '日报数量与已确认件数口径不同，请核对后填写产量'
        days.append({'date': day, 'quantity': quantity, 'production': denominator, 'rates': rates, 'rateReason': reason})
    report = {'days': days, 'rules': rules}
    if settings.get('fiveProcessPreset'):
        from .five_process_rates import attach
        report = attach(db, source, sources, query, settings, span, opened, matched, columns, report)
    elif settings.get('reportBuilder') is not None:
        report = process_rate_sections(db, source, sources, query, settings, span, opened, matched, columns, report)
    return daily_rows, daily_title, daily_groups, report


def export_native(db, source, sources, query, settings, span, base, rows, template_map, *,
                  template, output, dataset, rate_query, date_projected=False, workbench_charts=(), period='day'):
    """Write the existing reason-column workbook for one selected data scope."""
    from . import daily_report_builder

    builder = settings.get('reportBuilder')
    grouped_usual = settings.get('fiveProcessPreset') and settings.get('includeRate') and not template
    args = (db, source, sources, query, settings, span, base, template_map)
    if grouped_usual:
        people, title, rows, rate = prepare_grouped_usual(
            *args, dataset=dataset, date_projected=date_projected, extend_week=period == 'day')
        groups = None
        analysis.sort_details(rows, source, query)
    else:
        hints = original_report.template_daily_groups(template) if template and not builder else ()
        people, title, groups, rate = prepare(*args, hints, date_projected=date_projected)
        if rate_query != query and (settings.get('includeRate') or date_projected):
            _, rate_span, rate_base, _ = analysis.core(db, source, rate_query, dataset=dataset)
            _, _, _, rate = prepare(db, source, sources, rate_query, settings, rate_span, rate_base,
                                    template_map, hints, date_projected=date_projected)
        if builder:
            _, matched = daily_report_builder.judgment_scope(
                db, source, query, span, base, template_map, builder,
                judgment_rows=base if date_projected else None)
            rows = [row for day_rows in matched.values() for row in day_rows]
            analysis.sort_details(rows, source, query)
            people, title = daily_report_builder.title_for(source, template_map, query, builder, matched, span)
    process_tabs = None
    if settings.get('fiveProcessPreset') and not template:
        from .combined_daily_report import usual_process_tabs
        periodic = period in ('week', 'month') or span[0] != span[1]
        if periodic:
            people = rows
            title = f'{span[0]} 至 {span[1]} 工序失效人员'
            if grouped_usual:
                rate['byProcessSheet'] = True
        process_tabs = usual_process_tabs(source, template_map, builder, query, dataset, people,
                                         rate if grouped_usual else None, span=span if periodic else None, period=period)
    return original_report.export(
        template, output, source, rows, template_map, chart_layout='reason-columns',
        rate_report=None, reason_groups=settings.get('reasonGroups', ()), daily_rows=people, daily_title=title,
        daily_reason_groups=groups, template_rate=rate, process_tabs=process_tabs,
        sheet_reasons=None if builder else settings.get('sheetReasons'), report_builder=builder,
        workbench_charts=workbench_charts)

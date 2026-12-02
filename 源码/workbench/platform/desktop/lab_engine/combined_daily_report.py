"""Compose a single no-file-template workbook from the applied BI population."""

from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path
from zipfile import ZipFile

from . import analysis, builtin_daily_layout, daily_process_a4, daily_report_builder, five_process_rates
from . import judgment_calendar, manual_production, original_report as native, rate_report
from . import process_daily_comparison, reason_column_report as charts, responsibility_fields, store
from .daily_template_report import process_matches
from .tabular import norm


TOTAL_PRODUCTION_LABELS = frozenset(map(norm, (
    '总产量', '整体产量', '全厂产量', '总计', '合计', '全线', '全部工序',
)))
DAILY_TOTAL_SHIFTS = frozenset(map(norm, (
    '全天', '全日', '全班', '所有班次', '总计', '合计',
)))
SHIFT_ALIASES = {'日班': '白班', '夜班': '晚班'}
DEFAULT_RULE_LABELS = {rule['id']: rule['label'] for rule in daily_report_builder.FIVE_RULES}


def scope_days(source, query, span):
    start, end = map(date.fromisoformat, span)
    rules = [rule for rule in query.get('filters', ())
             if analysis.role(rule['field'], source) in {'date', 'week', 'month'}]
    days = [(start + timedelta(days=index)).isoformat() for index in range((end - start).days + 1)]
    return [day for day in days if all(analysis.matches(
        analysis.value({'date': day}, rule['field'], source), rule) for rule in rules)]


def manual_total_production(values, days):
    if not isinstance(values, list) or len(values) > manual_production.MAX_ROWS:
        raise ValueError(f'手填总产量最多 {manual_production.MAX_ROWS} 天。')
    allowed = set(days)
    by_day = {}
    for row in values:
        if not isinstance(row, dict) or set(row) != {'date', 'quantity'}:
            raise ValueError('手填总产量须填写业务日期和总产量。')
        day, quantity = row['date'], row['quantity']
        if not isinstance(day, str) or day not in allowed or day in by_day:
            raise ValueError('手填总产量的日期重复或超出当前日报范围。')
        if type(quantity) is not int or not 0 <= quantity <= manual_production.MAX_QUANTITY:
            raise ValueError('手填总产量须为 0 至一万亿之间的整数。')
        by_day[day] = quantity
    return by_day


def production_total(points, shift_rules, shifts):
    if not shift_rules:
        daily = [row for row in points if norm(row.get('shift')) in DAILY_TOTAL_SHIFTS]
        if len(daily) == 1:
            return (None, '总产量待补充') if daily[0].get('productionMissing') else (daily[0]['quantity'], '')
        if len(daily) > 1:
            return None, '匹配到多条日总产量，请确认唯一口径或手填'
    expected = {SHIFT_ALIASES.get(shift, shift) for shift in shifts}
    expected = {shift for shift in expected if all(
        any(analysis.matches(label, rule) for label in shifts if SHIFT_ALIASES.get(label, label) == shift)
        for rule in shift_rules)}
    reported = defaultdict(list)
    for row in points:
        label = row.get('shift', '')
        shift = SHIFT_ALIASES.get(label, label)
        if shift in expected:
            reported[shift].append(row)
    if not expected or reported.keys() != expected:
        return None, '缺少匹配业务日或班次的总产量'
    if any(len(items) != 1 for items in reported.values()):
        return None, '同日同班次有多条总产量，请确认唯一口径或手填'
    rows = [items[0] for items in reported.values()]
    if any(row.get('productionMissing') for row in rows):
        return None, '总产量待补充'
    return sum(row['quantity'] for row in rows), ''


def selected_production_total(process_points, selected_processes, shift_rules, shifts):
    total = 0
    for process in selected_processes:
        amount, reason = production_total(process_points.get(process, ()), shift_rules, shifts)
        if amount is None:
            return None, f'{process}：{reason.replace("总产量", "产量")}'
        total += amount
    return total, ''


def overall_production(db, source, sources, settings, query, span, days, fields, chosen, manual):
    entered = manual_total_production(manual, days)
    production = sources.get(chosen or settings.get('productionId'))
    selected = tuple(dict.fromkeys(settings.get('totalProductionProcesses', ())))
    if any(norm(process) in TOTAL_PRODUCTION_LABELS for process in selected):
        raise ValueError('合计所选工序时，请选择具体产量工序。')
    by_day = defaultdict(list)
    selected_by_day = defaultdict(lambda: defaultdict(list))
    typed = defaultdict(list)
    if settings.get('productionMode') == 'manual':
        for row in manual_production.rows(settings.get('manualProduction', [])):
            if norm(row['process']) in TOTAL_PRODUCTION_LABELS:
                typed[row['date']].append(row)
    name = ''
    incompatible = []
    shift_rules = []
    for rule in query.get('filters', ()):
        field = rule['field']
        role = analysis.role(field, source)
        if role == 'shift':
            shift_rules.append(rule)
        elif (role not in {'date', 'week', 'month'} and field not in {fields['reason'], fields['process']}
              and not analysis.is_defect_filter(field, source)
              and not (role == 'process' and source['mapping'].get('process') == fields['process'])):
            incompatible.append(field)
    if production and production.get('kind') == 'production' and production.get('confirmed'):
        name = production['name']
        if not incompatible:
            for row in store.load_rows(db, production, *span):
                process = row.get('process')
                if selected and process in selected:
                    selected_by_day[row['date']][process].append(row)
                elif not selected and norm(process) in TOTAL_PRODUCTION_LABELS:
                    by_day[row['date']].append(row)
    calendar = source.get('calendar', {})
    shifts = tuple(calendar[key] for key in ('dayLabel', 'nightLabel') if calendar.get(key)) or ('白班', '晚班')
    totals = {}
    for day in days:
        if day in entered:
            totals[day] = (entered[day], '')
        elif typed[day]:
            totals[day] = production_total(typed[day], shift_rules, shifts)
        elif incompatible:
            totals[day] = (None, '当前筛选有额外维度，请手填同范围总产量')
        elif selected:
            totals[day] = selected_production_total(selected_by_day[day], selected, shift_rules, shifts)
        else:
            totals[day] = production_total(by_day[day], shift_rules, shifts)
    has_manual_total = bool(entered) or any(typed.values())
    provenance = '手填优先，来源：' + name if has_manual_total and name else '手填' if has_manual_total else name or '未填写'
    return totals, provenance


def make_projection(source, fields, clock, template_map, working_rows):
    columns = native.resolve_columns(source)
    if template_map:
        columns.update(native.resolve_columns(source, template_map))
    columns.update({label: fields[role] for role, label in responsibility_fields.HEADINGS.items()})
    columns['判定时间'] = clock
    columns['容器号'] = columns['容器号'] or source['mapping'].get('serial', '')
    columns['数量'] = source['mapping'].get('quantity', '')
    used_ids = set(columns.values())
    used_names = {*native.HEADERS, '判定业务日'}
    extras = ['判定业务日']
    extra_ids = []
    for column in source['columns']:
        if column['id'] in used_ids:
            continue
        label = column['label']
        if label in used_names:
            suffix = 2
            while f'{label}（{suffix}）' in used_names:
                suffix += 1
            label = f'{label}（{suffix}）'
        used_names.add(label)
        extras.append(label)
        extra_ids.append(column['id'])
    projected = {}
    for row in working_rows:
        values = row['values']
        result = [values.get(columns[label]) for label in native.HEADERS]
        result[native.QUANTITY] = row['quantity']
        projected[row['id']] = [*result, row['date'], *(values.get(key) for key in extra_ids)]
    return columns, extras, projected


def paired_builder(settings, source=None):
    return daily_report_builder.with_five_process_preset(
        {**settings, 'fiveProcessPreset': True}, source)['reportBuilder']


def process_grouping(pairing):
    keywords = ({rule['process'] for rule in daily_report_builder.FIVE_RULES} |
                {process for rule in pairing['usualRules'] for process in rule['processes']})
    # Keep the shortest shared keyword when configured names extend it. A
    # compound name with two independent keywords stays in its own group.
    roots = tuple(keyword for keyword in keywords if keyword and not any(
        other and other != keyword and other in keyword for other in keywords))

    def group(process):
        name = daily_report_builder.process_name(process)
        matches = [keyword for keyword in roots if keyword in name]
        return matches[0] if len(matches) == 1 else name

    return group


def paired_rows(applied, fields, builder, source):
    columns = {'责任工序': fields['process'], '判定原因': fields['reason']}
    return [row for row in applied if daily_report_builder.five_rule(row, source, columns, builder)]


def applied_scope(db, source, settings, request, template_map):
    if source.get('kind') != 'defects' or not source.get('confirmed'):
        raise ValueError('请选择已确认的不良数据源。')
    if store.revision(db) != request.get('revision'):
        raise ValueError('分析数据已更新，请重新查询后再生成日报。')
    clock = judgment_calendar.column(source, template_map)
    fields = responsibility_fields.resolve(source, request['config'], template_map)
    missing = [label for label, available in (
        ('判定时间', clock), *((responsibility_fields.HEADINGS[role], field) for role, field in fields.items()))
        if not available]
    if missing:
        raise ValueError('请先在「配置原表对应列」绑定' + '、'.join(missing) + '。')
    query = request.get('query')
    if not isinstance(query, dict):
        raise ValueError('请先应用分析日期和筛选条件。')
    dataset = judgment_calendar.dataset(db, source, clock)
    _, span, base, applied = analysis.core(db, source, query, dataset=dataset)
    builder = paired_builder(settings, source)
    rows = paired_rows(applied, fields, builder, source)
    return clock, fields, builder, span, base, rows, len(applied) - len(rows), dataset


def process_choices(db, source, settings, request, template_map):
    _, fields, pairing, _, _, rows, excluded, _ = applied_scope(db, source, settings, request, template_map)
    group_process = process_grouping(pairing)
    originals = Counter(responsibility_fields.value(row, fields['process']) for row in rows)
    counts, visible = Counter(), set()
    search = request.get('search', '')
    lookup = {'op': 'contains', 'values': [search], 'caseSensitive': False}
    for process, count in originals.items():
        name = group_process(process)
        counts[name] += count
        if not search or analysis.matches(name, lookup) or analysis.matches(process, lookup):
            visible.add(name)
    values = sorted(visible, key=lambda name: (name.casefold(), name))
    offset = max(0, int(request.get('offset', 0)))
    return {'values': [{'value': name, 'label': name, 'count': counts[name]} for name in values[offset:offset+200]],
            'total': len(values), 'rowCount': sum(counts[name] for name in values),
            'offset': offset, 'more': offset + 200 < len(values), 'excludedRowCount': excluded}


def reason_groups(rows, projected, fields, settings, source, columns, pairing):
    builder = settings.get('reportBuilder')
    if builder is None and not settings.get('reasonGroups') and settings.get('sheetReasons') is None:
        builder = pairing
    if builder is not None:
        groups, _ = daily_report_builder.build_chart_input(
            source, rows, builder, lambda row: projected[row['id']], columns)
        styles = {item['id']: {'type': item['chart'], 'sort': item['sort'], 'labels': 'vertical'}
                  for item in builder['sheets']}
        return groups, styles
    configured = {reason: (f'group-{index}', rule['name'].strip() or '、'.join(dict.fromkeys(
                  charts.reason_label(code) for code in rule['reasons'])))
                  for index, rule in enumerate(settings.get('reasonGroups', [])) for reason in rule['reasons']}
    wanted = settings.get('sheetReasons')
    groups = {}
    for row in rows:
        reason = responsibility_fields.value(row, fields['reason'])
        if wanted is not None and reason not in wanted:
            continue
        label = charts.reason_label(reason) or '判定原因为空'
        key, title = configured.get(reason, ('reason-' + label, label))
        group = groups.setdefault(key, {'id': key, 'name': title, 'records': [], 'series': []})
        group['records'].append(projected[row['id']])
        group['series'].append(reason or '（空白）')
    return list(groups.values()), {}


def permitted_processes(source, query, base, fields, builder):
    reason_field = fields['reason']
    reason_filters = [item for item in query.get('filters', ()) if item['field'] == reason_field or
                      (item['field'] == 'defect' and source['mapping'].get('defect') == reason_field)]
    rules = builder['usualRules']
    if reason_filters:
        candidates = {responsibility_fields.value(row, reason_field) for row in base}
        for item in reason_filters:
            if item['op'] in {'in', 'equals'}:
                candidates.update(item['values'])
        candidates = [reason for reason in candidates if all(analysis.matches(reason, item) for item in reason_filters)]
        rules = [rule for rule in rules if any(daily_report_builder.usual_reason_matches(rule, reason)
                                                for reason in candidates)]
    processes = {process for rule in rules for process in rule['processes']}
    if any(not rule['processes'] for rule in rules):
        process_col = fields.get('process') or builder.get('processField') or source['mapping'].get('process')
        columns = {'责任工序': process_col, '判定原因': reason_field}
        processes.update(daily_report_builder.process_name(responsibility_fields.value(row, process_col))
                         for row in base if daily_report_builder.five_rule(row, source, columns, builder))
    return {p for p in processes if p and not daily_report_builder.process_excluded(p, builder)}


def has_full_business_days(source, clock):
    return (source.get('coverage') == 'daily_complete' and source.get('cutoff') == 7 and
            source['mapping'].get('date') == clock and
            (source.get('calendar', {}).get('mode', 'column') == 'column' or
             source.get('calendar', {}).get('dateBasis') == 'mapped'))


def prepare_denominators(db, source, sources, settings, query, base, span, fields, clock, chosen, pairing,
                         *, pooled=False, group_process=daily_report_builder.process_name):
    """Use full selected process cohorts, while the numerator keeps every rule."""
    reason_field, process_field = fields['reason'], fields['process']
    if settings.get('productionMode') == 'manual':
        production = manual_production.SOURCE
        outputs = manual_production.rows(settings.get('manualProduction', []))
    else:
        production = sources.get(chosen or settings.get('productionId'))
        if not production or production.get('kind') != 'production' or not production.get('confirmed'):
            return {}, {}, {}, {}, {}, '未选择已确认的产量数据源', '未选择产量'
        outputs = store.load_rows(db, production, *span)
    name = production['name']
    if source.get('unit') != 'units':
        return {}, {}, {}, {}, {}, '数量尚未确认为去重不良件数', name
    if not pooled and not source.get('mapping', {}).get('shift') and source.get('calendar', {}).get('mode') != 'check-time':
        return {}, {}, {}, {}, {}, '不良来源没有确认的班次，无法匹配产量', name
    if not all(production['mapping'].get(role) for role in ('date', 'process', 'shift', 'quantity')):
        return {}, {}, {}, {}, {}, '产量来源未完整绑定日期、工序、班次和产量', name
    filters, translated, process_rules, invalid = [], [], [], []
    headings = {column['id']: column['label'] for column in source['columns']}
    for rule in query.get('filters', []):
        field = rule['field']
        role = analysis.role(field, source)
        if field == reason_field or analysis.is_defect_filter(field, source):
            continue
        filters.append(rule)
        if field == process_field or (role == 'process' and process_field == source['mapping'].get('process')):
            process_rules.append(rule)
        elif role in {'date', 'week', 'month'} or (role and production['mapping'].get(role) and role not in {'process', 'quantity'}):
            translated.append({**rule, 'field': role})
        else:
            invalid.append(headings.get(field) or field)
    if invalid:
        return {}, {}, {}, {}, {}, '产量没有对应的筛选字段：' + '、'.join(dict.fromkeys(invalid)), name

    active_processes = permitted_processes(source, query, base, fields, pairing)
    active_groups = {group_process(process) for process in active_processes}
    configured_processes = {process for rule in pairing['usualRules'] for process in rule['processes']}
    configured_families = {group_process(process) for process in configured_processes}
    if any(not rule['processes'] for rule in pairing['usualRules']):
        configured_families.update(active_groups)
    configured_matches = (settings.get('productionProcessMappings', ())
                          if settings.get('productionMode') != 'manual' else ())
    mapped_families = {group_process(rule['process']): tuple(word.casefold() for word in rule['keywords'])
                       for rule in configured_matches if group_process(rule['process']) in configured_families}
    process_family = daily_report_builder.process_name
    selected_name = lambda process: (process_family(process) in active_processes and
                                     not daily_report_builder.process_excluded(process, pairing) and
                                     all(analysis.matches(process, rule) for rule in process_rules))
    available = analysis.select_rows(base, source, {**query, 'filters': filters})
    eligible = defaultdict(set)
    pooled_names = defaultdict(set)
    calendar = source.get('calendar', {})
    shifts = tuple(calendar[key] for key in ('dayLabel', 'nightLabel') if calendar.get(key)) or ('白班', '晚班')
    pooled_shifts = {SHIFT_ALIASES.get(shift, shift) for shift in shifts}
    family_members = defaultdict(set)
    names = set()
    for row in base:
        process = responsibility_fields.value(row, process_field)
        family = group_process(process)
        process_name = process_family(process)
        # A named repair operation has its own production. Excluding an original
        # product prefix within the same operation still prevents using a mixed total.
        if process_name == family or (process_name in configured_processes and
                                      not daily_report_builder.process_excluded(process, pairing)):
            family_members[family].add(process)
        if selected_name(process):
            names.add(process)
    for row in available:
        process = responsibility_fields.value(row, process_field)
        if selected_name(process):
            if pooled:
                pooled_names[row['date']].add(process)
            elif row.get('shift') and row['shift'] != '未归班':
                eligible[row['date']].add((process, row['shift']))
    explicit_names = set()
    for rule in process_rules:
        if rule['op'] in {'in', 'equals'}:
            explicit_names.update(value for value in rule.get('values', ()) if selected_name(value))
    names.update(explicit_names)

    confirmed_day = has_full_business_days(source, clock)
    observed_days = {row['date'] for row in base}
    aliases = (settings.get('reportBuilder') or {}).get('processRules', ())
    family_output = defaultdict(list)
    mapped_output = defaultdict(list)
    by_cohort, ambiguous, unverified = defaultdict(list), defaultdict(set), defaultdict(set)
    for row in analysis.filtered(outputs, production, translated):
        day, output, shift = row['date'], row.get('process', ''), row.get('shift', '')
        if not output or not shift or shift == '未归班' or daily_report_builder.process_excluded(output, pairing):
            continue
        if pooled:
            shift = SHIFT_ALIASES.get(shift, shift)
            if shift not in pooled_shifts and norm(shift) not in DAILY_TOTAL_SHIFTS:
                continue
        explicit = ({family for family, words in mapped_families.items()
                     if any(word in output.casefold() for word in words)}
                    if norm(output) not in TOTAL_PRODUCTION_LABELS else set())
        if explicit:
            original_family = group_process(output)
            legacy = ({original_family} if original_family in configured_families else
                      {group_process(item['label']) for item in aliases
                       if process_matches(output, item['productionKeywords'])})
            owners = explicit | (legacy - mapped_families.keys())
            if len(owners) != 1:
                ambiguous[day].update(owners)
                continue
            family, = explicit
            members = family_members[family]
            if (family in active_groups and confirmed_day and day in observed_days and
                    (members or not process_rules) and all(selected_name(member) for member in members)):
                mapped_output[family, day].append(row)
            continue
        if output in active_groups and output not in mapped_families and family_members[output] - {output}:
            # A production row with the unqualified process name is a family
            # total. Exclude it from raw cohorts even if the page is narrower.
            if confirmed_day and day in observed_days and all(
                    process_family(member) == output and selected_name(member) for member in family_members[output]):
                family_output[output, day].append(row)
            continue
        # An exact original value is already an unambiguous match. Keyword
        # aliases are only consulted for a differently named production process.
        known = ({output} if output in names else {process for process in names if any(
                 process_matches(process, item['defectKeywords']) and
                 process_matches(output, item['productionKeywords']) for item in aliases)})
        if not known and confirmed_day and not process_rules and not aliases:
            known = {output}
        if mapped_families:
            known = {process for process in known if group_process(process) not in mapped_families}
        permitted = {process for process in known if selected_name(process)}
        chosen_names = {process for process in permitted if (process, shift) in eligible[day]
                        or process in pooled_names[day] or (confirmed_day and day in observed_days)}
        unverified[day].update(permitted - chosen_names)
        if len(known) > 1:
            ambiguous[day].update(chosen_names)
        elif chosen_names:
            process, = chosen_names
            by_cohort[day, process, shift].append({**row, 'process': process})
    for (family, day), candidates in mapped_output.items():
        if len({row['process'] for row in candidates}) != 1:
            ambiguous[day].add(family)
        elif family not in ambiguous[day]:
            family_output[family, day] = candidates
    if pooled:
        for day, process, _ in by_cohort:
            pooled_names[day].add(process)
        for day, members in pooled_names.items():
            eligible[day].update((process, shift) for process in members for shift in pooled_shifts)
    elif confirmed_day and calendar.get('mode') == 'check-time':
        shift_filters = [rule for rule in translated if rule['field'] == 'shift']
        date_filters = [rule for rule in translated if rule['field'] in {'date', 'week', 'month'}]
        shifts = [calendar[key] for key in ('dayLabel', 'nightLabel') if calendar.get(key)
                  and all(analysis.matches(calendar[key], rule) for rule in shift_filters)]
        output_names = defaultdict(set)
        for day, process, _ in by_cohort:
            output_names[day].add(process)
        for day in observed_days:
            if any(not analysis.matches(analysis.value({'date': day}, rule['field'], production), rule)
                   for rule in date_filters):
                continue
            applicable = ({process for process, _ in eligible[day]} | output_names[day] |
                          {process for process in explicit_names if selected_name(process)})
            eligible[day].update((process, shift) for process in applicable for shift in shifts)
    merged = {}
    for key, entries in by_cohort.items():
        merged[key] = {**entries[0], 'quantity': sum(entry['quantity'] for entry in entries),
                       'productionMissing': (pooled and len(entries) != 1) or
                       any(entry.get('productionMissing') for entry in entries),
                       'duplicateProduction': len(entries) != 1}
    return eligible, merged, family_output, ambiguous, unverified, '', name


def report_reason(rule, reason):
    if rule.get('filters') or not rule['keywords']:
        return reason or '（判定原因为空）', ''
    label = rule['label']
    if label != DEFAULT_RULE_LABELS.get(rule['id']) and norm(label) != 'pin孔堵':
        return label, ''
    label, product = five_process_rates.series_label(rule, reason)
    if 'pin孔堵' in norm(reason):
        tokens = norm(reason)
        product = next((item for item in ('MPO', 'MMC', 'LCD') if item.lower() in tokens), '')
        label = f'{product} PIN孔堵'.strip()
    return label, product


def make_rates(db, source, sources, settings, query, base, rows, span, fields, clock, chosen, pairing, manual,
               *, allow_unassigned=False, group_process=daily_report_builder.process_name, process_reason_detail=False):
    shift_rules = [rule for rule in query.get('filters', ()) if analysis.role(rule['field'], source) == 'shift']
    # Without a shift filter, the usual report can still use independent
    # day+night totals when a matched defect has no assigned shift.
    pooled = allow_unassigned and not shift_rules and any(not manual_production.eligible(row) for row in rows)
    expected, output, family_output, ambiguous, unverified, blocked, production_name = prepare_denominators(
        db, source, sources, settings, query, base, span, fields, clock, chosen, pairing,
        pooled=pooled, group_process=group_process)
    days = scope_days(source, query, span)
    totals, total_name = overall_production(db, source, sources, settings, query, span, days, fields, chosen, manual)
    available_days = {row['date'] for row in base}
    process_field, reason_field = fields['process'], fields['reason']
    columns = {'责任工序': process_field, '判定原因': reason_field}
    ordering = {rule['id']: index for index, rule in enumerate(pairing['usualRules'])}
    product_order = {'MPO': 0, 'MMC': 1, 'LCD': 2}
    by_day, by_family_day = defaultdict(list), defaultdict(list)
    processes = set()
    reason_order = {}
    detail_counts = defaultdict(dict)
    for row in rows:
        process = responsibility_fields.value(row, process_field)
        rule = daily_report_builder.five_rule(row, source, columns, pairing)
        if rule is None:
            continue
        raw_reason = responsibility_fields.value(row, reason_field) or '（判定原因为空）'
        label, product = report_reason(rule, raw_reason)
        rank = (ordering[rule['id']], product_order.get(product, 3), label)
        reason_order[label] = min(rank, reason_order.get(label, rank))
        family = group_process(process)
        if process_reason_detail:
            family_counts = detail_counts[family]
            if raw_reason not in family_counts:
                family_counts[raw_reason] = Counter()
            family_counts[raw_reason][row['date']] += row['quantity']
        scoped = {**row, 'process': process, 'reason': label}
        by_day[row['date']].append(scoped)
        by_family_day[family, row['date']].append(scoped)
        processes.add(family)
    matched_by_family = defaultdict(list)
    required_by_family = defaultdict(set)
    for (day, process, _), entry in output.items():
        family = group_process(process)
        matched_by_family[family, day].append(entry)
        processes.add(family)
    for day, groups in expected.items():
        for process, shift in groups:
            family = group_process(process)
            required_by_family[family, day].add((day, process, shift))
            processes.add(family)
    processes.update(family for family, _ in family_output)
    order = dict.fromkeys(group_process(process) for rule in pairing['usualRules'] for process in rule['processes'])
    order.update(dict.fromkeys(sorted(processes)))
    sections = []
    calendar = source.get('calendar', {})
    shifts = tuple(calendar[key] for key in ('dayLabel', 'nightLabel') if calendar.get(key)) or ('白班', '晚班')
    def overall_day(day, current):
        production, reason = totals[day]
        if source.get('unit') != 'units':
            return None, '数量尚未确认为去重不良件数'
        if production is not None and not production:
            reason = '总产量为零'
        elif production is not None and sum(row['quantity'] for row in current) > production:
            reason = '不良数超过总产量，请核对统计口径'
        return production, reason

    def family_day(family, day, current, matched, required, summary):
        if blocked:
            return None, blocked
        if not pooled and any(not manual_production.eligible(row) for row in current):
            return None, '部分不良记录缺少责任工序或班次'
        if summary:
            production, reason = production_total(summary, shift_rules, shifts)
            if production is not None and not production:
                reason = '工序产量为零'
            elif production is not None and sum(row['quantity'] for row in current) > production:
                reason = '不良数超过工序产量，请核对统计口径'
            return production, reason
        if any(group_process(name) == family for name in ambiguous.get(day, ())):
            return None, '部分产量工序规则对应多个责任工序，不能重复分配产量'
        if any(group_process(name) == family for name in unverified.get(day, ())):
            return None, '部分产量工序或班次缺少已确认完整的不良明细'
        if any(row.get('duplicateProduction') for row in matched):
            return None, '工序同日同班次有多条产量，请核对'
        if pooled:
            by_process = defaultdict(list)
            for row in matched:
                by_process[row['process']].append(row)
            amounts = [production_total(by_process[process], (), shifts)
                       for process in sorted({process for _, process, _ in required})]
            if not amounts or any(amount is None for amount, _ in amounts):
                reasons = '；'.join(dict.fromkeys(reason for amount, reason in amounts if amount is None))
                return None, reasons or '缺少匹配的工序产量'
            production = sum(amount for amount, _ in amounts)
            if not production or sum(row['quantity'] for row in current) > production:
                return None, '工序产量为零或不良数超过工序产量'
            return production, ''
        result = analysis.compute_rate(current, {'production': matched, 'reason': '',
                                       'complete': {manual_production.key(row) for row in matched},
                                       'enforceCohortQuantity': True}, required=required)
        return result['denominator'] if result['value'] is not None else None, result['reason']

    for identifier, family in [('overall', None), *((f'p{index}', name) for index, name in
                               enumerate(name for name in order if name in processes))]:
        scoped_rows = [by_day[day] if family is None else by_family_day[family, day] for day in days]
        names = sorted({row['reason'] for items in scoped_rows for row in items}, key=reason_order.__getitem__)
        rules = [{'label': name} for name in names if len(name) <= 160][:200]
        rule_names = [item['label'] for item in rules]
        points = []
        for day, current in zip(days, scoped_rows):
            matched = matched_by_family[family, day]
            required = required_by_family[family, day]
            summary = family_output.get((family, day), ())
            covered = day in available_days and (family is None or bool(current or required or matched or summary))
            if not covered:
                production, rate_reason = None, '该业务日缺少完整不良记录'
            elif family is None:
                production, rate_reason = overall_day(day, current)
            else:
                production, rate_reason = family_day(family, day, current, matched, required, summary)
            counts = Counter()
            for row in current:
                counts[row['reason']] += row['quantity']
            points.append({'date': day, 'quantity': sum(row['quantity'] for row in current) if covered else None,
                           'production': production,
                           'rates': {key: counts[key] for key in rule_names} if covered else {},
                           'rateReason': rate_reason})
        sections.append({'id': identifier, 'label': family or '总', 'days': points, 'rules': rules,
                         'reasonScope': 'quantities'})
    selected_processes = dict.fromkeys(settings.get('totalProductionProcesses', ()))
    total_scope = ('所选工序产量合计（' + '、'.join(selected_processes) + '）'
                   if selected_processes else '每日独立总产量')
    return {'days': sections[0]['days'], 'rules': sections[0]['rules'], 'sections': sections,
            'layout': 'groupedDaily', 'periodSummary': True, 'processReasonDetail': detail_counts,
            'productionName': f'总产量 {total_name} · 工序产量 {production_name}',
            'scope': (f'{span[0]} 至 {span[1]}。{judgment_calendar.DATE_LABEL}。'
                      '不良数沿用已保存的日报筛选规则，按责任工序和判定原因配对。'
                      f'总不良率取配对后的不良数 ÷ {total_scope}。各工序按自己对应的实际产量分别计算。')}


def decision_summary(rows, fields):
    quantities, counts = Counter(), Counter()
    for row in rows:
        process = responsibility_fields.value(row, fields['process']) or '（责任工序为空）'
        reason = responsibility_fields.value(row, fields['reason']) or '（判定原因为空）'
        quantities[process, reason] += row['quantity']
        counts[process, reason] += 1
    return [(process, reason, quantities[process, reason], counts[process, reason])
            for process, reason in sorted(quantities, key=lambda key: (key[0], -quantities[key], key[1]))]


def comparison_for_day(source, fields, clock, pairing, query, dataset, selected, records, labels, group_process,
                       *, serial_field='', spans=None):
    previous = (selected - timedelta(days=1)).isoformat()
    previous_query = {**query, 'filters': [
        rule for rule in query.get('filters', ()) if rule['field'] != clock
        and analysis.role(rule['field'], source) not in {'date', 'week', 'month'}]}
    dataset_catalog, dataset_rows = dataset[:2]
    start, end = spans[1] if spans else (previous, previous)
    yesterday = analysis.select_rows([row for row in dataset_rows if start <= row['date'] <= end], source, previous_query)
    same_rules = {'责任工序': fields['process'], '判定原因': fields['reason']}
    comparison = process_daily_comparison.build(
        [*records, *(row for row in yesterday if (not serial_field or responsibility_fields.value(row, serial_field))
                     and daily_report_builder.five_rule(row, source, same_rules, pairing))],
        fields, source, selected, labels, group_process, dataset_catalog['dates'],
        confirmed_complete=has_full_business_days(source, clock), spans=spans)
    comparison['unit'] = '件' if source.get('unit') == 'units' else '次'
    return comparison


def usual_process_tabs(source, template_map, pairing, query, dataset, records, rate, *, span=None, period='day'):
    if not records or not dataset:
        return {}
    columns = native.resolve_columns(source, template_map)
    clock = columns['判定时间']
    fields = {role: columns[label] for role, label in responsibility_fields.HEADINGS.items()}
    group_process = daily_report_builder.process_name
    selected = date.fromisoformat(span[1] if span else records[0]['date'])
    spans = None
    if span:
        from calendar import monthrange
        start = date.fromisoformat(span[0])
        length = selected - start
        if period == 'week' and length.days < 7:
            before, through = start - timedelta(days=7), selected - timedelta(days=7)
        elif period == 'month' and (start.year, start.month) == (selected.year, selected.month):
            last = start.replace(day=1) - timedelta(days=1)
            before = last.replace(day=min(start.day, last.day))
            through = last if selected.day == monthrange(selected.year, selected.month)[1] else last.replace(day=min(selected.day, last.day))
        else:
            through = start - timedelta(days=1)
            before = through - length
        spans = (span, (before.isoformat(), through.isoformat()))
    visible = {group_process(responsibility_fields.value(row, fields['process'])) for row in records}
    ordered = dict.fromkeys(process for rule in pairing['usualRules'] for process in rule['processes'])
    ordered.update(dict.fromkeys(sorted(visible)))
    groups, labels, _ = daily_process_a4.chart_groups(
        records, fields, [process for process in ordered if process in visible], group_by=group_process)
    comparison = comparison_for_day(source, fields, clock, pairing, query, dataset, selected, records, labels,
                                    group_process, serial_field=columns['容器号'], spans=spans)
    if spans:
        comparison['period_label'] = {'week': '周', 'month': '月'}.get(period, '区间')
    rates = {section['label']: section for section in (rate or {}).get('sections', ())
             if section['id'] != 'overall'}
    return {'process_sheet_groups': groups, **({'daily_process_groups': groups} if span else {}),
            'process_rates': rates, 'process_report_day': selected,
            'process_report_unit': comparison['unit'], 'daily_comparison': comparison}


def export(db, source, sources, settings, request, template_map):
    if request.get('template') or 'dailyA4' in request:
        raise ValueError('合并日报使用内置排版。')
    spec = request['combinedDaily']
    if not isinstance(spec, dict) or set(spec) - {'date', 'processValues', 'totalProduction', 'weekToDate'}:
        raise ValueError('请选择要打印的业务日与责任工序。')
    selected, selected_processes = daily_process_a4.selection(
        {key: spec.get(key) for key in ('date', 'processValues')})
    day = selected.isoformat()
    output = Path(request['output'])
    if output.suffix.lower() != '.xlsx':
        raise ValueError('请保存为 XLSX。')
    clock, fields, pairing, span, base, rows, excluded, dataset = applied_scope(
        db, source, settings, request, template_map)
    query = request['query']
    if not span or not span[0] <= day <= span[1]:
        raise ValueError('业务日超出当前分析范围，请重新选择。')
    if not rows:
        raise ValueError('当前筛选没有符合责任工序和判定原因配对规则的记录。')
    if len(rows) > native.MAX_ROWS:
        raise ValueError(f'最多可一次导出 {native.MAX_ROWS:,} 条，请缩小筛选范围。')
    analysis.sort_details(rows, source, query)
    group_process = process_grouping(pairing)
    selected_groups = list(dict.fromkeys(map(group_process, selected_processes)))
    selection, labels, omitted = daily_process_a4.chart_groups(
        (row for row in rows if row['date'] == day), fields, selected_groups, group_by=group_process)
    if not selection:
        raise ValueError('所选日期和责任工序没有符合配对规则的记录，请重新选择。')
    comparison = comparison_for_day(source, fields, clock, pairing, query, dataset, selected,
                                    [row for row in rows if row['date'] == day], labels, group_process)
    title = f'{selected.month}月{selected.day}日 {"、".join(labels)}失效人员'
    columns, extras, projected = make_projection(source, fields, clock, template_map, rows)
    groups, styles = reason_groups(rows, projected, fields, settings, source, columns, pairing)
    rate_query, rate_span, rate_base, rate_rows = query, span, base, rows
    if 'weekToDate' in spec:
        if spec['weekToDate'] is not True or span != (day, day):
            raise ValueError('按本周导出不良率时，请明确选择一个判定业务日。')
        rate_query = {**query, 'range': 'custom', 'start': analysis.bucket(day, 'week'), 'end': day}
        _, rate_span, rate_base, applied = analysis.core(db, source, rate_query, dataset=dataset)
        rate_rows = paired_rows(applied, fields, pairing, source)
    report = make_rates(db, source, sources, settings, rate_query, rate_base, rate_rows, rate_span, fields, clock,
                        request.get('productionId'), pairing, spec.get('totalProduction', []),
                        allow_unassigned=spec.get('weekToDate') is True, group_process=group_process)
    process_rates = {section['label']: section for section in report['sections'] if section['id'] != 'overall'}
    with ZipFile(builtin_daily_layout.workbook()) as archive:
        sheet_parts = native.template_sheet_parts(archive)
        template = charts.reference_template(archive, None, sheet_parts)
        overview_slots = tuple(f'xl/charts/totalRateSlot{index}.xml'
                               for index in range(1, len(report['sections']) + 1))
        payload, counts_by_sheet, sheets, overview_count, total_pages = charts.build(
            archive, template, list(projected.values()), custom_groups=groups,
            chart_options={'default': {'labels': 'vertical'}, 'groups': styles}, extra_headers=extras,
            daily_title=title, daily_process_groups=selection, decision_summary=decision_summary(rows, fields),
            process_rates=process_rates, process_report_day=selected,
            process_report_unit='件' if source.get('unit') == 'units' else '次',
            daily_comparison=comparison,
            rate_slots=overview_slots, rate_section_label='不良率趋势', personnel_layout=True, short_reason_labels=True)
        payload, rate_summary = rate_report.append_template_rate(
            payload, report, overview_slots=overview_slots)
    sheets.insert(rate_summary['sheetIndex'], rate_summary['sheet'])
    from . import workbench_chart_sheet
    panels = workbench_chart_sheet.prepare(db, source, sources, request, (day, day), template_map, dataset=dataset)
    payload = workbench_chart_sheet.append(payload, panels, sheets)
    native.write_new_workbook(output, payload)
    return {'recordCount': len(rows), 'excludedRowCount': excluded, 'quantity': sum(row['quantity'] for row in rows),
            'sheets': sheets, 'groups': counts_by_sheet, 'fileName': output.name,
            'chartLayout': 'reason-columns', 'overviewChartCount': overview_count,
            'totalChartPages': total_pages, 'day': day, 'title': title,
            'omittedProcesses': omitted, 'rateReport': rate_summary,
            'dailyA4': {'recordCount': sum(len(group['records']) for group in selection),
                        'processCount': len(selection), 'pages': 1}}

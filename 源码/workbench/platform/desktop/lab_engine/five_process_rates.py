"""Five declared failure categories over verified date/process production.

The three tubing categories share one tubing denominator. The overall value
uses each selected process once, never the sum of the five category outputs.
Both production shifts must be present; pooled defects need no guessed roster.
"""

from collections import Counter, defaultdict
import math
import re

from . import analysis, manual_production, store, tabular

SHIFTS = ('白班', '晚班')
FIVE_SERIES = {
    'material': ('物料穿错', ('',)),
    'parallel': ('并纤反', ('MPO', 'MMC')),
    'tube-reverse': ('装管反', ('MPO', 'MMC', 'LCD')),
    'internal-break': ('插芯内断纤', ('MPO', 'MMC', 'LCD')),
    'shrink': ('纤缩/无纤', ('MPO', 'MMC', 'LCD')),
}


def series_label(specification, reason):
    """One finding contributes to one scoped label, including short aliases."""
    if specification['id'] not in FIVE_SERIES:
        return specification['label'], ''
    subject, _ = FIVE_SERIES[specification['id']]
    if specification['id'] == 'material':
        return subject, ''
    text = tabular.display(reason)
    chinese = ''.join(re.findall(r'[\u3400-\u9fff]+', text))
    if specification['id'] == 'internal-break' and '插芯' not in chinese:
        subject = chinese or '内断'
    tokens = re.findall(r'[A-Z]+[0-9]*', text.upper())
    product = next((('MMC' if token == 'MMC24' else token) for token in tokens
                    if token in {'MPO', 'MMC', 'MMC24', 'LCD'}), '')
    return product + subject, product


def attach(db, source, sources, query, settings, span, opened, matched, columns, report):
    from .daily_report_builder import process_name, process_excluded, five_rule
    from .daily_template_report import counted_input

    builder = settings['reportBuilder']
    specifications = builder['usualRules']
    process_field = builder.get('processField') or columns.get('责任工序')
    reason_field, quantity_field = columns.get('判定原因'), columns.get('数量')
    process_names = tuple(dict.fromkeys(process for rule in specifications for process in rule['processes']))
    # The independent custom report's saved keywords cannot add unrelated
    # causes to this fixed five-category preset (for example PIN defects).
    rules_by_group = {}
    for specification in specifications:
        subject, products = FIVE_SERIES.get(specification['id'], (specification['label'], ('',)))
        rules_by_group[specification['id']] = {product + subject: product for product in products}
    assigned = defaultdict(list)
    for day, rows in matched.items():
        for row in rows:
            specification = five_rule(row, source, columns, builder)
            if specification:
                label, product = series_label(specification, row['values'].get(reason_field))
                group_id = specification['id']
                rules_by_group[group_id].setdefault(label, product)
                assigned[day].append((row, group_id, process_name(row['values'].get(process_field)), label))

    def scoped_rules(identities):
        return [
            {'label': label, 'keywords': [product, word] if product else [word]}
            for specification in specifications if specification['id'] in identities
            for label, product in rules_by_group[specification['id']].items()
            for word in specification['keywords']
        ]

    production, outputs, production_error = None, [], ''
    if settings.get('includeRate'):
        if settings.get('productionMode') == 'manual':
            production = manual_production.SOURCE
            outputs = [row for row in manual_production.rows(settings.get('manualProduction', []))
                       if span[0] <= row['date'] <= span[1]]
        else:
            production = sources.get(settings.get('productionId'))
            if production and production.get('kind') == 'production' and production.get('confirmed'):
                if not production.get('sheet'):
                    production_error = '请为已绑定产量来源明确选择实际生产工作表，不能自动猜选其他月份'
                else:
                    outputs = store.load_rows(db, production, *span)
            else:
                production = None

    base_reason = ''
    if production is None:
        base_reason = '请选择并启用已确认的实际产量来源，或填写两班实际产量'
    elif source.get('unit') != 'units':
        base_reason = '不良数量尚未确认为去重件数，不能自动计算件数不良率'
    if production_error:
        base_reason = production_error

    process_filters, shift_filters, scope_filters, blocked = [], [], [], []
    for item in query.get('filters', ()):
        role = analysis.role(item['field'], source)
        if item['field'] == process_field or (role == 'process' and process_field == source['mapping'].get('process')):
            process_filters.append(item)
        elif role == 'shift':
            shift_filters.append(item)
        elif item['field'] == reason_field or analysis.is_defect_filter(item['field'], source):
            # This preset explicitly declares subtype defects / full matched
            # production. Additional reason conditions retain that rate scope.
            continue
        elif role == 'quantity':
            blocked.append('数量筛选')
        elif role in {'date', 'week', 'month'} or (production and role and production['mapping'].get(role)):
            scope_filters.append(item)
            outputs = analysis.filtered(outputs, production, [{**item, 'field': role}])
        else:
            blocked.append('数量筛选' if role == 'quantity' else '产量没有对应的筛选字段')
    if blocked:
        base_reason = '当前范围含' + '、'.join(dict.fromkeys(blocked)) + '，不能匹配同范围实际产量'
    shift_usable = bool(source['mapping'].get('shift') or source.get('calendar', {}).get('mode') == 'check-time')
    if shift_filters and not shift_usable:
        base_reason = '显式班次筛选缺少不良班次绑定；不能根据人员或时间猜测班次'
    chosen_shifts = [shift for shift in SHIFTS if all(analysis.matches(shift, item) for item in shift_filters)]
    if not chosen_shifts:
        base_reason = '当前班次筛选不对应白班或晚班实际产量'

    values_by_process = defaultdict(set)
    for rows in opened.values():
        for row in rows:
            value = tabular.display(row['values'].get(process_field))
            if process_name(value) in process_names:
                values_by_process[process_name(value)].add(value)
    for item in process_filters:
        if item['op'] in {'in', 'equals'}:
            for value in item.get('values', ()):
                if process_name(value) in process_names:
                    values_by_process[process_name(value)].add(value)
    active, ambiguous = [], set()
    for process in process_names:
        names = values_by_process[process] or {process}
        selected = {name for name in names if not process_excluded(name, builder) and
                    all(analysis.matches(name, item) for item in process_filters)}
        if selected:
            active.append(process)
            if selected != names:
                ambiguous.add(process)

    indexed = defaultdict(list)
    for row in outputs:
        if process_excluded(row.get('process'), builder):
            continue
        # Production aliases are the user's saved binding. Do not fuzzy-match
        # another operation, borrow factory totals, or infer shift from a roster.
        process = process_name(row.get('process'))
        shift = tabular.display(row.get('shift'))
        shift = '晚班' if shift == '夜班' else shift
        indexed[(row['date'], process, shift)].append(row)

    def capacity(day, processes, shift):
        amount = 0
        if not processes or production is None:
            return None, '没有匹配的工序实际产量'
        for process in processes:
            rows = indexed[(day, process, shift)]
            if len(rows) != 1:
                return None, ('同日期工序班次有多行产量，不能确认是否重复' if rows else
                              f'{process}缺少{shift}实际产量')
            row = rows[0]
            quantity = row.get('quantity')
            if row.get('productionMissing'):
                return None, f'{process}{shift}实际产量待补充'
            if isinstance(quantity, bool) or not isinstance(quantity, (int, float)) or not math.isfinite(quantity) or quantity < 0:
                return None, '实际产量不是有效的非负数'
            amount += quantity
        return amount, ''

    calendar = source.get('calendar', {})
    complete_day = (source.get('coverage') == 'daily_complete' and source.get('cutoff') == 7 and
                    source['mapping'].get('date') == columns.get('判定时间') and
                    (calendar.get('mode', 'column') == 'column' or calendar.get('dateBasis') == 'mapped'))
    overall = '常用工序整体' if settings.get('usualProcessRules') else '五类整体'
    definitions = [('overall', overall, None), *[(rule['id'], rule['label'], rule) for rule in specifications]]
    sections = []
    for identity, scope_label, specification in definitions:
        processes = [process for process in active if specification is None or process in specification['processes']]
        identities = {rule['id'] for rule in specifications if set(rule['processes']).intersection(processes) and
                      (specification is None or rule['id'] == identity)}
        rules = scoped_rules(identities)
        labels = tuple(dict.fromkeys(rule['label'] for rule in rules))
        points = []
        for original in report['days']:
            day = original['date']
            population = analysis.filtered(opened.get(day, []), source, scope_filters)
            population = [row for row in population if process_name(row['values'].get(process_field)) in processes and
                          not process_excluded(row['values'].get(process_field), builder) and
                          all(analysis.matches(tabular.display(row['values'].get(process_field)), item) for item in process_filters)]
            found = [(row, label) for row, group_id, process, label in assigned.get(day, ())
                     if process in processes and group_id in identities]
            records = [row for row, _ in found]
            observed = {process_name(row['values'].get(process_field)) for row in population}
            date_filters = [item for item in scope_filters if analysis.role(item['field'], source) in {'date', 'week', 'month'}]
            date_allowed = all(analysis.matches(analysis.value({'date': day}, item['field'], source), item) for item in date_filters)
            complete = (day in opened and date_allowed and bool(processes) and
                        (complete_day or set(processes) <= observed))
            quantity, counts = None, {}
            if complete and quantity_field:
                breakdown = Counter({label: 0 for label in labels})
                for row, reason_label in found:
                    breakdown[reason_label] += counted_input(row, quantity_field)
                quantity, counts = sum(breakdown.values()), dict(breakdown)
            day_amount, day_reason = capacity(day, processes, '白班')
            night_amount, night_reason = capacity(day, processes, '晚班')
            reason = base_reason or day_reason or night_reason
            if not complete:
                reason = '该日期工序缺少完整判定记录，不能把缺数据当零'
            if shift_filters and any(row.get('shift') not in SHIFTS for row in population):
                reason = '存在未归班不良记录，不能确认显式班次筛选的完整分子'
            if ambiguous.intersection(processes):
                reason = '筛选只覆盖同一生产工序的部分原始名称，无法拆分该工序实际产量'
            if any(counted_input(row, quantity_field) != row['quantity'] for row in records):
                reason = '日报数量非空计数与已确认件数不同，不能自动计算件数不良率'
            serial_field = columns.get('容器号') or source['mapping'].get('serial')
            serials = [tabular.display(row['values'].get(serial_field)) for row in records] if serial_field else []
            serials = [value for value in serials if value]
            if len(serials) != len(set(serials)):
                reason = '同日期存在重复容器或SN，尚未证明为去重不良件数'
            amounts = {'白班': day_amount, '晚班': night_amount}
            total = sum(amounts[shift] or 0 for shift in chosen_shifts)
            if not reason and (total <= 0 or quantity is None or quantity > total):
                reason = '实际产量为零或不良数超过实际产量，无法计算不良率'
            points.append({'date': day, 'quantity': quantity, 'rates': counts,
                           'production': None if reason else total, 'rateReason': reason,
                           'dayCapacity': day_amount, 'nightCapacity': night_amount})
        sections.append({'id': identity, 'label': scope_label, 'days': points, 'rules': rules})
    return {**report, 'days': sections[0]['days'], 'rules': sections[0]['rules'], 'sections': sections,
            'dailyRateIds': list(builder.get('dailyRateIds', ())),
            'rateScope': '常用工序日报匹配的不良数 ÷ 对应业务日期、工序的实际产量；每道工序计入一次'}

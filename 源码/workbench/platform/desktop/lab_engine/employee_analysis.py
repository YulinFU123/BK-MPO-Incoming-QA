"""Responsibility-person counts and drill-down using one applied BI scope."""
from collections import defaultdict
from datetime import date, timedelta
from math import ceil

from . import analysis, judgment_calendar, station, store, tabular


PERSON_HEADERS = {'责任人', '责任员工', 'employeeincharge'}
PROCESS_HEADERS = {'责任工序', 'processincharge', 'processtypeincharge', 'workflowstepincharge'}
REASON_HEADERS = {'判定原因', 'judgmentreason', 'judgementreason', 'decisionreason'}
REASON_PAGE_SIZE = 8


def responsible_field(source, template_map, template_header, role, known_headers):
    columns = {item['id']: tabular.norm(item['label']) for item in source['columns']}
    manual = (template_map or {}).get(template_header)
    if manual in columns:
        return manual
    matches = [key for key, name in columns.items() if name in known_headers]
    return matches[0] if len(matches) == 1 else source['mapping'].get(role, '')


def judgment_reason_field(source, config, template_map):
    chosen = config.get('dailyReports', {}).get(source['id'], {}).get('reasonColumn')
    if chosen and any(column['id'] == chosen for column in source['columns']):
        return chosen
    return responsible_field(source, template_map, '判定原因', None, REASON_HEADERS)


def reason_summary(rows, reason_field, page):
    if not reason_field:
        return None
    totals = defaultdict(lambda: [0, 0])
    for row in rows:
        reason = tabular.display(row['values'].get(reason_field))
        totals[reason][0] += row['quantity']
        totals[reason][1] += 1
    ordered = sorted(totals.items(), key=lambda item: (-item[1][0], item[0].casefold(), item[0]))
    pages = max(1, ceil(len(ordered) / REASON_PAGE_SIZE))
    page = max(1, min(page, pages))
    items = [
        {'reason': reason, 'quantity': quantity, 'recordCount': count}
        for reason, (quantity, count) in ordered[(page - 1) * REASON_PAGE_SIZE:page * REASON_PAGE_SIZE]
    ]
    return {'items': items, 'page': page, 'pages': pages,
            'highestQuantity': ordered[0][1][0] if ordered else 0}


def periods(span, period):
    day, end = map(date.fromisoformat, span)
    bounds = {}
    while day <= end:
        iso = day.isoformat()
        key = analysis.bucket(iso, period)
        bounds[key] = (bounds.get(key, (iso,))[0], iso)
        day += timedelta(days=1)
    return bounds


def response(db, source, body, template_map):
    if source.get('kind') != 'defects':
        raise ValueError('请选择不良数据源。')
    if body.get('revision') != store.revision(db):
        raise ValueError('导入数据已变化，请重新查询后查看责任人分析。')
    field = judgment_calendar.column(source, template_map)
    if not field:
        raise ValueError('请先在「每日导表配置 → 配置原表对应列」绑定判定时间。')
    employee_field = responsible_field(source, template_map, '责任人', 'employee', PERSON_HEADERS)
    if not employee_field:
        raise ValueError('请为不良数据源绑定责任人表头。')
    query, period = body['query'], body.get('period', 'day')
    dataset = judgment_calendar.dataset(db, source, field)
    catalog, span, _, rows = analysis.core(db, source, query, dataset=dataset)
    if not span:
        raise ValueError('该来源没有有效判定日期时间，请核对绑定的表头和数据。')
    bounds = periods(span, period)
    reason = judgment_reason_field(source, body['config'], template_map)
    reason_page = body.get('reasonPage', 1)
    result = {'revision': store.revision(db), 'range': dict(zip(('start','end'), span)),
              'period': period, 'dateLabel': judgment_calendar.DATE_LABEL,
              'metricLabel': '不良件数' if source.get('unit') == 'units' else '不良数量'}

    def owner(row):
        return tabular.display(row['values'].get(employee_field))

    if body['action'] == 'employeeDetails':
        wanted = body['range']['start'], body['range']['end']
        has_reason = 'employeeReason' in body
        if wanted not in bounds.values() and not (has_reason and wanted == tuple(span)):
            raise ValueError('请选择当前筛选区间中的不良分类或日期节点。')
        if has_reason and (not reason or not isinstance(body['employeeReason'], str)):
            raise ValueError('请绑定判定原因列，再选择不良分类。')
        employee = body['employee']
        matched = [r for r in rows if wanted[0] <= r['date'] <= wanted[1] and owner(r) == employee]
        if has_reason:
            matched = [row for row in matched if tabular.display(row['values'].get(reason)) == body['employeeReason']]
        analysis.sort_details(matched, source, query)
        size = query.get('pageSize', 50)
        pages = max(1, ceil(len(matched) / size))
        page = max(1, min(body.get('page', 1), pages))
        process = responsible_field(source, template_map, '责任工序', 'process', PROCESS_HEADERS)
        source = station.prepared(source)
        by_id = {c['id']: c['label'] for c in analysis.columns_for(source)}
        preferred = [field, employee_field, process, reason or source['mapping'].get('defect'),
                     source['mapping'].get('serial')]
        station_column = station.binding(source)
        if station_column:
            preferred.extend((station_column['id'], *station.LABELS))
        # Show business data only, including additional original columns when available.
        ids = list(dict.fromkeys((*preferred, *by_id)))
        columns = [{'id': key, 'label': by_id[key],
                    **({'role': 'quantity'} if key == source['mapping'].get('quantity') else {})}
                   for key in ids if key in by_id]
        details = [{'date': r['date'], 'quantity': r['quantity'],
                    'values': {col['id']: tabular.display(
                        station.value(r, col['id'], source) if col['id'] in station.LABELS else r['values'].get(col['id'])
                    ) for col in columns}}
                   for r in matched[(page - 1) * size:page * size]]
        return {**result, 'range': body['range'], 'recordCount': len(matched),
                'quantity': sum(r['quantity'] for r in matched), 'page': page, 'pages': pages,
                **({'employeeReason': body['employeeReason']} if has_reason
                   else {'reasonSummary': reason_summary(matched, reason, reason_page)}),
                'columns': columns, 'details': details}

    owners = defaultdict(lambda: [0, 0])
    for r in rows:
        totals = owners[owner(r)]
        totals[0] += r['quantity']
        totals[1] += 1
    total = sum(t[0] for t in owners.values())
    unassigned = owners.pop('', (0, 0))[0]
    roster = [{'employee': name, 'quantity': qty, 'rows': count, 'share': qty / total if total else None}
              for name, (qty, count) in sorted(owners.items(), key=lambda item: (-item[1][0], item[0].casefold(), item[0]))]
    selected = body.get('employee')
    if selected is not None and selected not in owners:
        raise ValueError('所选责任人不在当前筛选结果中。')
    if selected is None and roster:
        selected = roster[0]['employee']
    by_period = defaultdict(lambda: [0, 0, 0])
    selected_rows = []
    for r in rows:
        totals = by_period[analysis.bucket(r['date'], period)]
        totals[0] += r['quantity']
        if owner(r) == selected:
            totals[1] += r['quantity']
            totals[2] += 1
            selected_rows.append(r)
    observed = {analysis.bucket(day, period) for day in catalog['dates'] if span[0] <= day <= span[1]}
    points = []
    for day, (start, end) in bounds.items():
        denominator, quantity, count = by_period[day]
        points.append({'label': analysis.bucket_label(day, period), 'start': start, 'end': end,
                       'quantity': quantity if day in observed else None,
                       'totalQuantity': denominator if day in observed else None,
                       'recordCount': count, 'share': quantity / denominator if denominator else None})
    return {**result, 'people': roster, 'selectedEmployee': selected, 'points': points,
            'reasonSummary': reason_summary(selected_rows, reason, reason_page),
            'unassignedQuantity': unassigned, 'excludedUndated': dataset[2]}

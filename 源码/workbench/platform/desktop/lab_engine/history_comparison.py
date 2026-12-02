"""Compare business-day quantity in one applied BI source and filter scope."""
from collections import defaultdict
from datetime import date, timedelta
from math import ceil

from . import analysis, judgment_calendar, responsibility_fields, store


GROUP_PAGE_SIZE = 25
REASON_PAGE_SIZE = 12
DAY = timedelta(days=1)


def aligned_periods(anchor, period):
    current = date.fromisoformat(analysis.bucket(anchor.isoformat(), period))
    prior_end = current - DAY
    prior = date.fromisoformat(analysis.bucket(prior_end.isoformat(), period))
    elapsed = (anchor - current).days + 1
    days = min(elapsed, (prior_end - prior).days + 1)
    return ((current, current + DAY * (days - 1)), (prior, prior + DAY * (days - 1)), elapsed - days)


def coverage(span, available):
    start, end = span
    days = (end - start).days + 1
    missing = [day.isoformat() for offset in range(days)
               if (day := start + DAY * offset).isoformat() not in available]
    return {'start': start.isoformat(), 'end': end.isoformat(), 'days': days,
            'covered': days - len(missing), 'missing': missing}


def groups(rows, field):
    result = defaultdict(list)
    for row in rows:
        result[responsibility_fields.value(row, field)].append(row)
    return result


def quantity_comparison(quantity, previous, current, comparable, *, show_previous=False):
    baseline = previous if comparable or show_previous else None
    change = quantity - baseline if comparable else None
    state = 'unavailable'
    if comparable:
        state = 'new' if baseline == 0 and quantity > 0 else (
            'increase' if change > 0 else 'decrease' if change < 0 else 'unchanged')
    return {'quantity': quantity if current['covered'] else None, 'previous': baseline,
            'change': change, 'growth': change / baseline if comparable and baseline else None, 'state': state}


def compare(current, previous, current_coverage, comparable, *, show_previous=False):
    known = current_coverage['covered'] > 0
    complete = current_coverage['closed'] and current_coverage['covered'] == current_coverage['days']
    current_quantities = {key: sum(row['quantity'] for row in rows) for key, rows in current.items()}
    previous_quantities = {key: sum(row['quantity'] for row in rows) for key, rows in previous.items()}
    peak = max(current_quantities.values(), default=0)
    result = []
    for key in current.keys() | previous.keys():
        quantity = current_quantities.get(key, 0)
        result.append({
            'key': key, **quantity_comparison(quantity, previous_quantities.get(key, 0), current_coverage,
                                               comparable, show_previous=show_previous),
            'records': len(current.get(key, ())) if known else None,
            'previousRecords': len(previous.get(key, ())) if comparable or show_previous else None,
            'highest': complete and peak > 0 and quantity == peak,
        })
    result.sort(key=lambda row: (-(row['quantity'] or 0), -(row['previous'] or 0),
                                 row['key'].casefold(), row['key']))
    return result


def paginate(rows, requested, size):
    total = len(rows)
    pages = max(1, ceil(total / size))
    page = max(1, min(requested, pages))
    return {'rows': rows[(page - 1) * size:page * size], 'total': total, 'page': page, 'pages': pages}


def prepare(db, source, body, template_map):
    if source.get('kind') != 'defects' or not source.get('confirmed'):
        raise ValueError('请选择已确认的不良明细来源。')
    revision = store.revision(db)
    if body.get('revision') != revision:
        raise ValueError('导入数据已更新，请重新查询后再看变化。')
    judgment = judgment_calendar.column(source, template_map)
    if not judgment:
        raise ValueError('比较历史需要判定时间。在「每日导表配置」绑定判定时间列后再查询。')
    query = body['query']
    fields = responsibility_fields.resolve(source, body['config'], template_map)
    dataset = judgment_calendar.dataset(db, source, judgment)
    catalog = dataset[0]
    if not catalog['end']:
        raise ValueError('没有有效的判定时间。请核对已导入的数据和判定时间列。')
    span = analysis.resolve_range(catalog, query)
    if not span or span[1] != body.get('anchor'):
        raise ValueError('比较日期已变化，请重新查询。')
    day_mode = query.get('range')
    if body.get('comparePreviousCoveredDay') is True and day_mode == 'custom' and span[0] == span[1]:
        day_mode = 'calendarDay'
    return {'revision': revision, 'dataset': dataset, 'query': query, 'fields': fields,
            'judgment': judgment, 'anchor': date.fromisoformat(span[1]),
            'latestClosed': judgment_calendar.last_completed_day(), 'dayMode': day_mode,
            'metricLabel': '不良件数' if source.get('unit') == 'units' else '不良数量'}


def period_scope(db, source, prepared, period):
    catalog, _, _ = prepared['dataset']
    query = prepared['query']
    available = set(catalog['dates'])
    day_mode = prepared['dayMode']
    automatic_day = period == 'day' and day_mode in analysis.DAILY_CALENDAR_RANGES
    skipped = False
    try:
        current_span, prior_span, trimmed = aligned_periods(prepared['anchor'], period)
        if automatic_day:
            covered_span = analysis.comparison_range(*current_span, day_mode, available)
            skipped = covered_span != prior_span
            prior_span = covered_span
    except (ValueError, OverflowError) as error:
        raise ValueError('日期太早，无法计算上一周期。') from error
    current_coverage, prior_coverage = coverage(current_span, available), coverage(prior_span, available)
    for period_coverage in (current_coverage, prior_coverage):
        period_coverage['closed'] = period_coverage['end'] <= prepared['latestClosed']
    fixed_dates = any(rule['field'] == prepared['judgment'] or
                      analysis.role(rule['field'], source) in ('date', 'week', 'month')
                      for rule in query.get('filters', ()))
    missing = current_coverage['missing'] or prior_coverage['missing']
    comparison_reason = ''
    if fixed_dates:
        comparison_reason = '筛选包含固定日期、周或月，无法把相同条件用于两个时段。请移除该表头条件，用日期范围选择业务日。'
    elif not current_coverage['closed']:
        comparison_reason = '所选期间含尚未结束的业务日。请选已结束的业务日，再看变化。'
    elif missing:
        comparison_reason = '有业务日缺少有效的判定记录，无法确认两期完整数量。'
    range_note = (f'上月天数较少，两期只比较各自前 {current_coverage["days"]} 个业务日。'
                  f'本月截至所选日期另有 {trimmed} 天未纳入这项比较。' if trimmed else '')
    previous_label = ''
    if skipped:
        previous_label = '上个有数据的业务日'
        range_note = '上一日比较已跳过缺少数据的日期。'

    def scoped(coverage_info):
        scoped_query = {**query, 'range': 'custom', 'start': coverage_info['start'], 'end': coverage_info['end']}
        return analysis.core(db, source, scoped_query, dataset=prepared['dataset'])[3]

    return {'current': current_coverage, 'previous': prior_coverage, 'comparable': not comparison_reason,
            'comparisonReason': comparison_reason, 'rangeNote': range_note,
            'previousLabel': previous_label,
            'showPrevious': automatic_day and bool(prior_coverage['covered']) and not fixed_dates,
            'currentRows': scoped(current_coverage), 'previousRows': [] if fixed_dates else scoped(prior_coverage)}


def response(db, source, body, template_map):
    dimension, period = body['dimension'], body['period']
    if dimension not in responsibility_fields.HEADINGS or period not in ('day', 'week', 'month'):
        raise ValueError('请选择要比较的周期和分类。')
    prepared = prepare(db, source, body, template_map)
    fields = prepared['fields']
    scope = period_scope(db, source, prepared, period)
    current_coverage = scope['current']
    none_for_dimension = ('' if fields[dimension] else
                          f'未绑定「{responsibility_fields.HEADINGS[dimension]}」列。请在「每日导表配置」核对对应表头。')
    comparable = scope['comparable'] and not none_for_dimension
    common = {
        'revision': prepared['revision'], 'period': period, 'dateLabel': judgment_calendar.DATE_LABEL,
        'metricLabel': prepared['metricLabel'], 'dimension': dimension,
        'fields': fields, 'current': current_coverage, 'previous': scope['previous'], 'comparable': comparable,
        'previousLabel': scope['previousLabel'],
        'rangeNote': scope['rangeNote'], 'comparisonReason': none_for_dimension or scope['comparisonReason'],
        'excludedUndated': prepared['dataset'][2],
    }
    if none_for_dimension:
        return {**common, **paginate([], 1, GROUP_PAGE_SIZE), 'selected': None}

    by_current = groups(scope['currentRows'], fields[dimension])
    by_prior = groups(scope['previousRows'], fields[dimension])
    compared = compare(by_current, by_prior, current_coverage, comparable, show_previous=scope['showPrevious'])
    search = body.get('search', '').strip().casefold()
    page = paginate([row for row in compared if not search or search in row['key'].casefold()],
                    body.get('page', 1), GROUP_PAGE_SIZE)
    key = body.get('key')
    selected = (next((row for row in compared if row['key'] == key), None)
                if key is not None else (page['rows'][0] if page['rows'] else None))
    if selected is not None and dimension != 'reason' and fields['reason']:
        key = selected['key']
        reason_field = fields['reason']
        reasons = compare(groups(by_current.get(key, ()), reason_field),
                          groups(by_prior.get(key, ()), reason_field), current_coverage, comparable,
                          show_previous=scope['showPrevious'])
        selected = {**selected, 'reasons': paginate(reasons, body.get('reasonPage', 1), REASON_PAGE_SIZE)}
    return {**common, **page, 'selected': selected}

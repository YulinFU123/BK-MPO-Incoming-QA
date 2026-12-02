"""Read-only BI homepage projection. Daily and historical lanes never add together."""
from collections import defaultdict
from contextlib import closing
from pathlib import Path
from calendar import monthrange
import copy
import datetime as dt
import hashlib
import json
import math
import sqlite3
import unicodedata

_DAILY_CACHE = {}
_RESPONSIBILITY_HEADERS = (
    {'责任工序'},
    {'责任制程', 'workflowcategoryincharge'},
    {'workflowstepincharge', 'processincharge', 'processstepincharge',
     'operationincharge', 'responsibleprocess'},
)
_OTHER_PROCESS_HEADERS = {
    '报告工序', '报告制程', '报告工站', '报告站点', '报告工序名称', '报告工序类型',
    '报检工序', '报检制程', '报检工站', '报检站点', '报检工序名称', '报检工序类型',
    '报工工序', '上报工序', 'reportprocess', 'reportedprocess', 'reportprocessname',
    'reportprocesstype', 'reportworkflow', 'reportworkflowstep', 'reportworkflowstepname',
    'reportworkflowcategory', 'reportstation', 'workflowstepname', 'workflowcategoryname',
    '产品类型', '产品系列', '产品类别', '产品平台', '产品', '产线',
    'product', 'producttype', 'productcategory', 'productfamily', 'productline', 'productplatform',
    'processtypeincharge', 'connectortype', '连接器类型',
}


def signature(file):
    return tuple((p.stat().st_size, p.stat().st_mtime_ns) if p.exists() else None
                 for p in (file, Path(str(file) + '-wal')))


def bucket(day, grain):
    value = dt.date.fromisoformat(day)
    if grain == 'week':
        return (value - dt.timedelta(days=value.weekday())).isoformat()
    return day[:7] + '-01' if grain == 'month' else day


def _period_end(start, grain):
    if grain == 'month':
        return start.replace(day=monthrange(start.year, start.month)[1])
    return start + dt.timedelta(days=6 if grain == 'week' else 0)


def _span(start, end):
    return {'key': start.isoformat(), 'start': start.isoformat(), 'end': end.isoformat(),
            'days': (end - start).days + 1}


def overview_periods(query):
    """Recent calendar buckets ending on the chosen date or local yesterday."""
    if 'periodOverview' in query and not isinstance(query['periodOverview'], bool):
        raise ValueError('首页周期选项无效。')
    if not query.get('periodOverview'):
        return None
    grain = query.get('grain', 'week')
    size = {'day': 14, 'week': 8, 'month': 6}[grain]
    requested = query.get('periodAnchor')
    if requested is not None and (not isinstance(requested, str) or
            dt.date.fromisoformat(requested).isoformat() != requested):
        raise ValueError('首页周期日期无效。')
    anchor = dt.date.fromisoformat(requested) if requested else dt.date.today() - dt.timedelta(days=1)
    start = dt.date.fromisoformat(bucket(anchor.isoformat(), grain))
    result = [_span(start, anchor)]
    for _ in range(size - 1):
        start = dt.date.fromisoformat(bucket((start - dt.timedelta(days=1)).isoformat(), grain))
        result.append(_span(start, _period_end(start, grain)))
    return list(reversed(result))


def overview_previous(periods, grain):
    current, previous = periods[-1], periods[-2]
    if dt.date.fromisoformat(current['end']) == _period_end(dt.date.fromisoformat(current['start']), grain):
        return previous
    start, end = (dt.date.fromisoformat(previous[key]) for key in ('start', 'end'))
    return _span(start, min(end, start + dt.timedelta(days=current['days'] - 1)))


def _day_keys(span):
    start = dt.date.fromisoformat(span['start'])
    return ((start + dt.timedelta(days=i)).isoformat() for i in range(span['days']))


def _period_data(spans, previous, rows, covered, grain, *, open_period=False):
    totals, counts = defaultdict(float), defaultdict(int)
    for row in rows:
        totals[row['date']] += row['quantity']
        counts[row['date']] += 1

    def measure(span):
        days = list(_day_keys(span))
        present = sum(day in covered for day in days)
        return {**span, 'covered': present, 'rowCount': sum(counts[day] for day in days),
                'quantity': sum(totals[day] for day in days) if present else None}

    trend = [measure(span) for span in spans]
    current, prior = trend[-1], measure(previous)
    full = not open_period and all(period['covered'] == period['days'] for period in (current, prior))
    delta = current['quantity'] - prior['quantity'] if full else None
    return trend, {
        'grain': grain, 'current': current, 'previous': prior, 'delta': delta, 'complete': full,
        'changeRate': delta / prior['quantity'] if full and prior['quantity'] else None,
    }


def _quantity_totals(rows, key):
    sums = defaultdict(float)
    for row in rows:
        sums[row[key]] += row['quantity']
    return sums


def _ranked_totals(sums):
    return [{'value': key, 'count': quantity}
            for key, quantity in sorted(sums.items(), key=lambda entry: (-entry[1], entry[0]))]


def _issue_changes(current_totals, previous_rows, current_period, previous_period, *, valid_scope,
                   open_reason=''):
    def scope(period):
        return {key: period[key] for key in ('start', 'end', 'days', 'covered')}

    current, previous = scope(current_period), scope(previous_period)
    result = {'current': current, 'previous': previous}
    if not valid_scope:
        return {**result, 'state': 'incomplete', 'rows': [],
                'reason': '当前工序筛选无法应用，不能比较不良项变化。'}
    if open_reason:
        return {**result, 'state': 'incomplete', 'rows': [], 'reason': open_reason}
    if any(period['covered'] != period['days'] for period in (current, previous)):
        return {**result, 'state': 'incomplete', 'rows': [],
                'reason': '本期或上期有日期缺少 BI 来源，无法比较不良项变化。'}
    previous_totals = _quantity_totals(previous_rows, 'issue')
    changes = []
    for value in current_totals.keys() | previous_totals.keys():
        current_quantity = current_totals.get(value, 0)
        previous_quantity = previous_totals.get(value, 0)
        changes.append({'value': value, 'current': current_quantity,
                        'previous': previous_quantity, 'delta': current_quantity - previous_quantity})
    changes.sort(key=lambda row: (-abs(row['delta']), row['value']))
    return {**result, 'state': 'available', 'rows': changes, 'reason': ''}


def _process_grouping(columns, configured=''):
    """Choose an original heading for this homepage projection only."""
    headings = {column: ''.join(char for char in unicodedata.normalize('NFKC', column).casefold()
                                if char.isalnum()) for column in columns}
    for aliases in _RESPONSIBILITY_HEADERS:
        matches = [column for column, name in headings.items() if name in aliases]
        if len(matches) == 1:
            return {'kind': 'process', 'label': '责任工序', 'sourceColumn': matches[0], 'reason': ''}
        if len(matches) > 1:
            return {'kind': 'process', 'label': '工序', 'sourceColumn': '',
                    'reason': '存在多个同义责任工序列，请在原表确认表头。'}
    if configured in headings and headings[configured] not in _OTHER_PROCESS_HEADERS:
        return {'kind': 'process', 'label': '工序', 'sourceColumn': configured, 'reason': ''}
    return {'kind': 'process', 'label': '工序', 'sourceColumn': '',
            'reason': '来源未找到可用的责任工序列。请核对原表的责任工序表头。'}


def _daily_process_grouping(groupings):
    if not groupings:
        return _process_grouping(())
    headings = sorted({group['sourceColumn'] for group in groupings if group['sourceColumn']})
    if not headings:
        return groupings[0]
    reasons = []
    if len(headings) > 1:
        reasons.append('日报来源使用多个原始责任工序表头。')
    if any(not group['sourceColumn'] for group in groupings):
        reasons.append('部分日报无可用责任工序列，这些记录保留在未填写分组。')
    return {'kind': 'process', 'label': '责任工序', 'sourceColumn': ' / '.join(headings),
            'reason': ''.join(reasons)}


def projected(row, identity, process_column):
    raw = row.get('raw') or {}
    def exact(names):
        return next((str(raw[k]) for k in names if raw.get(k) not in (None, '')), '')
    qty = float(row['qty'])
    if not math.isfinite(qty) or qty < 0:
        raise ValueError('BI数量包含无效值，首页未将其当作零。')
    process = exact((process_column,)).strip() if process_column else ''
    return {'id': identity, 'date': row['date'], 'process': process,
            'issue': row.get('item') or '', 'employee': row.get('employee') or '',
            'shift': row.get('shift') or '', 'quantity': qty, 'status': row.get('status') or '',
            'sn': exact(['SN', 'Serial Number', '序列号']),
            'businessId': exact(['NC ID', 'NC Number', 'NC编号', '异常编号'])}


def read_daily(base, requested):
    file = Path(base) / '日报历史/snapshots.sqlite'
    if not file.is_file():
        return [], set(), [], False, '', _process_grouping(())
    stamp = signature(file)
    key = (str(file.resolve()), stamp, requested)
    if key in _DAILY_CACHE:
        return _DAILY_CACHE[key]
    with closing(sqlite3.connect(file.resolve().as_uri() + '?mode=ro', uri=True, timeout=20)) as db:
        sources = db.execute("SELECT id,scope,day FROM snapshots WHERE active=1 AND kind='quality' ORDER BY day,id").fetchall()
        scopes = sorted({str(row[1]) for row in sources})
        if requested and requested not in scopes:
            return [], set(), scopes, bool(sources), 'missing-scope', _process_grouping(())
        if not requested and len(scopes) > 1:
            return [], set(), scopes, True, 'needs-scope', _process_grouping(())
        chosen = requested or (scopes[0] if scopes else '')
        rows, covered, groupings = [], set(), []
        for sid, scope, day in sources:
            if scope != chosen:
                continue
            encoded = db.execute('SELECT rows FROM snapshots WHERE id=?', (sid,)).fetchone()[0]
            covered.add(day)
            records = json.loads(encoded)
            # Each snapshot captures one original file and preserves its headers.
            grouping = _process_grouping((records[0].get('raw') or {}).keys()) if records else _process_grouping(())
            groupings.append(grouping)
            for index, row in enumerate(records):
                if len(rows) >= 250000:
                    raise ValueError('BI首页最多分析25万行，请按来源范围拆分数据。')
                if row.get('status') in ('Rework', 'Scrap'):
                    rows.append(projected(row, f'daily:{sid}:{index}', grouping['sourceColumn']))
    if signature(file) != stamp:
        raise ValueError('读取期间BI来源发生变化，请刷新后重试。')
    if len(_DAILY_CACHE) >= 2 or sum(len(value[0]) for value in _DAILY_CACHE.values()) + len(rows) > 250000:
        _DAILY_CACHE.clear()
    result = rows, covered, scopes, bool(sources), chosen, _daily_process_grouping(groupings)
    _DAILY_CACHE[key] = result
    return result


def read_history(panel):
    engine = panel.engine
    config = engine.merge_config(copy.deepcopy(engine.load_config_file(panel.BASE)))
    hist, _ = engine.load_hist(panel.BASE, config)
    if hist.empty:
        return [], set(), _process_grouping(())
    engine.ensure_fieldmap(config, hist.columns)
    engine.ensure_defects(config, hist, engine.build_cfg(config)['roles'])
    cfg = engine.build_cfg(config)
    if any(k not in cfg['roles'] for k in ('责任员工', '不良代码')):
        raise ValueError('BI历史必要字段未映射，请在BI数据与字段中核对。')
    frame, _ = engine.build_frame(hist, cfg)
    selected, _ = engine.apply_global(frame, cfg)
    grouping = _process_grouping(hist.columns, cfg['roles'].get('责任工序', ''))
    covered = {str(day.date()) for day in frame['_date']}
    rows = []
    if len(selected) > 250000:
        raise ValueError('BI首页最多分析25万行，请缩小历史来源。')
    for index, row in selected.iterrows():
        normalized = {'date': str(row['_date'].date()),
                      'employee': str(row['_emp']), 'item': str(row['_item']),
                      'qty': float(row['_qty']), 'shift': str(row['_shift']), 'raw': row.to_dict()}
        rows.append(projected(normalized, 'history:' + str(index), grouping['sourceColumn']))
    return rows, covered, grouping


def select_rows(rows, query, preference, exact_filter=None):
    filters, search = query.get('filters') or {}, str(query.get('search') or '').strip().casefold()
    employee = preference.get('employee', '')

    def match(row):
        return (all(not filters.get(key) or row[key] == filters[key] for key in ('process', 'issue', 'shift'))
                and (not exact_filter or row[exact_filter['field']] == exact_filter['value'])
                and (not employee or row['employee'] == employee)
                and (not search or any(search in str(v).casefold() for v in row.values())))
    return [r for r in rows if match(r)]


def summarize(rows, covered, query, preference, channel, scopes, scope_name, export_rows=False,
              exact_filter=None, grouping=None, *, closed_through=None, comparison_day=None,
              selected_rows=None):
    grain = query.get('grain', 'week')
    periods = overview_periods(query)
    if periods:
        query = {**query, **{key: periods[-1][key] for key in ('start', 'end')}}
    start, end = query['start'], query['end']
    open_period = bool(periods and closed_through and end > closed_through)
    open_reason = '本期判定业务日尚未结束，暂不计算涨跌。' if open_period else ''
    lo, hi = dt.date.fromisoformat(start), dt.date.fromisoformat(end)
    days = (hi - lo).days + 1
    if days < 1 or days > 3660:
        raise ValueError('首页分析日期范围无效或超过十年。')
    filters = query.get('filters') or {}
    employee = preference.get('employee', '')
    has_process = grouping is None or bool(grouping['sourceColumn'])
    process_filtered = filters.get('process') or (exact_filter and exact_filter['field'] == 'process')
    valid_scope = has_process or not process_filtered
    if selected_rows is None:
        selected_rows = select_rows(rows, query, preference, exact_filter) if valid_scope else []
    selected_all = selected_rows
    current = [r for r in selected_all if start <= r['date'] <= end]
    if periods:
        previous_scope = overview_previous(periods, grain)
        if comparison_day:
            day = dt.date.fromisoformat(comparison_day)
            previous_scope = _span(day, day)
        previous_start, previous_end = (dt.date.fromisoformat(previous_scope[key]) for key in ('start', 'end'))
    else:
        previous_start, previous_end = lo - dt.timedelta(days=days), lo - dt.timedelta(days=1)
    prior_first, prior_last = previous_start.isoformat(), previous_end.isoformat()
    previous = [r for r in selected_all if prior_first <= r['date'] <= prior_last]
    extras = {}
    if closed_through and end > closed_through:
        extras['openBusinessDay'] = True
    if grouping is not None:
        extras['grouping'] = grouping
    if periods:
        trend, comparison = _period_data(periods, previous_scope, selected_all, covered, grain,
                                         open_period=open_period)
        if open_reason:
            comparison['reason'] = open_reason
            comparison['open'] = True
        extras.update(periodTrend=trend, periodComparison=comparison)

    def rank(key):
        return _ranked_totals(_quantity_totals(current, key))

    issue_totals = _quantity_totals(current, 'issue')
    sums, prev_sums = defaultdict(float), defaultdict(float)
    for r in current:
        sums[r['date']] += r['quantity']
    for r in previous:
        prev_sums[r['date']] += r['quantity']
    bins = {}
    show_daily = grain in ('week', 'month') and 1 < days <= 31
    daily_trend = []
    covered_days = []
    for offset in range(days):
        day = lo + dt.timedelta(days=offset)
        iso_day = day.isoformat()
        key = bucket(iso_day, grain)
        present = iso_day in covered
        b = bins.setdefault(key, {'key': key, 'start': iso_day, 'end': iso_day, 'quantity': 0, 'previous': 0, 'covered': 0, 'previousCovered': 0, 'days': 0})
        b['end'] = iso_day; b['days'] += 1
        prior = (previous_start + dt.timedelta(days=offset)).isoformat()
        if present:
            covered_days.append(iso_day)
            b['quantity'] += sums[iso_day]; b['covered'] += 1
        if show_daily:
            daily_trend.append({'key': iso_day, 'start': iso_day, 'end': iso_day, 'days': 1,
                                'covered': int(present), 'quantity': sums[iso_day] if present else None})
        if prior <= prior_last and prior in covered:
            b['previous'] += prev_sums[prior]; b['previousCovered'] += 1
    for b in bins.values():
        if not b['covered']: b['quantity'] = None
        if b['covered'] != b['days'] or b['previousCovered'] != b['days']: b['previous'] = None
    page_size, page = query.get('pageSize', 10), query.get('page', 1)
    if page_size not in (5, 10, 20, 50) or not isinstance(page, int) or page < 1:
        raise ValueError('BI首页分页无效。')
    current.sort(key=lambda r: (r['date'], r['id']), reverse=True)
    page = min(page, max(1, math.ceil(len(current) / page_size)))
    coverage = len(covered_days)
    prior_coverage = sum((previous_start + dt.timedelta(days=i)).isoformat() in covered for i in range(days))
    previous_quantity = sum(r['quantity'] for r in previous) if coverage == days and prior_coverage == days else None
    if periods:
        previous_quantity = comparison['previous']['quantity'] if comparison['complete'] else None
        current_bin = next(iter(bins.values()))
        current_bin['previous'] = previous_quantity
        current_bin['previousCovered'] = comparison['previous']['covered']
        current_period, prior_period = comparison['current'], comparison['previous']
    else:
        current_period = {**_span(lo, hi), 'covered': coverage}
        prior_period = {**_span(previous_start, previous_end), 'covered': prior_coverage}
    extras['issueChanges'] = _issue_changes(issue_totals, previous, current_period, prior_period,
                                            valid_scope=valid_scope,
                                            open_reason=open_reason)
    if export_rows and len(current) > 25000:
        raise ValueError('首页明细导出最多25000行，请缩小范围或使用原BI完整报表导出。')
    semantic_query = {key: query.get(key) for key in ('start', 'end', 'filters', 'grain', 'search')}
    revision_parts = [current, semantic_query, employee, channel, scope_name, exact_filter]
    if grouping is not None:
        revision_parts.append(grouping)
    revision = hashlib.sha256(json.dumps(revision_parts, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return {'state': 'available' if coverage else 'empty', 'channel': channel, 'dailyScope': scope_name,
            'scopes': scopes, 'range': {'start': start, 'end': end}, 'coverageDays': coverage,
            'latestMatchingDay': current[0]['date'] if current else None,
            'latestCoveredDay': covered_days[-1] if covered_days else None,
            **({'dailyTrend': daily_trend} if show_daily else {}),
            'message': '' if coverage else '当前日期范围没有BI来源，缺失不等于零；可选择全部日期。',
            'quantity': sum(r['quantity'] for r in current), 'rowCount': len(current),
            'previousQuantity': previous_quantity,
            'trend': list(bins.values()), 'issues': _ranked_totals(issue_totals), 'processes': rank('process') if has_process else [],
            'employees': rank('employee'), 'shifts': rank('shift'), 'revision': revision,
            'options': {k: sorted({r[k] for r in rows if r[k]}) for k in ('process', 'issue', 'shift', 'employee')},
            'rows': current if export_rows else current[(page-1)*page_size:page*page_size], 'page': page, 'pageSize': page_size,
            'total': len(current), 'unit': 'pcs', 'rate': None,
            **extras,
            'note': '数量为BI缺陷记录数量字段之和，可能含同一产品多次不良，不等于去重的不良产品件数。不与人工记录相加。'
                    + (' 日报口径：Rework和Scrap。' if channel == 'daily' else ' 沿用BI历史全局规则。')}


def report(panel, body):
    if not isinstance(body, dict) or set(body) - {'query', 'preference', 'allDates', 'exportRows', 'biFilter'}:
        raise ValueError('BI首页请求无效。')
    query, preference = dict(body['query']), body['preference']
    if any(key in body and not isinstance(body[key], bool) for key in ('allDates', 'exportRows')):
        raise ValueError('BI首页日期和导出选项无效。')
    if preference.get('mode') not in ('auto', 'bi', 'records') or preference.get('channel') not in ('auto', 'daily', 'history'):
        raise ValueError('BI首页来源选择无效。')
    if query.get('grain', 'week') not in ('day', 'week', 'month'):
        raise ValueError('BI首页趋势周期无效。')
    if any(not isinstance(preference.get(key, ''), str) or len(preference.get(key, '')) > 512 for key in ('employee', 'dailyScope')):
        raise ValueError('BI首页来源或员工筛选无效。')
    exact_filter = body.get('biFilter')
    if exact_filter and (not isinstance(exact_filter, dict) or set(exact_filter) != {'field', 'value'} or exact_filter['field'] not in ('process', 'issue', 'shift', 'employee') or not isinstance(exact_filter['value'], str)):
        raise ValueError('BI明细筛选无效。')
    filters = query.get('filters') or {}
    unsupported = [key for key, value in filters.items() if value and key not in ('process', 'issue', 'shift')]
    if unsupported or query.get('followup'):
        return {'state': 'unsupported-filter', 'message': '当前人工专属筛选不适用于BI，未显示未筛选的BI总数。请清除跟进负责人、报检人、状态或模板等筛选。'}
    channel = preference.get('channel', 'auto')
    scopes, present, chosen = [], False, ''
    if channel != 'history':
        rows, covered, scopes, present, chosen, grouping = read_daily(panel.BASE, preference.get('dailyScope', ''))
    if channel != 'history' and chosen in ('needs-scope', 'missing-scope'):
        return {'state': chosen, 'scopes': scopes, 'message': '请选择一个明确的BI日报来源范围，不同范围可能重叠，未自动累加。'}
    if channel == 'daily' or (channel == 'auto' and present):
        channel = 'daily'
    else:
        channel = 'history'
        rows, covered, grouping = read_history(panel)
    if not covered:
        result = {'state': 'empty', 'channel': channel, 'scopes': scopes,
                  'message': '尚无可用BI来源，显示人工异常记录。'}
        spans = overview_periods(query)
        if spans:
            result['range'] = {key: spans[-1][key] for key in ('start', 'end')}
        return result
    if body.get('allDates'):
        query.update(start=min(query['start'], min(covered)), end=max(query['end'], max(covered)))
    return summarize(rows, covered, query, preference, channel, scopes, chosen if channel == 'daily' else '',
                     body.get('exportRows') is True, exact_filter, grouping)

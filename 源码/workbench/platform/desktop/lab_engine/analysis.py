"""Offline facets, calendar aggregation and explicit production-cohort rate matching."""
from datetime import date, timedelta
from collections import defaultdict, Counter
import json, math
from . import judgment_calendar, manual_production, responsibility_fields, station, store, tabular

ROLES=set(tabular.ALIASES)|{'quantity','week','month'}
CALENDAR_RANGES = {'calendarDay': 'day', 'calendarWeek': 'week', 'calendarMonth': 'month'}
PREVIOUS_CALENDAR_RANGES = {'yesterday': 'day', 'previousWeek': 'week', 'previousMonth': 'month'}
DAILY_CALENDAR_RANGES = {'calendarDay', 'yesterday'}


def calendar_grain(mode):
    return CALENDAR_RANGES.get(mode) or PREVIOUS_CALENDAR_RANGES.get(mode)


def columns_for(source):
    return [*source.get('columns', ()), *station.columns(source)]


def allowed_fields(source):
    # A saved station condition remains valid even if the source no longer has
    # a bound station column. In that case the field has no value.
    return ROLES | station.LABELS.keys() | {column['id'] for column in source.get('columns', ())}


def bucket(day,period):
    d=date.fromisoformat(day)
    if period=='week': return (d-timedelta(days=d.weekday())).isoformat()
    if period=='month': return day[:7]+'-01'
    return day
def bucket_label(day,period):
    if period=='week':
        d=date.fromisoformat(day); y,w,_=d.isocalendar(); return f'{y}-W{w:02d}'
    return day[:7] if period=='month' else day
def available_day(dates, through):
    return max((day for day in dates if day <= through), default=None)


def resolve_range(source_catalog,query):
    mode = query.get('range', 'recent14')
    grain = calendar_grain(mode)
    if grain:
        end = judgment_calendar.calendar_yesterday()
        if mode in PREVIOUS_CALENDAR_RANGES:
            reference = end if grain == 'day' else (date.fromisoformat(end) + timedelta(days=1)).isoformat()
            end = (date.fromisoformat(bucket(reference, grain)) - timedelta(days=1)).isoformat()
        return bucket(end, grain), end
    if mode=='custom':
        start=date.fromisoformat(query['start']); stop=date.fromisoformat(query['end'])
        if start>stop or (stop-start).days>3660: raise ValueError('日期范围需有序且不超过10年。')
        return start.isoformat(),stop.isoformat()
    if not source_catalog['end']: return None
    end=date.fromisoformat(source_catalog['end'])
    if mode=='all': start=date.fromisoformat(source_catalog['start'])
    elif mode=='latest': start=end
    elif mode in ['week','recent8w']: start=end-timedelta(days=end.weekday()+(49 if mode=='recent8w' else 0))
    elif mode in ['month','recent6m']:
        m=end.year*12+end.month-1-(5 if mode=='recent6m' else 0); start=date(m//12,m%12+1,1)
    else: start=end-timedelta(days={'recent7':6,'recent30':29}.get(mode,13))
    return start.isoformat(),end.isoformat()


def comparison_range(start, end, mode, dates=()):
    """Find the prior covered day for daily cards, or use the matching calendar period."""
    one_day = timedelta(days=1)
    previous_end = start - one_day
    elapsed = end - start
    if mode in DAILY_CALENDAR_RANGES and not elapsed:
        previous = available_day(dates, previous_end.isoformat())
        if previous:
            day = date.fromisoformat(previous)
            return day, day
    grain = calendar_grain(mode)
    if not grain:
        return previous_end - elapsed, previous_end
    previous_start = date.fromisoformat(bucket(previous_end.isoformat(), grain))
    if bucket((end + one_day).isoformat(), grain) == start.isoformat():
        previous_end = min(previous_end, previous_start + elapsed)
    return previous_start, previous_end


def value(row,field,source):
    if field in station.LABELS: return station.value(row,field,source)
    if field=='week': return bucket_label(row['date'],'week')
    if field=='month': return row['date'][:7]
    if field in ROLES: return row.get(field,'')
    if field==source['mapping'].get('date'): return row['date']
    if field==source['mapping'].get('quantity'): return row['quantity']
    return row['values'].get(field,'')
def role(field,source):
    return field if field in ROLES or field in station.LABELS else next((key for key,fid in source['mapping'].items() if fid==field),None)
def matches(actual,rule):
    op=rule['op']; raw=tabular.display(actual); wanted=rule.get('values',[])
    if op=='empty': return not raw
    if op=='notEmpty': return bool(raw)
    if not wanted: return True
    a=raw if rule.get('caseSensitive') else raw.casefold()
    vals=wanted if rule.get('caseSensitive') else [x.casefold() for x in wanted]
    if op in ['in','equals']: return a in vals
    if op in ['notIn','notEquals']: return a not in vals
    if op == 'contains': return any(word in a for word in vals)
    if op == 'notContains': return not any(word in a for word in vals)
    if op=='startsWith': return a.startswith(vals[0])
    if op=='endsWith': return a.endswith(vals[0])
    if op in ['gte','lte','between']:
        try:
            if isinstance(actual,(int,float)): x=float(actual); bounds=[float(v.replace(',','')) for v in wanted]
            else:
                try: x=float(raw.replace(',','')); bounds=[float(v.replace(',','')) for v in wanted]
                except ValueError: x=tabular.parse_date(raw); bounds=[tabular.parse_date(v) for v in wanted]
            if op=='gte': return x>=bounds[0]
            if op=='lte': return x<=bounds[0]
            return len(bounds)==2 and bounds[0]<=x<=bounds[1]
        except (ValueError,TypeError): return False
    raise ValueError('不支持的筛选规则')
def filtered(rows,source,filters):
    if any(rule['field'] in station.LABELS for rule in filters):
        source = station.prepared(source)
    return [r for r in rows if all(matches(value(r,f['field'],source),f) for f in filters)]

def decision_scope(rows, source, query):
    if source.get('kind') != 'defects' or not query.get('ignorePendingDecisions', True):
        return rows
    if source.get('sheet', '').strip().casefold() != 'container':
        return rows
    columns = {col['label']: col['id'] for col in source['columns']}
    status, reason = columns.get('状态'), columns.get('判定原因')
    def pending(row):
        if row.get('pendingDecision'):
            return True
        if not (status and reason):
            return False
        raw = row['values']
        return (reason in raw and not tabular.display(raw[reason]) and
                tabular.display(raw.get(status)) in tabular.PENDING_DECISION_STATES)
    return [row for row in rows if not pending(row)]

def select_rows(rows, source, query):
    selected = filtered(decision_scope(rows, source, query), source, query.get('filters', []))
    scope = source.get('_usualAnalysis')
    if not query.get('useUsualRules') or scope is None:
        return selected
    from .daily_report_builder import five_rule
    from .daily_template_report import valid_export_row

    columns, builder = scope
    return [row for row in selected if valid_export_row(row, columns.get('容器号')) and
            five_rule(row, source, columns, builder)]


def latest_matching_day(db, source, query, catalog, through, *, dataset=None):
    """Find the most recent covered day with records under the same filters."""
    if dataset is not None:
        prior_rows = (row for row in dataset[1] if row['date'] <= through)
        selected = select_rows(prior_rows, source, query)
        return available_day((row['date'] for row in selected), through)

    for day in reversed(catalog['dates']):
        if day <= through and select_rows(store.load_rows(db, source, day, day), source, query):
            return day
    return None


def with_report_scope(source, query, config, template_map):
    if not query.get('useUsualRules') or source.get('kind') != 'defects':
        return source
    from .daily_report_builder import with_five_process_preset
    from .original_report import resolve_columns

    settings = config.get('dailyReports', {}).get(source['id'], {})
    fields = responsibility_fields.resolve(source, config, template_map)
    if not (judgment_calendar.column(source, template_map) and fields['process'] and fields['reason']):
        raise ValueError('请在每日导表配置中绑定判定时间、责任工序和判定原因，再应用常用工序规则。')
    columns = resolve_columns(source, template_map)
    columns.update({label: fields[role] for role, label in responsibility_fields.HEADINGS.items()})
    columns['容器号'] = columns.get('容器号') or source['mapping'].get('serial')
    builder = with_five_process_preset({**settings, 'fiveProcessPreset': True}, source)['reportBuilder']
    return {**source, '_usualAnalysis': (columns, builder)}


def sort_details(rows, source, query):
    sort = query.get('sort', {'field': 'date', 'direction': 'desc'})
    if sort['field'] in station.LABELS:
        source = station.prepared(source)
    def key(row):
        actual = value(row, sort['field'], source)
        if actual is None: return (2, '')
        if isinstance(actual, (int, float)): return (0, float(actual))
        return (1, str(actual).casefold())
    rows.sort(key=key, reverse=sort.get('direction') == 'desc')

def core(db,source,query,*,dataset=None):
    allowed=allowed_fields(source)
    requested=[f['field'] for f in query.get('filters',[])]+[query.get('dimension','employee'),query.get('sort',{}).get('field','date')]
    if any(field not in allowed for field in requested): raise ValueError('已保存的筛选、维度或排序字段不在当前来源中，请重置本面板后重新选择。')
    catalog=store.catalog(db,source) if dataset is None else dataset[0]
    span=resolve_range(catalog,query)
    if not span: return catalog,None,[],[]
    base=(store.load_rows(db,source,*span) if dataset is None else
          [row for row in dataset[1] if span[0]<=row['date']<=span[1]])
    return catalog,span,base,select_rows(base,source,query)
TEXT_FACET_OPERATORS = {'contains', 'notContains', 'startsWith', 'endsWith'}


def facets(db, source, query, field, search='', offset=0, match_op=None, case_sensitive=False, *, dataset=None):
    if field not in allowed_fields(source):
        raise ValueError('筛选字段不在当前数据源。')
    if field in station.LABELS:
        source = station.prepared(source)
    if match_op is not None and match_op not in TEXT_FACET_OPERATORS:
        raise ValueError('不支持此文字预览规则。')
    if not match_op:
        query = {**query, 'filters': [f for f in query.get('filters', []) if f['field'] != field]}
    _, _, _, rows = core(db, source, query, dataset=dataset)
    counts = Counter(tabular.display(value(row, field, source)) for row in rows)
    rule = {'op': match_op or 'contains', 'values': [search], 'caseSensitive': case_sensitive}
    values = sorted((key for key in counts if not search or matches(key, rule)),
                    key=lambda key: (key.casefold(), key))
    offset = max(0, int(offset))
    selected = values[offset:offset + 200]
    return {
        'values': [{'value': key, 'label': key or '(空白)', 'count': counts[key]} for key in selected],
        'total': len(values), 'rowCount': sum(counts[key] for key in values),
        'offset': offset, 'more': offset + 200 < len(values),
    }


def production_scope(rows, source, query, rate_basis):
    """Selected-defect comparisons use the full production scope of other filters."""
    if rate_basis == 'selected-defects':
        filters = [rule for rule in query.get('filters', []) if not is_defect_filter(rule['field'], source)]
        query = {**query, 'filters': filters}
    return select_rows(rows, source, query)


def is_defect_filter(field, source):
    return role(field, source) == 'defect' or (
        source.get('kind') == 'defects' and
        any(c['id'] == field and c['label'].strip() == '判定原因' for c in source['columns'])
    )


def rate_context(db,source,production,query,base,span,rate_basis='same-scope',*,manual_rows=None):
    if rate_basis not in ('same-scope', 'selected-defects'):
        raise ValueError('不良率统计口径无效。')
    if query.get('useUsualRules') and source.get('_usualAnalysis'):
        return {'production': [], 'covered': set(), 'complete': set(),
                'reason': '常用工序的不良率请按日报配置匹配实际产量'}
    if not production: return {'production':[], 'reason':'未选择产量数据源','covered':set(),'complete':set()}
    location_filters = dict.fromkeys(station.LABELS[rule['field']] for rule in query.get('filters', [])
                                     if rule['field'] in station.LABELS)
    if location_filters:
        return {'production':[], 'covered':set(), 'complete':set(),
                'reason':'产量没有对应字段，不能计算该筛选范围的不良率：' + '、'.join(location_filters)}
    if manual_rows is None:
        prows = store.load_rows(db,production,*span)
    else:
        prows = [row for row in manual_rows if span[0] <= row['date'] <= span[1]]
    translated=[]; invalid=[]; unmatched=[]
    for f in query.get('filters',[]):
        key=role(f['field'],source)
        if rate_basis == 'selected-defects' and is_defect_filter(f['field'], source):
            # An explicit daily-report policy: selected defective units divided
            # by all matched process/shift production. The numerator remains
            # filtered; only this declared role need not exist in production.
            continue
        if key in ['defect','quantity']:
            # These filters cannot be applied to the production side. Dividing
            # filtered defects by full production silently understates the rate.
            unmatched.append(key)
            continue
        if key in ['date','week','month']: translated.append({**f,'field':key}); continue
        if key and production['mapping'].get(key): translated.append({**f,'field':key})
        else: invalid.append(key or next((c['label'] for c in source['columns'] if c['id']==f['field']),'额外字段'))
    prows=filtered(prows,production,translated)
    observed={(r['date'],r.get('process',''),r.get('shift','')) for r in base}
    dates=set(store.catalog(db,source)['dates'])
    complete={ (r['date'],r.get('process',''),r.get('shift','')) for r in prows if (r['date'],r.get('process',''),r.get('shift','')) in observed or (source.get('coverage')=='daily_complete' and r['date'] in dates) }
    reason=''
    if source.get('unit')!='units': reason='数量尚未确认为已按件去重的不良件数，当前统计不良数量'
    elif invalid: reason='产量没有对应字段，不能计算该筛选范围的不良率：'+ '、'.join(invalid)
    elif unmatched: reason='当前筛选含不良项或数量条件，产量无对应字段，不能计算该范围的不良率；请改用不良数量或记录条数指标。'
    elif source.get('_grouping',{}).get('kind')=='productType': reason='当前分类字段为产品类型，未指定真实工序，不能冒充日期＋工序＋班次的产量匹配。'
    elif not source['mapping'].get('process') or not (source['mapping'].get('shift') or source.get('calendar',{}).get('mode')=='check-time'): reason='不良数据缺少工序或班次，无法匹配日期＋工序＋班次产量'
    context = {'production':prows,'reason':reason,'covered':observed,'complete':complete,'source':production}
    if manual_rows is not None:
        context['manualRequired'] = {manual_production.key(row) for row in production_scope(base, source, query, rate_basis)}
    return context


def compute_rate(rows,context,*,required=None):
    p=context['production']; total=sum(r['quantity'] for r in p)
    reasons=[context['reason']] if context['reason'] else []
    pending = any(r.get('productionMissing') for r in p)
    if pending: reasons.append('匹配范围含尚未填写的实际产量，请补充后重新导入')
    cohorts={(r['date'],r.get('process',''),r.get('shift','')) for r in p}
    bad_cohorts={(r['date'],r.get('process',''),r.get('shift','')) for r in rows}
    if not p: reasons.append('没有匹配产量')
    elif cohorts-context['complete']: reasons.append('部分产量日期/工序/班次缺少已确认完整的不良明细')
    manual = 'manualRequired' in context
    if required is None:
        required = context['manualRequired'] if manual else bad_cohorts
    missing = not (required | bad_cohorts) <= cohorts
    if missing:
        reasons.append('部分业务日期、工序或班次未手填产量' if manual else '部分不良日期/工序/班次缺少产量')
    if p and total<=0: reasons.append('产量分母为零')
    qty=sum(r['quantity'] for r in rows)
    over = qty > total + .000001
    if (manual or context.get('enforceCohortQuantity')) and p:
        defect_totals = Counter()
        for row in rows:
            defect_totals[manual_production.key(row)] += row['quantity']
        over = over or any(defect_totals[manual_production.key(row)] > row['quantity'] + .000001 for row in p)
    if total>0 and over and not context['reason']: reasons.append('不良件数超过产量，请核对重复或统计口径')
    return {'value':qty/total if total>0 and not reasons else None,'denominator':total if p and not pending and not (manual and missing) else None,'reason':'；'.join(dict.fromkeys(reasons)),'cohorts':len(cohorts),'matchedCohorts':len(cohorts.intersection(context['complete']))}


def required_for_dimension(context, dimension, keys):
    required = context.get('manualRequired')
    if required is None:
        return None
    if dimension in ('process', 'shift'):
        index = manual_production.FIELDS.index(dimension)
        return {cohort for cohort in required if cohort[index] in keys}
    if dimension in ('date', 'week', 'month'):
        period = {'date':'day','week':'week','month':'month'}[dimension]
        return {cohort for cohort in required if bucket_label(bucket(cohort[0], period), period) in keys}
    return required
def groups(rows,source,dimension):
    if dimension in station.LABELS:
        source = station.prepared(source)
    result=defaultdict(list)
    for r in rows: result[tabular.display(value(r,dimension,source))].append(r)
    return result
def process_breakdown(rows, previous, comparable, fields, limit=30):
    process_field, reason_field = fields['process'], fields['reason']
    missing = [responsibility_fields.HEADINGS[role] for role in ('process', 'reason') if not fields[role]]

    def aggregate(records):
        totals = defaultdict(Counter)
        counts = defaultdict(Counter)
        for row in records:
            process = responsibility_fields.value(row, process_field)
            issue = responsibility_fields.value(row, reason_field)
            totals[process][issue] += row['quantity']
            counts[process][issue] += 1
        return totals, counts

    current, counts = aggregate(rows)
    prior, _ = aggregate(previous if comparable else [])

    def comparison(quantity, baseline):
        return {'quantity': quantity, 'previous': baseline if comparable else None,
                'change': quantity - baseline if comparable else None}

    processes = (sorted(current.keys() | prior.keys(), key=lambda p: (-sum(current[p].values()), p))
                 if process_field else [])
    groups = []
    for process in processes[:limit]:
        quantity = sum(current[process].values())
        issues = (sorted(current[process].keys() | prior[process].keys(),
                         key=lambda i: (-current[process][i], i)) if reason_field else [])
        groups.append({'key': process, 'rows': sum(counts[process].values()),
                       **comparison(quantity, sum(prior[process].values())),
                       'issueCount': len(issues), 'issues': [
                           {'key': issue, 'rows': counts[process][issue],
                            **comparison(current[process][issue], prior[process][issue]),
                            'share': current[process][issue] / quantity if quantity else None}
                           for issue in issues[:limit]]})
    reason_totals, reason_counts = Counter(), Counter()
    if reason_field:
        for totals in current.values():
            reason_totals.update(totals)
        for tallies in counts.values():
            reason_counts.update(tallies)
    ranked_reasons = sorted(reason_totals, key=lambda reason: (-reason_totals[reason], reason))
    return {'groups': groups, 'totalGroups': len(processes), 'comparable': comparable, 'limit': limit,
            'employeeField': fields.get('employee', ''),
            'processField': process_field, 'reasonField': reason_field, 'missingFields': missing,
            'reasons': [{'key': reason, 'quantity': reason_totals[reason], 'rows': reason_counts[reason]}
                        for reason in ranked_reasons[:limit]], 'totalReasons': len(ranked_reasons)}


def trend_points(rows, context, start, end, known_dates, period, open_day):
    grouped_rows = defaultdict(list)
    populated_days = defaultdict(list)
    day = start
    while day <= end:
        day_text = day.isoformat()
        populated_days[bucket(day_text, period)].append(day_text)
        day += timedelta(days=1)
    for row in rows:
        grouped_rows[bucket(row['date'], period)].append(row)

    points = []
    for key, days in sorted(populated_days.items()):
        records = grouped_rows[key]
        day_set = set(days)
        production = [row for row in context['production'] if row['date'] in day_set]
        manual_required = context.get('manualRequired')
        required = None if manual_required is None else {cohort for cohort in manual_required if cohort[0] in day_set}
        rate = compute_rate(records, {**context, 'production': production}, required=required)
        coverage = len(day_set & known_dates)
        points.append({
            'label': bucket_label(key, period), 'start': days[0], 'end': days[-1],
            'quantity': sum(row['quantity'] for row in records) if coverage else None,
            'rows': len(records) if coverage else None,
            'rate': rate['value'], 'production': rate['denominator'], 'rateReason': rate['reason'],
            'partial': (open_day and days[-1] == end.isoformat()) or coverage != len(days),
            'coverage': coverage, 'days': len(days),
        })
    return points


def detail_page(rows, source, query, page, columns):
    sort_details(rows, source, query)
    size = query.get('pageSize', 50)
    pages = max(1, math.ceil(len(rows) / size))
    page = max(1, min(int(page), pages))
    date_field = source['mapping'].get('date')
    details = []
    for row in rows[(page - 1) * size:page * size]:
        # Keep the imported timestamp visible alongside the calculated business date.
        values = {
            key: tabular.display(row['values'].get(key, '') if key == date_field else value(row, key, source))
            for key in (column['id'] for column in columns)
        }
        details.append({
            'id': row['id'], 'date': row['date'], 'quantity': row['quantity'],
            'file': row['file'], 'row': row['row'], 'values': values,
        })
    return {'details': details, 'page': page, 'pageSize': size, 'pages': pages}


def analyze(db,source,production,query,period='day',page=1,*,rate_basis='same-scope',manual_rows=None,dataset=None,
            responsibility=None,include_panel_trend=False,chart_group=None,fallback_latest_day=False):
    source = station.prepared(source)
    columns = columns_for(source)
    station_info = station.metadata(source)
    location = {'station': station_info} if station_info else {}
    catalog,span,base,rows=core(db,source,query,dataset=dataset)
    if dataset is not None and not span:
        return {'empty':True,'revision':store.revision(db),'columns':columns,**location,
                'message':'该来源没有有效的判定日期时间，请核对实际判定时间列。'}
    if not span: return {'empty':True,'revision':store.revision(db),'columns':columns,**location,'message':'该来源尚未导入有效数据。'}
    if chart_group is not None:
        field = query.get('dimension', 'employee')
        selected = [row for row in rows if tabular.display(value(row, field, source)) == chart_group]
        return {'revision': store.revision(db), 'recordCount': len(selected),
                'quantity': sum(row['quantity'] for row in selected),
                **detail_page(selected, source, query, page, columns)}
    dates = set(catalog['dates'])
    date_fallback = {}
    if fallback_latest_day and period == 'day' and query.get('range') == 'calendarDay' and span[0] not in dates:
        requested_day = span[0]
        through = (date.fromisoformat(requested_day) - timedelta(days=1)).isoformat()
        day = latest_matching_day(db, source, query, catalog, through, dataset=dataset)
        if day:
            day_query = {**query, 'range': 'custom', 'start': day, 'end': day}
            catalog, span, base, rows = core(db, source, day_query, dataset=dataset)
            date_fallback = {'dateFallback': {'requestedDate': requested_day, 'date': day}}
    from . import grouping_semantics
    grouping=grouping_semantics.from_db(db,source)
    source={**source,'_grouping':grouping}
    ctx=rate_context(db,source,production,query,base,span,rate_basis,manual_rows=manual_rows); overall=compute_rate(rows,ctx)
    start,end=map(date.fromisoformat,span)
    calendar_range = bool(calendar_grain(query.get('range')))
    open_day = (calendar_range and dataset is not None and
                span[1] > judgment_calendar.last_completed_day())
    trend = trend_points(rows, ctx, start, end, dates, period, open_day)
    panel_trend = {}
    if include_panel_trend and period in ('week', 'month') and start < end and len(trend) == 1:
        panel_trend = {'panelTrend': trend_points(rows, ctx, start, end, dates, 'day', open_day), 'panelTrendPeriod': 'day'}
    dimension=query.get('dimension','employee'); grouped=groups(rows,source,dimension); points=[]
    for key,items in grouped.items():
        supported=dimension=='defect' or dimension in ['date','week','month'] or (dimension in ROLES and production and production['mapping'].get(dimension))
        if dimension=='defect': p=ctx['production']
        elif supported: p=[r for r in ctx['production'] if tabular.display(value(r,dimension,production))==key]
        else: p=[]
        r=compute_rate(items,{**ctx,'production':p}, required=required_for_dimension(ctx, dimension, {key})) if supported else {'value':None,'reason':'没有该维度的产量，不能计算分组不良率'}
        points.append({'label':key or '(空白)','key':key,'quantity':sum(x['quantity'] for x in items),'rate':r['value'],'rateReason':r['reason'],'rows':len(items)})
    points.sort(key=lambda x:(-x['quantity'],x['label']))
    if dimension in ['date','week','month']: points.sort(key=lambda x:x['key'])
    category_count=len(points); top=query.get('topN',10)
    if dimension not in ['date','week','month'] and top and len(points)>top:
        rest=points[top:]; keys={p['key'] for p in rest}; other_rows=[r for r in rows if tabular.display(value(r,dimension,source)) in keys]
        supported=dimension=='defect' or (dimension in ROLES and production and production['mapping'].get(dimension))
        p=ctx['production'] if dimension=='defect' else [r for r in ctx['production'] if tabular.display(value(r,dimension,production)) in keys] if supported else []
        rate=compute_rate(other_rows,{**ctx,'production':p}, required=required_for_dimension(ctx, dimension, keys)) if supported else {'value':None,'reason':'没有对应产量'}
        points=points[:top]+[{'label':f'其他（{len(rest)}类）','key':None,'quantity':sum(p['quantity'] for p in rest),'rate':rate['value'],'rateReason':rate['reason'],'rows':sum(p['rows'] for p in rest),'other':True}]
    elif len(points)>10000: raise ValueError('分类超过1万项，请使用Top N或缩小范围。')
    defect_groups=groups(rows,source,'defect'); defects=[{'label':k,'quantity':sum(r['quantity'] for r in items)} for k,items in defect_groups.items()]
    defects.sort(key=lambda x:(-x['quantity'],x['label']))
    date_field = source['mapping'].get('date')
    date_label = judgment_calendar.DATE_LABEL if dataset is not None else ''
    if not date_label and calendar_range:
        calendar = source.get('calendar', {})
        configured_field = (calendar.get('timeColumn') if calendar.get('mode') == 'check-time'
                            and calendar.get('dateBasis') != 'mapped' else date_field)
        date_label = next((column['label'] for column in columns if column['id'] == configured_field),
                          '文件名日期' if source.get('dateFromFilename') else '')
    details = detail_page(rows, source, query, page, columns)
    length = (end - start).days + 1
    prior_start, prior_end = comparison_range(start, end, query.get('range'), dates)
    previous_span = (prior_start.isoformat(), prior_end.isoformat())
    previous_base=(store.load_rows(db,source,*previous_span) if dataset is None else
                   [row for row in dataset[1] if previous_span[0]<=row['date']<=previous_span[1]])
    previous=select_rows(previous_base,source,query)
    previous_qty=sum(r['quantity'] for r in previous); qty=sum(r['quantity'] for r in rows)
    warnings=[]
    ignored_pending = len(base) - len(decision_scope(base, source, query))
    if ignored_pending: warnings.append(f'当前日期内已忽略 {ignored_pending} 条未判定且判定原因为空的记录。')
    unassigned=sum(bool(r.get('shiftNote')) for r in rows)
    if unassigned: warnings.append(f'{unassigned}条记录未归班：时间缺失或不在已配置班次时段，未强行匹配产量。')
    if overall['reason']: warnings.append(overall['reason'])
    missing=[(start+timedelta(days=i)).isoformat() for i in range(length) if (start+timedelta(days=i)).isoformat() not in dates]
    prior_days = (prior_end - prior_start).days + 1
    prior_covered = all((prior_start + timedelta(days=i)).isoformat() in dates for i in range(prior_days))
    comparable = not open_day and not missing and prior_covered
    show_prior = comparable or (query.get('range') in DAILY_CALENDAR_RANGES and prior_covered)
    open_reason = '该判定业务日到今早 07:00 结束，当前只显示已导入数据，暂不计算涨跌。' if open_day else ''
    comparison_reason = open_reason or ('本期或对比期有日期缺少数据，暂不计算涨跌。' if not comparable else '')
    if dataset is not None:
        warnings.append(f'业务日按{judgment_calendar.DATE_LABEL}归属。')
        if dataset[2]:
            warnings.append(f'该来源有{dataset[2]}条没有有效判定日期时间，未纳入按判定日的分析。')
    if open_reason:
        warnings.append(open_reason)
    if missing:
        detail='有效判定日期时间' if dataset is not None else '已导入文件'
        warnings.append(f'区间有{len(missing)}天没有{detail}；缺失与零不良不同')
    covered_days = [day for day in dates if span[0] <= day <= span[1]]
    return {'empty':False,'revision':store.revision(db),'sourceId':source['id'],'grouping':grouping,'range':{'start':span[0],'end':span[1]},'period':period,'columns':columns,**location,
            **({'dateLabel': date_label} if date_label else {}), **panel_trend, **date_fallback,
            'latestMatchingDay': max((row['date'] for row in rows), default=None), 'latestCoveredDay': max(covered_days, default=None),
            'metricLabel':'不良件数' if source.get('unit')=='units' else '不良数量','quantity':qty,'recordCount':len(rows),'ignoredPending':ignored_pending,'rate':overall,'trend':trend,'points':points,'defects':defects,
            'production':overall['denominator'],'coverage':{'days':len(covered_days),'expectedDays':length,'missing':missing,**({'open':True} if open_day else {})},'warnings':warnings,
            'comparison':{'start':previous_span[0],'end':previous_span[1],'quantity':previous_qty if show_prior else None,'change':qty-previous_qty if comparable else None,**({'reason':comparison_reason} if comparison_reason else {})},
            'breakdown':process_breakdown(rows,previous,comparable,
                                          responsibility if responsibility is not None else responsibility_fields.resolve(source)),
            'processes':sorted({r.get('process','') for r in rows}),'categoryCount':category_count,
            **details,'query':query}

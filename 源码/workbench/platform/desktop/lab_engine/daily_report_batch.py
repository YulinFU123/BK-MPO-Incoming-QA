"""Write one regular workbook for each matching judgment day in a date range."""

from datetime import date, timedelta
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from . import analysis, daily_process_a4, daily_report_builder, daily_template_report, judgment_calendar, store


MAX_DAYS = 31


def day_fingerprints(rows, through):
    """Track changes to source cells, including fields shown only in exported details."""
    daily = {}
    for row in rows:
        day = row['date']
        if day > through:
            continue
        data = {key: value for key, value in row.items() if key != 'id'}
        encoded = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()
        daily.setdefault(day, []).append(hashlib.sha256(encoded).digest())
    return {day: hashlib.sha256(b''.join(sorted(values))).hexdigest() for day, values in daily.items()}


def background_plan(db, source, sources, query, settings, columns, request):
    daily_process_a4.check_source(db, source, request)
    through = request['through']
    dataset = judgment_calendar.dataset(db, source, columns['判定时间'])
    records = [row for row in dataset[1] if row['date'] <= through]
    defects = day_fingerprints(records, through)
    span = (min(defects), through) if defects else None
    _, matched = daily_report_builder.judgment_scope(
        db, source, query, span, records, columns, settings['reportBuilder'], judgment_rows=records)
    days = sorted(day for day, rows in matched.items() if any(row['quantity'] > 0 for row in rows))
    capacity = {}
    if settings.get('includeRate'):
        if settings.get('productionMode', 'bound') == 'manual':
            from . import manual_production
            capacity = day_fingerprints(manual_production.rows(settings.get('manualProduction', [])), through)
        else:
            production = sources.get(settings.get('productionId'))
            if production:
                capacity = day_fingerprints(store.load_rows(db, production), through)
    chart_sources = {spec.get('productionId') for spec in request.get('workbenchCharts', [])
                     if spec['query'].get('metric') == 'rate'}
    chart_capacity = day_fingerprints(
        ({**row, 'chartSource': source_id} for source_id in chart_sources if source_id in sources
         for row in store.load_rows(db, sources[source_id])), through)
    return {'days': days, 'defects': defects, 'production': capacity, 'workbenchProduction': chart_capacity}


def selected_days(query):
    try:
        start = date.fromisoformat(query['start'])
        end = date.fromisoformat(query['end'])
        if (query['range'] != 'custom' or start.isoformat() != query['start'] or
                end.isoformat() != query['end'] or not 0 <= (end - start).days < MAX_DAYS):
            raise ValueError()
    except (KeyError, TypeError, ValueError):
        raise ValueError(f'请选择有效的开始和结束日期，一次最多导出 {MAX_DAYS} 个业务日。') from None
    return [(start + timedelta(days=index)).isoformat() for index in range((end - start).days + 1)]


def run(db, source, sources, query, settings, columns, request):
    daily_process_a4.check_source(db, source, request)
    days = selected_days(query)
    dataset = judgment_calendar.dataset(db, source, columns['判定时间'])
    _, span, base, _ = analysis.core(db, source, query, dataset=dataset)
    _, matched = daily_report_builder.judgment_scope(
        db, source, query, span, base, columns, settings['reportBuilder'], judgment_rows=base)
    reports, skipped = [], []
    known = set(dataset[0]['dates'])
    for day in days:
        rows = matched[day]
        if any(row['quantity'] > 0 for row in rows):
            reports.append({'date': day, 'filename': f'常用工序日报_{day}.xlsx', 'recordCount': len(rows),
                            'weekStart': analysis.bucket(day, 'week'), 'weekEnd': day})
        else:
            reason = ('没有符合当前筛选和常用工序规则的不良记录' if day in known else
                      '没有已导入的有效判定时间记录')
            skipped.append({'date': day, 'reason': reason})

    result = {'reports': reports, 'skipped': skipped, 'recordCount': sum(r['recordCount'] for r in reports)}
    if request['action'] == 'previewDailyReports' or not reports:
        return result

    def write_day(report, path):
        day = report['date']
        day_query = {**query, 'start': day, 'end': day}
        rate_query = {**day_query, 'start': report['weekStart']}
        from . import workbench_chart_sheet
        panels = workbench_chart_sheet.prepare(db, source, sources, request, (day, day), columns, dataset=dataset)
        workbook = daily_template_report.export_native(
            db, source, sources, day_query, settings, (day, day),
            [row for row in base if row['date'] == day], matched[day], columns,
            template=None, output=path, dataset=dataset, rate_query=rate_query, date_projected=True,
            workbench_charts=panels)
        report['recordCount'] = workbook['recordCount']

    output = Path(request['output'])
    if request['action'] == 'backgroundDailyWorkbook':
        if len(days) != 1 or output.suffix.lower() != '.xlsx':
            raise ValueError('后台任务每次生成一个判定业务日的 Excel。')
        write_day(reports[0], output)
        daily_process_a4.check_source(db, source, request)
        return result
    if output.suffix.lower() != '.zip':
        raise ValueError('请将逐日日报保存为 ZIP。')
    with TemporaryDirectory(prefix='daily-reports-', dir=output.parent) as folder:
        temporary = Path(folder)
        staged = temporary / output.name
        # The individual workbooks are already compressed. Remove each copy
        # after adding it so the batch needs only one workbook of extra space.
        with ZipFile(staged, 'x') as archive:
            for report in reports:
                day_path = temporary / report['filename']
                write_day(report, day_path)
                archive.write(day_path, report['filename'])
                day_path.unlink()
        daily_process_a4.check_source(db, source, request)
        staged.replace(output)
    return {**result, 'fileName': output.name, 'recordCount': sum(r['recordCount'] for r in reports)}

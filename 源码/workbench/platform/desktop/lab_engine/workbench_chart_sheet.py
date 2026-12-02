"""Append native Excel charts from the workbench panel queries, preserving existing report parts."""
from xml.etree import ElementTree as ET
from math import ceil

from openpyxl.chart import BarChart, LineChart, PieChart
from openpyxl.chart.data_source import AxDataSource, NumData, NumDataSource, NumRef, NumVal, StrData, StrRef, StrVal
from openpyxl.chart.label import DataLabelList
from openpyxl.chart.series import Series
from openpyxl.utils import quote_sheetname
from openpyxl.xml.functions import tostring

from . import analysis, judgment_calendar, original_report as native, rate_report, responsibility_fields, station
from .quick_report import OPERATORS, ROLE_LABELS


SHEET = '工作台图表'
PERIODS = {'day': '每日', 'week': '每周', 'month': '每月'}
METRICS = {'quantity': '不良数量', 'rate': '不良率', 'rows': '记录条数'}


def describe(rule, names):
    values = rule.get('values', [])
    visible = '、'.join(v or '（空白）' for v in values[:8])
    if len(visible) > 400:
        visible = visible[:400] + '…'
    if len(values) > 8:
        visible += f' 等 {len(values)} 项'
    return ' '.join(filter(None, (names.get(rule['field'], rule['field']), OPERATORS[rule['op']], visible,
                                  '（区分大小写）' if rule.get('caseSensitive') else '')))


def prepare(db, source, sources, request, span, template_map, *, dataset=None):
    definitions = request.get('workbenchCharts', [])
    if not definitions:
        return []
    config = request['config']
    chart_map = request.get('templateMap') or judgment_calendar.saved_map(config, source) or template_map
    clock = judgment_calendar.column(source, chart_map)
    if dataset is None or clock != judgment_calendar.column(source, template_map):
        dataset = judgment_calendar.optional_dataset(db, source, chart_map)
    fields = responsibility_fields.resolve(source, config, chart_map)
    names = {**ROLE_LABELS, **station.LABELS, **{c['id']: c['label'] for c in source['columns']}}
    panels = []
    for spec in definitions:
        title = spec['title'] or '工作台图表'
        q = {**spec['query'], 'range': 'custom', 'start': span[0], 'end': span[1]}
        scoped = analysis.with_report_scope(source, q, config, chart_map)
        try:
            data = analysis.analyze(db, scoped, sources.get(spec.get('productionId')), q, spec['period'],
                                    dataset=dataset, responsibility=fields, include_panel_trend=True)
        except ValueError as exc:
            raise ValueError(f'工作台图表「{title}」：{exc}') from exc
        trend = spec['kind'] == 'trend'
        dimension = q.get('dimension', 'employee')
        label = data.get('grouping', {}).get('label', '工序') if dimension == 'process' else names.get(dimension, dimension)
        points = data.get('panelTrend', data.get('trend', [])) if trend else data.get('points', [])
        metric = q.get('metric', 'quantity')
        rules = [describe(rule, names) for rule in q.get('filters', [])]
        if q.get('useUsualRules'):
            rules.append('应用常用工序与判定原因配对规则')
        empty_reason = data.get('message') or ('当前筛选没有匹配记录' if not data.get('recordCount') else '')
        panels.append({'title': title, 'period': PERIODS[spec['period']], 'span': span,
                       'calendar': judgment_calendar.DATE_LABEL if dataset is not None else '来源业务日期',
                       'type': 'line' if trend else q.get('chartType', 'bar'), 'trend': trend, 'metric': metric,
                       'label': '业务日期 / 周期' if trend else label, 'rules': rules,
                       'metricLabel': data.get('metricLabel', '不良数量') if metric == 'quantity' else METRICS[metric],
                       'recordCount': data.get('recordCount', 0), 'emptyReason': empty_reason,
                       'points': [{**p, 'label': '未填写' + label if not trend and not p.get('other')
                                   and not str(p.get('key', '')).strip() else p['label']} for p in points]})
    return panels


def chart_part(panel, sheet, first, points):
    kind, metric = panel['type'], panel['metric']
    if kind == 'line':
        chart = LineChart()
        chart.display_blanks = 'span' if panel['trend'] else 'gap'
    elif kind == 'pie':
        chart = PieChart()
    else:
        chart = BarChart()
        chart.type = 'bar' if kind == 'bar' else 'col'
        chart.grouping = 'clustered'
    chart.title = native.office_text(panel['title'])
    if kind == 'pie':
        chart.legend.position = 'b'
    else:
        chart.legend = None
    chart.style = 10
    series = Series()
    if kind == 'line':
        series.marker.symbol = 'circle'
        series.marker.size = 5
    last = first + len(points) - 1
    name = quote_sheetname(sheet)
    labels = [StrVal(idx=i, v=native.office_text(p['label'])) for i, p in enumerate(points)]
    series.cat = AxDataSource(strRef=StrRef(f=f'{name}!$A${first}:$A${last}',
        strCache=StrData(ptCount=len(points), pt=labels)))
    number_format = '0.00%' if metric == 'rate' else 'General'
    values = [NumVal(idx=i, v=p[metric]) for i, p in enumerate(points) if p[metric] is not None]
    series.val = NumDataSource(numRef=NumRef(f=f'{name}!$B${first}:$B${last}',
        numCache=NumData(formatCode=number_format, ptCount=len(points), pt=values)))
    chart.series.append(series)
    if kind != 'pie':
        chart.y_axis.numFmt = number_format
    if kind == 'bar':
        chart.x_axis.scaling.orientation = 'maxMin'
        chart.y_axis.crosses = 'max'
    chart.dataLabels = DataLabelList()
    chart.dataLabels.showVal = True
    chart.dataLabels.showSerName = chart.dataLabels.showCatName = chart.dataLabels.showLegendKey = False
    if kind == 'pie':
        chart.dataLabels.showPercent = True
    chart.dataLabels.numFmt = number_format
    return tostring(chart._write())


def append(payload, panels, sheets):
    if not panels:
        return payload
    bundle = rate_report.RateWorkbook(payload, SHEET)
    formats = rate_report.styles(bundle.parts, wrap_text=True, number_format=0)
    sheet = ET.Element(native.tag(native.X, 'worksheet'))
    def add(parent, element, **attrs):
        return native.add(parent, native.X, element, **attrs)
    add(add(sheet, 'sheetPr'), 'pageSetUpPr', fitToPage='1')
    add(add(sheet, 'sheetViews'), 'sheetView', workbookViewId='0', showGridLines='0')
    add(sheet, 'sheetFormatPr', defaultRowHeight='15')
    columns = add(sheet, 'cols')
    for low, high, width in [(1, 1, 31), (2, 3, 14), (4, 4, 42), (5, 5, 2), (6, 14, 9)]:
        add(columns, 'col', min=low, max=high, width=width, customWidth='1')
    data = add(sheet, 'sheetData')
    charts, merges = [], []
    row = 1
    for panel in panels:
        def wide(value, style):
            nonlocal row
            native.write_row(data, row, [value], [str(formats[style])], '25' if style == 'title' else '17')
            merges.append(f'A{row}:N{row}')
            row += 1
        wide(panel['title'], 'title')
        start, end = panel['span']
        wide(f"{start} 至 {end}　{panel['calendar']}　{panel['period']}工作台筛选　匹配 {panel['recordCount']:,} 条", 'note')
        for rule in panel['rules'] or ['全部']:
            text = '筛选　' + rule
            for offset in range(0, len(text), 77):
                wide(text[offset:offset + 77], 'text')
        native.write_row(data, row, [panel['label'], panel['metricLabel'], '记录条数', '说明'],
                         [str(formats['heading'])] * 4, '20')
        row += 1
        first = row
        metric, points = panel['metric'], panel['points']
        for point in points:
            note = point.get('rateReason', '') if metric == 'rate' and point[metric] is None else ''
            if not note and point.get('coverage') == 0:
                note = '该时段缺少已导入数据'
            lines = max(1, ceil(rate_report.rate_label_width(point['label']) / 30),
                        ceil(rate_report.rate_label_width(note) / 40))
            native.write_row(data, row, [point['label'], point[metric], point.get('rows'), note],
                             [str(formats[k]) for k in ('text', 'rate' if metric == 'rate' else 'number',
                                                         'number', 'text')], str(min(409, lines * 16)))
            row += 1
        # On-screen ranked bars put the Top-N remainder beneath the chart.
        plotted = points[:-1] if panel['type'] == 'bar' and len(points) > 1 and points[-1].get('other') else points
        if any(point[metric] is not None for point in plotted):
            part = rate_report.unique_part(bundle.parts, 'xl/charts', 'workbenchPanel')
            bundle.parts[part] = chart_part(panel, bundle.name, first, plotted)
            height = max(12, min(32, len(plotted) + 4))
            charts.append((f'rId{len(charts)+1}', part, (5, first - 2, 14, first + height - 2)))
            row = max(row, first + height)
        elif not points:
            wide(panel['emptyReason'] or '当前筛选没有匹配记录', 'note')
        row += 1
    merge = add(sheet, 'mergeCells', count=len(merges))
    for ref in merges:
        add(merge, 'mergeCell', ref=ref)
    add(sheet, 'pageMargins', left='0.25', right='0.25', top='0.3', bottom='0.3', header='0.1', footer='0.1')
    add(sheet, 'pageSetup', paperSize='9', orientation='landscape', fitToWidth='1', fitToHeight='0')
    sheets.append(bundle.name)
    return bundle.serialize(sheet, charts, f'$A$1:$N${row-1}')

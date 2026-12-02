"""The no-template workbook uses one filtered BI scope and verified production."""

import csv
import json
from contextlib import closing
from io import BytesIO
import os
from pathlib import Path
import sys
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import openpyxl
from openpyxl.utils.cell import column_index_from_string, range_boundaries

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import daily_template_report, original_report as native, service, store, tabular


DAY = '2026-11-10'
MONDAY = '2026-11-09'
CUT, CUT_ZERO, TUBE, PACK = 'CN-MPO-剪线', 'CN-LC-剪线', 'CN-MPO-装管-A', 'CN-MPO-包装'
MATERIAL, REVERSE, PIN, OTHER = 'CN_物料少穿/多穿', 'CN_MPO_装管反', 'CN_LC_PIN孔堵', 'CN_MPO_其他'
DETAILS = (
    ('T-0001', '2026-11-10 07:00:00', CUT, TUBE, '测试甲', MATERIAL, 5),
    ('T-0002', '2026-11-11 06:59:59', TUBE, CUT, '测试乙', REVERSE, 7),
    ('T-0003', '2026-11-10 13:00:00', PACK, TUBE, '测试甲', MATERIAL, 49),
    ('T-0004', '2026-11-11 07:00:00', CUT, TUBE, '测试乙', MATERIAL, 31),
    ('T-0005', '2026-11-10 17:00:00', TUBE, CUT, '测试甲', MATERIAL, 11),
    ('T-0006', '2026-11-10 21:00:00', CUT_ZERO, TUBE, '测试乙', REVERSE, 19),
    ('T-0007', '2026-11-10 17:30:00', TUBE, CUT, '测试甲', PIN, 23),
    ('T-0008', '2026-11-10 18:30:00', 'CN-MPO-装管返修', TUBE, '测试乙', REVERSE, 29),
    ('T-0009', '2026-11-10 23:00:00', TUBE, CUT, '测试甲', OTHER, 37),
)
SHIFTS = (
    (DAY, CUT, '白班', 70), (DAY, CUT, '晚班', 30),
    (DAY, TUBE, '白班', 80), (DAY, TUBE, '晚班', 120),
    (DAY, CUT_ZERO, '白班', 55), (DAY, CUT_ZERO, '晚班', 45),
    (DAY, PACK, '白班', 45), (DAY, PACK, '晚班', 55),
)
TOTAL = (DAY, '总产量', '全天', 700)
CHART_NS = {'c': native.C, 'a': native.A}


def rates_scope(sheet, label, day_column='B'):
    column = column_index_from_string(day_column)
    if label == '总不良率':
        first = 1
    else:
        first = next(cell.row for cell in sheet['A'] if str(cell.value).replace('\n', '') == label)
        column += 1
    return tuple(sheet.cell(first + offset, column).value for offset in (2, 1, 3))


def process_rate(sheet, day=DAY):
    row = next(cell.row for cell in sheet['A'] if cell.value == day)
    return tuple(sheet.cell(row, column).value for column in range(2, 6))


def process_charts(spreadsheet, name):
    with ZipFile(spreadsheet) as archive:
        sheet = native.template_sheet_parts(archive)[name]
        drawing = native.one_part(native.part_links(archive, sheet), 'drawing', name)
        return [native.read(archive, part) for part in native.drawing_charts(archive, drawing, name).values()]

 
def comparison_origin(sheet):
    reference = sheet['L1'].hyperlink.location.rsplit('!', 1)[1]
    column, row, _, _ = range_boundaries(reference)
    return row, column


class CombinedDailyReport(unittest.TestCase):
    def setUp(self):
        self.directory = TemporaryDirectory(dir=os.environ.get('PLATFORM_TEST_ROOT'))
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.db = store.connect(self.root / 'analysis.sqlite')
        self.addCleanup(self.db.close)
        self.defects = self.make_source(
            'defects', '隔离不良记录',
            ('容器号', '判定时间', '责任工序', '报告工序', '责任人', '判定原因', '数量'), DETAILS,
            {'serial': '容器号', 'date': '判定时间', 'process': '报告工序',
             'employee': '责任人', 'defect': '判定原因', 'quantity': '数量'})
        ids = {column['label']: column['id'] for column in self.defects['columns']}
        self.calendar = {
            'mode': 'check-time', 'timeColumn': ids['判定时间'], 'dateBasis': 'mapped',
            'dayStart': '07:00', 'dayEnd': '18:59', 'nightStart': '19:00', 'nightEnd': '06:59',
            'dayLabel': '白班', 'nightLabel': '晚班',
        }
        self.defects['cutoff'] = 7
        self.defects['coverage'] = 'daily_complete'
        self.assertEqual(store.import_files(self.db, {**self.defects, 'calendar': self.calendar})['errors'], 0)
        self.query = {'range': 'custom', 'start': DAY, 'end': DAY, 'filters': [
            {'field': ids['责任工序'], 'op': 'in', 'values': [CUT, CUT_ZERO, TUBE, PACK, 'CN-MPO-装管返修']},
            {'field': ids['判定原因'], 'op': 'in', 'values': [MATERIAL, REVERSE, PIN]},
        ]}

    def make_source(self, kind, name, headers, rows, mapping):
        folder = self.root / kind
        folder.mkdir()
        file = folder / 'data.csv'
        with file.open('w', encoding='utf-8-sig', newline='') as handle:
            csv.writer(handle).writerows([headers, *rows])
        source = {'id': kind, 'name': name, 'kind': kind, 'folder': str(folder), 'confirmed': True,
                  'sheet': '', 'headerRow': 0, 'cutoff': 0, 'dateFormat': 'ymd', 'unit': 'units',
                  'coverage': 'rows', 'dateFromFilename': False, 'uniqueColumns': [], 'updateMode': 'replace_dates'}
        source.update({key: value for key, value in tabular.inspect(file, source).items()
                       if key in {'sheet', 'headerRow', 'schema', 'columns', 'mapping'}})
        ids = {column['label']: column['id'] for column in source['columns']}
        source['mapping'] = {key: ids[value] for key, value in mapping.items()}
        return source

    def add_defect(self, *rows):
        file = self.root / 'defects' / 'data.csv'
        with file.open('a', encoding='utf-8', newline='') as handle:
            csv.writer(handle).writerows(rows)
        self.assertEqual(store.import_files(self.db, {**self.defects, 'calendar': self.calendar})['errors'], 0)

    def export(self, production_rows, *, manual=None, rules=None, excluded=(), picks=(TUBE,), overall=None, usual=False,
               include_rate=True, week_for=None, total_processes=(), production_mappings=(), period='day'):
        sources = [self.defects]
        binding = {}
        if production_rows is not None:
            production = self.make_source('production', '演示产量（虚构）',
                ('日期', '工序', '班次', '产量'), production_rows,
                {'date': '日期', 'process': '工序', 'shift': '班次', 'quantity': '产量'})
            self.assertEqual(store.import_files(self.db, production)['errors'], 0)
            sources.append(production)
            binding['productionId'] = production['id']
        settings = {'reasonGroups': [{'name': '物料穿错-穿反', 'reasons': [MATERIAL]},
                                     {'name': '装管反', 'reasons': [REVERSE]},
                                     {'name': 'PIN堵', 'reasons': [PIN]}]}
        if rules is not None:
            settings['usualProcessRules'] = rules
        if excluded:
            settings['excludedProcessKeywords'] = list(excluded)
        if manual is not None:
            settings.update(productionMode='manual', manualProduction=manual)
        if total_processes:
            settings['totalProductionProcesses'] = list(total_processes)
        if production_mappings:
            settings['productionProcessMappings'] = list(production_mappings)
        self.output = self.root / '异常品筛选日报.xlsx'
        request = {
            'sourceId': 'defects', 'period': period, **binding,
            'revision': store.revision(self.db), 'query': self.query,
            'config': {'sources': sources, 'dailyReports': {'defects': settings}},
            'calendar': {'sources': {'defects': self.calendar}},
        }
        if usual:
            settings.update(fiveProcessPreset=True, includeRate=include_rate, **binding)
            if include_rate:
                self.preview = service.handle(self.db, {**request, 'action': 'previewDailyRate'})
                self.suggestions = service.handle(self.db, {**request, 'action': 'dailyProductionCohorts'})
        else:
            request['combinedDaily'] = {'date': week_for or DAY, 'processValues': list(picks)}
            if week_for:
                request['combinedDaily']['weekToDate'] = True
            if overall is not None:
                request['combinedDaily']['totalProduction'] = overall
        return service.handle(self.db, {**request, 'action': 'exportOriginalReport', 'output': str(self.output)})

    def test_calendar_month_groups_people_and_keeps_each_rate_curve_whole(self):
        self.query.update(start='2026-11-01', end='2026-11-30')
        employee = next(col['id'] for col in self.defects['columns'] if col['label'] == '责任人')
        quantity = self.defects['mapping']['quantity']
        rules = [{'id': 'selected', 'label': '乙的装管反', 'processKeywords': [], 'reasonKeywords': ['装管反'],
                  'filters': [{'field': employee, 'op': 'contains', 'values': ['乙']},
                              {'field': quantity, 'op': 'gte', 'values': ['2']},
                              {'field': self.query['filters'][0]['field'], 'op': 'notContains', 'values': ['剪线']}]}]
        self.add_defect(('LATE', '2026-11-29 08:00:00', TUBE, CUT, '测试乙', REVERSE, 3))
        result = self.export([*SHIFTS, TOTAL], rules=rules, excluded=['返修'], usual=True, period='month')
        self.assertEqual(result['recordCount'], 2)
        book = openpyxl.load_workbook(self.output, data_only=True)
        self.addCleanup(book.close)
        self.assertIn('月工序失效人员', book.sheetnames)
        self.assertNotIn('每日工序失效人员', book.sheetnames)
        self.assertNotIn('工序-剪线', book.sheetnames)
        sheet = book['工序-装管']
        self.assertEqual(process_rate(sheet)[0], 7)
        self.assertEqual(process_rate(sheet, '2026-11-29')[0], 3)
        self.assertIn('2026-11-01', sheet['A2'].value)
        self.assertIn('10', str(sheet['C4'].value) + str(sheet['B4'].value) + str(sheet['D4'].value))
        self.assertIn('全员统计', book.sheetnames)
        trends = {}
        for label in ('总表', '不良率', '工序-装管'):
            lines = [chart for chart in process_charts(self.output, label)
                     if chart.find('.//c:lineChart', CHART_NS) is not None]
            self.assertEqual(len(lines), 2 if label == '总表' else 1)
            for chart in lines:
                date_count = chart.find('.//c:ser/c:cat//c:ptCount', CHART_NS)
                self.assertEqual(date_count.get('val'), '30')
                axis = chart.find('.//c:catAx', CHART_NS)
                body = axis.find('c:txPr/a:bodyPr', CHART_NS)
                if label == '总表':
                    font = axis.find('c:txPr/a:p/a:pPr/a:defRPr', CHART_NS)
                    self.assertLessEqual(int(font.get('sz')), 1200)
                self.assertEqual((body.get('vert'), body.get('rot'), body.get('wrap')), ('horz', '0', 'none'))
                self.assertEqual(axis.find('c:tickLblSkip', CHART_NS).get('val'), '1')
                self.assertEqual(axis.find('c:tickMarkSkip', CHART_NS).get('val'), '1')
                categories = chart.find('.//c:ser/c:cat/c:strRef', CHART_NS)
                expected = [f'11/{day}' for day in range(1, 31)]
                self.assertEqual([p.text for p in categories.findall('.//c:pt/c:v', CHART_NS)], expected)
                ref_sheet, ref_range = categories.findtext('c:f', namespaces=CHART_NS).split('!')
                cells, = book[ref_sheet.strip("'")][ref_range]
                self.assertEqual([cell.value for cell in cells], expected)
            trends[label] = {chart.findtext('.//c:ser/c:val//c:f', namespaces=CHART_NS) for chart in lines}
        self.assertEqual(trends['总表'], trends['不良率'] | trends['工序-装管'])

    def test_week_rate_matrix_keeps_original_reasons_under_each_saved_process(self):
        self.query.update(start=MONDAY, end='2026-11-15')
        extra = 'CN_穿错物料/物料穿反'
        self.query['filters'][1]['values'].append(extra)
        self.add_defect(('ALIAS', '2026-11-10 09:00:00', CUT, PACK, '测试甲', extra, 2))
        rules = [
            {'id': 'cut', 'label': '自选剪线', 'processKeywords': ['剪线'],
             'reasonKeywords': ['少穿', '穿错物料']},
            {'id': 'tube', 'label': '自选装管', 'processKeywords': ['装管'],
             'reasonKeywords': ['少穿', '装管反']},
        ]
        self.export([*SHIFTS, TOTAL], rules=rules, excluded=['返修'], usual=True, period='week')
        book = openpyxl.load_workbook(self.output, data_only=True)
        self.addCleanup(book.close)
        sheet = book['不良率']
        self.assertEqual((sheet['A1'].value, sheet['D1'].value.date().isoformat()), ('责任工序', DAY))
        self.assertEqual(sheet['D3'].value, 25)
        current, matrices = None, {}
        for process, reason, monday, tuesday, *_ in sheet.values:
            if process == '趋势日期':
                break
            if process in ('剪\n线', '装\n管'):
                current = matrices.setdefault(process.replace('\n', ''), {})
            if current is not None and reason and reason != '项目 / 判定原因':
                current[reason] = tuesday
                self.assertIsNone(monday)
        self.assertEqual({k: v for k, v in matrices['剪线'].items() if k not in ('产量', '不良数', '不良率')},
                         {'物料少穿/多穿': 5, '穿错物料/物料穿反': 2})
        self.assertEqual({k: v for k, v in matrices['装管'].items() if k not in ('产量', '不良数', '不良率')},
                         {'物料少穿/多穿': 11, 'MPO_装管反': 7})
        self.assertEqual((matrices['剪线']['不良数'], matrices['装管']['不良数']), (7, 18))
        self.assertEqual(len(sheet._charts), 1)

    def test_missing_report_day_suggests_saturday_without_selecting_it_and_exports_chosen_week(self):
        saturday = '2026-11-28'
        self.add_defect(
            ('MON', '2026-11-23 07:00:00', CUT, TUBE, '周一员工', MATERIAL, 2),
            ('SAT', '2026-11-29 06:59:59', TUBE, CUT, '周六员工', REVERSE, 4),
            ('OTHER', '2026-11-29 07:00:00', PACK, TUBE, '其他', MATERIAL, 10),
            ('EMPTY', '2026-11-29 14:20:00', TUBE, CUT, '待判', '', 1),
            ('ZERO', '2026-11-29 10:00:00', TUBE, CUT, '已核对', REVERSE, 0),
            ('FUTURE', '2026-12-02 08:00:00', TUBE, CUT, '未来', REVERSE, 99),
        )
        request = {'action': 'resolveDailyReportDate', 'sourceId': 'defects', 'revision': store.revision(self.db),
                   'query': self.query, 'anchor': '2026-12-01', 'calendar': {'sources': {'defects': self.calendar}},
                   'config': {'sources': [self.defects], 'dailyReports': {'defects': {'fiveProcessPreset': True}}}}
        for scope in ('daily', 'combined', 'usualA4'):
            with self.subTest(scope=scope):
                result = service.handle(self.db, {**request, 'reportScope': scope})
                self.assertEqual(result, {'requestedDate': '2026-12-01', 'date': None, 'suggestedDate': saturday,
                                          'weekStart': None, 'weekEnd': None, 'recordCount': 0})
                confirmed = service.handle(self.db, {**request, 'reportScope': scope, 'anchor': saturday})
                self.assertEqual(confirmed, {'requestedDate': saturday, 'date': saturday, 'suggestedDate': None,
                                             'weekStart': '2026-11-23', 'weekEnd': saturday, 'recordCount': 1})
                zero_day = service.handle(self.db, {**request, 'reportScope': scope, 'anchor': '2026-11-29'})
                self.assertEqual((zero_day['date'], zero_day['recordCount'], zero_day['suggestedDate']),
                                 ('2026-11-29', 1, None))
        # Plain A4 correctly includes a packaging row that the paired report excludes.
        self.assertEqual(service.handle(self.db, {**request, 'reportScope': 'a4'})['suggestedDate'], '2026-11-29')
        result = service.handle(self.db, {**request, 'reportScope': 'daily', 'anchor': '2025-01-01'})
        self.assertEqual((result['date'], result['suggestedDate'], result['weekStart'], result['recordCount']),
                         (None, None, None, 0))
        self.query.update(start=saturday, end=saturday)
        sums = [{'date': '2026-11-23', 'quantity': 100}, {'date': saturday, 'quantity': 200}]
        result = self.export(None, week_for=saturday, overall=sums)
        self.assertEqual((result['day'], result['recordCount'], result['quantity']), (saturday, 1, 4))
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.addCleanup(book.close)
        self.assertEqual(book['总表']['A2'].value, 'SAT')
        rate = book['不良率']
        self.assertEqual([rate.cell(1, i).value.date().isoformat() for i in range(2, 8)],
                         ['2026-11-' + str(i) for i in range(23, 29)])
        self.assertEqual(rates_scope(rate, '总不良率', 'B'), (2, 100, .02))
        self.assertEqual(rates_scope(rate, '总不良率', 'G'), (4, 200, .02))
        self.assertIsNone(rate['C4'].value)
        columns = rate._charts[0].series[0].val.numRef.f.split('!')[-1]
        x1, y1, x2, y2 = range_boundaries(columns)
        self.assertEqual((x1, x2, y1), (2, 7, y2))
        self.assertEqual([rate.cell(y1, i).value for i in range(x1, x2 + 1)],
                         [.02, '#N/A', '#N/A', '#N/A', '#N/A', .02])

    def test_csv_daily_files_share_a_binding_but_excel_requires_the_configured_worksheet(self):
        folder = self.root / 'defects'
        original = folder / 'data.csv'
        renamed = folder / 'daily_20261112.csv'
        with original.open(encoding='utf-8-sig', newline='') as source, renamed.open(
                'w', encoding='utf-8-sig', newline='') as dest:
            csv.writer(dest).writerows([next(csv.reader(source)), (
                'NEW', '2026-11-12 08:00:00', CUT, TUBE, '测试', MATERIAL, 17)])
        binding = {**self.defects, 'calendar': self.calendar}
        result = store.import_files(self.db, binding, [renamed.name])
        self.assertEqual((result['importedRows'], result['errors']), (1, 0), result)
        with closing(openpyxl.Workbook()) as book:
            book.active.title = '另一张表'
            wrong = folder / 'wrong.xlsx'
            book.save(wrong)
        with self.assertRaisesRegex(ValueError, '工作表'):
            tabular.read_records(wrong, binding)
        renamed.write_text('different,header\n1,2\n', encoding='utf-8-sig')
        with self.assertRaisesRegex(ValueError, '表头结构'):
            tabular.read_records(renamed, binding)

    def test_background_plans_only_finished_judgment_days_and_exports_the_manual_workbook(self):
        source_id = self.defects['id']
        settings = {'includeRate': True, 'productionMode': 'manual', 'manualProduction': [
            {'date': DAY, 'process': '总产量', 'shift': '全天', 'quantity': 1200}]}
        request = {'sourceId': source_id, 'revision': store.revision(self.db),
                   'config': {'sources': [self.defects], 'dailyReports': {source_id: settings}},
                   'calendar': {'sources': {source_id: self.calendar}}, 'query': self.query}
        plan = service.handle(self.db, {**request, 'action': 'backgroundDailyPlan', 'through': DAY})
        self.assertEqual(plan['days'], [DAY])
        self.assertIn(DAY, plan['production'])
        self.assertNotIn('2026-11-11', plan['defects'])
        direct = self.root / '后台.xlsx'
        generated = service.handle(self.db, {**request, 'action': 'backgroundDailyWorkbook', 'output': str(direct)})
        zipped = self.root / '导出.zip'
        manual = service.handle(self.db, {**request, 'action': 'exportDailyReports', 'output': str(zipped)})
        self.assertEqual(manual['reports'], generated['reports'])
        with ZipFile(zipped) as archive, closing(openpyxl.load_workbook(direct)) as live, closing(
                openpyxl.load_workbook(BytesIO(archive.read(manual['reports'][0]['filename'])))) as reference:
            self.assertEqual(live.sheetnames, reference.sheetnames)
            for sheet in live:
                self.assertEqual(list(sheet.values), list(reference[sheet.title].values))

    def test_worker_exports_panel_queries_per_day_and_preserves_original_report(self):
        ids = {c['label']: c['id'] for c in self.defects['columns']}
        def chart(name, process, reasons, kind='chart', metric='quantity'):
            filters = [{'field': ids['责任工序'], 'op': 'contains', 'values': [process]},
                       {'field': ids['责任工序'], 'op': 'notContains', 'values': ['返修']},
                       {'field': ids['判定原因'], 'op': 'contains', 'values': reasons}]
            return {'id': name, 'title': name, 'kind': kind, 'scope': 'filters', 'period': 'day',
                    'productionId': '', 'query': {'range': 'custom', 'start': MONDAY, 'end': MONDAY,
                    'filters': filters, 'dimension': ids['责任人'], 'chartType': 'bar', 'metric': metric}}
        cut = chart('剪线穿料', '剪线', ['物料', '芯断'])
        tube = chart('装管反向', '装管', ['装管反'], 'trend')
        missing_rate = chart('装管不良率', '装管', ['装管反'], 'trend', 'rate')
        charts = [cut, tube, missing_rate]
        request = {'sourceId': self.defects['id'], 'revision': store.revision(self.db),
                   'config': {'sources': [self.defects], 'dailyReports': {'defects': {'includeRate': True}}},
                   'calendar': {'sources': {'defects': self.calendar}}, 'query': self.query,
                   'workbenchCharts': charts}
        day = self.root / '后台.xlsx'
        zipped = self.root / '逐日.zip'
        standalone = self.root / '自选工序.xlsx'
        actions = [
            {**request, 'action': 'analyze', 'period': 'day', 'query': {**c['query'], 'start': DAY, 'end': DAY}}
            for c in charts]
        actions += [
            {**request, 'action': 'backgroundDailyWorkbook', 'output': str(day)},
            {**request, 'action': 'exportDailyReports', 'query': {**self.query, 'end': '2026-11-11'},
             'output': str(zipped)},
            {**request, 'action': 'exportOriginalReport', 'dailyA4': {'date': DAY, 'processValues': [TUBE]},
             'workbenchCharts': [cut], 'output': str(standalone)},
        ]
        worker = Path(__file__).resolve().parents[1] / 'desktop/lab_worker.py'
        run = subprocess.run([sys.executable, '-I', '-B', str(worker), '--data', str(self.root / 'analysis.sqlite')],
                             input=''.join(json.dumps({'id': i, 'body': b}) + '\n' for i, b in enumerate(actions)),
                             capture_output=True, encoding='utf-8', timeout=60, check=True)
        results = [json.loads(line) for line in run.stdout.splitlines()][1:]
        self.assertEqual(len(actions), len(results))
        self.assertTrue(all(r['ok'] for r in results), results[-3:])
        cut_value = results[0]['value']['points'][0]['quantity']
        tube_value = results[1]['value']['trend'][0]['quantity']
        self.assertEqual((cut_value, tube_value), (5, 7))
        self.assertIsNone(results[2]['value']['trend'][0]['rate'])
        def values(book):
            sheet = book['工作台图表']
            return {c.title.tx.rich.p[0].r[0].t: [float(pt.v) for pt in c.series[0].val.numRef.numCache.pt]
                    for c in sheet._charts}
        with ZipFile(zipped) as archive, closing(openpyxl.load_workbook(day)) as live, closing(
                openpyxl.load_workbook(standalone)) as one:
            self.assertEqual(values(live), {'剪线穿料': [cut_value], '装管反向': [tube_value]})
            self.assertEqual(values(one), {'剪线穿料': [cut_value]})
            self.assertEqual(one[one.sheetnames[0]].page_setup.orientation, 'landscape')
            self.assertEqual(live.sheetnames[-1], '工作台图表')
            self.assertIn('不良率', live.sheetnames)
            cells = list(live['工作台图表'].values)
            self.assertTrue(any(row[0] == DAY and row[1] is None and '产量' in str(row[3]) for row in cells))
            for c in live['工作台图表']._charts:
                num = c.series[0].val.numRef
                first = num.f.split('!')[-1].split(':')[0].replace('$', '')
                self.assertEqual(live['工作台图表'][first].value, float(num.numCache.pt[0].v))
            with closing(openpyxl.load_workbook(BytesIO(archive.read('常用工序日报_' + DAY + '.xlsx')))) as manual:
                self.assertEqual(values(manual), values(live))
            with closing(openpyxl.load_workbook(BytesIO(archive.read('常用工序日报_2026-11-11.xlsx')))) as next_day:
                self.assertEqual(values(next_day), {'剪线穿料': [31], '装管反向': [0]})

    def test_panel_rate_keeps_workbench_denominator_and_tracks_its_daily_fingerprint(self):
        production = self.make_source('production', '工作台产量', ('日期', '工序', '班次', '产量'), SHIFTS,
            {'date': '日期', 'process': '工序', 'shift': '班次', 'quantity': '产量'})
        self.assertEqual(store.import_files(self.db, production)['errors'], 0)
        settings = {'productionMode': 'manual', 'manualProduction': [
            {'date': DAY, 'process': '总产量', 'shift': '全天', 'quantity': 2000}],
            'includeRate': True, 'fiveProcessPreset': True}
        config = {'sources': [self.defects, production], 'dailyReports': {'defects': settings}}
        request = {'config': config, 'calendar': {'sources': {'defects': self.calendar}}, 'sourceId': 'defects',
                   'revision': store.revision(self.db), 'query': self.query}
        q = {**self.query, 'filters': [], 'dimension': 'date', 'chartType': 'line', 'metric': 'rate'}
        chart = {'kind': 'trend', 'scope': 'page', 'id': 'rate', 'title': '每日工作台不良率',
                 'query': q, 'period': 'day', 'productionId': production['id']}
        expected = service.handle(self.db, {**request, 'action': 'analyze', 'productionId': production['id'],
                                            'period': 'day', 'query': q})['trend'][0]['rate']
        self.assertIsNotNone(expected)
        out = self.root / '单日日报.xlsx'
        config_request = {**request, 'workbenchCharts': [chart]}
        for variant in ({}, {'combinedDaily': {'date': DAY, 'processValues': [TUBE]}}):
            exported = service.handle(self.db, {**config_request, **variant, 'action': 'exportOriginalReport',
                                                'output': str(out)})
            self.assertEqual(exported['sheets'][-1], '工作台图表')
            with closing(openpyxl.load_workbook(out)) as book:
                cached = book['工作台图表']._charts[0].series[0].val.numRef.numCache.pt[0].v
                self.assertEqual(float(cached), expected)
            out.unlink()
        plan = lambda: service.handle(self.db, {**config_request, 'revision': store.revision(self.db),
                                                'action': 'backgroundDailyPlan', 'through': DAY})
        before = plan()
        with (self.root / 'production/data.csv').open('a', encoding='utf-8', newline='') as handle:
            csv.writer(handle).writerow((DAY, '装管补充', '白班', 100))
        store.import_files(self.db, production)
        after = plan()
        self.assertNotEqual(before['workbenchProduction'][DAY], after['workbenchProduction'][DAY])
        self.assertEqual(before['production'][DAY], after['production'][DAY])

    def test_batch_writes_exact_days_and_each_workbook_keeps_its_calendar_week(self):
        previous_sunday = '2026-11-15'
        next_monday = '2026-11-16'
        self.add_defect(
            ('BEFORE', MONDAY + ' 08:00:00', TUBE, CUT, '周一', REVERSE, 2),
            ('SUNDAY', next_monday + ' 06:59:59', TUBE, CUT, '节前', REVERSE, 3),
            ('MONDAY', next_monday + ' 07:00:00', TUBE, CUT, '节后', REVERSE, 4),
        )
        ids = {col['label']: col['id'] for col in self.defects['columns']}
        filters = [{'field': ids['责任工序'], 'op': 'notContains', 'values': ['返修'], 'caseSensitive': False}]
        manual_production = [{'date': day, 'process': '总产量', 'shift': '全天', 'quantity': 100}
                             for day in (MONDAY, DAY, previous_sunday, next_monday)]
        settings = {'includeRate': True, 'productionMode': 'manual', 'manualProduction': manual_production,
                    'usualProcessRules': [{'id': 'tube', 'label': '装管反',
                                           'processKeywords': ['装管', '装管返修'], 'reasonKeywords': ['装管反']}]}
        file = self.root / '日报.zip'
        request = {'action': 'exportDailyReports', 'sourceId': self.defects['id'], 'revision': store.revision(self.db),
                   'config': {'sources': [self.defects], 'dailyReports': {'defects': settings}},
                   'calendar': {'sources': {'defects': self.calendar}},
                   'query': {**self.query, 'end': next_monday, 'filters': filters}, 'output': str(file)}
        preview = service.handle(self.db, {**request, 'action': 'previewDailyReports'})
        self.assertFalse(file.exists())
        result = service.handle(self.db, request)
        expected = {'常用工序日报_' + day + '.xlsx': (row_id, dates, rate) for day, row_id, dates, rate in (
            (DAY, 'T-0002', [MONDAY, DAY], .07),
            (previous_sunday, 'SUNDAY', ['2026-11-' + str(i).zfill(2) for i in range(9, 16)], .03),
            (next_monday, 'MONDAY', [next_monday], .04),
        )}
        self.assertEqual(result['reports'], preview['reports'])
        self.assertEqual(result['recordCount'], 3)
        self.assertEqual([row['date'] for row in result['skipped']], ['2026-11-' + str(i) for i in range(11, 15)])
        self.assertIn('没有符合', result['skipped'][0]['reason'])  # An unrelated cut defect was imported.
        self.assertIn('没有已导入', result['skipped'][1]['reason'])
        with ZipFile(file) as archive:
            self.assertEqual(archive.namelist(), list(expected))
            self.assertIsNone(archive.testzip())
            for name, (row_id, dates, rate) in expected.items():
                book = openpyxl.load_workbook(BytesIO(archive.read(name)), data_only=True)
                try:
                    self.assertEqual(book['总表']['A2'].value, row_id)
                    self.assertIsNone(book['总表']['A3'].value)
                    sheet = book['不良率']
                    self.assertEqual([sheet.cell(1, i + 2).value.date().isoformat()
                                      for i in range(len(dates))], dates)
                    self.assertIsNone(sheet.cell(1, len(dates) + 2).value)
                    self.assertEqual(sheet.cell(4, len(dates) + 1).value, rate)
                finally:
                    book.close()

    def test_batch_validates_range_and_revision_and_has_no_partial_output(self):
        output = self.root / '现有交付.zip'
        output.write_bytes(b'existing')
        request = {'action': 'exportDailyReports', 'sourceId': self.defects['id'], 'revision': store.revision(self.db),
                   'config': {'sources': [self.defects]}, 'calendar': {'sources': {'defects': self.calendar}},
                   'query': {**self.query, 'end': '2026-11-11'}, 'output': str(output)}
        with self.assertRaisesRegex(ValueError, '最多导出 31'):
            service.handle(self.db, {**request, 'query': {**self.query, 'end': '2026-12-12'}})
        with self.assertRaisesRegex(ValueError, '重新查询'):
            service.handle(self.db, {**request, 'revision': request['revision'] - 1})
        empty = service.handle(self.db, {**request, 'query': {**self.query, 'start': '2026-11-22', 'end': '2026-11-23'}})
        self.assertEqual((empty['reports'], empty['recordCount']), ([], 0))
        self.assertEqual(len(empty['skipped']), 2)
        write_one = daily_template_report.export_native
        writes = 0

        def fail_second(*args, **kwargs):
            nonlocal writes
            writes += 1
            if writes == 2:
                raise OSError('second workbook failed')
            return write_one(*args, **kwargs)

        with patch.object(daily_template_report, 'export_native', side_effect=fail_second):
            with self.assertRaisesRegex(OSError, 'second workbook failed'):
                service.handle(self.db, request)
        self.assertEqual(writes, 2)
        self.assertEqual(output.read_bytes(), b'existing')
        self.assertEqual(list(self.root.glob('daily-reports-*')), [])

    def test_both_report_parts_and_overall_per_process_rate_match_filtered_details(self):
        result = self.export([*SHIFTS, TOTAL, (DAY, '总产量', '白班', 320), (DAY, '总产量', '晚班', 340)])
        self.assertEqual((result['recordCount'], result['quantity']), (2, 12))
        self.assertEqual(result['excludedRowCount'], 5)
        self.assertEqual((result['dailyA4']['recordCount'], result['dailyA4']['processCount']), (1, 1))
        self.assertEqual(result['rateReport']['production'], 700)
        self.assertEqual(result['rateReport']['overallRate'], 12 / 700)
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.assertEqual(book.sheetnames[:3], ['总表', '每日工序失效人员', '不良率'])
        self.assertEqual(set(book.sheetnames), {'总表', '每日工序失效人员', '不良率', '物料穿错-穿反',
                                               '装管反', '判定原因汇总', '工序-装管', '全员统计'})
        self.assertEqual({book['总表'][f'A{index}'].value for index in (2, 3)}, {'T-0001', 'T-0002'})
        self.assertEqual({book['总表'].cell(index, native.REASON + 1).value for index in (2, 3)},
                         {MATERIAL, REVERSE})
        self.assertEqual(book['每日工序失效人员']['A1'].value, '11月10日 装管失效人员')
        self.assertEqual((book['每日工序失效人员'].page_setup.orientation,
                          book['每日工序失效人员'].page_setup.fitToHeight), ('landscape', 1))
        rates = book['不良率']
        self.assertEqual((rates['W3'].value, rates['W4'].value), (None, None))
        self.assertEqual(rates_scope(rates, '总不良率'), (12, 700, 12 / 700))
        self.assertEqual(rates_scope(rates, '剪线'), (5, 200, .025))
        self.assertEqual(rates_scope(rates, '装管'), (7, 200, .035))
        self.assertNotIn(CUT, [cell.value for cell in rates['A']])
        self.assertEqual([cell.value for column in ('A', 'B') for cell in rates[column]].count('MPO装管反'), 2)
        self.assertEqual(result['rateReport']['chartCount'], 3)
        actual_reasons = set(book['判定原因汇总'].iter_rows(min_row=2, values_only=True))
        self.assertEqual(actual_reasons, {(CUT, '物料少穿/多穿', 5, 1), (TUBE, 'MPO_装管反', 7, 1)})
        reason_summary = book['判定原因汇总']
        self.assertEqual((reason_summary.freeze_panes, reason_summary.page_setup.orientation,
                          reason_summary.page_setup.fitToWidth), ('A2', 'landscape', 1))
        self.assertIn('$A$1:$D$3', reason_summary.print_area)
        self.assertEqual(book['总表'].freeze_panes, 'A2')
        self.assertTrue(book['总表']['A2'].alignment.wrap_text)
        book.close()

    def test_selected_chinese_processes_get_personnel_and_rate_charts(self):
        self.export([*SHIFTS, TOTAL], picks=('剪线', '装管'))
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        for process, employee, quantity, output in (('剪线', '测试甲', 5, 200), ('装管', '测试乙', 7, 200)):
            sheet = book[f'工序-{process}']
            self.assertEqual(sheet['A1'].value, f'{process}工序人员不良明细')
            self.assertEqual(sheet['A2'].value, '业务日 2026-11-10    统计区间 2026-11-10 07:00 至 2026-11-11 07:00 前')
            self.assertEqual(process_rate(sheet), (quantity, output, quantity / output, '已匹配'))
            self.assertEqual(sheet.page_setup.fitToHeight, 1)
            bars, trend = process_charts(self.output, sheet.title)
            self.assertEqual(bars.find('.//c:barChart/c:barDir', CHART_NS).get('val'), 'col')
            self.assertEqual(bars.find('.//c:barChart/c:grouping', CHART_NS).get('val'), 'clustered')
            self.assertEqual(bars.find('.//c:catAx/c:txPr//a:defRPr', CHART_NS).get('sz'), '1400')
            self.assertEqual(bars.find('.//c:barChart/c:dLbls/c:txPr//a:defRPr', CHART_NS).get('sz'), '1400')
            self.assertEqual(trend.find('.//c:dateAx/c:txPr//a:defRPr', CHART_NS).get('sz'), '1350')
            self.assertEqual([cell.text for cell in bars.findall('.//c:ser/c:cat//c:pt/c:v', CHART_NS)], [employee])
            self.assertEqual([float(cell.text) for cell in trend.findall('.//c:lineChart//c:val//c:pt/c:v', CHART_NS)],
                             [quantity / output])
            self.assertTrue(trend.findtext('.//c:lineChart//c:val//c:f', namespaces=CHART_NS).startswith(f"'{sheet.title}'!"))
        book.close()

    def test_process_matrix_uses_short_reasons_person_totals_and_explicit_zeros(self):
        rules = [
            {'id': 'reverse', 'label': '装管反', 'processKeywords': ['装管'], 'reasonKeywords': ['装管反']},
            {'id': 'pin', 'label': 'PIN孔堵', 'processKeywords': ['装管'], 'reasonKeywords': ['PIN孔堵']},
        ]
        self.export([*SHIFTS, TOTAL], rules=rules, picks=('装管',))
        book = openpyxl.load_workbook(self.output, data_only=True)
        self.addCleanup(book.close)
        sheet = book['工序-装管']
        rows = list(sheet.iter_rows(min_row=4, max_row=7, max_col=5, values_only=True))
        self.assertEqual(rows[:2], [('个人不良总数', None, 23, 7, 30),
                                    ('判定原因 / 责任人', None, '测试甲', '测试乙', '原因合计')])
        self.assertEqual({row[0]: row[2:] for row in rows[2:]},
                         {'LC_PIN孔堵': (23, 0, 23), 'MPO_装管反': (0, 7, 7)})
        self.assertTrue(all(getattr(sheet[cell].border, side).style == 'thin'
                            for cell in ('C4', 'D6', 'E7') for side in ('left', 'top', 'right', 'bottom')))
        self.assertEqual(len(sheet.print_area.split(',')), 3)
        self.assertIn('$A$1:$E$7', sheet.print_area)
        first, second, trend = process_charts(self.output, sheet.title)
        by_reason = {}
        for bars in (first, second):
            title = bars.findtext('.//c:title//a:t', namespaces=CHART_NS)
            self.assertEqual(bars.find('.//c:barChart/c:grouping', CHART_NS).get('val'), 'clustered')
            self.assertEqual(len(bars.findall('.//c:barChart/c:ser', CHART_NS)), 1)
            category = bars.findtext('.//c:ser/c:cat//c:pt/c:v', namespaces=CHART_NS)
            quantity = float(bars.findtext('.//c:ser/c:val//c:pt/c:v', namespaces=CHART_NS))
            by_reason[title] = (category, quantity)
        self.assertEqual(by_reason, {'LC_PIN孔堵': ('测试甲', 23), 'MPO_装管反': ('测试乙', 7)})
        self.assertIsNotNone(trend.find('.//c:lineChart', CHART_NS))

    def test_multipage_process_has_one_rate_on_first_chart_page_and_all_reasons(self):
        codes = [f'CN_装管异常{n}' for n in range(7)]
        self.add_defect(*[(f'SPLIT-{n}', DAY + ' 09:00:00', TUBE, CUT, '测试甲', code, n + 1)
                          for n, code in enumerate(codes)])
        self.query['filters'][1]['values'] = codes
        rules = [{'id': 'abnormal', 'label': '装管异常', 'processKeywords': ['装管'], 'reasonKeywords': ['装管异常']}]
        self.export(SHIFTS, rules=rules, picks=('装管',))
        with ZipFile(self.output) as archive:
            process = native.template_sheet_parts(archive)['工序-装管']
            drawing = native.one_part(native.part_links(archive, process), 'drawing', '工序-装管')
            chart_parts = native.drawing_charts(archive, drawing, '工序-装管')
            pages = list(native.read(archive, drawing))
            self.assertGreater(len(pages), 1)
            reasons = {}
            for index, page in enumerate(pages):
                rates = []
                for frame in page.findall('.//c:chart', CHART_NS):
                    chart = native.read(archive, chart_parts[frame.get(native.tag(native.R, 'id'))])
                    title = chart.findtext('.//c:title//a:t', namespaces=CHART_NS)
                    value = float(chart.findtext('.//c:ser/c:val//c:pt/c:v', namespaces=CHART_NS))
                    if chart.find('.//c:lineChart', CHART_NS) is not None:
                        rates.append((title, value))
                    else:
                        self.assertNotIn(title, reasons)
                        reasons[title] = value
                self.assertEqual(rates, [('装管不良率', 28 / 200)] if index == 0 else [])
            self.assertEqual(reasons, {code.removeprefix('CN_'): n + 1 for n, code in enumerate(codes)})

    def test_small_matrix_groups_share_a_print_area_and_keep_all_chart_values(self):
        self.add_defect(*((f'T-X{index}', '2026-11-10 10:00:00', CUT, TUBE, f'人员{index}', MATERIAL, 1)
                          for index in range(12)))
        self.export(None, picks=('剪线',))
        book = openpyxl.load_workbook(self.output, data_only=True)
        self.addCleanup(book.close)
        sheet = book['工序-剪线']
        headers = [cell.row for cell in sheet['A'] if cell.value == '判定原因 / 责任人']
        self.assertEqual(len(headers), 2)
        first_column = [cell.value for cell in sheet['A'] if isinstance(cell.value, str)]
        self.assertEqual(first_column.count('剪线工序人员不良明细'), 1)
        self.assertEqual(sum(value.startswith('业务日 ') for value in first_column), 1)
        self.assertEqual(sum(value.startswith('单位 ') for value in first_column), 1)
        self.assertEqual(sheet.cell(headers[1] - 2, 1).value, '人员组 2/2')
        displayed = [cell.value for row in headers for cell in sheet[row][2:11]
                     if cell.value and cell.value != '原因合计']
        self.assertEqual(set(displayed), {'测试甲', *(f'人员{index}' for index in range(12))})
        areas = [range_boundaries(area.rsplit('!', 1)[-1]) for area in sheet.print_area.split(',')]
        self.assertEqual(len(areas), 3)
        self.assertTrue(any(first == 1 and top == 1 and all(top <= row <= bottom for row in headers)
                            for first, top, _, bottom in areas))
        bars, _ = process_charts(self.output, sheet.title)
        reference = bars.findtext('.//c:ser/c:cat/c:strRef/c:f', namespaces=CHART_NS)
        category_cells = sheet[reference.split('!')[-1].replace('$', '')]
        self.assertEqual([row[0].value for row in category_cells], displayed)

    def test_chinese_group_does_not_reintroduce_a_raw_process_excluded_by_page_filter(self):
        self.query['filters'][0]['values'] = [CUT, TUBE]
        self.export([*(row for row in SHIFTS if row[1:3] != (CUT, '晚班')),
                     TOTAL, (DAY, '剪线', '白班', 200), (DAY, '剪线', '晚班', 100)], picks=('剪线', '装管'))
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.assertEqual(rates_scope(book['不良率'], '剪线'), (5, None, None))
        cut = book['工序-剪线']
        self.assertEqual(process_rate(cut)[:3], (5, None, None))
        trend = process_charts(self.output, cut.title)[1]
        self.assertEqual(trend.findall('.//c:lineChart//c:val//c:pt/c:v', CHART_NS), [])
        self.assertEqual(trend.find('.//c:valAx/c:tickLblPos', CHART_NS).get('val'), 'none')
        self.assertIsNone(trend.find('.//c:valAx/c:majorGridlines', CHART_NS))
        self.assertTrue(any(node.text.startswith('暂无有效不良率')
                            for node in trend.findall('.//c:title//a:t', CHART_NS)))
        self.assertEqual(process_rate(book['工序-装管']), (7, 200, .035, '已匹配'))
        book.close()

    def test_variants_share_one_chinese_sheet_and_do_not_double_count_production(self):
        self.add_defect(('T-0010', '2026-11-10 22:00:00', CUT_ZERO, TUBE, '测试乙', MATERIAL, 3))
        result = self.export([*SHIFTS, TOTAL, (DAY, '剪线', '白班', 200), (DAY, '剪线', '晚班', 100)],
                             picks=('剪线', CUT, CUT_ZERO))
        self.assertEqual((result['dailyA4']['recordCount'], result['dailyA4']['processCount']), (2, 1))
        self.assertEqual([name for name in result['sheets'] if name.startswith('工序-')], ['工序-剪线'])
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.addCleanup(book.close)
        cut = book['工序-剪线']
        self.assertEqual(process_rate(cut), (8, 300, 8 / 300, '已匹配'))
        bars, _ = process_charts(self.output, cut.title)
        self.assertEqual([cell.text for cell in bars.findall('.//c:ser/c:cat//c:pt/c:v', CHART_NS)],
                         ['测试甲', '测试乙'])

    def test_exclude_repair_on_original_responsible_process_in_report_preview_and_rates(self):
        rules = [{'id': 'tube', 'label': '装管反', 'processKeywords': ['装管', '装管返修'],
                  'reasonKeywords': ['装管反']}]
        self.add_defect(('T-KEEP', '2026-11-10 20:00:00', TUBE, '报告返修', '正常', REVERSE, 1),
                        ('T-SKIP', '2026-11-10 20:00:00', 'ReWork-装管', CUT, '隔离', REVERSE, 3))
        self.query['filters'] = []
        result = self.export([*SHIFTS, TOTAL, (DAY, 'CN-MPO-装管返修', '白班', 1200)],
                             rules=rules, excluded=['返修', 'rework'], usual=True)
        self.assertEqual(result['recordCount'], 2)
        self.assertEqual(self.preview['trend'][-1]['quantity'], 8)
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.addCleanup(book.close)
        self.assertEqual([s for s in book.sheetnames if s.startswith('工序-')], ['工序-装管'])
        self.assertEqual(process_rate(book['工序-装管']), (8, 200, .04, '已匹配'))

    def test_partial_family_exclusion_cannot_use_undivided_production(self):
        self.add_defect(('T-LC', '2026-11-10 22:00:00', 'CN-LC-装管', CUT, '保留员工', REVERSE, 4))
        self.query['filters'] = []
        self.export([(DAY, '装管', '白班', 50), (DAY, '装管', '晚班', 70), TOTAL],
                    excluded=['MPO'], usual=True)
        book = openpyxl.load_workbook(self.output, data_only=True)
        self.addCleanup(book.close)
        self.assertEqual(process_rate(book['工序-装管'])[:3], (4, None, None))

    def test_mixed_alphanumeric_process_keywords_preserve_3d(self):
        self.query['filters'] = []
        self.add_defect(('3D', '2026-11-10 09:00:00', 'CN-MPO-打3D-E', TUBE, '三维', REVERSE, 3),
                        ('2D', '2026-11-10 10:00:00', 'CN-MPO-打2D-E', TUBE, '二维', REVERSE, 2))
        rules = [{'id': 'three-d', 'label': '三维判定', 'processKeywords': ['打3D'], 'reasonKeywords': ['装管反']}]
        result = self.export([(DAY, '打3D', '白班', 100), (DAY, '打3D', '晚班', 50),
                              (DAY, '打2D', '白班', 900), TOTAL], rules=rules, usual=True)
        self.assertEqual(result['recordCount'], 1)
        book = openpyxl.load_workbook(self.output, data_only=True)
        self.addCleanup(book.close)
        self.assertEqual(process_rate(book['工序-打3D']), (3, 150, .02, '已匹配'))

    def test_configured_process_containing_keyword_shares_the_same_sheet(self):
        extended = 'CN-LC-返修剪线-A'
        self.add_defect(('T-0010', '2026-11-10 22:00:00', extended, TUBE, '测试乙', MATERIAL, 3))
        self.query['filters'][0]['values'].append(extended)
        rules = [{'id': 'material', 'label': '穿料',
                  'processKeywords': ['剪线', '返修剪线'], 'reasonKeywords': ['少穿多穿']}]
        result = self.export(None, picks=('剪线',), rules=rules)
        self.assertEqual((result['dailyA4']['recordCount'], result['dailyA4']['processCount']), (2, 1))
        self.assertIn('工序-剪线', result['sheets'])

    def test_one_page_brief_compares_exact_previous_day_beyond_selected_date_range(self):
        self.add_defect(
            ('T-Y1', '2026-11-10 06:59:00', TUBE, CUT, '测试乙', REVERSE, 4),
            ('T-Y2', '2026-11-09 12:00:00', TUBE, CUT, '昨日甲/0002', REVERSE, 2),
            ('T-Y3', '2026-11-09 13:00:00', TUBE, CUT, '原因排除', OTHER, 20),
        )
        result = self.export(None, picks=('装管',))
        self.assertEqual(result['recordCount'], 2)
        book = openpyxl.load_workbook(self.output, data_only=True)
        self.addCleanup(book.close)
        brief = book['工序-装管']
        self.assertEqual(brief['L1'].value, '点这里看今昨对照')
        start, column = comparison_origin(brief)
        self.assertEqual(start, 1)
        self.assertTrue(14 < column < 26)
        self.assertEqual(brief.cell(start, column).value, '装管工序不良日报')
        self.assertEqual(brief.cell(start, column).hyperlink.location, "'工序-装管'!A1")
        self.assertIn('昨日 2026-11-09', brief.cell(start + 1, column).value)
        self.assertIn('今日 7件 / 1 人', brief.cell(start + 2, column).value)
        self.assertIn('昨日 6件 / 2 人', brief.cell(start + 2, column).value)
        person_row = next(cell.row for cell in next(brief.iter_cols(min_col=column + 1, max_col=column + 1))
                          if cell.value == '测试乙')
        self.assertEqual([brief.cell(person_row, column + i).value for i in range(7)],
                         [1, '测试乙', 7, 4, 3, REVERSE[3:] + ' +3', 7])
        captions = [row[0] for row in brief.iter_rows(min_row=start, max_row=person_row, min_col=column,
                                                     max_col=column, values_only=True)]
        self.assertIn('本日不良原因（数量从高到低）  #1 MPO_装管反 ×7［增量第一］', captions)
        self.assertTrue(brief.cell(person_row, column + 4).font.bold)
        self.assertFalse(any(brief.row_dimensions[row].hidden for row in range(start, person_row + 1)))
        self.assertEqual(brief.page_setup.fitToHeight, 1)
        self.assertNotIn('日报-装管', book.sheetnames)
        self.assertEqual(len(brief.print_area.split(',')), 3)
        full = book['全员统计']
        self.assertEqual(full['C6'].value, '工序小计')
        self.assertEqual([cell.value for cell in full['D8:G8'][0]], ['0002', 0, 2, -2])
        self.assertEqual(full['H8'].value, REVERSE[3:] + ' −2')
        self.assertEqual(full['J8'].value, REVERSE[3:] + ' ×2')
        # A styled merged band can already contain blank cells. The process
        # print overlay must keep a single XML cell at each coordinate.
        with ZipFile(self.output) as workbook:
            part = native.template_sheet_parts(workbook)[brief.title]
            sheet_xml = native.read(workbook, part)
            cells = sheet_xml.findall('.//{*}sheetData/{*}row/{*}c')
            coordinates = [cell.get('r') for cell in cells]
            self.assertEqual(len(coordinates), len(set(coordinates)))
            occupied = set()
            for merged in sheet_xml.findall('./{*}mergeCells/{*}mergeCell'):
                start_col, start_row, end_col, end_row = range_boundaries(merged.get('ref'))
                block = {(row, column) for row in range(start_row, end_row + 1)
                         for column in range(start_col, end_col + 1)}
                self.assertTrue(block.isdisjoint(occupied), merged.get('ref'))
                occupied.update(block)

    def test_all_staff_is_grouped_with_independent_ranks_and_filterable_numeric_values(self):
        self.add_defect(
            ('T-S1', '2026-11-10 10:05:00', TUBE, CUT, '跨工序员工/0019', REVERSE, 4),
            ('T-S2', '2026-11-10 15:01:00', CUT, TUBE, '跨工序员工/0019', MATERIAL, 5),
            ('T-S3', '2026-11-10 17:10:00', CUT, TUBE, '同量员工/0020', MATERIAL, 3),
            ('T-P1', '2026-11-10 06:59:00', TUBE, CUT, '跨工序员工/0019', REVERSE, 2),
            ('T-P2', '2026-11-09 20:00:00', CUT_ZERO, TUBE, '昨日员工/0021', MATERIAL, 6),
        )
        self.export(None, usual=True)
        book = openpyxl.load_workbook(self.output, data_only=True)
        self.addCleanup(book.close)
        full = book['全员统计']
        self.assertIn('今日 24件 / 4 人', full['A3'].value)
        self.assertIn('昨日 8件 / 2 人', full['A3'].value)
        self.assertEqual(full.freeze_panes, 'E6')
        self.assertEqual(full.auto_filter.ref, 'A5:J13')
        rows = list(full.iter_rows(min_row=6, max_row=13, max_col=10, values_only=True))
        self.assertEqual([row for row in rows if row[2] == '工序小计'], [
            ('剪线', None, '工序小计', None, '13件', '6件', '+7件', MATERIAL[3:] + ' +7', None, None),
            ('装管', None, '工序小计', None, '11件', '2件', '+9件', REVERSE[3:] + ' +9', None, None),
        ])
        self.assertEqual([row[1] for row in rows if row[0] == '剪线' and row[1] is not None], [1, 1, 3])
        self.assertEqual([row[1] for row in rows if row[0] == '装管' and row[1] is not None], [1, 2])
        self.assertEqual([row for row in rows if row[3] == '0019'], [
            ('剪线', 1, '跨工序员工', '0019', 5, 0, 5, MATERIAL[3:] + ' +5', MATERIAL[3:] + ' ×5', '—'),
            ('装管', 2, '跨工序员工', '0019', 4, 2, 2, REVERSE[3:] + ' +2', REVERSE[3:] + ' ×4', REVERSE[3:] + ' ×2'),
        ])
        prior_only = next(row for row in rows if row[3] == '0021')
        self.assertEqual(prior_only, ('剪线', None, '昨日员工', '0021', 0, 6, -6,
                                      MATERIAL[3:] + ' −6', '—', MATERIAL[3:] + ' ×6'))
        self.assertEqual(full['A4'].value,
                         '本日不良原因（数量从高到低）  #1 物料少穿/多穿 ×13 ｜ #2 MPO_装管反 ×11［增量第一］')
        self.assertEqual(sum(row[4] for row in rows if isinstance(row[4], (int, float))), 24)

    def test_usual_button_uses_the_same_grouped_matrix_in_preview_and_export(self):
        result = self.export([*SHIFTS, TOTAL], usual=True)
        self.assertEqual(result['recordCount'], 2)
        self.assertEqual(list(result['groups'].values()), [1, 1])
        self.assertEqual(result['rateReport']['chartCount'], 3)
        self.assertEqual([section['label'] for section in self.preview['sections']], ['总', '剪线', '装管'])
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        rates = book['不良率']
        self.assertEqual(rates['A1'].value, '日期')
        self.assertEqual([rates[cell].value.date().isoformat() for cell in ('B1', 'C1')], [MONDAY, DAY])
        self.assertEqual((rates['W3'].value, rates['W4'].value), (None, None))
        for label, section in zip(('总不良率', '剪线', '装管'), self.preview['sections'], strict=True):
            missing, point = section['trend']
            self.assertEqual((missing['label'], point['label']), (MONDAY, DAY))
            self.assertIn('缺少完整不良记录', missing['rateReason'])
            self.assertEqual(rates_scope(rates, label), (None, None, None))
            self.assertEqual(rates_scope(rates, label, 'C'), (point['quantity'], point['production'], point['rate']))
        self.assertEqual(rates_scope(rates, '总不良率', 'C'), (12, 700, 12 / 700))
        self.assertIsNone(result['rateReport']['overallRate'])
        self.assertEqual([len(chart.series) for chart in rates._charts], [1, 1, 1])
        self.assertTrue(all(chart.series[0].dLbls.showVal for chart in rates._charts))
        full = book['全员统计']
        self.assertEqual((full['C6'].value, full['F6'].value, full['G6'].value), ('工序小计', '—', '—'))
        self.assertEqual((full['F7'].value, full['G7'].value, full['H7'].value), ('—', '—', '—'))
        book.close()

    def test_usual_daily_detail_uses_only_selected_day_and_week_rate_uses_each_day_output(self):
        self.add_defect(
            ('SUN', '2026-11-09 06:59:59', CUT, TUBE, '测试甲', MATERIAL, 19),
            ('MON', '2026-11-10 06:59:59', TUBE, CUT, '测试甲', REVERSE, 8),
            ('MON-EXCLUDED', '2026-11-09 19:00:00', TUBE, CUT, '测试甲', OTHER, 39),
        )
        source_rows = [*SHIFTS, TOTAL, (MONDAY, TUBE, '白班', 160), (MONDAY, TUBE, '晚班', 240),
                       (MONDAY, '总产量', '全天', 500)]
        result = self.export(source_rows, usual=True)
        self.assertEqual(result['recordCount'], 2)
        self.assertEqual(result['rateReport']['overallRate'], (8 + 12) / (500 + 700))
        self.assertEqual([point['rate'] for point in self.preview['trend']], [8 / 500, 12 / 700])
        self.assertEqual(self.suggestions['range'], {'start': MONDAY, 'end': DAY})
        totals = [row for row in self.suggestions['cohorts'] if row['process'] == '总产量']
        self.assertEqual([(row['date'], row['shift'], row['quantity']) for row in totals],
                         [(MONDAY, '全天', 8), (DAY, '全天', 12)])
        responsibles = [(row['date'], row['process'], row['shift'], row['quantity'])
                        for row in self.suggestions['cohorts'] if row['process'] != '总产量']
        self.assertIn((MONDAY, TUBE, '晚班', 8), responsibles)
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.addCleanup(book.close)
        self.assertEqual(set(book['总表'].iter_rows(min_row=2, max_col=1, values_only=True)),
                         {('T-0001',), ('T-0002',)})
        self.assertEqual(rates_scope(book['不良率'], '总不良率'), (8, 500, 8 / 500))
        self.assertEqual(rates_scope(book['不良率'], '装管'), (8, 400, .02))
        self.assertEqual(rates_scope(book['不良率'], '装管', 'C'), (7, 200, .035))
        self.assertEqual(book.sheetnames[:3], ['总表', '每日工序失效人员', '不良率'])
        self.assertEqual(book.sheetnames[3:6], ['全员统计', '工序-剪线', '工序-装管'])
        tube = book['工序-装管']
        self.assertEqual(tube['A1'].value, '装管工序人员不良明细')
        self.assertIn(DAY, tube['A2'].value)
        self.assertEqual(process_rate(tube, MONDAY), (8, 400, .02, '已匹配'))
        self.assertEqual(process_rate(tube), (7, 200, .035, '已匹配'))
        bars, trend = process_charts(self.output, tube.title)
        self.assertEqual([cell.text for cell in bars.findall('.//c:ser/c:cat//c:pt/c:v', CHART_NS)], ['测试乙'])
        self.assertEqual([float(cell.text) for cell in trend.findall('.//c:lineChart//c:val//c:pt/c:v',
                         CHART_NS)], [.02, .035])
        start, column = comparison_origin(tube)
        self.assertIn('今日 7件 / 1 人', tube.cell(start + 2, column).value)
        self.assertIn('昨日 8件 / 1 人', tube.cell(start + 2, column).value)
        self.assertIn('今日 12件 / 2 人', book['全员统计']['A3'].value)

    def test_usual_process_tabs_remain_available_when_rates_disabled(self):
        rules = [{'id': 'tube', 'label': '工序-装管', 'processKeywords': ['装管'], 'reasonKeywords': ['装管反']}]
        result = self.export(None, usual=True, include_rate=False, rules=rules)
        self.assertEqual(result['recordCount'], 1)
        self.assertEqual(set(name for name in result['sheets'] if '装管' in name),
                         {'工序-装管', '工序-装管（2）'})
        book = openpyxl.load_workbook(self.output, data_only=True)
        self.addCleanup(book.close)
        self.assertEqual(book['工序-装管']['A1'].value, '装管工序人员不良明细')
        self.assertEqual(len(process_charts(self.output, '工序-装管')), 1)
        self.assertIn('全员统计', book.sheetnames)

    def test_usual_button_does_not_use_a_sum_of_process_denominators_as_the_total(self):
        result = self.export(SHIFTS, usual=True)
        self.assertIsNone(result['rateReport']['overallRate'])
        self.assertEqual(self.preview['trend'][-1]['quantity'], 12)
        self.assertIsNone(self.preview['trend'][-1]['production'])
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.assertEqual(rates_scope(book['不良率'], '总不良率', 'C'), (12, None, None))
        self.assertEqual(rates_scope(book['不良率'], '剪线', 'C'), (5, 200, .025))
        self.assertEqual(rates_scope(book['不良率'], '装管', 'C'), (7, 200, .035))
        book.close()

    def test_selected_total_sums_exact_production_names_even_without_matching_defects(self):
        outputs = [*SHIFTS, TOTAL, (DAY, '剥线', '白班', 200), (DAY, '剥线', '夜班', 250),
                   (DAY, '剥线返修', '全天', 1500)]
        self.export(outputs, usual=True, total_processes=(CUT, TUBE, '剥线'))
        point = self.preview['trend'][-1]
        self.assertEqual((point['quantity'], point['production'], point['rate']), (12, 750, 12 / 750))
        self.assertIn('所选工序产量合计（' + '、'.join((CUT, TUBE, '剥线')) + '）', self.preview['scope'])
        with closing(openpyxl.load_workbook(self.output, data_only=True)) as book:
            self.assertEqual(rates_scope(book['不良率'], '总不良率', 'C'), (12, 750, 12 / 750))

    def test_selected_total_missing_any_process_does_not_use_imported_independent_total(self):
        outputs = [*SHIFTS, TOTAL, (DAY, '剥线', '白班', 200)]
        self.export(outputs, usual=True, total_processes=(CUT, TUBE, '剥线'))
        point = self.preview['trend'][-1]
        self.assertEqual((point['quantity'], point['production'], point['rate']), (12, None, None))
        self.assertIn('剥线', point['rateReason'])

    def test_combined_selected_total_rejects_duplicate_shift(self):
        outputs = [*SHIFTS, TOTAL, (DAY, '剥线', '白班', 200), (DAY, '剥线', '日班', 280),
                   (DAY, '剥线', '晚班', 250)]
        result = self.export(outputs, total_processes=(CUT, TUBE, '剥线'))
        self.assertIsNone(result['rateReport']['production'])

    def test_combined_manual_total_overrides_selected_sum(self):
        outputs = [*SHIFTS, (DAY, '剥线', '白班', 200)]
        result = self.export(outputs, total_processes=(CUT, TUBE, '剥线'),
                             overall=[{'date': DAY, 'quantity': 910}])
        self.assertEqual(result['rateReport']['production'], 910)
        self.assertEqual(result['rateReport']['overallRate'], 12 / 910)

    def test_mapped_process_keyword_can_match_a_different_production_name(self):
        outputs = [*SHIFTS, TOTAL, (DAY, 'A组截纤', '白班', 180), (DAY, 'A组截纤', '晚班', 220)]
        self.export(outputs, usual=True,
                    production_mappings=[{'process': '剪线', 'keywords': ['裁线', '截纤']}])
        with closing(openpyxl.load_workbook(self.output, data_only=True)) as book:
            self.assertEqual(rates_scope(book['不良率'], '剪线', 'C'), (5, 400, 5 / 400))
            self.assertEqual(rates_scope(book['不良率'], '装管', 'C'), (7, 200, .035))

    def test_one_output_matching_two_processes_cannot_be_used_as_both_denominators(self):
        outputs = [*SHIFTS, TOTAL, (DAY, 'A组截纤', '白班', 180), (DAY, 'A组截纤', '晚班', 220)]
        self.export(outputs, usual=True, production_mappings=[
            {'process': '剪线', 'keywords': ['截纤']},
            {'process': '装管', 'keywords': ['截纤']},
        ])
        with closing(openpyxl.load_workbook(self.output, data_only=True)) as book:
            self.assertEqual(rates_scope(book['不良率'], '剪线', 'C'), (5, None, None))
            self.assertEqual(rates_scope(book['不良率'], '装管', 'C'), (7, None, None))

    def test_mapped_process_does_not_mix_shifts_from_different_production_names(self):
        outputs = [*SHIFTS, TOTAL, (DAY, 'A组截纤', '白班', 180), (DAY, 'B组截纤', '晚班', 220)]
        self.export(outputs, usual=True,
                    production_mappings=[{'process': '剪线', 'keywords': ['截纤']}])
        with closing(openpyxl.load_workbook(self.output, data_only=True)) as book:
            self.assertEqual(rates_scope(book['不良率'], '剪线', 'C'), (5, None, None))

    def assert_usual_quantity_without_rates(self, production_rows, overall_reason, process_reason):
        result = self.export(production_rows, usual=True)
        self.assertEqual(result['recordCount'], 2)
        self.assertEqual(result['rateReport']['chartCount'], 3)
        self.assertEqual(result['rateReport']['validPoints'], 0)
        overall, cut, tube = self.preview['sections']
        self.assertIn(overall_reason, overall['trend'][-1]['rateReason'])
        for section in (cut, tube):
            self.assertIn(process_reason, section['trend'][-1]['rateReason'])
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        rates = book['不良率']
        for label, quantity in (('总不良率', 12), ('剪线', 5), ('装管', 7)):
            self.assertEqual(rates_scope(rates, label, 'C'), (quantity, None, None))
        labels = [value for row in rates.values for value in row if isinstance(value, str)]
        self.assertNotIn('产量核对', labels)
        self.assertFalse(any(process_reason in label for label in labels))
        book.close()

    def test_usual_report_keeps_event_counts_when_a_rate_is_not_permitted(self):
        self.defects['unit'] = 'events'
        reason = '数量尚未确认为去重不良件数'
        self.assert_usual_quantity_without_rates([*SHIFTS, TOTAL], reason, reason)

    def test_usual_report_keeps_counts_without_a_production_source(self):
        self.assert_usual_quantity_without_rates(None, '缺少匹配业务日', '未选择已确认的产量数据源')

    def test_usual_report_honors_saved_process_reason_pairs_and_manual_total(self):
        rules = [
            {'id': 'material', 'label': '材料规则', 'processKeywords': ['剪线'], 'reasonKeywords': ['少穿']},
            {'id': 'pin', 'label': '堵孔规则', 'processKeywords': ['装管'], 'reasonKeywords': ['PIN孔堵']},
        ]
        manual = [dict(date=day, process=process, shift=shift, quantity=quantity)
                  for day, process, shift, quantity in SHIFTS]
        manual.append({'date': DAY, 'process': '总产量', 'shift': '全天', 'quantity': 920})
        result = self.export([*SHIFTS, TOTAL], usual=True, rules=rules, manual=manual)
        self.assertEqual(result['groups'], {'材料规则': 1, '堵孔规则': 1})
        self.assertEqual(self.preview['trend'][-1]['rate'], 28 / 920)
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.assertEqual(rates_scope(book['不良率'], '装管', 'C'), (23, 200, 23 / 200))
        self.assertEqual({book['总表'][f'A{index}'].value for index in (2, 3)}, {'T-0001', 'T-0007'})
        book.close()

    def test_usual_report_can_use_both_shifts_for_an_unassigned_defect(self):
        self.calendar = {'mode': 'column'}
        self.assertEqual(store.import_files(self.db, {**self.defects, 'calendar': self.calendar})['errors'], 0)
        self.export([*SHIFTS, TOTAL], usual=True)
        self.assertEqual(self.preview['trend'][-1]['rate'], 12 / 700)
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.assertEqual(rates_scope(book['不良率'], '剪线', 'C'), (5, 200, .025))
        self.assertEqual(rates_scope(book['不良率'], '装管', 'C'), (7, 200, .035))
        book.close()

    def test_usual_rates_reuse_edited_rule_names_and_count_one_process_denominator(self):
        rules = [
            {'id': 'material', 'label': '剪线穿料', 'processKeywords': ['剪线'],
             'reasonKeywords': ['物料多穿少穿', '物料穿反']},
            {'id': 'overlap', 'label': '重复候选', 'processKeywords': ['剪线'],
             'reasonKeywords': ['少穿']},
            {'id': 'check', 'label': '剪线复核', 'processKeywords': ['剪线'],
             'reasonKeywords': ['装管反']},
        ]
        result = self.export([*SHIFTS, TOTAL], usual=True, rules=rules)
        self.assertEqual(result['recordCount'], 2)
        self.assertEqual(result['groups'], {'剪线穿料': 1, '剪线复核': 1})
        self.assertEqual(self.preview['rules'], [{'label': '剪线穿料'}, {'label': '剪线复核'}])
        self.assertEqual(self.preview['trend'][-1]['rate'], 24 / 700)
        book = openpyxl.load_workbook(self.output, data_only=True)
        self.addCleanup(book.close)
        self.assertEqual(rates_scope(book['不良率'], '剪线', 'C'), (24, 200, .12))
        labels = [cell.value for row in book['不良率'].iter_rows() for cell in row]
        self.assertEqual(labels.count('剪线穿料'), 2)
        self.assertEqual(labels.count('剪线复核'), 2)
        self.assertNotIn('物料穿错', labels)
        self.assertNotIn('重复候选', labels)

    def test_print_choices_exclude_wrong_pairs_and_keep_the_real_responsibility_column(self):
        request = {
            'action': 'combinedDailyProcesses', 'sourceId': 'defects',
            'revision': store.revision(self.db), 'query': self.query,
            'config': {'sources': [self.defects]}, 'calendar': {'sources': {'defects': self.calendar}},
        }
        choices = service.handle(self.db, request)
        self.assertEqual((choices['rowCount'], choices['excludedRowCount']), (2, 5))
        self.assertEqual({item['value']: item['count'] for item in choices['values']}, {'剪线': 1, '装管': 1})
        for search, expected in (('装管', '装管'), (TUBE, '装管')):
            self.assertEqual([item['value'] for item in service.handle(self.db, {**request, 'search': search})['values']],
                             [expected])

    def test_reason_filter_restricts_denominator_to_its_paired_process(self):
        self.query['filters'][1]['values'] = [MATERIAL]
        result = self.export([*SHIFTS, TOTAL], picks=(CUT,))
        self.assertEqual((result['recordCount'], result['quantity'], result['excludedRowCount']), (1, 5, 2))
        self.assertEqual(result['rateReport']['production'], 700)
        self.assertEqual(result['rateReport']['overallRate'], 5 / 700)
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.assertEqual(rates_scope(book['不良率'], '剪线'), (5, 200, .025))
        self.assertNotIn('装管', [str(cell.value).replace('\n', '') for cell in book['不良率']['A']])
        book.close()

    def test_source_saved_pairs_replace_defaults_with_explicit_pin_rule(self):
        rules = [{'id': 'pin', 'label': 'PIN堵', 'processKeywords': ['装管'], 'reasonKeywords': ['PIN孔堵']}]
        result = self.export([*SHIFTS, TOTAL], rules=rules)
        self.assertEqual((result['recordCount'], result['quantity']), (1, 23))
        self.assertEqual(result['rateReport']['production'], 700)
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.assertEqual(set(book.sheetnames), {'总表', '每日工序失效人员', '不良率', 'PIN堵',
                                               '判定原因汇总', '工序-装管', '全员统计'})
        self.assertEqual(set(book['判定原因汇总'].iter_rows(min_row=2, values_only=True)),
                         {(TUBE, 'LC_PIN孔堵', 23, 1)})
        book.close()

    def test_prefix_removal_preserves_distinct_reasons_and_source_serials(self):
        second = 'MPO_装管反'
        third = 'cn_' + REVERSE
        serial = 'CN_TEST-001'
        self.add_defect((serial, '2026-11-10 15:00:00', TUBE, CUT, '测试乙', second, 2),
                        ('T-DOUBLE', '2026-11-10 15:30:00', TUBE, CUT, '测试乙', third, 3))
        self.query['filters'][1]['values'].extend((second, third))
        self.export([*SHIFTS, TOTAL], picks=('装管',))
        book = openpyxl.load_workbook(self.output, data_only=True)
        self.addCleanup(book.close)
        source = {row[0]: row[native.REASON] for row in book['总表'].iter_rows(min_row=2, values_only=True)
                  if row[0] in ('T-0002', serial)}
        self.assertEqual(source, {'T-0002': REVERSE, serial: second})
        summary = {row[1]: row[2] for row in book['判定原因汇总'].iter_rows(min_row=2, values_only=True)}
        expected = {REVERSE: 7, second: 2, third: 3}
        self.assertEqual({key: summary[key] for key in expected}, expected)
        bars = [chart for chart in process_charts(self.output, '工序-装管')
                if chart.find('.//c:barChart', CHART_NS) is not None]
        self.assertEqual({chart.findtext('.//c:title//a:t', namespaces=CHART_NS):
                          float(chart.findtext('.//c:ser/c:val//c:pt/c:v', namespaces=CHART_NS))
                          for chart in bars}, expected)

    def test_missing_zero_defect_shift_keeps_rates_blank_and_details_intact(self):
        result = self.export(tuple(row for row in SHIFTS if row[:3] != (DAY, CUT, '晚班')))
        self.assertIsNone(result['rateReport']['overallRate'])
        self.assertEqual(result['quantity'], 12)
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        rates = book['不良率']
        self.assertEqual(rates_scope(rates, '总不良率'), (12, None, None))
        self.assertEqual(rates_scope(rates, '剪线'), (5, None, None))
        self.assertEqual(rates_scope(rates, '装管'), (7, 200, .035))
        self.assertFalse(any(cell.value == '产量核对' for row in rates for cell in row))
        book.close()

    def test_manual_mode_uses_only_its_own_rows_never_falls_back_to_bound_production(self):
        result = self.export([*SHIFTS, TOTAL], manual=[], overall=[{'date': DAY, 'quantity': 920}])
        self.assertEqual(result['quantity'], 12)
        self.assertEqual(result['rateReport']['overallRate'], 12 / 920)
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.assertEqual(rates_scope(book['不良率'], '总不良率'), (12, 920, 12 / 920))
        self.assertEqual(rates_scope(book['不良率'], '剪线'), (5, None, None))
        self.assertEqual((book['不良率']['W3'].value, book['不良率']['W4'].value), (None, None))
        book.close()

    def test_automatic_overall_aggregate_is_independent_of_process_manual_mode(self):
        result = self.export([*SHIFTS, TOTAL], manual=[])
        self.assertEqual(result['rateReport']['production'], 700)
        self.assertEqual(result['rateReport']['overallRate'], 12 / 700)

    def test_no_total_rows_leaves_total_rate_blank_even_with_complete_process_rates(self):
        result = self.export(SHIFTS)
        self.assertIsNone(result['rateReport']['overallRate'])
        self.assertIsNone(result['rateReport']['production'])
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.assertEqual(rates_scope(book['不良率'], '剪线'), (5, 200, .025))
        self.assertEqual(rates_scope(book['不良率'], '装管'), (7, 200, .035))
        book.close()

    def test_explicit_overall_shifts_can_be_summed_if_each_is_present_once(self):
        result = self.export([*SHIFTS, (DAY, '总产量', '白班', 300), (DAY, '总产量', '夜班', 600)])
        self.assertEqual(result['rateReport']['production'], 900)

    def test_ambiguous_overall_rows_do_not_guess_or_sum(self):
        result = self.export([*SHIFTS, TOTAL, (DAY, '合计', '全天', 900)])
        self.assertIsNone(result['rateReport']['overallRate'])

    def test_family_total_can_cover_raw_rows_without_adding_raw_outputs_twice(self):
        result = self.export([*SHIFTS, TOTAL, (DAY, '剪线', '白班', 200), (DAY, '剪线', '晚班', 100)])
        self.assertEqual(result['rateReport']['overallRate'], 12 / 700)
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.assertEqual(rates_scope(book['不良率'], '剪线'), (5, 300, 5 / 300))
        book.close()

    def test_family_total_does_not_mask_a_filtered_raw_process_scope(self):
        self.query['filters'][0]['values'] = [CUT]
        self.export([*SHIFTS, TOTAL, (DAY, '剪线', '全天', 500)], picks=(CUT,))
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.assertEqual(rates_scope(book['不良率'], '剪线'), (5, 100, .05))
        book.close()

    def test_family_total_matches_a_weekly_report_with_unconfigured_repair_rows(self):
        self.query['filters'] = []
        self.export([(DAY, '装管', '白班', 80), (DAY, '装管', '晚班', 120)],
                    week_for=DAY, picks=('装管',))
        book = openpyxl.load_workbook(self.output, data_only=True)
        self.addCleanup(book.close)
        self.assertEqual(rates_scope(book['不良率'], '装管', 'C'), (7, 200, .035))

    def test_period_rate_is_weighted_by_each_day_total_production(self):
        second = '2026-11-11'
        self.query['end'] = second
        result = self.export([*SHIFTS, TOTAL, (second, '总产量', '全天', 1300),
                              (second, CUT, '白班', 100), (second, CUT, '晚班', 200)])
        self.assertEqual(result['rateReport']['production'], 2000)
        self.assertEqual(result['rateReport']['overallRate'], (12 + 31) / 2000)
        with self.output.open('rb') as file:
            book = openpyxl.load_workbook(file, data_only=True)
        self.assertEqual(rates_scope(book['不良率'], '总不良率', 'C'), (31, 1300, 31 / 1300))
        book.close()


if __name__ == '__main__':
    unittest.main()

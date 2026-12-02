"""Native single-page process report from a compound BI query."""

import csv
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import original_report as native, reason_column_report, service, store, tabular


FIELDS = ('容器号', '报告时间', '判定时间', '责任工序', '报检工序', '责任人', '判定原因', '数量')
REPORT_DATE = '2026-11-20 09:00:00'
A4_DAY = '2026-11-10'
CUT, ASSEMBLY, WRONG_PROCESS = 'CN-MPO-剪线', 'CN-MPO-装管', 'CN-MPO-配料'
CROSS, PIN = 'CN_MPO_并纤反', 'CN_MPO_PIN孔堵'
ROWS = (
    ('A4-A', REPORT_DATE, '2026-11-10 07:00:00', CUT, WRONG_PROCESS, '测试甲', CROSS, 5),
    ('A4-B', REPORT_DATE, '2026-11-11 06:59:59', ASSEMBLY, WRONG_PROCESS, '测试乙', PIN, 7),
    ('A4-C', REPORT_DATE, '2026-11-11 07:00:00', ASSEMBLY, WRONG_PROCESS, '测试乙', PIN, 30),
    ('A4-D', REPORT_DATE, '2026-11-10 15:00:00', WRONG_PROCESS, CUT, '测试甲', CROSS, 40),
    ('A4-E', REPORT_DATE, '2026-11-10 17:00:00', CUT, ASSEMBLY, '测试甲', '纤缩', 50),
    ('A4-F', REPORT_DATE, '2026-11-10 19:00:00', CUT, ASSEMBLY, '测试丙', CROSS, 60),
    ('A4-G', REPORT_DATE, '2026-11-10 20:00:00', ASSEMBLY, CUT, '测试丁', CROSS, 120),
    ('A4-H', REPORT_DATE, '2026-11-12 08:00:00', '', CUT, '测试甲', CROSS, 500),
)
NS = {'d': native.D, 'a': native.A, 'c': native.C}


class DailyProcessA4(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(dir=os.environ.get('PLATFORM_TEST_ROOT'))
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        folder = self.root / 'imports'
        folder.mkdir()
        daily = folder / 'data.csv'
        with daily.open('w', encoding='utf-8-sig', newline='') as stream:
            csv.writer(stream).writerows([FIELDS, *ROWS])
        source = {'id': 'defects', 'name': '合成导入', 'kind': 'defects', 'folder': str(folder),
                  'sheet': '', 'headerRow': 0, 'cutoff': 0, 'dateFormat': 'ymd', 'unit': 'units',
                  'coverage': 'rows', 'dateFromFilename': False, 'uniqueColumns': [], 'updateMode': 'replace_dates'}
        source.update({key: value for key, value in tabular.inspect(daily, source).items()
                       if key in {'sheet', 'headerRow', 'schema', 'columns', 'mapping'}})
        self.ids = {column['label']: column['id'] for column in source['columns']}
        source['mapping'].update(date=self.ids['报告时间'], defect=self.ids['判定原因'], quantity=self.ids['数量'],
                                 process=self.ids['报检工序'], employee=self.ids['责任人'])
        source['confirmed'] = True
        self.db = store.connect(self.root / 'analysis.sqlite')
        self.addCleanup(self.db.close)
        self.assertEqual(store.import_files(self.db, source)['errors'], 0)
        self.request = {'sourceId': 'defects', 'config': {'sources': [source]}, 'revision': store.revision(self.db),
                        'query': {'range': 'custom', 'start': A4_DAY, 'end': A4_DAY,
                                  'dimension': 'employee', 'metric': 'quantity', 'filters': [
                                      {'field': self.ids['责任工序'], 'op': 'in', 'values': [CUT, ASSEMBLY]},
                                      {'field': self.ids['判定原因'], 'op': 'in', 'values': [CROSS, PIN]},
                                      {'field': self.ids['责任人'], 'op': 'in', 'values': ['测试甲', '测试乙']},
                                  ]}}
        self.output = self.root / '工序日报.xlsx'

    def request_export(self, **updates):
        return service.handle(self.db, {**self.request, 'action': 'exportOriginalReport',
                                        'dailyA4': {'date': A4_DAY, 'processValues': [CUT, ASSEMBLY]},
                                        'output': str(self.output), **updates})

    def request_options(self, **updates):
        return service.handle(self.db, {**self.request, 'action': 'dailyA4Options', **updates})

    def test_same_filtered_rows_and_business_date_as_the_bi_page(self):
        overview = service.handle(self.db, {**self.request, 'action': 'analyze'})
        choices = self.request_options(search='cn-mpo')
        self.assertEqual({opt['value']: opt['count'] for opt in choices['values']}, {CUT: 1, ASSEMBLY: 1})
        self.assertEqual(choices['rowCount'], overview['recordCount'])
        result = self.request_export()
        self.assertEqual((result['recordCount'], result['quantity']), (overview['recordCount'], overview['quantity']))
        self.assertEqual((result['recordCount'], result['quantity']), (2, 12))
        self.assertEqual(result['groups'], {'剪线': 1, '装管': 1})
        self.assertEqual(result['title'], '11月10日 剪线、装管失效人员')
        self.assertEqual(result['totalChartPages'], 1)
        with ZipFile(self.output) as archive:
            self.assertIsNone(archive.testzip())
            sheets = native.template_sheet_parts(archive)
            sheet, = sheets
            drawing = native.one_part(native.part_links(archive, sheets[sheet]), 'drawing', sheet)
            anchor, = native.read(archive, drawing)
            bounds = anchor.find('d:ext', NS)
            self.assertAlmostEqual(int(bounds.get('cx')) / int(bounds.get('cy')), 297 / 210, places=6)
            frames = anchor.findall('d:grpSp/d:graphicFrame', NS)
            self.assertEqual(len(frames), 2)
            self.assertEqual(anchor.findtext('d:grpSp/d:sp/d:txBody/a:p/a:r/a:t', namespaces=NS), result['title'])
            geometry = []
            for frame in frames:
                offset = frame.find('d:xfrm/a:off', NS)
                dimensions = frame.find('d:xfrm/a:ext', NS)
                geometry.append(tuple(int(node.get(key)) for node, key in (
                    (offset, 'x'), (offset, 'y'), (dimensions, 'cx'), (dimensions, 'cy'))))
            first, second = geometry
            gap = second[0] - first[0] - first[2] if first[1] == second[1] else second[1] - first[1] - first[3]
            self.assertEqual(gap, 2 * 36000)
            chart_names, values, employee_names = [], [], []
            for path in native.drawing_charts(archive, drawing, sheet).values():
                chart = native.read(archive, path)
                chart_names.append(chart.findtext('.//c:title//a:t', namespaces=NS))
                values.extend(int(node.text) for node in chart.findall('.//c:ser/c:val//c:pt/c:v', NS))
                employee_names.extend(node.text for node in chart.findall('.//c:ser/c:cat//c:pt/c:v', NS))
                self.assertEqual(chart.find('.//c:catAx/c:txPr/a:bodyPr', NS).get('vert'), 'eaVert')
                self.assertEqual(chart.find('.//c:catAx/c:delete', NS).get('val'), '0')
                self.assertEqual(chart.find('.//c:valAx/c:delete', NS).get('val'), '0')
                self.assertEqual(chart.find('.//c:dLbls/c:showVal', NS).get('val'), '1')
                for field in ('showLegendKey', 'showCatName', 'showSerName'):
                    self.assertEqual(chart.find('.//c:dLbls/c:' + field, NS).get('val'), '0')
                self.assertEqual(chart.find('.//c:varyColors', NS).get('val'), '0')
                self.assertIsNotNone(chart.find('.//c:legend', NS))
            self.assertEqual(chart_names, ['剪线', '装管'])
            self.assertEqual(values, [5, 7])
            self.assertEqual(employee_names, ['测试甲', '测试乙'])
        book = openpyxl.load_workbook(self.output)
        try:
            self.assertEqual(book.sheetnames, [reason_column_report.CUSTOM_DAILY_SHEET])
            sheet = book.active
            self.assertEqual(sheet['A1'].value, result['title'])
            page = sheet.page_setup
            self.assertEqual((page.paperSize, page.orientation, page.fitToWidth, page.fitToHeight), (9, 'landscape', 1, 1))
            self.assertTrue(sheet.print_area)
            self.assertFalse(sheet.row_breaks.brk)
        finally:
            book.close()

    def test_checks_selection_bounds_and_reports_omissions_without_restoring_filtered_rows(self):
        with self.assertRaisesRegex(ValueError, '超出当前分析范围'):
            self.request_export(dailyA4={'date':'2026-11-11', 'processValues': [CUT]})
        with self.assertRaisesRegex(ValueError, '没有匹配'):
            self.request_export(dailyA4={'date':A4_DAY, 'processValues': [WRONG_PROCESS]})
        self.assertFalse(self.output.exists())
        result = self.request_export(dailyA4={'date':A4_DAY, 'processValues': [ASSEMBLY, WRONG_PROCESS]})
        self.assertEqual((result['quantity'], result['omittedProcesses']), (7, [WRONG_PROCESS]))
        self.assertEqual(result['title'], '11月10日 装管失效人员')
        with self.assertRaisesRegex(ValueError, '文件已存在'):
            self.request_export()

    def test_reused_filters_can_find_prior_judgment_dates_without_blank_processes(self):
        day_query = self.request['query']
        dates_query = {**day_query, 'range': 'all', 'start': '', 'end': '',
                       'filters': day_query['filters'][1:]}
        self.assertEqual(self.request_options(query=dates_query), {'dates': [
            {'date': '2026-11-11', 'count': 1}, {'date': A4_DAY, 'count': 3},
        ], 'moreDates': False})
        self.assertEqual(self.request_options(query=dates_query, offset=1)['dates'],
                         [{'date': A4_DAY, 'count': 3}])
        unavailable = {**day_query, 'start': '2026-11-27', 'end': '2026-11-27'}
        self.assertEqual(self.request_options(query=unavailable), {
            'values': [], 'total': 0, 'rowCount': 0, 'offset': 0, 'more': False,
        })
        with self.assertRaisesRegex(ValueError, '分析数据已更新'):
            self.request_options(query=dates_query, revision=0)

    def test_saved_process_reason_pairs_control_both_options_and_export(self):
        rules = [
            {'id': 'cut', 'label': '剪线合成规则', 'processKeywords': ['剪线'], 'reasonKeywords': [CROSS]},
            {'id': 'assemble', 'label': '装管合成规则', 'processKeywords': ['装管'], 'reasonKeywords': [PIN]},
        ]
        config = {**self.request['config'], 'dailyReports': {'defects': {'usualProcessRules': rules}}}
        query = {**self.request['query'], 'filters': []}
        dates = self.request_options(query={**query, 'range': 'all', 'start': '', 'end': ''},
                                     config=config, useUsualRules=True)
        self.assertEqual(dates['dates'], [{'date': '2026-11-11', 'count': 1}, {'date': A4_DAY, 'count': 3}])
        choices = self.request_options(query=query, config=config, useUsualRules=True)
        self.assertEqual({choice['value']: choice['count'] for choice in choices['values']}, {CUT: 2, ASSEMBLY: 1})
        self.assertEqual(self.request_options(query=query, config=config, useUsualRules=True, search='装管')['rowCount'], 1)
        with self.assertRaisesRegex(ValueError, '常用工序规则参数无效'):
            self.request_export(query=query, config=config,
                                dailyA4={'date': A4_DAY, 'processValues': [CUT], 'useUsualRules': False})
        result = self.request_export(query=query, config=config,
                                     dailyA4={'date': A4_DAY, 'processValues': [CUT, ASSEMBLY],
                                              'useUsualRules': True})
        self.assertEqual(result['recordCount'], choices['rowCount'])
        self.assertEqual((result['quantity'], result['groups']), (72, {'剪线': 2, '装管': 1}))
        with ZipFile(self.output) as archive:
            self.assertIsNone(archive.testzip())

        config['dailyReports']['defects']['excludedProcessKeywords'] = ['装管']
        self.output = self.output.with_name('工序日报-剔除后.xlsx')
        choices = self.request_options(query=query, config=config, useUsualRules=True)
        self.assertEqual({choice['value']: choice['count'] for choice in choices['values']}, {CUT: 2})
        result = self.request_export(query=query, config=config,
                                     dailyA4={'date': A4_DAY, 'processValues': [CUT, ASSEMBLY],
                                              'useUsualRules': True})
        self.assertEqual(result['recordCount'], 2)
        self.assertEqual(result['omittedProcesses'], [ASSEMBLY])

    def test_existing_built_in_daily_export_uses_judgment_dates_and_all_filters(self):
        reason_map = {heading: self.ids.get(heading, '') for heading in native.HEADERS}
        result = service.handle(self.db, {**self.request, 'action': 'exportOriginalReport',
                                          'config': {**self.request['config'], 'dailyReports': {
                                              'defects': {'chartLayout': 'reason-columns'}
                                          }},
                                          'output': str(self.output), 'templateMap': reason_map})
        self.assertEqual(result['recordCount'], 2)
        book = openpyxl.load_workbook(self.output, data_only=True)
        try:
            self.assertEqual({book['总表']['A2'].value, book['总表']['A3'].value}, {'A4-A', 'A4-B'})
        finally:
            book.close()


if __name__ == '__main__':
    unittest.main()

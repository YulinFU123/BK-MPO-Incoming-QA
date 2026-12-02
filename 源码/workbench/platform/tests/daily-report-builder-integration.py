"""CSV to native-template Excel regression for the configurable daily report."""

from pathlib import Path
from tempfile import TemporaryDirectory
import csv
import os
import sys
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import original_report, service, store, tabular
import openpyxl

BASE_HEADERS = (*original_report.HEADERS, '返工区域')
SAMPLE = [
    ('BD-A', 2, '2026-11-10 07:00:00', '合成人员乙', 'CN-LC-配料', 'CN_MPO_压合内断', '北'),
    ('BD-B', 9, '2026-11-11 06:59:59', '合成人员甲', 'CN-LC-剪线', 'CN_MMC_并纤反', '南'),
    ('BD-C', 4, '2026-11-11 07:00:00', '合成人员丙', 'CN-LC-剪线', 'CN_MMC_并纤反', '北'),
    ('BD-D', 5, '2026-11-10 12:12:00', '合成人员甲', 'CN-LC-装管', 'CN_MMC_并纤反', '北'),
    ('BD-E', 6, '2026-11-10 15:00:00', '合成人员甲', 'CN-LC-剪线', 'CN_插芯内断', '南'),
]
REASONS = ['CN_MPO_压合内断', 'CN_MMC_并纤反']


@unittest.skipUnless(os.environ.get('BK_ANALYZED_TEMPLATE'), 'Local worksheet reference required')
class ConfiguredWorkbook(unittest.TestCase):
    def test_judgment_day_and_compound_filters_drive_facets_and_all_sheets(self):
        template = Path(os.environ['BK_ANALYZED_TEMPLATE'])
        with TemporaryDirectory(dir=os.environ.get('PLATFORM_TEST_ROOT')) as temp:
            root = Path(temp)
            folder = root / 'source'
            folder.mkdir()
            input_ = folder / 'fixture.csv'
            with input_.open('w', encoding='utf-8-sig', newline='') as stream:
                writer = csv.writer(stream)
                writer.writerow(BASE_HEADERS)
                for sn, quantity, moment, person, process, reason, zone in SAMPLE:
                    record = dict(zip(('容器号', '数量', '判定时间', '责任人', '责任工序', '判定原因', '返工区域'),
                                      (sn, quantity, moment, person, process, reason, zone)))
                    record['报告时间'] = '2026-11-12 21:00:00'
                    writer.writerow(record.get(header, '') for header in BASE_HEADERS)
            source = {'id': 'defects', 'name': '合成导入', 'kind': 'defects', 'folder': str(folder),
                      'sheet': '', 'headerRow': 0, 'cutoff': 0, 'dateFormat': 'ymd', 'unit': 'units',
                      'coverage': 'rows', 'dateFromFilename': False, 'uniqueColumns': [], 'updateMode': 'replace_dates'}
            source.update({key: value for key, value in tabular.inspect(input_, source).items()
                           if key in {'sheet', 'headerRow', 'schema', 'columns', 'mapping'}})
            ids = {column['label']: column['id'] for column in source['columns']}
            source['mapping'].update(date=ids['判定时间'], defect=ids['判定原因'], quantity=ids['数量'],
                                     process=ids['责任工序'], employee=ids['责任人'])
            source['confirmed'] = True
            builder = {'processField': ids['责任工序'], 'processRules': [],
                       'dailySheetIds': ['line'], 'dailyRateIds': ['overall'], 'sheets': [
                           {'id': 'line', 'field': ids['判定原因'], 'values': REASONS, 'name': '',
                            'separator': '＋', 'chart': 'line', 'sort': 'quantity-desc'},
                           {'id': 'columns', 'field': ids['返工区域'], 'values': ['南'], 'name': '',
                            'chart': 'stacked', 'sort': 'name-desc'},
                       ]}
            config = {'sources': [source], 'dailyReports': {'defects': {
                'chartLayout': 'reason-columns', 'includeRate': False, 'reportBuilder': builder,
            }}}
            filters = [
                {'field': ids['责任工序'], 'op': 'in', 'values': ['CN-LC-配料', 'CN-LC-剪线']},
                {'field': ids['判定原因'], 'op': 'in', 'values': REASONS},
            ]
            query = {'range': 'custom', 'start': '2026-11-10', 'end': '2026-11-10',
                     'filters': filters, 'dimension': 'employee', 'metric': 'quantity'}
            db = store.connect(root / 'analysis.sqlite')
            try:
                imported = store.import_files(db, source)
                self.assertEqual(imported['errors'], 0)
                request = {'config': config, 'query': query, 'sourceId': source['id'], 'revision': store.revision(db)}
                facets = service.handle(db, {**request, 'action': 'facets', 'judgmentDay': True, 'field': ids['判定原因']})
                self.assertEqual({value['value']: value['count'] for value in facets['values']},
                                 dict.fromkeys(REASONS, 1))
                with self.assertRaisesRegex(ValueError, '重新查询'):
                    service.handle(db, {**request, 'revision': request['revision'] - 1, 'action': 'facets',
                                       'judgmentDay': True, 'field': ids['判定原因']})
                output = root / '自定义方案.xlsx'
                result = service.handle(db, {**request, 'action': 'exportOriginalReport',
                                             'output': str(output), 'template': str(template)})
                self.assertEqual(result['recordCount'], 2)
                self.assertEqual(result['notSelectedForSheet'], 0)
                self.assertEqual(result['groups'], {'压合内断＋并纤反': 2, '南': 1})
            finally:
                db.close()
            book = openpyxl.load_workbook(output)
            try:
                self.assertEqual(book.sheetnames, ['总表', '每日工序失效人员', '不良率', '压合内断＋并纤反', '南'])
                self.assertEqual(book['总表']['Z1'].value, '返工区域')
                self.assertEqual({book['总表']['A2'].value, book['总表']['A3'].value}, {'BD-A', 'BD-B'})
                self.assertEqual(book['每日工序失效人员']['A1'].value, '11月10日配料、剪线失效人员')
                self.assertEqual(book['压合内断＋并纤反']._charts[0].series[0].cat.strRef.strCache.pt[0].v, '合成人员甲')
                self.assertEqual(book['南']._charts[0].grouping, 'stacked')
                self.assertEqual(len(book['南']._pivots), 1)
            finally:
                book.close()
            with ZipFile(output) as archive:
                self.assertIsNone(archive.testzip())
                parts = original_report.template_sheet_parts(archive)
                def chart_parts(sheet):
                    drawing = original_report.one_part(original_report.part_links(archive, parts[sheet]), 'drawing', sheet)
                    return list(original_report.drawing_charts(archive, drawing, sheet).values())
                self.assertEqual(len(chart_parts('每日工序失效人员')), 2)
                totals = chart_parts('总表')
                self.assertGreaterEqual(len(totals), 3)
                self.assertIn('totalRateSlot', totals[0])
                personnel = [index for index, name in enumerate(totals) if 'reasonOverview' in name]
                self.assertEqual(personnel, [1, 2])
                if len(totals) > 3:
                    self.assertTrue(all('totalRateSlot' in name for name in totals[3:]))
                for part in archive.namelist():
                    if part.startswith('xl/charts/') and part.endswith('.xml'):
                        ET.fromstring(archive.read(part))


if __name__ == '__main__':
    unittest.main()


"""Station-derived facets, drill-down and exports over stored BI rows."""
import csv
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import service, station, store, tabular


class StationFields(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        folder = self.root / 'input'
        folder.mkdir()
        self.db = store.connect(self.root / 'analysis')
        self.addCleanup(self.db.close)
        file = folder / '2026-11-10.csv'
        with file.open('w', encoding='utf-8-sig', newline='') as output:
            writer = csv.writer(output)
            writer.writerow(['SN', '判定时间', '工序', '不良项', '责任人', '报告人', '数量', '班次', '产线', '工位', '扫码值'])
            for index, (code, quantity) in enumerate([
                ('HW3-MPO-5F-01', 2), ('HW3-MPO-5F-HMZ-01', 3),
                ('ＨＷ３—ｍｐｏ—５ｆ—ＪＣ３Ｄ—０１', 5),
                ('XX7-AB9-2F-A13', 7), ('传送台旁边', 11), ('', 13),
            ], 1):
                writer.writerow([f'ROW-{index}', '2026-11-10 08:00:00', '装配', '压伤',
                                 '责任人甲', '报告人乙', quantity, '白班', '原表产线', code, 'HW4-MPO-6F-09'])
        self.source = {'id': 'samples', 'kind': 'defects', 'name': '合成工位样本',
                       'folder': str(folder), 'sheet': '', 'headerRow': 1,
                       'unit': 'units', 'cutoff': 0, 'dateFormat': 'ymd',
                       'dateFromFilename': False, 'uniqueColumns': [], 'updateMode': 'append',
                       'coverage': 'rows', 'confirmed': True}
        info = tabular.inspect(file, self.source)
        self.source.update({key: info[key] for key in ('sheet', 'headerRow', 'mapping', 'columns', 'schema')})
        self.ids = {column['label']: column['id'] for column in self.source['columns']}
        result = store.import_files(self.db, self.source)
        self.assertEqual((result['errors'], result['importedRows']), (0, 6))
        self.revision = store.revision(self.db)
        self.range = {'start': '2026-11-10', 'end': '2026-11-10'}
        self.query = {'range': 'custom', **self.range, 'dimension': 'stationNumber', 'filters': []}

    def request(self, action, **body):
        return service.handle(self.db, {'action': action, 'sourceId': self.source['id'],
                              'config': {'sources': [self.source]}, 'revision': self.revision,
                              'query': self.query, **body})

    def test_decode_keeps_suffix_and_original_text_is_not_a_location_guess(self):
        self.assertEqual(station.decode('HW3-MPO-5F-01'), ('洪湾', '3栋', 'MPO', '5F', '01'))
        self.assertEqual(station.decode(' ｈｗ３ – ｍｐｏ – ５ｆ – ＨＭＺ – ０１ '),
                         ('洪湾', '3栋', 'MPO', '5F', 'HMZ-01'))
        self.assertEqual(station.decode('XX7-AB9-B2F-A13'), ('XX', '7栋', 'AB9', 'B2F', 'A13'))
        for raw in (None, 1001, '不明', 'HW3-MPO-5F', 'HW3-MPO-5F-%01', 'HW3-MPO-5F--01', 'HW3-MPO-XF-01'):
            with self.subTest(raw=raw):
                self.assertEqual(station.decode(raw), ())

    def test_binding_prefers_generic_requires_explicit_when_ambiguous(self):
        self.assertEqual(station.metadata(self.source), {'columnId': self.ids['工位'], 'label': '工位'})
        ambiguous = {**self.source, 'columns': [{'id': 'left', 'label': '报告工位'},
                                                 {'id': 'right', 'label': '责任工位'}]}
        self.assertIsNone(station.metadata(ambiguous))
        self.assertEqual(station.metadata({**ambiguous, 'stationColumn': 'right'}),
                         {'columnId': 'right', 'label': '责任工位'})
        self.assertIsNone(station.metadata({**self.source, 'stationColumn': 'gone'}))
        self.assertIsNone(station.metadata({**self.source, 'kind': 'production'}))

    def test_filters_and_employee_details_distinguish_same_suffix_in_one_floor(self):
        facet = self.request('facets', field='stationNumber')
        self.assertEqual({item['value']: item['count'] for item in facet['values']},
                         {'01': 1, 'HMZ-01': 1, 'JC3D-01': 1, 'A13': 1, '': 2})
        self.query['filters'] = [{'field': 'stationFloor', 'op': 'in', 'values': ['5F']},
                                 {'field': 'stationLine', 'op': 'in', 'values': ['MPO']}]
        overview = self.request('analyze')
        self.assertEqual((overview['recordCount'], overview['quantity']), (3, 10))
        self.assertEqual(overview['station']['label'], '工位')
        self.assertEqual({point['key']: point['quantity'] for point in overview['points']},
                         {'01': 2, 'HMZ-01': 3, 'JC3D-01': 5})
        sample = next(row['values'] for row in overview['details'] if row['values']['stationNumber'] == '01')
        self.assertEqual(sample[self.ids['产线']], '原表产线')
        self.assertEqual(sample[self.ids['工位']], 'HW3-MPO-5F-01')
        details = self.request('employeeDetails', employee='责任人甲', range=self.range)
        self.assertEqual(details['recordCount'], 3)
        detail_headers = [column['id'] for column in details['columns']]
        start = detail_headers.index(self.ids['工位'])
        self.assertEqual(detail_headers[start + 1:start + 6], list(station.LABELS))
        for row in details['details']:
            self.assertEqual(row['values']['stationFloor'], '5F')
            self.assertEqual(row['values'][self.ids['报告人']], '报告人乙')
            self.assertEqual(row['values'][self.ids['责任人']], '责任人甲')

    def test_rebinding_reads_existing_rows_and_original_export_honors_location_filter(self):
        origin = store.mapping_hash(self.source)
        self.source['stationColumn'] = self.ids['扫码值']
        self.assertEqual(store.mapping_hash(self.source), origin)
        overview = self.request('analyze')
        self.assertEqual(overview['station']['label'], '扫码值')
        self.assertEqual({row['values']['stationFloor'] for row in overview['details']}, {'6F'})
        self.assertEqual(store.revision(self.db), self.revision)
        report = self.root / '工位.xlsx'
        self.query['filters'] = [{'field': 'stationBuilding', 'op': 'in', 'values': ['4栋']}]
        self.request('exportQuickReport', output=str(report), layout={
            'groupBy': self.ids['扫码值'],
            'columns': [{'field': self.ids['扫码值'], 'title': '原始扫码值'}],
        })
        book = openpyxl.load_workbook(report, read_only=True)
        self.addCleanup(book.close)
        self.assertEqual(list(book['筛选明细'].values)[1], ('HW4-MPO-6F-09',))
        self.assertEqual(list(book['不良汇总'].values)[1], ('HW4-MPO-6F-09', 6, 41))
        self.assertIn(('工位楼栋', '属于 4栋'), list(book['筛选口径'].values))

    def test_station_filter_refuses_unmatched_production_denominator(self):
        folder = self.root / 'capacity'
        folder.mkdir()
        file = folder / '2026-11-10.csv'
        file.write_text('日期,工序,班次,产量\n2026-11-10,装配,白班,100\n', encoding='utf-8-sig')
        production = {**self.source, 'id': 'capacity', 'kind': 'production', 'name': '合成产量',
                      'folder': str(folder), 'sheet': ''}
        details = tabular.inspect(file, production)
        production.update({key: details[key] for key in ('sheet', 'mapping', 'columns', 'schema')})
        self.assertEqual(store.import_files(self.db, production)['importedRows'], 1)
        request = {'config': {'sources': [self.source, production]}, 'productionId': 'capacity'}
        self.assertEqual(self.request('analyze', **request)['production'], 100)
        self.query['filters'] = [{'field': 'stationFloor', 'op': 'in', 'values': ['5F']}]
        result = self.request('analyze', **request)
        self.assertIsNone(result['rate']['value'])
        self.assertIsNone(result['production'])
        self.assertIn('工位楼层', result['rate']['reason'])


if __name__ == '__main__':
    unittest.main()

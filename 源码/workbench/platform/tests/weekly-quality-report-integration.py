"""Weekly export must reconcile all rankings with the applied business dates."""
import csv
import hashlib
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

from openpyxl import load_workbook
from openpyxl.utils.cell import range_to_tuple

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import service, store, tabular


class WeeklyQualityReport(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        folder = self.root / '输入'
        folder.mkdir()
        self.input = folder / '2026-04-24.csv'
        with self.input.open('w', encoding='utf-8-sig', newline='') as output:
            writer = csv.writer(output)
            writer.writerow(['容器号', '报告时间', '判定时间', '工序', '责任工序',
                             '报告异常代码', '判定原因', '报检人', '责任人', '数量'])
            for serial, (decision, process, defect, owner, quantity) in enumerate([
                ('2026-11-16 06:59:59', '装管', 'PIN孔堵', '合成甲', 99),
                ('2026-11-16 07:00:00', '装管', 'PIN孔堵', '合成甲', 3),
                ('2026-11-17 03:30:00', '装管', 'PIN孔堵', '合成甲', 4),
                ('2026-11-18 09:00:00', '并带', '并纤反', '合成乙', 5),
                ('2026-11-18 22:00:00', '装管', '并纤反', '合成甲', 6),
                ('2026-11-22 07:10:00', '装管', 'PIN孔堵', '合成乙', 2),
                ('2026-11-23 06:59:59', '', '', '', 2),
                ('2026-11-23 07:00:00', '装管', '并纤反', '合成甲', 98),
                ('2026-11-20 10:00:00', '剪线', '=2+2', '=1+1', 1),
            ], 1):
                writer.writerow([f'合成-{serial}', '2026-04-24 11:30:00', decision,
                                 '合成报检工序', process, '合成报告代码', defect, '合成报检人',
                                 owner, quantity])
        self.source = {
            'id': 'weekly', 'name': '合成来源', 'kind': 'defects', 'folder': str(folder), 'sheet': '',
            'headerRow': 0, 'confirmed': True, 'dateFormat': 'ymd', 'dateFromFilename': False,
            'unit': 'units', 'cutoff': 0, 'uniqueColumns': [], 'updateMode': 'append', 'coverage': 'rows',
        }
        info = tabular.inspect(self.input, self.source)
        self.source.update({key: info[key] for key in ('sheet', 'headerRow', 'columns', 'schema')})
        self.ids = {column['label']: column['id'] for column in self.source['columns']}
        # Reproduce a workspace where the general analysis points to reporting columns.
        self.source['mapping'] = {role: self.ids[header] for role, header in [
            ('date', '报告时间'), ('process', '工序'), ('defect', '报告异常代码'),
            ('employee', '报检人'), ('quantity', '数量'), ('serial', '容器号'),
        ]}
        self.db = store.connect(self.root / 'analysis')
        self.addCleanup(self.db.close)
        result = store.import_files(self.db, self.source)
        self.assertEqual((result['errors'], result['importedRows']), (0, 9))
        self.revision = store.revision(self.db)
        self.start, self.end = '2026-11-16', '2026-11-22'
        self.output = self.root / '一周不良排行.xlsx'
        self.query = {'range': 'custom', 'start': self.start, 'end': self.end, 'filters': []}

    def export(self, **overrides):
        return service.handle(self.db, {
            'action': 'exportWeeklyQualityReport', 'sourceId': self.source['id'],
            'config': {'sources': [self.source]}, 'weekStart': self.start,
            'query': self.query, 'revision': self.revision, 'output': str(self.output), **overrides,
        })

    def workbook(self):
        book = load_workbook(self.output)
        self.addCleanup(book.close)
        return book

    def test_rankings_use_responsibility_roles_and_include_week_boundary(self):
        before = hashlib.sha256(self.input.read_bytes()).digest()
        result = self.export()
        self.assertEqual((result['weekStart'], result['weekEnd']), (self.start, self.end))
        self.assertEqual((result['recordCount'], result['quantity']), (7, 23))
        self.assertEqual(result['fileName'], self.output.name)
        self.assertEqual(store.revision(self.db), self.revision)
        self.assertEqual(hashlib.sha256(self.input.read_bytes()).digest(), before)
        book = self.workbook()
        self.assertEqual(book.sheetnames,
                         ['责任人-判定原因', '判定原因-责任人', '责任工序-判定原因', '统计范围', '不良明细'])
        expected_headers = [
            ('责任人', '判定原因'), ('判定原因', '责任人'), ('责任工序', '判定原因'),
        ]
        for sheet, (outer, inner) in zip(book.worksheets, expected_headers):
            self.assertEqual(tuple(cell.value for cell in sheet[2]),
                             ('排名', outer, '不良件数合计', '组内排名', inner, '不良件数', '记录条数'))
            self.assertEqual(sheet.freeze_panes, 'A3')
            self.assertEqual(sheet.auto_filter.ref, f'A2:G{sheet.max_row}')
            self.assertEqual(sheet['A2'].fill.fgColor.rgb, '00163859')
            items = list(sheet.values)[2:]
            self.assertEqual((sum(row[5] for row in items), sum(row[6] for row in items)), (23, 7))
            self.assertEqual(sum(row[2] for row in items if row[2] is not None), 23)
            self.assertNotIn('合成报检人', {value for row in items for value in row})
            self.assertNotIn('合成报检工序', {value for row in items for value in row})
            self.assertNotIn('合成报告代码', {value for row in items for value in row})
            self.assertEqual(items[-1][1], '（未填写）')
        owners = list(book.worksheets[0].values)
        self.assertEqual(owners[2], (1, '合成甲', 13, 1, 'PIN孔堵', 7, 2))
        self.assertEqual(owners[3], (1, '合成甲', None, 2, '并纤反', 6, 1))
        self.assertEqual(list(book.worksheets[1].values)[2], (1, '并纤反', 11, 1, '合成甲', 6, 1))
        self.assertEqual(list(book.worksheets[2].values)[2], (1, '装管', 15, 1, 'PIN孔堵', 9, 3))
        literal = next(row for row in book.worksheets[0].iter_rows(min_row=3) if row[1].value == '=1+1')
        self.assertEqual((literal[1].data_type, literal[4].data_type), ('s', 's'))
        scope = dict(list(book['统计范围'].values)[1:])
        self.assertIn('07:00', scope['判定时间口径'])
        self.assertEqual(scope['责任工序读取列'], '责任工序')
        self.assertEqual(scope['已导入数据未见判定记录的业务日'], '2026-11-17、2026-11-19、2026-11-21')

    def test_person_reason_links_select_exact_detail_rows_within_this_workbook(self):
        result = self.export()
        book = self.workbook()
        detail = book['不良明细']
        headers = {cell.value: cell.column for cell in detail[2]}
        self.assertTrue({
            '业务日期', '判定时间', '责任人', '责任工序', '判定原因', '不良件数',
            '容器号', '报告时间', '报检人',
        }.issubset(headers))
        self.assertEqual(detail.max_row - 2, result['recordCount'])
        self.assertEqual(sum(detail.cell(row, headers['不良件数']).value
                             for row in range(3, detail.max_row + 1)), result['quantity'])

        def displayed(value):
            return value if value not in (None, '') else '（未填写）'

        links = {}
        for sheet, owner_col, reason_col in (
                (book['责任人-判定原因'], 1, 4),
                (book['判定原因-责任人'], 4, 1)):
            addresses = {}
            covered_rows = set()
            for row in sheet.iter_rows(min_row=3):
                owner, reason = row[owner_col].value, row[reason_col].value
                link = row[reason_col].hyperlink
                self.assertIsNotNone(link, (sheet.title, owner, reason))
                self.assertIsNone(link.target, (sheet.title, owner, reason))
                target, (_, top, _, bottom) = range_to_tuple(link.location)
                self.assertEqual(target, detail.title)
                self.assertGreaterEqual(top, 3)
                self.assertLessEqual(bottom, detail.max_row)
                self.assertEqual(bottom - top + 1, row[6].value)
                records = set(range(top, bottom + 1))
                self.assertTrue(covered_rows.isdisjoint(records))
                covered_rows.update(records)
                self.assertEqual(sum(detail.cell(i, headers['不良件数']).value for i in records), row[5].value)
                for i in records:
                    self.assertEqual(displayed(detail.cell(i, headers['责任人']).value), owner)
                    self.assertEqual(displayed(detail.cell(i, headers['判定原因']).value), reason)
                addresses[(owner, reason)] = (top, bottom)
            self.assertEqual(covered_rows, set(range(3, detail.max_row + 1)))
            links[sheet.title] = addresses

        owners = links['责任人-判定原因']
        self.assertEqual(owners, links['判定原因-责任人'])
        self.assertNotEqual(owners[('合成甲', 'PIN孔堵')], owners[('合成乙', 'PIN孔堵')])
        self.assertIn(('（未填写）', '（未填写）'), owners)
        literal_row, _ = owners[('=1+1', '=2+2')]
        self.assertEqual(detail.cell(literal_row, headers['责任人']).data_type, 's')
        self.assertEqual(detail.cell(literal_row, headers['判定原因']).data_type, 's')
        records_by_container = {
            detail.cell(i, headers['容器号']).value: i for i in range(3, detail.max_row + 1)
        }
        self.assertNotIn('合成-1', records_by_container)
        self.assertNotIn('合成-8', records_by_container)
        overnight = records_by_container['合成-3']
        self.assertTrue(str(detail.cell(overnight, headers['业务日期']).value).startswith('2026-11-16'))
        self.assertEqual(str(detail.cell(overnight, headers['判定时间']).value), '2026-11-17 03:30:00')
        inclusive_end = records_by_container['合成-7']
        self.assertTrue(str(detail.cell(inclusive_end, headers['业务日期']).value).startswith('2026-11-22'))

        back_links = [cell.hyperlink for cell in detail[1] if cell.hyperlink]
        self.assertEqual({range_to_tuple(link.location)[0] for link in back_links},
                         {'责任人-判定原因', '判定原因-责任人'})
        self.assertTrue(all(link.target is None for link in back_links))

    def test_report_applies_fixed_week_and_active_filters(self):
        query = {**self.query, 'filters': [
            {'field': self.ids['责任工序'], 'op': 'equals', 'values': ['装管'], 'caseSensitive': True},
            {'field': self.ids['判定原因'], 'op': 'equals', 'values': ['PIN孔堵'], 'caseSensitive': True},
        ]}
        result = self.export(query=query)
        self.assertEqual((result['recordCount'], result['quantity']), (3, 9))
        book = self.workbook()
        self.assertEqual([row[1] for row in list(book['责任人-判定原因'].values)[2:]], ['合成甲', '合成乙'])
        detail = book['不良明细']
        headers = {cell.value: cell.column for cell in detail[2]}
        self.assertEqual({detail.cell(i, headers['容器号']).value for i in range(3, detail.max_row + 1)},
                         {'合成-2', '合成-3', '合成-6'})
        scope = dict(list(book['统计范围'].values)[1:])
        self.assertEqual((scope['责任工序'], scope['判定原因']), ('等于 装管', '等于 PIN孔堵'))

    def test_rejects_stale_snapshot_invalid_weeks_and_overwrite(self):
        with self.assertRaisesRegex(ValueError, '重新查询'):
            self.export(revision=self.revision + 1)
        with self.assertRaisesRegex(ValueError, '周一'):
            self.export(weekStart='2026-11-17')
        with self.assertRaisesRegex(ValueError, '一个完整业务周'):
            self.export(query={**self.query, 'end': '2026-11-21'})
        with self.assertRaisesRegex(ValueError, '保存位置'):
            self.export(output=str(self.root / 'wrong.csv'))
        with self.assertRaisesRegex(ValueError, '没有符合'):
            self.export(weekStart='2026-11-02', query={**self.query, 'start': '2026-11-02',
                                                       'end': '2026-11-08'})
        self.assertFalse(self.output.exists())
        self.output.write_bytes(b'original')
        with self.assertRaisesRegex(ValueError, '已存在'):
            self.export()
        self.assertEqual(self.output.read_bytes(), b'original')

    def test_missing_responsibility_column_is_not_replaced_by_reporting_process(self):
        missing = {**self.source, 'columns': [col for col in self.source['columns']
                                               if col['id'] != self.ids['责任工序']]}
        with self.assertRaisesRegex(ValueError, '责任工序'):
            self.export(config={'sources': [missing]})
        self.assertFalse(self.output.exists())


if __name__ == '__main__':
    unittest.main()

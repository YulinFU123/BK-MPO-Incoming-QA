"""Exercise the same imported sources and dispatcher used by BI history."""
import csv
from datetime import date, timedelta
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from openpyxl import load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import history_comparison, history_comparison_report, judgment_calendar, service, store, tabular


class HistoryComparison(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(dir=os.environ.get('PLATFORM_TEST_ROOT'))
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.root = root
        folder = root / 'input'
        folder.mkdir()
        self.db = store.connect(root / 'analysis')
        self.addCleanup(self.db.close)
        path = folder / 'source.csv'
        start = date(2026, 10, 1)
        covered = [(f'{start + timedelta(days=i)} 08:00:00', '旁路', '其他', '合成乙', 1)
                   for i in range(46) if start + timedelta(days=i) != date(2026, 11, 12)]
        defects = [
            ('2026-10-01 08:00:00', '装管', '装管反', '合成甲', 3),
            ('2026-10-11 08:00:00', '装管', 'PIN孔堵', '合成甲', 7),
            ('2026-10-12 08:00:00', '装管', '超出同日数', '合成甲', 100),
            ('2026-11-02 08:00:00', '装管', 'PIN孔堵', '合成甲', 5),
            ('2026-11-04 08:00:00', '装管', '装管反', '合成甲', 4),
            ('2026-11-05 08:00:00', '装管', '超出同星期', '合成甲', 200),
            ('2026-11-10 06:59:59', '装管', '前天晚班', '合成甲', 12),
            ('2026-11-10 07:00:00', '装管', '装管反', '合成甲', 2),
            ('2026-11-11 06:59:59', '装管', 'PIN孔堵', '合成甲', 3),
            ('2026-11-10 12:00:00', '剪线', '长度异常', '合成丙', 5),
            ('2026-11-11 07:00:00', '装管', '装管反', '合成甲', 4),
            ('2026-11-12 06:59:59', '装管', '划伤', '合成甲', 2),
            ('2026-11-11 08:00:00', '并带', '并纤反', '合成丁', 8),
            ('2026-11-11 08:10:00', '并带', '装管反', '合成丁', 1),
            ('2026-11-11 08:20:00', '并带', '=1+1', '合成丁', 1),
            ('', '装管', '无有效时间', '合成甲', 100),
        ]
        defects.extend(('2026-11-11 08:30:00', '旁路', '扩展示例', f'合成其他{i:02d}', 1) for i in range(35))
        with path.open('w', encoding='utf-8-sig', newline='') as output:
            writer = csv.writer(output)
            writer.writerow(['容器号', '报告时间', '判定时间', '报告工序', '责任工序', '判定原因', '责任人', '数量'])
            for i, (judgment, process, reason, owner, quantity) in enumerate(covered + defects, 1):
                writer.writerow([f'TEST-{i}', '2026-09-20 12:35:09', judgment, '报告工序假值',
                                 process, reason, owner, quantity])
        self.source = {'id': 'source', 'name': '合成明细', 'folder': str(folder), 'kind': 'defects',
                       'sheet': '', 'headerRow': 0, 'unit': 'units', 'cutoff': 0, 'dateFormat': 'ymd',
                       'dateFromFilename': False, 'uniqueColumns': [], 'updateMode': 'append',
                       'coverage': 'rows', 'confirmed': True}
        info = tabular.inspect(path, self.source)
        self.source.update({key: info[key] for key in ('sheet', 'headerRow', 'mapping', 'columns', 'schema')})
        self.ids = {column['label']: column['id'] for column in self.source['columns']}
        self.source['mapping'].update(date=self.ids['报告时间'], process=self.ids['报告工序'],
                                      defect=self.ids['判定原因'], employee=self.ids['责任人'])
        imported = store.import_files(self.db, self.source)
        self.assertEqual((imported['errors'], imported['importedRows']), (0, len(covered + defects)))
        self.revision = store.revision(self.db)

    def request(self, day='2026-11-11', period='day', dimension='employee', filters=(), **kwargs):
        query = {'range': 'custom', 'start': day, 'end': day, 'filters': list(filters)}
        body = {'action': 'historyComparison', 'config': {'sources': [self.source]},
                'sourceId': self.source['id'], 'revision': self.revision, 'query': query,
                'anchor': day, 'period': period, 'dimension': dimension, **kwargs}
        return service.handle(self.db, body)

    def test_real_business_day_boundaries_and_same_scope_reason_changes(self):
        filters = [{'field': self.ids['责任工序'], 'op': 'in', 'values': ['装管']}]
        response = self.request(filters=filters)
        self.assertTrue(response['comparable'])
        self.assertEqual(response['current']['start'], '2026-11-11')
        self.assertEqual(response['previous']['start'], '2026-11-10')
        self.assertEqual(response['excludedUndated'], 1)
        owner = response['selected']
        self.assertEqual((owner['key'], owner['quantity'], owner['previous'], owner['change'], owner['growth']),
                         ('合成甲', 6, 5, 1, .2))
        self.assertTrue(owner['highest'])
        reasons = {row['key']: row for row in owner['reasons']['rows']}
        self.assertEqual(list(reasons), ['装管反', '划伤', 'PIN孔堵'])
        self.assertEqual((reasons['装管反']['change'], reasons['装管反']['growth']), (2, 1))
        self.assertEqual((reasons['划伤']['previous'], reasons['划伤']['state'], reasons['划伤']['growth']),
                         (0, 'new', None))
        self.assertEqual((reasons['PIN孔堵']['quantity'], reasons['PIN孔堵']['change'], reasons['PIN孔堵']['growth']),
                         (0, -3, -1))

    def test_all_dimensions_use_original_roles_and_search_does_not_change_peak(self):
        process = self.request(dimension='process', key='装管')
        keys = {row['key']: row for row in process['rows']}
        self.assertNotIn('报告工序假值', keys)
        self.assertEqual((keys['剪线']['quantity'], keys['剪线']['previous']), (0, 5))
        self.assertEqual(process['selected']['key'], '装管')
        reason = self.request(dimension='reason', search='装管反')
        self.assertEqual([row['key'] for row in reason['rows']], ['装管反'])
        self.assertFalse(reason['selected']['highest'])
        self.assertNotIn('reasons', reason['selected'])

    def test_equal_elapsed_days_use_week_and_month_calendar_boundaries(self):
        process_only = [{'field': self.ids['责任工序'], 'op': 'equals', 'values': ['装管']}]
        week = self.request(period='week', filters=process_only)
        self.assertEqual((week['current']['start'], week['current']['end'],
                          week['previous']['start'], week['previous']['end']),
                         ('2026-11-09', '2026-11-11', '2026-11-02', '2026-11-04'))
        self.assertEqual((week['selected']['quantity'], week['selected']['previous']), (23, 9))
        month = self.request(period='month', filters=process_only)
        self.assertEqual((month['previous']['start'], month['previous']['end']), ('2026-10-01', '2026-10-11'))
        self.assertEqual((month['selected']['quantity'], month['selected']['previous']), (232, 10))
        current, previous, trimmed = history_comparison.aligned_periods(date(2026, 3, 31), 'month')
        self.assertEqual((current[1], previous[1], trimmed), (date(2026, 3, 28), date(2026, 2, 28), 3))

    def test_absent_dates_and_fixed_date_facets_do_not_create_zero_baselines(self):
        missing = self.request('2026-11-12', key='合成甲')
        self.assertEqual(missing['current']['missing'], ['2026-11-12'])
        self.assertEqual(missing['previous']['covered'], 1)
        self.assertFalse(missing['comparable'])
        row = missing['selected']
        self.assertEqual((row['quantity'], row['previous'], row['change'], row['growth'], row['state']),
                         (None, None, None, None, 'unavailable'))
        with_date_filter = self.request(filters=[{'field': 'date', 'op': 'equals', 'values': ['2026-11-11']}])
        self.assertFalse(with_date_filter['comparable'])
        self.assertIn('固定日期', with_date_filter['comparisonReason'])
        self.assertIsNone(with_date_filter['selected']['change'])

    def test_anchor_and_revision_must_match_the_applied_query(self):
        with self.assertRaisesRegex(ValueError, '重新查询'):
            self.request(anchor='2026-11-10')
        with self.assertRaisesRegex(ValueError, '重新查询'):
            self.request(revision=self.revision + 1)

    def test_open_business_day_can_show_observed_count_without_comparing(self):
        with patch.object(judgment_calendar, 'last_completed_day', return_value='2026-11-10'):
            result = self.request(key='合成甲')
        self.assertFalse(result['current']['closed'])
        self.assertEqual(result['current']['covered'], 1)
        self.assertIn('尚未结束', result['comparisonReason'])
        self.assertEqual((result['selected']['quantity'], result['selected']['change']), (6, None))
        self.assertFalse(result['selected']['highest'])

    def export(self, day='2026-11-11', filters=(), **kwargs):
        path = self.root / '分项历史对比.xlsx'
        body = {'action': 'exportHistoryComparison', 'config': {'sources': [self.source]},
                'sourceId': self.source['id'], 'revision': self.revision, 'anchor': day,
                'query': {'range': 'custom', 'start': day, 'end': day, 'filters': list(filters)},
                'output': str(path), **kwargs}
        return service.handle(self.db, body), path

    def test_export_preserves_same_scope_and_all_three_periods(self):
        filters = [{'field': self.ids['责任工序'], 'op': 'in', 'values': ['装管']}]
        info, path = self.export(filters=filters)
        self.assertEqual(info['fileName'], path.name)
        self.assertEqual(info['recordCount'], 10)
        book = load_workbook(path)
        self.addCleanup(book.close)
        self.assertEqual(book.sheetnames, ['分项历史对比', '判定明细'])
        summary, details = book.worksheets
        self.assertIn('2026-11-02 至 2026-11-04', summary['A4'].value)
        self.assertIn('2026-10-01 至 2026-10-11', summary['A5'].value)
        self.assertIn('装管', summary['A6'].value)
        self.assertEqual(summary.freeze_panes, 'D9')
        self.assertEqual(details.max_row, info['recordCount'] * 3 + 2)
        owner = next(row for row in summary.iter_rows(min_row=9)
                     if [cell.value for cell in row[:3]] == ['责任人', '合成甲', None])
        expected = [6, 5, 1, .2, 23, 9, 14, 14 / 9, 232, 10, 222, 22.2]
        for cell, amount in zip(owner[3:], expected):
            self.assertAlmostEqual(cell.value, amount)
        self.assertEqual(owner[5].fill.fgColor.rgb, '00FCE8E6')
        self.assertEqual(owner[6].number_format, '+0.00%;-0.00%;0.00%')
        injury = next(row for row in summary.iter_rows(min_row=9)
                      if [cell.value for cell in row[:3]] == ['责任人', '合成甲', '划伤'])
        self.assertEqual([cell.value for cell in injury[3:7]], [2, 0, 2, '新增'])
        target = injury[2].hyperlink.location.split('!', 1)[1]
        linked = details[target]
        self.assertEqual(len(linked), 1)
        first = linked[0]
        self.assertEqual([x.value for x in first[2:9]],
                         ['2026-11-11', '2026-11-12 06:59:59', '合成甲', '装管', '划伤', 2,
                          '日·本期、周·本期、月·本期'])
        self.assertEqual(first[0].hyperlink.location, f"'分项历史对比'!C{injury[2].row}")
        self.assertFalse(any(row[5].value != '装管' for row in details.iter_rows(min_row=3)))

    def test_automatic_day_review_and_export_share_the_prior_covered_date(self):
        filters = [{'field': self.ids['责任工序'], 'op': 'in', 'values': ['装管']}]
        selection = {'range': 'calendarDay', 'filters': filters}
        with (patch.object(judgment_calendar, 'calendar_yesterday', return_value='2026-11-13'),
              patch.object(judgment_calendar, 'last_completed_day', return_value='2026-11-13')):
            day = self.request('2026-11-13', query=selection, key='合成甲')
            self.assertEqual(day['current']['start'], '2026-11-13')
            self.assertEqual(day['previous']['start'], '2026-11-11')
            self.assertEqual(day['previousLabel'], '上个有数据的业务日')
            self.assertTrue(day['comparable'])
            self.assertEqual((day['selected']['quantity'], day['selected']['previous'],
                              day['selected']['change']), (0, 6, -6))
            manual = self.request('2026-11-13', filters=filters, key='合成甲')
            self.assertEqual(manual['previous']['start'], '2026-11-12')
            self.assertFalse(manual['comparable'])
            week = self.request('2026-11-13', period='week', query=selection)
            self.assertEqual((week['previous']['start'], week['previous']['end']),
                             ('2026-11-02', '2026-11-06'))
            _, path = self.export('2026-11-13', query=selection)
        book = load_workbook(path)
        self.addCleanup(book.close)
        summary = book['分项历史对比']
        self.assertIn('上个有数据的业务日 2026-11-11', summary['A3'].value)
        self.assertEqual(summary['E8'].value, '日·上期')
        self.assertEqual([cell.value for cell in summary[9][3:7]], [0, 6, -6, -1])

        with (patch.object(judgment_calendar, 'calendar_yesterday', return_value='2026-11-17'),
              patch.object(judgment_calendar, 'last_completed_day', return_value='2026-11-17')):
            pinned = self.request('2026-11-13', filters=filters, key='合成甲', comparePreviousCoveredDay=True)
            self.assertEqual((pinned['current'], pinned['previous'], pinned['selected']),
                             (day['current'], day['previous'], day['selected']))
            pinned_week = self.request('2026-11-13', period='week', filters=filters,
                                       comparePreviousCoveredDay=True)
            self.assertEqual((pinned_week['current'], pinned_week['previous']),
                             (week['current'], week['previous']))
            pinned_path = self.root / '回查历史对比.xlsx'
            self.export('2026-11-13', filters=filters, comparePreviousCoveredDay=True, output=str(pinned_path))
            pinned_book = load_workbook(pinned_path)
            self.addCleanup(pinned_book.close)
            pinned_summary = pinned_book['分项历史对比']
            self.assertEqual(pinned_summary['A3'].value, summary['A3'].value)
            self.assertEqual([cell.value for cell in pinned_summary[9][3:7]], [0, 6, -6, -1])

        with (patch.object(judgment_calendar, 'calendar_yesterday', return_value='2026-11-17'),
              patch.object(judgment_calendar, 'last_completed_day', return_value='2026-11-17')):
            missing = self.request('2026-11-17', query={'range': 'calendarDay'}, key='合成乙')
        self.assertEqual(missing['current']['missing'], ['2026-11-17'])
        self.assertEqual(missing['previous']['start'], '2026-11-15')
        self.assertFalse(missing['comparable'])
        self.assertEqual((missing['selected']['quantity'], missing['selected']['previous'],
                          missing['selected']['change'], missing['selected']['growth']),
                         (None, 1, None, None))

    def test_export_links_distinguish_same_reason_and_save_plain_text(self):
        _, path = self.export()
        book = load_workbook(path)
        self.addCleanup(book.close)
        summary, details = book.worksheets
        people = {row[1].value for row in summary.iter_rows(min_row=9)
                  if row[0].value == '责任人' and row[2].value is None}
        self.assertIn('合成其他34', people)
        self.assertGreater(len(people), history_comparison.GROUP_PAGE_SIZE)
        link = {}
        for row in summary.iter_rows(min_row=9):
            if row[2].value == '装管反':
                linked = details[row[2].hyperlink.location.split('!', 1)[1]]
                link[row[0].value, row[1].value] = {(entry[4].value, entry[5].value) for entry in linked}
        self.assertEqual(link['责任人', '合成甲'], {('合成甲', '装管')})
        self.assertEqual(link['责任工序', '并带'], {('合成丁', '并带')})
        self.assertEqual(link['判定原因', None], {('合成甲', '装管'), ('合成丁', '并带')})
        reason = next(row[2] for row in summary.iter_rows(min_row=9) if row[2].value == '=1+1')
        self.assertEqual(reason.data_type, 's')
        for entry in details[reason.hyperlink.location.split('!', 1)[1]]:
            self.assertEqual((entry[6].value, entry[6].data_type), ('=1+1', 's'))
        content = path.read_bytes()
        with self.assertRaisesRegex(ValueError, '已存在'):
            self.export()
        self.assertEqual(path.read_bytes(), content)

    def test_export_retains_missing_coverage_and_rejects_stale_revision(self):
        with self.assertRaisesRegex(ValueError, '重新查询'):
            self.export(revision=self.revision + 1)
        info, path = self.export('2026-11-12')
        self.assertGreater(info['recordCount'], 0)
        book = load_workbook(path)
        self.addCleanup(book.close)
        summary = book['分项历史对比']
        self.assertIn('0/1 天', summary['A3'].value)
        total = summary[9]
        self.assertEqual([cell.value for cell in total[3:7]], [None, None, None, '—'])
        self.assertNotEqual(total[5].fill.fgColor.rgb, '00FCE8E6')

    def test_red_cutoff_keeps_third_place_ties_and_excludes_minor_growth(self):
        keys = [('reason', label, None) for label in '甲乙丙丁戊己']
        values = {key: [{'quantity': 20, 'change': change}] * 3
                  for key, change in zip(keys, [8, 7, 6, 6, 2, -1])}
        values[history_comparison_report.TOTAL] = [{'quantity': 100, 'change': 100}] * 3
        _, red = history_comparison_report.summary_order(values)
        self.assertEqual({key for key, period in red if period == 0}, set(keys[:4]))

    def test_export_zero_matches_still_contains_dates_and_filter_totals(self):
        filters = [{'field': self.ids['责任工序'], 'op': 'equals', 'values': ['不存在的工序']}]
        info, path = self.export(filters=filters)
        self.assertEqual((info['recordCount'], info['comparisonRows']), (0, 0))
        book = load_workbook(path)
        self.addCleanup(book.close)
        summary, details = book.worksheets
        self.assertEqual((summary['D9'].value, summary['E9'].value, summary['F9'].value), (0, 0, 0))
        self.assertEqual(details.max_row, 2)


if __name__ == '__main__':
    unittest.main()

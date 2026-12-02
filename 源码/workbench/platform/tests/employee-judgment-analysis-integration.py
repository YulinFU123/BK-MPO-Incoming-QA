"""Check the live analysis dispatcher, imported rows and judgment-day point details."""
import csv
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import employee_analysis, service, store, tabular


class EmployeeJudgmentAnalysis(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        folder = root / 'input'
        folder.mkdir()
        self.db = store.connect(root / 'analysis')
        self.addCleanup(self.db.close)
        path = folder / '2026-09-20.csv'
        with path.open('w', encoding='utf-8-sig', newline='') as output:
            writer = csv.writer(output)
            writer.writerow(['容器号', '报告时间', '判定时间', '责任工序', '判定原因', '责任人', '报检人', '数量'])
            for i, (judgment, process, reason, owner, quantity) in enumerate([
                ('2026-11-10 06:59:59', '剪线', 'CN_MMC_并纤反', '合成甲', 90),
                ('2026-11-10 07:00:00', '剪线', 'CN_MMC_并纤反', '合成甲', 2),
                ('2026-11-11 06:59:59', '装管', 'CN_MPO_装管反', '合成甲', 4),
                ('2026-11-10 21:46:00', '并带', 'CN_MMC_并纤反', '合成乙', 3),
                ('2026-11-10 22:00:00', '剥线', 'CN_MMC_并纤反', '', 1),
                ('2026-11-11 07:00:00', '装管', 'CN_MPO_装管反', '合成甲', 6),
                ('2026-11-11 09:00:00', '装管', 'PIN孔堵', '合成甲', 60),
                ('2026-11-11 17:30:00', '配料', 'CN_MPO_装管反', '合成丙', 70),
                ('', '装管', 'CN_MPO_装管反', '合成甲', 100),
            ], 1):
                writer.writerow([f'TEST-{i}', '2026-09-20 12:35:09', judgment, process, reason, owner, '合成报检人', quantity])
        self.source = {'id':'source', 'name':'合成原始数据', 'folder':str(folder), 'kind':'defects',
                       'sheet':'', 'headerRow':0, 'unit':'units', 'cutoff':0, 'dateFormat':'ymd',
                       'dateFromFilename':False, 'uniqueColumns':[], 'updateMode':'append',
                       'coverage':'rows', 'confirmed':True}
        info = tabular.inspect(path, self.source)
        self.source.update({key:info[key] for key in ('sheet','headerRow','mapping','columns','schema')})
        self.ids = {column['label']: column['id'] for column in self.source['columns']}
        self.source['mapping'].update(date=self.ids['报告时间'], process=self.ids['责任工序'],
                                      defect=self.ids['判定原因'], employee=self.ids['责任人'])
        result = store.import_files(self.db, self.source)
        self.assertEqual((result['errors'],result['importedRows']), (0,9))
        self.revision = store.revision(self.db)
        self.query = {'range':'custom','start':'2026-11-10','end':'2026-11-12','filters':[
            {'field':self.ids['责任工序'],'op':'in','values':['剪线','装管','并带','剥线']},
            {'field':self.ids['判定原因'],'op':'in','values':['CN_MMC_并纤反','CN_MPO_装管反']},
        ]}

    def run_action(self, action, **kwargs):
        return service.handle(self.db, {'action':action, 'config':{'sources':[self.source]},
                  'sourceId':self.source['id'], 'revision':self.revision, 'query':self.query, **kwargs})

    def test_main_trend_facet_people_and_exact_detail_share_one_judgment_scope(self):
        self.assertEqual(store.catalog(self.db, self.source)['start'], '2026-09-20')
        totals = self.run_action('analyze')
        self.assertEqual([p['quantity'] for p in totals['trend']], [10, 6, None])
        self.assertEqual(totals['quantity'], 16)
        self.assertIn('07:00', ' '.join(totals['warnings']))
        self.assertEqual(sum(f['count'] for f in self.run_action('facets', field=self.ids['责任人'])['values']), 5)
        result = self.run_action('employeeTrend')
        self.assertEqual(result['selectedEmployee'], '合成甲')
        self.assertEqual([(r['employee'],r['quantity']) for r in result['people']], [('合成甲',12),('合成乙',3)])
        self.assertEqual(result['excludedUndated'], 1)
        self.assertEqual(result['unassignedQuantity'], 1)
        self.assertEqual([p['share'] for p in result['points']], [.6,1,None])
        detail = self.run_action('employeeDetails', employee='合成甲',
                                 range={'start':'2026-11-10','end':'2026-11-10'})
        self.assertEqual((detail['recordCount'],detail['quantity']), (2,6))
        self.assertEqual({d['values'][self.ids['判定时间']] for d in detail['details']},
                         {'2026-11-10 07:00:00','2026-11-11 06:59:59'})
        self.assertTrue(all(d['date'] == '2026-11-10' and 'file' not in d for d in detail['details']))
        self.assertEqual([c['label'] for c in detail['columns'][:4]], ['判定时间','责任人','责任工序','判定原因'])

    def test_bucket_bounds_and_reject_stale_or_forged_points(self):
        result = self.run_action('employeeTrend', period='week', employee='合成乙')
        point, = result['points']
        self.assertEqual((point['start'],point['end'],point['quantity'],point['totalQuantity']),
                         ('2026-11-10','2026-11-12',3,16))
        result = self.run_action('employeeTrend', period='month')
        self.assertEqual(result['points'][0]['label'], '2026-11')
        with self.assertRaisesRegex(ValueError, '重新查询'):
            self.run_action('employeeTrend', revision=self.revision + 1)
        with self.assertRaisesRegex(ValueError, '节点'):
            self.run_action('employeeDetails', employee='合成甲',
                            range={'start':'2026-11-09','end':'2026-11-10'})
        with self.assertRaisesRegex(ValueError, '不在当前筛选'):
            self.run_action('employeeTrend', employee='合成丙')

    def test_categories_reconcile_with_selected_owner_and_filter_exact_details(self):
        result = self.run_action('employeeTrend', employee='合成甲')
        expected = [
            {'reason': 'CN_MPO_装管反', 'quantity': 10, 'recordCount': 2},
            {'reason': 'CN_MMC_并纤反', 'quantity': 2, 'recordCount': 1},
        ]
        self.assertEqual(result['reasonSummary']['items'], expected)
        self.assertEqual(result['reasonSummary']['highestQuantity'], 10)
        self.assertEqual(sum(item['quantity'] for item in expected), result['people'][0]['quantity'])
        point = {'start': '2026-11-10', 'end': '2026-11-10'}
        bucket = self.run_action('employeeDetails', employee='合成甲', range=point)
        self.assertEqual([item['quantity'] for item in bucket['reasonSummary']['items']], [4, 2])
        whole = self.run_action('employeeDetails', employee='合成甲', range=result['range'],
                                employeeReason='CN_MPO_装管反')
        self.assertEqual((whole['recordCount'], whole['quantity']), (2, 10))
        self.assertTrue(all(row['values'][self.ids['判定原因']] == 'CN_MPO_装管反' for row in whole['details']))
        scoped = self.run_action('employeeDetails', employee='合成甲', range=point, employeeReason='CN_MPO_装管反')
        self.assertEqual((scoped['recordCount'], scoped['quantity']), (1, 4))
        self.assertEqual(scoped['details'][0]['date'], '2026-11-10')
        self.assertEqual(scoped['details'][0]['values'][self.ids['判定时间']], '2026-11-11 06:59:59')
        excluded = self.run_action('employeeDetails', employee='合成甲', range=result['range'], employeeReason='PIN孔堵')
        self.assertEqual((excluded['recordCount'], excluded['quantity']), (0, 0))
        with self.assertRaisesRegex(ValueError, '当前筛选区间'):
            self.run_action('employeeDetails', employee='合成甲', employeeReason='CN_MPO_装管反',
                            range={'start':'2026-11-09', 'end':'2026-11-12'})

    def test_category_pagination_and_unbound_reason_are_distinct_from_an_empty_cell(self):
        rows = [{'values': {'reason': '原因' + str(n)}, 'quantity': n} for n in range(1, 9)]
        rows.append({'values': {'reason': None}, 'quantity': 1})
        self.assertIsNone(employee_analysis.reason_summary(rows, '', 1))
        page = employee_analysis.reason_summary(rows, 'reason', 2)
        self.assertEqual((page['page'], page['pages'], page['highestQuantity']), (2, 2, 8))
        self.assertEqual(page['items'], [{'reason': '原因1', 'quantity': 1, 'recordCount': 1}])
        blank = next(item for item in employee_analysis.reason_summary(rows, 'reason', 1)['items'] if not item['reason'])
        self.assertEqual(blank, {'reason': '', 'quantity': 1, 'recordCount': 1})
        reason = self.source['mapping']['defect']
        unchanged = employee_analysis.judgment_reason_field(self.source, {}, {})
        self.assertEqual(unchanged, reason)
        other = {**self.source, 'columns': [{**column, 'label': '报告异常代码'} if column['id'] == reason else column
                                            for column in self.source['columns']]}
        self.assertEqual(employee_analysis.judgment_reason_field(other, {}, {}), '')
        self.assertEqual(employee_analysis.judgment_reason_field(other, {}, {'判定原因': reason}), reason)


if __name__ == '__main__':
    unittest.main()

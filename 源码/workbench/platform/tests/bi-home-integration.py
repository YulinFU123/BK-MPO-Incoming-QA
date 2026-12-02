"""Synthetic offline XLSX -> original BI -> read-only homepage projection."""
from datetime import date, timedelta
from pathlib import Path
import hashlib
import importlib.util
import json
import os
import unittest
import uuid
import openpyxl

PLATFORM = Path(__file__).resolve().parents[1]
BI_SOURCE = Path(os.environ.get('PLATFORM_BI_TEST_SOURCE') or PLATFORM.parent / 'bi')
ROOT = Path(os.environ['PLATFORM_QA_ROOT']) / ('bi-home-' + uuid.uuid4().hex)
ROOT.mkdir(parents=True)
spec = importlib.util.spec_from_file_location('worker_home_tests', PLATFORM / 'desktop/bi-worker.py')
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
panel, _ = worker.prepare(BI_SOURCE, ROOT / 'initial')
import daily


class HomeTests(unittest.TestCase):
    def setUp(self):
        self.base = ROOT / uuid.uuid4().hex
        self.base.mkdir()
        panel.BASE = self.base
        self.policy = worker.PathPolicy(self.base)
        self.q = {'start': '2026-10-01', 'end': '2026-10-30', 'grain': 'day', 'filters': {}, 'page': 1, 'pageSize': 10}
        self.pref = {'mode': 'auto', 'channel': 'auto', 'dailyScope': '', 'employee': ''}

    def file(self, quantities=(100,), date='2026-10-29', items=None, employee='合成员工', folder=None,
             preheader=True, process_fields=None):
        folder = folder or self.base
        folder.mkdir(exist_ok=True)
        file = folder / ('data' + uuid.uuid4().hex + '.xlsx')
        book = openpyxl.Workbook(); sheet = book.active
        if preheader: sheet.append(['Synthetic source'])
        if process_fields is None:
            process_fields = {'Workflow Category in Charge': ['装管'] * len(quantities)}
        sheet.append(['Work Date', 'Employee in Charge', 'Resource Name Category', 'Connector Type', 'Shift',
                      'Sum of Qty', 'Disposition Type', 'Defect Code', 'SN', 'NC Number', *process_fields])
        for i, qty in enumerate(quantities):
            sheet.append([date, employee, 'BK_5F', 'MPO-MPO', '白班', qty, 'Scrap',
                          items[i] if items else '装管反', '0012' if i < 2 else '12', 'NC-' + str(i),
                          *(values[i] for values in process_fields.values())])
        book.save(file); book.close()
        return file

    def ingest(self, file, scope='Synthetic A', replace=False):
        return daily.ingest(self.base, {'path': str(file), 'kind': 'quality', 'scope': scope, 'replace': replace})

    def home(self, **overrides):
        return worker.dispatch(panel, self.policy, '/api/fusion/home', {'query': self.q, 'preference': self.pref, **overrides})

    def test_bi_only_is_available_and_files_are_unchanged(self):
        file = self.file(); self.ingest(file)
        db = self.base / '日报历史/snapshots.sqlite'
        before = [hashlib.sha256(p.read_bytes()).hexdigest() for p in (file, db)]
        r = self.home()
        self.assertEqual((r['state'], r['quantity'], r['rowCount']), ('available', 100, 1))
        self.assertEqual((r['grouping']['label'], r['grouping']['sourceColumn']),
                         ('责任工序', 'Workflow Category in Charge'))
        self.assertIsNone(r['rate']); self.assertEqual(r['unit'], 'pcs')
        self.assertEqual(before, [hashlib.sha256(p.read_bytes()).hexdigest() for p in (file, db)])

    def test_daily_original_responsibility_drives_ranking_filters_and_drill(self):
        file = self.file((12, 8, 4), process_fields={
            'Workflow Category in Charge': ['旧工序'] * 3,
            'Workflow Step Name': ['检验', '包装', '测试'],
            'Workflow Step in Charge': ['CN-MPO-装管', 'CN-MMC-剪线', 'CN-LCD-装管'],
            '责任工序': ['装管', '剪线', ''],
        })
        self.ingest(file)
        result = self.home()
        self.assertEqual((result['grouping']['label'], result['grouping']['sourceColumn']), ('责任工序', '责任工序'))
        self.assertEqual(result['processes'], [
            {'value': '装管', 'count': 12}, {'value': '剪线', 'count': 8}, {'value': '', 'count': 4},
        ])
        self.assertEqual(result['options']['process'], ['剪线', '装管'])
        self.q['filters'] = {'process': '装管'}
        filtered = self.home()
        self.assertEqual((filtered['quantity'], filtered['rows'][0]['process']), (12, '装管'))
        self.q['filters'] = {}
        drill = self.home(biFilter={'field': 'process', 'value': '剪线'}, exportRows=True)
        self.assertEqual((drill['quantity'], [row['process'] for row in drill['rows']]), (8, ['剪线']))
        blank = self.home(biFilter={'field': 'process', 'value': ''})
        self.assertEqual(blank['quantity'], 4)

    def test_history_verified_step_preserves_shared_report_filter_and_saved_mapping(self):
        self.pref['channel'] = 'history'
        self.file((12, 8), folder=self.base / '每日原表', preheader=False, process_fields={
            'Workflow Step Name': ['检验', '包装'],
            'Workflow Step in Charge': ['CN-MPO-装管', 'CN-MMC-剪线'],
            'Process Type in Charge': ['MPO', 'MMC'],
        })
        config = panel.engine.default_config()
        config['fieldmap']['Workflow Step Name'] = {'role': '责任工序', 'show': True}
        config['rules'] = [{'enabled': True, 'col': 'Workflow Step Name', 'op': '等于', 'vals': ['检验']}]
        panel.engine.save_config_file(self.base, config)
        config_file = self.base / 'config.json'
        before = config_file.read_bytes()
        result = self.home()
        self.assertEqual(result['quantity'], 12)
        self.assertEqual((result['grouping']['label'], result['grouping']['sourceColumn']),
                         ('责任工序', 'Workflow Step in Charge'))
        self.assertEqual(result['processes'], [{'value': 'CN-MPO-装管', 'count': 12}])
        self.assertEqual(result['options']['process'], ['CN-MPO-装管'])
        self.assertEqual(config_file.read_bytes(), before)
        self.assertEqual(self.home(biFilter={'field': 'process', 'value': '检验'})['quantity'], 0)

    def test_history_omits_report_and_product_when_responsibility_is_unknown(self):
        self.pref['channel'] = 'history'
        self.file(folder=self.base / '每日原表', preheader=False, process_fields={
            'Workflow Step Name': ['检验'], 'Process Type in Charge': ['MPO'],
        })
        for wrong in ('Workflow Step Name', 'Process Type in Charge'):
            with self.subTest(wrong=wrong):
                config = panel.engine.default_config()
                config['fieldmap'][wrong] = {'role': '责任工序', 'show': True}
                panel.engine.save_config_file(self.base, config)
                result = self.home()
                self.assertEqual(result['quantity'], 100)
                self.assertEqual(result['grouping']['sourceColumn'], '')
                self.assertIn('责任工序', result['grouping']['reason'])
                self.assertEqual((result['processes'], result['options']['process'], result['rows'][0]['process']),
                                 ([], [], ''))
                self.assertEqual(self.home(biFilter={'field': 'process', 'value': ''})['quantity'], 0)

    def test_history_preserves_configured_generic_process_with_neutral_label(self):
        self.pref['channel'] = 'history'
        self.file(folder=self.base / '每日原表', preheader=False, process_fields={'工序': ['装管']})
        config = panel.engine.default_config()
        config['fieldmap']['工序'] = {'role': '责任工序', 'show': True}
        panel.engine.save_config_file(self.base, config)
        result = self.home()
        self.assertEqual((result['grouping']['label'], result['grouping']['sourceColumn']), ('工序', '工序'))
        self.assertEqual(result['processes'], [{'value': '装管', 'count': 100}])

    def test_daily_scope_retains_legacy_rows_after_source_adds_responsibility_column(self):
        self.ingest(self.file((12,), '2026-10-28'))
        self.ingest(self.file((8,), process_fields={
            'Workflow Category in Charge': ['旧工序'], '责任工序': ['剪线'], '报告工序': ['测试'],
        }))
        result = self.home()
        self.assertEqual(result['quantity'], 20)
        self.assertEqual(result['processes'], [{'value': '装管', 'count': 12}, {'value': '剪线', 'count': 8}])
        self.assertEqual(result['grouping']['sourceColumn'], 'Workflow Category in Charge / 责任工序')

    def test_multiple_scopes_require_selection_and_never_sum(self):
        self.ingest(self.file((100,)), 'Synthetic A'); self.ingest(self.file((200,)), 'Synthetic B')
        r = self.home(); self.assertEqual(r['state'], 'needs-scope'); self.assertNotIn('quantity', r)
        self.pref['dailyScope'] = 'Synthetic A'
        self.assertEqual(self.home()['quantity'], 100)

    def test_same_file_repeat_does_not_double_the_home_total(self):
        file = self.file(); self.ingest(file); self.ingest(file)
        self.assertEqual(self.home()['quantity'], 100)
        self.assertEqual(len(daily.state(self.base)['history']), 1)

    def test_snapshot_replacement_invalidates_cache_without_adding_old_rows(self):
        self.ingest(self.file()); self.assertEqual(self.home()['quantity'], 100)
        new = self.file((200,))
        with self.assertRaises(ValueError): self.ingest(new)
        self.assertEqual(self.home()['quantity'], 100)
        self.ingest(new, replace=True)
        self.assertEqual(self.home()['quantity'], 200)

    def test_employee_is_separate_from_manual_owner_and_reporter(self):
        self.ingest(self.file())
        self.q['filters'] = {'owner': '合成员工'}
        self.assertEqual(self.home()['state'], 'unsupported-filter')
        self.q['filters'] = {'reporter': '合成员工'}
        self.assertEqual(self.home()['state'], 'unsupported-filter')
        self.q['filters'] = {}; self.pref['employee'] = '另一个员工'
        self.assertEqual(self.home()['quantity'], 0)
        self.pref['employee'] = '合成员工'
        self.assertEqual(self.home()['quantity'], 100)

    def test_exact_items_and_identifiers_preserve_multiple_defects_for_same_sn(self):
        self.ingest(self.file((5, 7, 3), items=['装管反', '断裂', '装管反']))
        r = self.home(); self.assertEqual(r['quantity'], 15); self.assertEqual(r['rowCount'], 3)
        self.assertEqual({row['sn'] for row in r['rows']}, {'0012', '12'})
        self.q['filters'] = {'issue': '装管反'}
        r = self.home(); self.assertEqual(r['quantity'], 8); self.assertEqual(r['total'], 2)
        self.assertEqual(sum(x['count'] for x in r['issues']), 8)

    def test_missing_days_are_null_and_not_false_zero_or_comparable(self):
        self.ingest(self.file())
        r = self.home()
        self.assertIsNone(r['trend'][0]['quantity']); self.assertIsNone(r['previousQuantity'])
        self.assertEqual(next(x for x in r['trend'] if x['start'] == '2026-10-29')['quantity'], 100)

    def test_verified_zero_remains_valid_bi_data(self):
        self.ingest(self.file((0,)))
        r = self.home(); self.assertEqual(r['state'], 'available'); self.assertEqual(r['quantity'], 0)

    def test_calendar_overview_uses_explicit_anchor_and_distinguishes_zero(self):
        self.ingest(self.file((5,), '2025-12-01'))
        self.ingest(self.file((0,), '2025-12-02'))
        r = self.home(query={**self.q, 'periodOverview': True, 'periodAnchor': '2025-12-02'})
        self.assertEqual((r['range'], r['quantity']), ({'start': '2025-12-02', 'end': '2025-12-02'}, 0))
        self.assertEqual(len(r['periodTrend']), 14)
        self.assertIsNone(r['periodTrend'][0]['quantity'])
        compare = r['periodComparison']
        self.assertEqual((compare['previous']['quantity'], compare['current']['quantity']), (5, 0))
        self.assertEqual((compare['complete'], compare['delta'], compare['changeRate']), (True, -5, -1))
        self.assertEqual(r['issueChanges']['rows'], [{'value': '装管反', 'current': 0, 'previous': 5, 'delta': -5}])
        exported = self.home(query={**self.q, **r['range']}, exportRows=True)
        self.assertEqual(r['revision'], exported['revision'])
        self.assertEqual(len(exported['rows']), 1)

    def test_calendar_overview_aligns_partial_week_but_does_not_guess_missing_days(self):
        for day, qty in [('2026-11-09', 6), ('2026-11-11', 12), ('2026-11-16', 8), ('2026-11-17', 2)]:
            self.ingest(self.file((qty,), day))
        r = self.home(query={**self.q, 'grain': 'week', 'periodOverview': True, 'periodAnchor': '2026-11-17'})
        self.assertEqual(len(r['periodTrend']), 8)
        compare = r['periodComparison']
        self.assertEqual(r['range'], {'start': '2026-11-16', 'end': '2026-11-17'})
        self.assertEqual((compare['previous']['start'], compare['previous']['end']), ('2026-11-09', '2026-11-10'))
        self.assertEqual((compare['current']['quantity'], compare['previous']['quantity']), (10, 6))
        self.assertEqual((compare['previous']['covered'], compare['previous']['days']), (1, 2))
        self.assertFalse(compare['complete'])
        self.assertIsNone(compare['delta'])
        self.assertEqual((r['issueChanges']['state'], r['issueChanges']['rows']), ('incomplete', []))

    def test_calendar_overview_returns_local_yesterday_when_legacy_data_is_older(self):
        self.ingest(self.file((19,), '2025-01-01'))
        cutoff = (date.today() - timedelta(days=1)).isoformat()
        result = self.home(query={**self.q, 'periodOverview': True})
        self.assertEqual(result['range'], {'start': cutoff, 'end': cutoff})
        self.assertEqual(result['state'], 'empty')
        self.assertIsNone(result['periodComparison']['current']['quantity'])

    def test_export_and_pages_share_revision_and_sum(self):
        self.ingest(self.file(tuple(range(1, 16))))
        self.q.update(page=2, pageSize=5)
        r = self.home(); self.assertEqual(len(r['rows']), 5); self.assertEqual(r['total'], 15)
        self.pref['mode'] = 'bi'
        exported = self.home(exportRows=True)
        self.assertEqual(r['revision'], exported['revision'])
        self.assertEqual(len(exported['rows']), 15)
        self.assertEqual(sum(row['quantity'] for row in exported['rows']), exported['quantity'])

    def test_all_dates_includes_old_import_without_changing_default_range(self):
        self.ingest(self.file(date='2025-10-29'))
        self.assertEqual(self.home()['state'], 'empty')
        r = self.home(allDates=True)
        self.assertEqual(r['state'], 'available'); self.assertEqual(r['range']['start'], '2025-10-29')

    def test_daily_and_historical_copies_are_alternatives_not_additive(self):
        file = self.file(preheader=False, folder=self.base / '每日原表')
        self.ingest(file)
        auto = self.home(); self.assertEqual(auto['channel'], 'daily'); self.assertEqual(auto['quantity'], 100)
        self.pref['channel'] = 'history'
        history = self.home(); self.assertEqual(history['channel'], 'history'); self.assertEqual(history['quantity'], 100)

    def test_blank_drill_is_exact_instead_of_becoming_all(self):
        self.ingest(self.file((5, 7), items=['', '装管反']))
        r = self.home(biFilter={'field': 'issue', 'value': ''})
        self.assertEqual(r['quantity'], 5); self.assertEqual(r['rowCount'], 1)

    def test_cached_data_is_isolated_between_workspaces(self):
        self.ingest(self.file()); self.assertEqual(self.home()['quantity'], 100)
        first = self.base
        self.base = ROOT / uuid.uuid4().hex; self.base.mkdir()
        panel.BASE = self.base; self.policy = worker.PathPolicy(self.base)
        self.assertEqual(self.home()['state'], 'empty')
        self.ingest(self.file((200,))); self.assertEqual(self.home()['quantity'], 200)
        self.base = first; panel.BASE = first; self.policy = worker.PathPolicy(first)
        self.assertEqual(self.home()['quantity'], 100)


if __name__ == '__main__': unittest.main()

"""Synthetic-only native BI/home connection and source-scope regression."""
from pathlib import Path
from datetime import date, datetime, timedelta
import importlib.util
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('studio_fixture', Path(__file__).with_name('analysis-studio-integration.py'))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
from lab_engine import judgment_calendar, service, store


class NativeHomeTests(unittest.TestCase):
    setUp = fixture.StudioTests.setUp
    tearDown = fixture.StudioTests.tearDown
    workbook = fixture.StudioTests.workbook
    source = fixture.StudioTests.source
    fixture = fixture.StudioTests.fixture

    def home(self, source, **patch):
        body = {'action': 'home', 'config': {'sources': [source], 'activeSource': source['id']},
                'query': {'start': '2026-09-19', 'end': '2026-09-20', 'grain': 'day', 'pageSize': 10, 'page': 1, 'filters': {}},
                'preference': {}}
        body.update(patch)
        return service.handle(self.db, body)

    def test_shared_store_shows_same_rows_and_quantity_with_missing_denominator(self):
        s, _, _ = self.fixture()
        r = self.home(s)
        self.assertEqual(r['state'], 'available')
        self.assertEqual(r['quantity'], 5)
        self.assertEqual(r['rowCount'], 2)
        self.assertEqual(r['channel'], 'studio')
        self.assertIsNone(r['rate']['value'])
        self.assertIsNone(r['rate']['denominator'])
        self.assertIn('产量来源', r['rate']['reason'])
        self.assertEqual(r['unitLabel'], '件')
        self.assertEqual(sum(p['count'] for p in r['issues']), 5)

    def test_home_uses_all_chart_filters_in_rankings_and_employee_drill(self):
        self.workbook(self.folder / 'source.xlsx', [
            ['日期', '报告工序', '责任工序', '判定原因', '数量', 'Employee in Charge'],
            ['2026-09-19', '检测', 'CN-LC-剪线', '物料少穿', 2, '甲'],
            ['2026-09-19', '检测', 'CN-MPO-装管', '装管反', 7, '乙'],
            ['2026-09-19', '检测', 'CN-MPO-装管返修', '装管反', 11, '乙'],
            ['2026-09-19', '检测', 'CN-MPO-装管', '无纤', 13, '乙'],
            ['2026-09-19', '剪线', '检测', '物料少穿', 17, '甲'],
        ])
        source = self.source(self.folder)
        store.import_files(self.db, source)
        ids = {column['label']: column['id'] for column in source['columns']}
        rules = [
            {'field': ids['责任工序'], 'op': 'contains', 'values': ['剪线', '装管'], 'caseSensitive': False},
            {'field': ids['责任工序'], 'op': 'notContains', 'values': ['返修'], 'caseSensitive': False},
            {'field': ids['判定原因'], 'op': 'in', 'values': ['物料少穿', '装管反'], 'caseSensitive': False},
        ]
        selection = {'range': 'custom', 'start': '2026-09-19', 'end': '2026-09-19', 'filters': rules}
        config = {'sources': [source], 'activeSource': source['id'],
                  'sharedAnalysis': {'sourceId': source['id'], 'period': 'day', 'query': selection}}
        result = self.home(source, config=config)
        self.assertEqual((result['quantity'], result['rowCount']), (9, 2))
        self.assertEqual(result['employees'], [{'value': '乙', 'count': 7}, {'value': '甲', 'count': 2}])
        self.assertEqual(result['issues'], [{'value': '装管反', 'count': 7}, {'value': '物料少穿', 'count': 2}])
        drill = self.home(source, config=config, biFilter={'field': 'employee', 'value': '乙'})
        self.assertEqual((drill['quantity'], drill['total']), (7, 1))
        self.assertEqual(drill['rows'][0]['issue'], '装管反')
        self.assertEqual(drill['analysisLink']['query']['filters'][:-1], rules)

    def test_confirmed_production_uses_home_scope_and_weighted_rate(self):
        source, production, _ = self.fixture()
        config = {'sources': [source, production], 'activeSource': source['id'],
                  'productionSource': production['id']}
        query = {'start': '2026-09-19', 'end': '2026-09-20', 'grain': 'day',
                 'filters': {'process': '装管', 'shift': '白班'}, 'pageSize': 5}
        result = self.home(source, config=config, query=query)
        self.assertEqual((result['rate']['denominator'], result['rowCount']), (4000, 2))
        self.assertAlmostEqual(result['rate']['value'], 5 / 4000)
        self.assertEqual(result['rate']['reason'], '')
        scoped = self.home(source, config=config,
                           query={**query, 'periodOverview': True, 'periodAnchor': '2026-09-19'})
        self.assertEqual(scoped['range'], {'start': '2026-09-19', 'end': '2026-09-19'})
        self.assertEqual(scoped['rate']['denominator'], 1000)
        self.assertAlmostEqual(scoped['rate']['value'], 2 / 1000)
        mismatched = self.home(source, config=config,
                               query={**query, 'filters': {**query['filters'], 'issue': '断裂'}})
        self.assertEqual(mismatched['quantity'], 3)
        self.assertIsNone(mismatched['rate']['value'])
        self.assertIsNone(mismatched['rate']['denominator'])
        self.assertIn('不良项', mismatched['rate']['reason'])
        incomplete = self.home(source, config=config, query={**query, 'start': '2026-09-18'})
        self.assertEqual(incomplete['quantity'], 5)
        self.assertIsNone(incomplete['rate']['value'])
        self.assertIn('数据覆盖不完整', incomplete['rate']['reason'])
        events = {**source, 'unit': 'events'}
        unknown_units = self.home(events, config={**config, 'sources': [events, production]}, query=query)
        self.assertEqual(unknown_units['quantity'], 5)
        self.assertIsNone(unknown_units['rate']['value'])
        self.assertIn('按件去重', unknown_units['rate']['reason'])

    def test_linked_home_rate_matches_judgment_day_and_saved_workbench_selectors(self):
        self.workbook(self.folder / 'shifts.xlsx', [
            ['日期', '判定时间', '工序', '班次', '不良项', '数量'],
            ['2026-09-19', datetime(2026, 9, 19, 22), '装管', '晚班', '反向', 2],
            ['2026-09-20', datetime(2026, 9, 20, 6, 59, 59), '装管', '晚班', '反向', 3],
            ['2026-09-20', datetime(2026, 9, 20, 7), '装管', '白班', '反向', 6],
            ['2026-09-19', datetime(2026, 9, 19, 22), '包装', '晚班', '其他', 7],
        ])
        self.workbook(self.prod / 'output.xlsx', [
            ['生产日期', '工序', '班次', '产量'],
            ['2026-09-19', '装管', '晚班', 1000],
            ['2026-09-19', '包装', '晚班', 3333],
            ['2026-09-20', '装管', '白班', 2000],
        ])
        source = self.source(self.folder)
        production = self.source(self.prod, 'production')
        self.assertEqual(store.import_files(self.db, source)['importedRows'], 4)
        self.assertEqual(store.import_files(self.db, production)['importedRows'], 3)
        filters = [{'field': source['mapping']['process'], 'op': 'in', 'values': ['装管'], 'caseSensitive': True},
                   {'field': 'shift', 'op': 'equals', 'values': ['晚班'], 'caseSensitive': True}]
        selection = {'range': 'recent7', 'filters': filters}
        config = {'sources': [source, production], 'activeSource': source['id'], 'productionSource': production['id'],
                  'sharedAnalysis': {'sourceId': source['id'], 'period': 'week', 'query': selection}}
        query = {'start': '2026-09-10', 'end': '2026-09-20', 'grain': 'day',
                 'periodOverview': True, 'periodAnchor': '2026-09-19', 'filters': {}}
        result = self.home(source, config=config, query=query)
        self.assertEqual((result['quantity'], result['rowCount'], result['rate']['denominator']), (5, 2, 1000))
        self.assertAlmostEqual(result['rate']['value'], 5 / 1000)
        missing_cohort = self.home(source, config=config, query={**query, 'periodAnchor': '2026-09-20'})
        self.assertEqual(missing_cohort['quantity'], 0)
        self.assertIsNone(missing_cohort['rate']['value'])
        self.assertIn('没有匹配产量', missing_cohort['rate']['reason'])

    def test_production_scope_mismatch_never_hides_available_defect_data(self):
        source, production, _ = self.fixture()
        broken_production = {**production, 'mapping': {**production['mapping'], 'shift': ''}}
        config = {'sources': [source, broken_production], 'activeSource': source['id'],
                  'productionSource': broken_production['id']}
        result = self.home(source, config=config)
        self.assertEqual((result['state'], result['quantity']), ('available', 5))
        self.assertIsNone(result['rate']['value'])
        self.assertIn('重新导入', result['rate']['reason'])

    def test_missing_output_date_is_not_assumed_to_have_zero_production(self):
        self.workbook(self.folder / 'defects.xlsx', [
            ['日期', '工序', '班次', '不良项', '数量'],
            ['2026-09-19', '装管', '白班', '断裂', 2],
            ['2026-09-20', '包装', '白班', '其他', 3],
        ])
        self.workbook(self.prod / 'output.xlsx', [
            ['生产日期', '工序', '班次', '产量'],
            ['2026-09-19', '装管', '白班', 1000],
        ])
        source = {**self.source(self.folder), 'coverage': 'daily_complete'}
        production = self.source(self.prod, 'production')
        store.import_files(self.db, source)
        store.import_files(self.db, production)
        config = {'sources': [source, production], 'activeSource': source['id'],
                  'productionSource': production['id']}
        query = {'start': '2026-09-19', 'end': '2026-09-20', 'grain': 'day',
                 'periodOverview': False, 'filters': {'process': '装管'}}
        missing = self.home(source, config=config, query=query)
        self.assertEqual(missing['quantity'], 2)
        self.assertIsNone(missing['rate']['value'])
        self.assertIn('缺少对应实际产量', missing['rate']['reason'])
        filters = [
            {'field': 'process', 'op': 'equals', 'values': ['装管'], 'caseSensitive': True},
            {'field': 'date', 'op': 'equals', 'values': ['2026-09-19'], 'caseSensitive': True},
        ]
        config['sharedAnalysis'] = {'sourceId': source['id'], 'period': 'day',
            'query': {'range': 'all', 'filters': filters}}
        scoped = self.home(source, config=config, query=query)
        self.assertEqual(scoped['rate']['denominator'], 1000)
        self.assertAlmostEqual(scoped['rate']['value'], 2 / 1000)

    def test_one_cohort_cannot_be_hidden_by_other_cohorts_output(self):
        self.workbook(self.folder / 'defects.xlsx', [
            ['日期', '工序', '班次', '不良项', '数量'],
            ['2026-09-19', '装管', '白班', '断裂', 2],
            ['2026-09-20', '装管', '白班', '其他', 3],
        ])
        self.workbook(self.prod / 'output.xlsx', [
            ['生产日期', '工序', '班次', '产量'],
            ['2026-09-19', '装管', '白班', 1],
            ['2026-09-20', '装管', '白班', 3000],
        ])
        source, production = self.source(self.folder), self.source(self.prod, 'production')
        store.import_files(self.db, source)
        store.import_files(self.db, production)
        config = {'sources': [source, production], 'activeSource': source['id'],
                  'productionSource': production['id']}
        result = self.home(source, config=config)
        self.assertEqual(result['quantity'], 5)
        self.assertIsNone(result['rate']['value'])
        self.assertIn('不良件数超过产量', result['rate']['reason'])

    def test_report_process_binding_is_rejected_and_all_home_views_use_responsibility(self):
        self.workbook(self.folder / 'process-columns.xlsx', [
            ['日期', '报告工序', 'Workflow Step Name', 'Workflow Category in Charge',
             'Workflow Step in Charge', '不良项', '数量', '班次'],
            ['2026-09-19', '复判', '外观检验', '装配', '装管', '反向', 6, '白班'],
            ['2026-09-19', '抽检', '外观检验', '前段', '剪线', '断裂', 2, '白班'],
            ['2026-09-20', '抽检', '外观检验', '装配', '装管', '反向', 3, '白班'],
        ])
        source = self.source(self.folder)
        ids = {col['label']: col['id'] for col in source['columns']}
        source['mapping']['process'] = ids['报告工序']
        store.import_files(self.db, source)
        revision = store.revision(self.db)
        saved = {source['id']: {'process': ids['Workflow Step Name']}}
        query = {'start': '2026-09-19', 'end': '2026-09-20', 'grain': 'day',
                 'filters': {'process': '外观检验'}}

        result = self.home(source, homeColumns=saved, query=query)
        self.assertEqual(result['grouping']['label'], '责任工序')
        self.assertEqual(result['grouping']['sourceColumn'], 'Workflow Step in Charge')
        self.assertEqual(result['homeFields']['saved']['process'], ids['Workflow Step Name'])
        self.assertEqual(result['homeFields']['effective']['process'], ids['Workflow Step in Charge'])
        self.assertEqual(result['homeFields']['rejected'], ['process'])
        self.assertIn('Workflow Step Name', result['homeFields']['rejectedProcess'])
        self.assertEqual(result['homeFields']['resetProcessFilter'], '外观检验')
        options = {col['label']: col['allowedForProcess'] for col in result['homeFields']['columns']}
        self.assertEqual([options[name] for name in ('报告工序', 'Workflow Step Name', 'Workflow Category in Charge')],
                         [False, False, True])
        self.assertEqual(result['processes'], [{'value': '装管', 'count': 9}, {'value': '剪线', 'count': 2}])
        self.assertEqual(result['options']['process'], ['剪线', '装管'])
        self.assertEqual({row['process'] for row in result['rows']}, {'剪线', '装管'})
        self.assertIsNone(result['rate']['value'])
        self.assertIn('仍绑定报告工序', result['rate']['reason'])

        exact = self.home(source, homeColumns=saved, query={**query, 'filters': {'process': '剪线'}})
        self.assertEqual((exact['quantity'], exact['rows'][0]['process']), (2, '剪线'))
        self.assertNotIn('resetProcessFilter', exact['homeFields'])
        self.assertEqual(store.revision(self.db), revision)

        selected = {'field': 'process', 'op': 'equals', 'values': ['抽检'], 'caseSensitive': True}
        selection = {'range': 'all', 'filters': [selected]}
        config = {'sources': [source], 'activeSource': source['id'],
                  'sharedAnalysis': {'sourceId': source['id'], 'period': 'day', 'query': selection}}
        linked = self.home(source, config=config, homeColumns=saved, query=query)
        self.assertEqual(linked['quantity'], 5)
        self.assertEqual(linked['sharedAnalysis']['filters'], [{**selected, 'label': '报告工序'}])
        self.assertNotIn('resetProcessFilter', linked['homeFields'])
        drill = self.home(source, config=config, homeColumns=saved, query=query,
                          biFilter={'field': 'process', 'value': '装管'})
        self.assertEqual((drill['total'], drill['quantity'], drill['rows'][0]['process']), (1, 3, '装管'))
        self.assertEqual(drill['analysisLink']['query']['filters'], [selected, {
            'field': ids['Workflow Step in Charge'], 'op': 'in', 'values': ['装管'], 'caseSensitive': True}])

    def test_missing_or_ambiguous_responsibility_does_not_draw_report_process(self):
        for headers, values, reason in (
            (['Workflow Step Name'], ['报检'], '没有可用于'),
            (['Workflow Step Name', '责任工序', '责任工序'], ['报检', '装管', '剪线'], '多个可能'),
        ):
            with self.subTest(headers=headers):
                file = self.folder / 'ambiguous.xlsx'
                self.workbook(file, [
                    ['日期', *headers, '不良项', '数量'],
                    ['2026-09-19', *values, '反向', 4],
                ])
                source = self.source(self.folder)
                source['mapping']['process'] = next(
                    col['id'] for col in source['columns'] if col['label'] == 'Workflow Step Name')
                store.import_files(self.db, source)
                result = self.home(source)
                self.assertEqual((result['quantity'], result['rowCount']), (4, 1))
                self.assertEqual(result['grouping']['sourceColumn'], '')
                self.assertIn(reason, result['grouping']['reason'])
                self.assertEqual(result['rows'][0]['process'], '')
                self.assertEqual(result['processes'], [])
                self.assertEqual(result['options']['process'], [])

    def test_all_dates_and_out_of_range_are_distinct_from_zero(self):
        s, _, _ = self.fixture()
        q = {'start': '2026-11-01', 'end': '2026-11-02', 'grain': 'day', 'filters': {}}
        absent = self.home(s, query=q)
        self.assertEqual(absent['state'], 'out-of-range')
        self.assertTrue(absent['hasData'])
        self.assertEqual(absent['availableRange']['start'], '2026-09-19')
        full = self.home(s, query=q, allDates=True)
        self.assertEqual(full['quantity'], 5)
        self.assertEqual(full['range']['end'], '2026-09-20')

    def test_employee_and_reporter_do_not_get_confused_and_manual_status_is_not_ignored(self):
        s, _, _ = self.fixture()
        r = self.home(s, preference={'employee': '张三'})
        self.assertEqual(r['quantity'], 2)
        r = self.home(s, query={'start': '2026-09-19', 'end': '2026-09-20', 'grain': 'day', 'filters': {'reporter': '赵六'}})
        self.assertEqual(r['quantity'], 3)
        unsupported = self.home(s, query={'start': '2026-09-19', 'end': '2026-09-20', 'grain': 'day', 'filters': {'owner': '张三'}})
        self.assertEqual(unsupported['state'], 'unsupported-filter')

    def test_no_other_workspace_data_and_events_do_not_become_unique_pieces(self):
        s, _, _ = self.fixture()
        s['unit'] = 'events'
        r = self.home(s)
        self.assertEqual(r['unitLabel'], '次')
        other = dict(s, id='other-source')
        self.assertEqual(self.home(other)['state'], 'empty')

    def test_issue_changes_use_both_periods_and_keep_zero_distinct_from_missing(self):
        self.workbook(self.folder / 'issues.xlsx', [
            ['日期', '工序', '不良项', '数量'],
            ['2026-09-19', '装管', 'A', 1], ['2026-09-19', '装管', 'B', 5],
            ['2026-09-19', '装管', 'D', 7], ['2026-09-19', '装管', '', 0],
            ['2026-09-20', '装管', 'A', 6], ['2026-09-20', '装管', 'C', 8],
            ['2026-09-20', '装管', 'D', 7], ['2026-09-20', '装管', '', 0],
            ['2026-09-20', '测试', '排除项', 100],
        ])
        source = self.source(self.folder)
        self.assertEqual(store.import_files(self.db, source)['importedRows'], 9)
        query = {'start': '2026-09-20', 'end': '2026-09-20', 'grain': 'day',
                 'filters': {'process': '装管'}}
        report = self.home(source, query=query)
        self.assertEqual(report['issueChanges'], {
            'state': 'available', 'reason': '',
            'current': {'start': '2026-09-20', 'end': '2026-09-20', 'days': 1, 'covered': 1},
            'previous': {'start': '2026-09-19', 'end': '2026-09-19', 'days': 1, 'covered': 1},
            'rows': [
                {'value': 'C', 'current': 8, 'previous': 0, 'delta': 8},
                {'value': 'A', 'current': 6, 'previous': 1, 'delta': 5},
                {'value': 'B', 'current': 0, 'previous': 5, 'delta': -5},
                {'value': '', 'current': 0, 'previous': 0, 'delta': 0},
                {'value': 'D', 'current': 7, 'previous': 7, 'delta': 0},
            ],
        })
        self.assertEqual(sum(row['delta'] for row in report['issueChanges']['rows']),
                         report['quantity'] - report['previousQuantity'])
        report = self.home(source, query={**query, 'filters': {'process': '未命中'}})
        self.assertEqual((report['issueChanges']['state'], report['issueChanges']['rows']), ('available', []))
        report = self.home(source, query={**query, 'start': '2026-09-19', 'end': '2026-09-19'})
        self.assertEqual((report['issueChanges']['state'], report['issueChanges']['rows']), ('incomplete', []))
        self.assertEqual(report['issueChanges']['previous']['covered'], 0)

    def test_calendar_overview_keeps_published_filters_and_changes_period(self):
        self.workbook(self.folder / 'periods.xlsx', [
            ['判定时间', '工序', '不良项', '数量'],
            [datetime(2026, 8, 21, 7), '装管', 'PIN孔堵', 8],
            [datetime(2026, 9, 14, 7), '装管', 'PIN孔堵', 2],
            [datetime(2026, 9, 15, 7), '装管', 'PIN孔堵', 3],
            [datetime(2026, 9, 16, 7), '装管', 'PIN孔堵', 4],
            [datetime(2026, 9, 21, 7), '装管', 'PIN孔堵', 5],
            [datetime(2026, 9, 22, 7), '装管', 'PIN孔堵', 6],
            [datetime(2026, 9, 23, 6, 59, 59), '装管', 'PIN孔堵', 7],
            [datetime(2026, 9, 23, 7), '装管', '飞边', 100],
            [datetime(2026, 9, 23, 7), '检测', 'PIN孔堵', 200],
        ])
        source = self.source(self.folder)
        imported = store.import_files(self.db, source)
        self.assertEqual((imported['errors'], imported['importedRows']), (0, 9))
        filters = [
            {'field': field, 'op': 'in', 'values': [value], 'caseSensitive': True}
            for field, value in [('process', '装管'), ('defect', 'PIN孔堵')]
        ]
        selection = {'range': 'custom', 'start': '2026-09-14', 'end': '2026-09-14',
                     'filters': filters}
        config = {'sources': [source], 'activeSource': source['id'],
                  'sharedAnalysis': {'sourceId': source['id'], 'period': 'day', 'query': selection}}
        query = {'start': '2025-01-01', 'end': '2025-01-07', 'filters': {}, 'periodOverview': True,
                 'periodAnchor': '2026-09-23'}

        day = self.home(source, config=config, query={**query, 'grain': 'day'})
        self.assertEqual((day['state'], day['quantity'], day['rowCount']), ('available', 0, 0))
        self.assertEqual(day['range'], {'start': '2026-09-23', 'end': '2026-09-23'})
        self.assertEqual(day['periodComparison']['previous']['quantity'], 13)
        self.assertEqual(day['periodComparison']['delta'], -13)
        self.assertEqual(day['issueChanges']['rows'], [
            {'value': 'PIN孔堵', 'current': 0, 'previous': 13, 'delta': -13},
        ])
        self.assertIsNone(next(p['quantity'] for p in day['periodTrend'] if p['key'] == '2026-09-20'))

        week = self.home(source, config=config, query={**query, 'grain': 'week'})
        self.assertEqual((week['quantity'], week['rowCount']), (18, 3))
        self.assertEqual(week['range'], {'start': '2026-09-21', 'end': '2026-09-23'})
        comparison = week['periodComparison']
        self.assertEqual((comparison['grain'], comparison['previous']['start'], comparison['previous']['end']),
                         ('week', '2026-09-14', '2026-09-16'))
        self.assertEqual((comparison['complete'], comparison['previous']['quantity'], comparison['delta'],
                          comparison['changeRate']), (True, 9, 9, 1))
        self.assertEqual(week['issueChanges']['previous'],
                         {'start': '2026-09-14', 'end': '2026-09-16', 'covered': 3, 'days': 3})
        self.assertEqual(week['issueChanges']['rows'], [
            {'value': 'PIN孔堵', 'current': 18, 'previous': 9, 'delta': 9},
        ])
        self.assertEqual((week['sharedAnalysis']['period'], week['analysisLink']['period']), ('day', 'week'))
        self.assertEqual(week['analysisLink']['query']['filters'], filters)
        self.assertEqual(week['analysisLink']['query']['end'], '2026-09-23')

        month = self.home(source, config=config, query={**query, 'grain': 'month'})
        comparison = month['periodComparison']
        self.assertEqual((month['quantity'], comparison['previous']['quantity']), (27, 8))
        self.assertEqual((comparison['complete'], comparison['delta'], comparison['changeRate']),
                         (False, None, None))
        self.assertEqual(comparison['previous']['covered'], 1)
        self.assertEqual((month['issueChanges']['state'], month['issueChanges']['rows']), ('incomplete', []))
        self.assertEqual(month['periodTrend'][-2]['end'], '2026-08-31')

        drill = self.home(source, config=config,
            query={**query, 'start': '2026-08-01', 'end': '2026-08-31', 'grain': 'month',
                   'periodOverview': False})
        self.assertEqual((drill['quantity'], drill['rowCount']), (8, 1))
        self.assertEqual(drill['analysisLink']['query']['start'], '2026-08-01')
        self.assertNotIn('periodComparison', drill)
        previous = self.home(source, config=config, query={**query, 'grain': 'week'},
            biPeriod='previous', biRange={'start': '2026-09-14', 'end': '2026-09-16'})
        self.assertEqual((previous['quantity'], previous['range']['end']), (9, '2026-09-16'))

        exported = self.home(source, config=config, exportRows=True,
            query={**query, **week['range'], 'grain': 'week', 'periodOverview': False})
        self.assertEqual(exported['revision'], week['revision'])
        self.assertEqual(exported['rows'], week['rows'])

        legacy = self.home(source, config=config, query={'start': '2025-01-01', 'end': '2025-01-07',
                          'filters': {}, 'grain': 'week'})
        self.assertEqual((legacy['quantity'], legacy['range']['start'], legacy['analysisLink']['period']),
                         (2, '2026-09-14', 'day'))

    def test_calendar_overview_respects_explicit_anchor_and_missing_coverage(self):
        source, _, _ = self.fixture()
        query = {'start': '2025-01-01', 'end': '2025-01-07', 'filters': {}, 'grain': 'day',
                 'periodOverview': True, 'periodAnchor': '2026-09-19'}
        selected = self.home(source, query=query)
        self.assertEqual((selected['state'], selected['quantity']), ('available', 2))
        self.assertEqual(selected['range']['start'], '2026-09-19')
        self.assertIsNone(selected['periodComparison']['previous']['quantity'])
        later = self.home(source, query={**query, 'periodAnchor': '2026-11-10'})
        self.assertEqual(later['state'], 'out-of-range')
        self.assertIsNone(later['periodComparison']['current']['quantity'])
        month = self.home(source, query={**query, 'grain': 'month', 'periodAnchor': '2026-09-26'})
        self.assertEqual(month['range'], {'start': '2026-09-01', 'end': '2026-09-26'})

    def test_synced_home_follows_period_dates_and_filters_without_overwriting_drills(self):
        self.workbook(self.folder / 'synced.xlsx', [
            ['判定时间', '工序', '不良项', '数量'],
            [datetime(2026, 10, 31, 10), '装管', 'PIN孔堵', 1],
            [datetime(2026, 11, 16, 10), '装管', 'PIN孔堵', 2],
            [datetime(2026, 11, 22, 23), '装管', 'PIN孔堵', 3],
            [datetime(2026, 11, 23, 6, 59), '装管', 'PIN孔堵', 4],
            [datetime(2026, 11, 23, 7), '装管', 'PIN孔堵', 5],
            [datetime(2026, 11, 24, 10), '检测', 'PIN孔堵', 6],
            [datetime(2026, 11, 25, 10), '装管', 'PIN孔堵', 7],
            [datetime(2026, 11, 26, 10), '装管', 'PIN孔堵', 8],
        ])
        source = self.source(self.folder)
        self.assertEqual(store.import_files(self.db, source)['importedRows'], 8)
        shared = {'sourceId': source['id'], 'period': 'week', 'query': {'range': 'previousWeek',
                  'filters': [{'field': 'process', 'op': 'in', 'values': ['装管'], 'caseSensitive': True}]}}
        query = {'grain': 'day', 'start': '2025-01-01', 'end': '2025-01-07', 'filters': {},
                 'periodOverview': True, 'periodAnchor': '2025-01-07', 'followSharedAnalysis': True}
        config = {'sources': [source], 'activeSource': source['id'], 'sharedAnalysis': shared}
        with patch.object(judgment_calendar, 'calendar_yesterday', return_value='2026-11-26'):
            prior = self.home(source, config=config, query=query)
            self.assertEqual(prior['range'], {'start': '2026-11-16', 'end': '2026-11-22'})
            self.assertEqual((prior['quantity'], prior['rowCount']), (9, 3))
            self.assertEqual(prior['periodComparison']['grain'], 'week')
            self.assertEqual(prior['analysisLink'], shared)

            shared['query']['range'] = 'calendarWeek'
            current = self.home(source, config=config, query=query)
            self.assertEqual(current['range'], {'start': '2026-11-23', 'end': '2026-11-26'})
            self.assertEqual(current['quantity'], 20)

            drill = self.home(source, config=config, query=query,
                              biRange={'start': '2026-11-22', 'end': '2026-11-22'})
            self.assertEqual(drill['quantity'], 7)
            self.assertEqual(drill['analysisLink']['query']['range'], 'custom')

            shared.update(period='month', query={**shared['query'], 'range': 'previousMonth'})
            monthly = self.home(source, config=config, query=query)
            self.assertEqual(monthly['range'], {'start': '2026-10-01', 'end': '2026-10-31'})
            self.assertEqual(monthly['quantity'], 1)

            shared['query'].update(range='custom', start='2026-11-22', end='2026-11-25')
            custom = self.home(source, config=config, query=query)
            self.assertEqual(custom['range'], {'start': '2026-11-22', 'end': '2026-11-25'})
            self.assertEqual(custom['quantity'], 19)
            self.assertNotIn('periodComparison', custom)

            empty_source = {**source, 'id': 'empty'}
            empty_shared = {**shared, 'sourceId': 'empty', 'period': 'day',
                            'query': {**shared['query'], 'range': 'calendarDay'}}
            empty = self.home(empty_source, query=query,
                              config={'sources': [empty_source], 'sharedAnalysis': empty_shared})
            self.assertEqual(empty['state'], 'empty')
            self.assertEqual(empty['range'], {'start': '2026-11-26', 'end': '2026-11-26'})
            self.assertEqual(empty['analysisLink'], empty_shared)

    def test_home_and_workbench_compare_the_same_calendar_periods(self):
        first, last = date(2026, 9, 1), date(2026, 11, 26)
        days = [first + timedelta(days=offset) for offset in range((last - first).days + 1)]
        self.workbook(self.folder / 'periods.xlsx', [
            ['判定时间', '工序', '不良项', '数量'],
            *[[datetime(day.year, day.month, day.day, 10), '装管', 'PIN孔堵',
               10 if day.month == 10 and day.day <= 5 else 1] for day in days],
        ])
        source = self.source(self.folder)
        self.assertEqual(store.import_files(self.db, source)['importedRows'], len(days))
        config = {'sources': [source], 'activeSource': source['id']}
        home_query = {'start': '2026-11-01', 'end': '2026-11-26', 'grain': 'month',
                      'filters': {}, 'followSharedAnalysis': True}
        cases = [
            ('calendarMonth', 'month', '2026-10-01', '2026-10-26', 71, -45),
            ('previousMonth', 'month', '2026-09-01', '2026-09-30', 30, 46),
            ('calendarWeek', 'week', '2026-11-16', '2026-11-19', 4, 0),
        ]
        with (patch.object(judgment_calendar, 'calendar_yesterday', return_value='2026-11-26'),
              patch.object(judgment_calendar, 'last_completed_day', return_value='2026-11-26')):
            for mode, period, start, end, quantity, change in cases:
                with self.subTest(mode=mode):
                    current = {'range': mode, 'filters': []}
                    config['sharedAnalysis'] = {'sourceId': source['id'], 'period': period, 'query': current}
                    home = self.home(source, config=config, query=home_query)
                    workbench = service.handle(self.db, {'action': 'analyze', 'sourceId': source['id'],
                                                        'config': config, 'period': period, 'query': current})
                    baseline = home['periodComparison']['previous']
                    self.assertEqual((baseline['start'], baseline['end'], baseline['quantity'],
                                      home['periodComparison']['delta']), (start, end, quantity, change))
                    self.assertEqual(workbench['comparison'],
                                     {'start': start, 'end': end, 'quantity': quantity, 'change': change})
                    self.assertEqual(workbench['quantity'], home['quantity'])

            custom = service.handle(self.db, {
                'action': 'analyze', 'sourceId': source['id'], 'config': config, 'period': 'month',
                'query': {'range': 'custom', 'start': '2026-11-01', 'end': '2026-11-26', 'filters': []},
            })
            self.assertEqual(custom['comparison'],
                             {'start': '2026-10-06', 'end': '2026-10-31', 'quantity': 26, 'change': 0})

    def test_home_daily_default_reviews_latest_matching_date_and_preserves_week_month(self):
        source, _, _ = self.fixture()
        query = {'start': '2025-01-01', 'end': '2025-01-07', 'filters': {},
                 'periodOverview': True, 'grain': 'day'}
        with patch.object(judgment_calendar, 'calendar_yesterday', return_value='2026-11-26'):
            daily = self.home(source, query=query)
            self.assertEqual(daily['range'], {'start': '2026-09-20', 'end': '2026-09-20'})
            self.assertEqual(daily['dateFallback'], {'requestedDate': '2026-11-26', 'date': '2026-09-20'})
            self.assertEqual(daily['state'], 'available')
            self.assertEqual(daily['periodComparison']['previous']['start'], '2026-09-19')
            self.assertEqual(daily['periodComparison']['previous']['quantity'], 2)
            self.assertEqual(daily['periodComparison']['delta'], 1)
            self.assertEqual(daily['periodTrend'][-1]['quantity'], 3)
            filtered = self.home(source, query=query, preference={'employee': '张三'})
            self.assertEqual(filtered['dateFallback'], {'requestedDate': '2026-11-26', 'date': '2026-09-19'})
            self.assertEqual(filtered['quantity'], 2)
            no_match = self.home(source, query={**query, 'filters': {'issue': '不存在'}})
            self.assertEqual(no_match['range'], {'start': '2026-11-26', 'end': '2026-11-26'})
            self.assertNotIn('dateFallback', no_match)
            custom = self.home(source, query={**query, 'start': '2026-11-26', 'end': '2026-11-26',
                                              'periodOverview': False})
            self.assertEqual(custom['range'], no_match['range'])
            self.assertNotIn('dateFallback', custom)
            empty_source = {**source, 'id': 'empty'}
            empty = self.home(empty_source, query=query)
            self.assertEqual(empty['state'], 'empty')
            self.assertEqual(empty['range'], {'start': '2026-11-26', 'end': '2026-11-26'})

        cutoff = date.today() - timedelta(days=1)
        for grain, start in [('week', cutoff - timedelta(days=cutoff.weekday())),
                             ('month', cutoff.replace(day=1))]:
            result = self.home(source, query={**query, 'grain': grain})
            self.assertEqual(result['range'], {'start': start.isoformat(), 'end': cutoff.isoformat()})
            self.assertNotIn('dateFallback', result)

    def test_linked_home_and_workbench_agree_across_daily_coverage_gaps(self):
        self.workbook(self.folder / 'day-gaps.xlsx', [
            ['判定时间', '工序', '不良项', '数量'],
            [datetime(2026, 11, 19, 10), '装管', '反向', 2],
            [datetime(2026, 11, 21, 10), '装管', '反向', 9],
            [datetime(2026, 11, 24, 6, 59), '检测', '断裂', 5],
            [datetime(2026, 11, 26, 7), '装管', '反向', 0],
            [datetime(2026, 11, 27, 7), '装管', '反向', 100],
        ])
        source = self.source(self.folder)
        self.assertEqual(store.import_files(self.db, source)['importedRows'], 5)
        query = {'start': '2026-11-01', 'end': '2026-11-26', 'grain': 'day',
                 'filters': {}, 'periodOverview': True, 'followSharedAnalysis': True}
        config = {'sources': [source], 'activeSource': source['id']}
        with patch.object(judgment_calendar, 'last_completed_day', return_value='2026-11-26'):
            cases = (
                ('calendarDay', '2026-11-26', '2026-11-26', '2026-11-23', 1, 0, 0),
                ('calendarDay', '2026-11-25', '2026-11-21', '2026-11-19', 1, 9, 7),
                ('yesterday', '2026-11-26', '2026-11-25', '2026-11-23', 0, 0, None),
                ('calendarDay', '2026-11-23', '2026-11-23', '2026-11-21', 1, 0, -9),
                ('yesterday', '2026-11-24', '2026-11-23', '2026-11-21', 1, 0, -9),
                ('calendarDay', '2026-11-21', '2026-11-21', '2026-11-19', 1, 9, 7),
            )
            for mode, cutoff, used, previous, coverage, quantity, change in cases:
                selection = {'range': mode, 'filters': [
                    {'field': 'process', 'op': 'in', 'values': ['装管']},
                ]}
                config['sharedAnalysis'] = {'sourceId': source['id'], 'period': 'day', 'query': selection}
                with patch.object(judgment_calendar, 'calendar_yesterday', return_value=cutoff):
                    result = self.home(source, config=config, query=query)
                    workbench = service.handle(self.db, {'action': 'analyze', 'sourceId': source['id'],
                                                        'config': config, 'query': selection,
                                                        'fallbackLatestDay': mode == 'calendarDay'})
                self.assertEqual(result['range'], {'start': used, 'end': used})
                self.assertEqual(workbench['range'], result['range'])
                if mode == 'calendarDay' and cutoff != used:
                    self.assertEqual(result['dateFallback'], {'requestedDate': cutoff, 'date': used})
                    self.assertEqual(workbench['dateFallback'], result['dateFallback'])
                else:
                    self.assertNotIn('dateFallback', result)
                    self.assertNotIn('dateFallback', workbench)
                self.assertEqual((result['coverageDays'], workbench['coverage']['days']), (coverage, coverage))
                self.assertEqual((result['quantity'], workbench['quantity']), (quantity, quantity))
                baseline = result['periodComparison']['previous']
                self.assertEqual(baseline['start'], previous)
                self.assertEqual(workbench['comparison']['quantity'], baseline['quantity'])
                self.assertEqual(result['periodComparison']['delta'], change)
                self.assertEqual(workbench['comparison']['change'], change)
                self.assertEqual(result['analysisLink']['query'], selection)
                self.assertEqual(result['latestMatchingDay'], workbench['latestMatchingDay'])
                self.assertEqual(result['latestCoveredDay'], workbench['latestCoveredDay'])

            exact = self.home(source, config=config, query=query,
                              biRange={'start': '2026-11-25', 'end': '2026-11-25'})
            self.assertEqual(exact['state'], 'out-of-range')
            self.assertNotIn('dateFallback', exact)

            config['sharedAnalysis']['query']['range'] = 'calendarDay'
            with patch.object(judgment_calendar, 'calendar_yesterday', return_value='2026-11-25'):
                browse = self.home(source, config=config, query=query)
                self.assertEqual(browse['range']['start'], '2026-11-21')
                unsafe = self.home(source, config=config, query=query, exportRows=True)
                self.assertEqual(unsafe['range']['start'], '2026-11-25')
                self.assertNotIn('dateFallback', unsafe)
                self.assertEqual(unsafe['rows'], [])
                pinned = self.home(source, config=config, exportRows=True,
                                   query={**query, 'followSharedAnalysis': False, 'periodOverview': False, **browse['range']})
                self.assertEqual(pinned['revision'], browse['revision'])
                self.assertEqual(pinned['range'], browse['range'])
                self.assertEqual(len(pinned['rows']), 1)

            config['sharedAnalysis'] = {'sourceId': source['id'], 'period': 'week', 'query': {
                'range': 'calendarWeek', 'filters': [{'field': 'process', 'op': 'in', 'values': ['装管']}],
            }}
            with patch.object(judgment_calendar, 'calendar_yesterday', return_value='2026-11-26'):
                weekly = self.home(source, config=config, query=query)
            self.assertEqual(weekly['range'], {'start': '2026-11-23', 'end': '2026-11-26'})
            self.assertEqual((weekly['latestMatchingDay'], weekly['latestCoveredDay']), ('2026-11-26', '2026-11-26'))
            self.assertEqual([(day['start'], day['quantity'], day['covered']) for day in weekly['dailyTrend']], [
                ('2026-11-23', 0, 1), ('2026-11-24', None, 0), ('2026-11-25', None, 0), ('2026-11-26', 0, 1),
            ])

    def test_home_keeps_unclosed_judgment_rows_without_claiming_final_change(self):
        self.workbook(self.folder / 'pending.xlsx', [
            ['日期', '判定时间', '工序', '班次', '不良项', '数量'],
            ['2026-11-25', datetime(2026, 11, 25, 22), '装管', '晚班', '反向', 2],
            ['2026-11-26', datetime(2026, 11, 26, 22), '装管', '晚班', '反向', 3],
        ])
        source = self.source(self.folder)
        self.assertEqual(store.import_files(self.db, source)['errors'], 0)
        query = {'start': '2026-11-26', 'end': '2026-11-26', 'filters': {}, 'grain': 'day',
                 'periodOverview': True, 'periodAnchor': '2026-11-26'}
        with patch.object(judgment_calendar, 'last_completed_day', return_value='2026-11-25'):
            result = self.home(source, query=query)
        self.assertEqual(result['quantity'], 3)
        self.assertTrue(result['periodComparison']['open'])
        self.assertFalse(result['periodComparison']['complete'])
        self.assertIsNone(result['periodComparison']['delta'])
        self.assertIsNone(result['previousQuantity'])
        self.assertIn('未结束', result['issueChanges']['reason'])


if __name__ == '__main__':
    unittest.main()

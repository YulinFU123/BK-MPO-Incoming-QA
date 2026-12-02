"""Judge-date import, rebuilding and shared analysis use real local engines."""
from copy import deepcopy
from datetime import datetime
import hashlib
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import openpyxl
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import analysis, judgment_calendar, original_report, service, store, tabular


class JudgmentDateTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory(dir=os.environ.get('PLATFORM_TEST_ROOT'))
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.folder = self.root / 'defects'
        self.folder.mkdir()
        self.path = self.folder / '2026-11-01.xlsx'
        self.db = store.connect(self.root / 'analysis')
        self.addCleanup(self.db.close)

    def write(self, records, path=None, sheet='container'):
        book = openpyxl.Workbook()
        ws = book.active
        ws.title = sheet
        headers = [*original_report.HEADERS, '班次']
        ws.append(headers)
        for index, values in enumerate(records, 1):
            defaults = {'容器号':f'TEST-{index}', '数量':1, '状态':'已判',
                        '报告时间':'2026-11-01 09:00:00', '判定时间':'2026-11-02 10:30:45',
                        '报告异常代码':'合成不良', '判定原因':'合成不良', '工序':'装管', '班次':'白班'}
            defaults.update(values)
            ws.append([defaults.get(header) for header in headers])
        book.save(path or self.path)
        book.close()

    def source(self):
        source = {'id':'defects', 'name':'合成异常品', 'folder':str(self.folder), 'kind':'defects',
                  'sheet':'container', 'headerRow':0, 'unit':'units', 'cutoff':0, 'auto':False,
                  'dateFromFilename':False, 'uniqueColumns':[], 'updateMode':'replace_dates',
                  'coverage':'daily_complete','dateFormat':'ymd'}
        info = tabular.inspect(self.path, source)
        source.update({key:info[key] for key in ('sheet','headerRow','mapping','columns','schema')})
        source['confirmed'] = True
        return source, info

    def column(self, source, label):
        return next(c['id'] for c in source['columns'] if c['label'] == label)

    def test_calendar_ranges_stop_at_previous_date_and_yesterday_steps_back_again(self):
        cases = (
            (datetime(2026, 11, 27, 4, 30), '2026-11-26', '2026-11-23', '2026-11-01',
             '2026-11-25', '2026-11-25'),
            (datetime(2026, 11, 27, 7, 0), '2026-11-26', '2026-11-23', '2026-11-01',
             '2026-11-25', '2026-11-26'),
            (datetime(2026, 11, 30, 12, 0), '2026-11-29', '2026-11-23', '2026-11-01',
             '2026-11-28', '2026-11-29'),
            (datetime(2026, 12, 1, 0, 0), '2026-11-30', '2026-11-30', '2026-11-01',
             '2026-11-29', '2026-11-29'),
            (datetime(2026, 1, 1, 6, 59), '2025-12-31', '2025-12-29', '2025-12-01',
             '2025-12-30', '2025-12-30'),
        )
        for moment, day, week, month, previous_day, last_closed in cases:
            with self.subTest(moment=moment), patch.object(judgment_calendar, 'datetime', wraps=datetime) as clock:
                clock.now.return_value = moment
                self.assertEqual(judgment_calendar.last_completed_day(), last_closed)
                catalog = {'start': None, 'end': None}
                self.assertEqual(analysis.resolve_range(catalog, {'range':'calendarDay'}), (day,day))
                self.assertEqual(analysis.resolve_range(catalog, {'range':'calendarWeek'}), (week,day))
                self.assertEqual(analysis.resolve_range(catalog, {'range':'calendarMonth'}), (month,day))
                self.assertEqual(analysis.resolve_range(catalog, {'range':'yesterday'}), (previous_day,previous_day))

    def test_previous_weeks_and_months_are_full_calendar_periods(self):
        catalog = {'start': '2025-12-01', 'end': '2025-12-11'}
        cases = (
            ('2026-11-26', ('2026-11-16', '2026-11-22'), ('2026-10-01', '2026-10-31')),
            ('2026-11-29', ('2026-11-23', '2026-11-29'), ('2026-10-01', '2026-10-31')),
            ('2026-11-30', ('2026-11-23', '2026-11-29'), ('2026-11-01', '2026-11-30')),
            ('2026-01-04', ('2025-12-29', '2026-01-04'), ('2025-12-01', '2025-12-31')),
            ('2024-02-29', ('2024-02-19', '2024-02-25'), ('2024-02-01', '2024-02-29')),
            ('2024-03-01', ('2024-02-19', '2024-02-25'), ('2024-02-01', '2024-02-29')),
        )
        for cutoff, week, month in cases:
            with self.subTest(cutoff=cutoff), patch.object(judgment_calendar, 'calendar_yesterday', return_value=cutoff):
                self.assertEqual(analysis.resolve_range(catalog, {'range': 'previousWeek'}), week)
                self.assertEqual(analysis.resolve_range(catalog, {'range': 'previousMonth'}), month)

    def test_usual_report_scope_matches_pairs_before_summarizing_periods_and_exports(self):
        self.write([
            {'判定时间': '2026-11-09 07:00:00', '责任工序': 'CN-MMC-装管-E', '判定原因': 'CN_装管反',
             '责任人': '测试甲', '数量': 2},
            {'判定时间': '2026-11-10 06:59:59', '责任工序': 'CN-MPO-剪线', '判定原因': '物料少穿/多穿',
             '责任人': '测试甲', '数量': 3},
            {'判定时间': '2026-11-10 07:00:00', '责任工序': 'CN-MPO-剪线', '判定原因': '物料少穿/多穿',
             '责任人': '测试乙', '数量': 4},
            {'判定时间': '2026-11-10 09:00:00', '责任工序': 'CN-MPO-剪线', '判定原因': 'CN_装管反',
             '责任人': '测试甲', '数量': 19},
            {'判定时间': '2026-11-10 10:00:00', '责任工序': 'CN-MPO-装管返修', '判定原因': 'CN_装管反',
             '责任人': '测试甲', '数量': 50},
            {'判定时间': '2026-11-10 11:00:00', '责任工序': 'CN-MPO-装管', '判定原因': 'CN_装管反',
             '责任人': '测试甲', '容器号': '', '数量': 80},
        ])
        source, _ = self.source()
        self.assertEqual(store.import_files(self.db, source)['importedRows'], 6)
        config = {'sources': [source], 'dailyReports': {source['id']: {
            'usualProcessRules': [
                {'id': 'reverse', 'label': '装管反', 'processKeywords': ['装管', '装管返修'], 'reasonKeywords': ['装管反']},
                {'id': 'thread', 'label': '穿料', 'processKeywords': ['剪线'], 'reasonKeywords': ['少穿多穿']},
            ],
            'excludedProcessKeywords': ['返修'],
        }}}
        query = {'range': 'custom', 'start': '2026-11-09', 'end': '2026-11-15', 'useUsualRules': True}
        request = {'sourceId': source['id'], 'config': config, 'query': query}
        for period in ('day', 'week', 'month'):
            with self.subTest(period=period):
                result = service.handle(self.db, {**request, 'action': 'analyze', 'period': period})
                daily = result.get('panelTrend', result['trend'])
                self.assertEqual([point['quantity'] for point in daily[:3]], [5, 4, None])
                self.assertEqual((result['recordCount'], result['quantity']), (3, 9))
                self.assertNotIn('useUsualRules', result['query'])
                self.assertIsNone(result['rate']['value'])
                self.assertIn('常用工序', result['rate']['reason'])
        employee_filter = {'field': self.column(source, '责任人'), 'op': 'in', 'values': ['测试甲']}
        restricted = service.handle(self.db, {**request, 'action': 'analyze',
                                            'query': {**query, 'filters': [employee_filter]}})
        self.assertEqual((restricted['recordCount'], restricted['quantity']), (2, 5))
        unpaired = service.handle(self.db, {**request, 'action': 'analyze',
                                          'query': {**query, 'useUsualRules': False}})
        self.assertEqual(unpaired['recordCount'], 6)
        for action in ('exportQuickReport', 'exportWeeklyQualityReport'):
            response = service.handle(self.db, {**request, 'action': action, 'revision': store.revision(self.db),
                                               'output': str(self.root / f'{action}.xlsx'), 'weekStart': query['start'],
                                               'layout': {'groupBy': 'date', 'columns': [{'field': 'quantity', 'title': '不良数量'}]}})
            self.assertEqual((response['recordCount'], response['quantity']), (3, 9))

    def test_daily_default_keeps_missing_day_and_only_uses_earlier_data_for_comparison(self):
        self.write([{'判定时间':'2026-11-25 10:30:00'}])
        source, _ = self.source()
        request = {'action':'analyze','sourceId':source['id'],'config':{'sources':[source]},
                   'query':{'range':'calendarDay'}}
        with patch.object(judgment_calendar, 'datetime', wraps=datetime) as clock:
            clock.now.return_value = datetime(2026, 11, 27, 4, 30)
            blank = service.handle(self.db, request)
            self.assertFalse(blank['empty'])
            self.assertEqual(blank['range'], {'start': '2026-11-26', 'end': '2026-11-26'})
            self.assertEqual(blank['coverage']['missing'], ['2026-11-26'])
            self.assertIsNone(blank['trend'][0]['quantity'])
            self.assertIsNone(blank['comparison']['quantity'])
            self.assertEqual(store.import_files(self.db, source)['importedRows'], 1)
            current = service.handle(self.db, request)
            self.assertEqual(current['range'], blank['range'])
            self.assertIsNone(current['trend'][0]['quantity'])
            self.assertEqual(current['comparison']['start'], '2026-11-25')
            self.assertEqual(current['comparison']['quantity'], 1)
            self.assertIsNone(current['comparison']['change'])
            self.assertNotIn('calendarDate', current)
            previous = service.handle(self.db, {**request, 'query': {'range': 'yesterday'}})
            self.assertEqual(previous['range'], {'start': '2026-11-25', 'end': '2026-11-25'})
            self.assertEqual(previous['quantity'], 1)
            self.assertEqual(previous['comparison']['start'], '2026-11-24')
            self.assertIsNone(previous['comparison']['quantity'])

    def test_automatic_day_comparison_skips_gaps_and_preserves_exact_queries_and_zeros(self):
        self.write([
            {'判定时间':'2026-11-19 08:00:00','数量':2, '判定原因':'在先'},
            {'判定时间':'2026-11-21 08:00:00','数量':9, '判定原因':'在先'},
            {'判定时间':'2026-11-24 06:59:00','数量':5, '判定原因':'在后'},
            {'判定时间':'2026-11-27 07:00:00','数量':100, '判定原因':'未来'},
        ])
        source, _ = self.source()
        self.assertEqual(store.import_files(self.db, source)['importedRows'], 4)
        request = {'action':'analyze','sourceId':source['id'],'config':{'sources':[source]}}
        with (patch.object(judgment_calendar, 'calendar_yesterday', return_value='2026-11-26'),
              patch.object(judgment_calendar, 'last_completed_day', return_value='2026-11-26')):
            def query(mode, **selection):
                return service.handle(self.db, {**request, 'query': {'range': mode, **selection}})

            current = query('calendarDay')
            self.assertEqual(current['range'], {'start': '2026-11-26', 'end': '2026-11-26'})
            self.assertIsNone(current['trend'][0]['quantity'])
            self.assertEqual(current['comparison']['start'], '2026-11-23')
            self.assertEqual(current['comparison']['quantity'], 5)
            self.assertIsNone(current['comparison']['change'])
            previous = query('yesterday')
            self.assertEqual(previous['range'], {'start': '2026-11-25', 'end': '2026-11-25'})
            self.assertIsNone(previous['trend'][0]['quantity'])
            self.assertEqual(previous['comparison']['start'], '2026-11-23')
            explicit = query('custom', start='2026-11-26', end='2026-11-26')
            self.assertIsNone(explicit['trend'][0]['quantity'])
            self.assertEqual(explicit['comparison']['start'], '2026-11-25')
            self.assertIsNone(explicit['comparison']['quantity'])
            week = query('calendarWeek')
            self.assertEqual(week['range'], {'start': '2026-11-23', 'end': '2026-11-26'})
            self.assertEqual(week['coverage']['missing'], ['2026-11-24', '2026-11-25', '2026-11-26'])
            month = query('calendarMonth')
            self.assertEqual(month['range'], {'start': '2026-11-01', 'end': '2026-11-26'})
            with patch.object(judgment_calendar, 'calendar_yesterday', return_value='2026-11-23'):
                covered = query('calendarDay')
                self.assertEqual((covered['quantity'], covered['details'][0]['date']), (5, '2026-11-23'))
                self.assertEqual(covered['comparison'], {'start': '2026-11-21', 'end': '2026-11-21',
                                                          'quantity': 9, 'change': -4})
                filtered = query('calendarDay', filters=[
                    {'field': self.column(source, '判定原因'), 'op': 'in', 'values': ['在先']},
                ])
                self.assertEqual(filtered['range'], covered['range'])
                self.assertEqual((filtered['coverage']['days'], filtered['quantity'], filtered['recordCount'],
                                  filtered['comparison']['change']), (1, 0, 0, -9))

    def test_default_daily_fallback_uses_the_latest_matching_judgment_day(self):
        self.write([
            {'判定时间':'2026-11-21 08:00:00','数量':2,'判定原因':'物料穿反'},
            {'判定时间':'2026-11-24 06:59:00','数量':5,'判定原因':'物料穿反'},
            {'判定时间':'2026-11-25 08:00:00','数量':9,'判定原因':'装管反'},
            {'判定时间':'2026-11-27 08:00:00','数量':0,'判定原因':'物料穿反'},
            {'判定时间':'2026-11-28 08:00:00','数量':11,'判定原因':'物料穿反'},
            {'判定时间':'2026-11-30 08:00:00','数量':99,'判定原因':'物料穿反'},
        ])
        source, _ = self.source()
        self.assertEqual(store.import_files(self.db, source)['importedRows'], 6)
        reason_field = self.column(source, '判定原因')
        filters = [{'field': reason_field, 'op': 'contains', 'values': ['穿反']}]
        request = {'action': 'analyze', 'sourceId': source['id'], 'config': {'sources': [source]},
                   'fallbackLatestDay': True, 'query': {'range': 'calendarDay', 'filters': filters}}

        with patch.object(judgment_calendar, 'datetime', wraps=datetime) as clock:
            clock.now.return_value = datetime(2026, 11, 27, 4, 30)
            fallback = service.handle(self.db, request)
            self.assertEqual(fallback['dateFallback'], {'requestedDate': '2026-11-26', 'date': '2026-11-23'})
            self.assertEqual(fallback['range'], {'start': '2026-11-23', 'end': '2026-11-23'})
            self.assertEqual(fallback['query'], request['query'])
            self.assertEqual((fallback['quantity'], fallback['recordCount']), (5, 1))
            self.assertEqual((fallback['latestMatchingDay'], fallback['latestCoveredDay']), ('2026-11-23', '2026-11-23'))
            self.assertEqual(fallback['details'][0]['date'], '2026-11-23')
            self.assertEqual((fallback['trend'][0]['label'], fallback['trend'][0]['quantity']), ('2026-11-23', 5))
            self.assertEqual(fallback['coverage']['missing'], [])
            self.assertFalse(fallback['coverage'].get('open', False))
            self.assertEqual(fallback['comparison'], {'start': '2026-11-21', 'end': '2026-11-21',
                                                       'quantity': 2, 'change': 3})

            for mode, period, start, end in (
                ('yesterday', 'day', '2026-11-25', '2026-11-25'),
                ('calendarWeek', 'week', '2026-11-23', '2026-11-26'),
                ('calendarMonth', 'month', '2026-11-01', '2026-11-26'),
                ('custom', 'day', '2026-11-26', '2026-11-26'),
                ('calendarDay', 'week', '2026-11-26', '2026-11-26'),
            ):
                with self.subTest(mode=mode, period=period):
                    query = {**request['query'], 'range': mode, 'start': start, 'end': end}
                    result = service.handle(self.db, {**request, 'period': period, 'query': query})
                    self.assertNotIn('dateFallback', result)
                    self.assertEqual(result['range'], {'start': start, 'end': end})

            no_matches = service.handle(self.db, {**request, 'query': {'range': 'calendarDay', 'filters': [
                {'field': reason_field, 'op': 'equals', 'values': ['没有匹配的原因']},
            ]}})
            self.assertNotIn('dateFallback', no_matches)
            self.assertEqual(no_matches['range'], {'start': '2026-11-26', 'end': '2026-11-26'})
            self.assertEqual(no_matches['recordCount'], 0)

            clock.now.return_value = datetime(2026, 11, 26, 8, 0)
            covered = service.handle(self.db, request)
            self.assertNotIn('dateFallback', covered)
            self.assertEqual(covered['range'], {'start': '2026-11-25', 'end': '2026-11-25'})
            self.assertEqual((covered['coverage']['days'], covered['recordCount']), (1, 0))
            self.assertEqual((covered['latestMatchingDay'], covered['latestCoveredDay']), (None, '2026-11-25'))

            clock.now.return_value = datetime(2026, 11, 28, 8, 0)
            zero = service.handle(self.db, request)
            self.assertNotIn('dateFallback', zero)
            self.assertEqual(zero['range'], {'start': '2026-11-27', 'end': '2026-11-27'})
            self.assertEqual((zero['quantity'], zero['recordCount'], zero['trend'][0]['quantity']), (0, 1, 0))

            clock.now.return_value = datetime(2026, 11, 30, 8, 0)
            monday = service.handle(self.db, request)
            self.assertEqual(monday['dateFallback'], {'requestedDate': '2026-11-29', 'date': '2026-11-28'})
            self.assertEqual(monday['quantity'], 11)

    def test_daily_default_keeps_judgment_assignment_and_suppresses_delta_until_0700(self):
        self.write([
            {'判定时间':'2026-11-25 11:00:00','数量':2,'责任工序':'装管'},
            {'判定时间':'2026-11-26 12:30:00','数量':4,'责任工序':'装管'},
            {'判定时间':'2026-11-27 04:29:00','数量':3,'责任工序':'装管'},
            {'判定时间':'2026-11-27 07:00:00','数量':11,'责任工序':'装管'},
        ])
        source, _ = self.source()
        self.assertEqual(store.import_files(self.db,source)['importedRows'],4)
        request = {'action':'analyze','sourceId':source['id'],'config':{'sources':[source]},
                   'query':{'range':'calendarDay'}}
        with patch.object(judgment_calendar, 'datetime', wraps=datetime) as clock:
            clock.now.return_value = datetime(2026, 11, 27, 4, 30)
            partial = service.handle(self.db,request)
            self.assertEqual((partial['recordCount'],partial['quantity']),(2,7))
            self.assertTrue(partial['coverage']['open'])
            self.assertTrue(partial['trend'][0]['partial'])
            self.assertIn('07:00',partial['comparison']['reason'])
            self.assertIsNone(partial['comparison']['change'])
            self.assertIsNone(partial['breakdown']['groups'][0]['change'])
            shortcut = service.handle(self.db,{**request, 'query':{'range':'yesterday'}})
            self.assertEqual(shortcut['range'],{'start':'2026-11-25','end':'2026-11-25'})
            self.assertEqual(shortcut['quantity'],2)
            self.assertFalse(shortcut['coverage'].get('open',False))
            clock.now.return_value = datetime(2026, 11, 27, 7, 0)
            closed = service.handle(self.db,request)
            self.assertEqual(closed['range'],partial['range'])
            self.assertEqual(closed['quantity'],7)
            self.assertFalse(closed['coverage'].get('open',False))
            self.assertFalse(closed['trend'][0]['partial'])
            self.assertEqual(closed['comparison']['change'],5)
            self.assertEqual(closed['breakdown']['groups'][0]['change'],5)

    def test_calendar_defaults_support_an_ordinary_source_with_configured_work_date(self):
        path = self.folder/'BI.csv'
        path.write_text('Work Date,Failure Code,Quantity\n2026-11-26,合成不良,6\n',encoding='utf-8-sig')
        source = {'id':'generic','name':'合成 BI','folder':str(self.folder),'kind':'defects',
                  'sheet':'','headerRow':0,'unit':'units','cutoff':0,'auto':False,
                  'dateFromFilename':False,'uniqueColumns':[],'updateMode':'replace_dates',
                  'coverage':'daily_complete','dateFormat':'ymd','confirmed':True}
        info = tabular.inspect(path,source)
        source.update({key:info[key] for key in ('sheet','headerRow','mapping','columns','schema')})
        self.assertEqual(store.import_files(self.db,source)['importedRows'],1)
        with patch.object(judgment_calendar, 'datetime', wraps=datetime) as clock:
            clock.now.return_value = datetime(2026, 11, 27, 4, 30)
            request = {'action': 'analyze', 'sourceId': source['id'], 'config': {'sources': [source]},
                       'query': {'range': 'calendarDay'}}
            result = service.handle(self.db, request)
            clock.now.return_value = datetime(2026, 11, 29, 8, 0)
            fallback = service.handle(self.db, {**request, 'fallbackLatestDay': True})
        self.assertEqual(result['range'],{'start':'2026-11-26','end':'2026-11-26'})
        self.assertEqual(result['dateLabel'],'Work Date')
        self.assertEqual(result['quantity'],6)
        self.assertFalse(result['coverage'].get('open',False))
        self.assertEqual(fallback['dateFallback'], {'requestedDate': '2026-11-28', 'date': '2026-11-26'})
        self.assertEqual((fallback['range'], fallback['quantity']), (result['range'], result['quantity']))

    def test_short_week_and_month_display_daily_points_without_changing_the_report_trend(self):
        self.write([
            {'判定时间': '2026-11-24 08:00:00', '数量': 2},
            {'判定时间': '2026-11-25 06:59:59', '数量': 3},
            {'判定时间': '2026-11-25 07:00:00', '数量': 4, '判定原因': '其他原因'},
            {'判定时间': '2026-11-27 08:01:00', '数量': 7},
        ])
        source, _ = self.source()
        self.assertEqual(store.import_files(self.db, source)['importedRows'], 4)
        filters = [{'field': self.column(source, '判定原因'), 'op': 'in', 'values': ['合成不良']}]
        request = {'action': 'analyze', 'sourceId': source['id'], 'config': {'sources': [source]}}
        with patch.object(judgment_calendar, 'datetime', wraps=datetime) as clock:
            clock.now.return_value = datetime(2026, 11, 28, 11, 30)
            for period, range_name, first, count, aggregate_label in (
                ('week', 'calendarWeek', '2026-11-23', 5, '2026-W48'),
                ('month', 'calendarMonth', '2026-11-01', 27, '2026-11'),
            ):
                with self.subTest(period=period):
                    query = {'range': range_name, 'filters': filters}
                    result = service.handle(self.db, {**request, 'query': query, 'period': period})
                    self.assertEqual(result['range'], {'start': first, 'end': '2026-11-27'})
                    self.assertEqual(result['period'], period)
                    self.assertEqual((result['latestMatchingDay'], result['latestCoveredDay']), ('2026-11-27', '2026-11-27'))
                    self.assertEqual([(point['label'], point['quantity']) for point in result['trend']],
                                     [(aggregate_label, 12)])
                    self.assertEqual(result['panelTrendPeriod'], 'day')
                    self.assertEqual(len(result['panelTrend']), count)
                    self.assertEqual(
                        [(point['start'], point['end'], point['quantity'], point['rows'])
                         for point in result['panelTrend'][-4:]],
                        [('2026-11-24', '2026-11-24', 5, 2),
                         ('2026-11-25', '2026-11-25', 0, 0),
                         ('2026-11-26', '2026-11-26', None, None),
                         ('2026-11-27', '2026-11-27', 7, 1)],
                    )
                    dataset = judgment_calendar.dataset(self.db, source, self.column(source, '判定时间'))
                    report = analysis.analyze(self.db, source, None, query, period, dataset=dataset)
                    self.assertEqual(report['trend'], result['trend'])
                    self.assertNotIn('panelTrend', report)
        long_range = {'range': 'custom', 'start': '2026-10-01', 'end': '2026-11-27', 'filters': filters}
        result = service.handle(self.db, {**request, 'query': long_range, 'period': 'month'})
        self.assertEqual(len(result['trend']), 2)
        self.assertNotIn('panelTrend', result)

    def test_mlight_recommends_judgment_but_explicit_report_binding_still_works(self):
        self.write([{}])
        source, info = self.source()
        judgment = self.column(source,'判定时间')
        self.assertEqual(info['mapping']['date'], judgment)
        self.assertEqual(info['decisionDateColumn'], judgment)
        self.assertEqual(info['confidence']['date'],'review')
        rows, _, dates = tabular.read_records(self.path, source)
        self.assertEqual(dates,['2026-11-02'])
        self.assertEqual(rows[0]['values'][judgment],'2026-11-02 10:30:45')
        source['mapping']['date'] = self.column(source,'报告时间')
        self.assertEqual(tabular.read_records(self.path, source)[2],['2026-11-01'])

    def test_blank_judgment_times_are_reported_and_never_substituted(self):
        self.write([{}, {'判定时间':None, '状态':'未判'}, {'判定时间':'   ', '状态':'待判'}])
        original_hash = hashlib.sha256(self.path.read_bytes()).hexdigest()
        source, _ = self.source()
        source['dateFromFilename'] = True
        result = store.import_files(self.db,source)
        self.assertEqual((result['importedRows'],result['errors']),(1,0))
        self.assertEqual(result['files'][0]['skippedUndatedDecisions'],2)
        self.assertIn('未使用报告时间或文件名代替',result['files'][0]['warning'])
        self.assertEqual(store.catalog(self.db,source)['dates'],['2026-11-02'])
        self.assertEqual(hashlib.sha256(self.path.read_bytes()).hexdigest(),original_hash)
        self.assertEqual(store.load_rows(self.db,source)[0]['values'][self.column(source,'判定时间')],
                         '2026-11-02 10:30:45')

    def test_all_blank_judgments_do_not_create_a_filename_coverage_day(self):
        self.write([{'判定时间':None}, {'判定时间':''}])
        source, _ = self.source()
        source['dateFromFilename'] = True
        result = store.import_files(self.db,source)
        self.assertEqual(result['errors'],0)
        self.assertEqual(result['files'][0]['skippedUndatedDecisions'],2)
        self.assertEqual(store.load_rows(self.db,source),[])
        self.assertEqual(store.catalog(self.db,source)['dates'],[])

    def test_invalid_nonblank_judgment_rejects_batch_without_partial_commit(self):
        self.write([{}, {'判定时间':'2026-02-30 10:00:00'}])
        source, _ = self.source()
        result = store.import_files(self.db,source)
        self.assertEqual((result['errors'],result['importedRows']),(1,0))
        self.assertIn('第3行',result['files'][0]['error'])
        self.assertEqual(store.revision(self.db),0)
        self.assertEqual(store.catalog(self.db,source)['files'],0)

    def test_remapping_requires_reimport_and_keeps_prior_batches_inactive(self):
        self.write([{}, {'判定时间':'2026-11-03 09:30:00'}])
        source, _ = self.source()
        old = deepcopy(source)
        old['mapping']['date'] = self.column(source,'报告时间')
        self.assertEqual(store.import_files(self.db,old)['importedRows'],2)
        self.assertEqual(store.catalog(self.db,old)['dates'],['2026-11-01'])
        self.assertEqual(store.scan(self.db,source)['files'][0]['status'],'待核对')
        with self.assertRaisesRegex(ValueError,'映射已改变'):
            store.load_rows(self.db,source)
        result = store.import_files(self.db,source)
        self.assertTrue(result['rebuilding'])
        self.assertEqual([r['date'] for r in store.load_rows(self.db,source)],['2026-11-02','2026-11-03'])
        self.assertEqual(store.catalog(self.db,source)['dates'],['2026-11-02','2026-11-03'])
        self.assertEqual(self.db.execute('SELECT count(*) FROM files WHERE active=0').fetchone()[0],1)
        self.assertEqual(store.import_files(self.db,source)['files'][0]['status'],'跳过重复文件')

    def test_explicit_judgment_shift_rule_keeps_night_after_midnight_on_previous_day(self):
        self.write([{'判定时间':'2026-11-03 02:15:00'}, {'判定时间':'2026-11-03 08:30:00'}])
        source, _ = self.source()
        source['calendar'] = {'mode':'check-time','timeColumn':self.column(source,'判定时间'),'dateBasis':'start'}
        rows, _, _ = tabular.read_records(self.path,source)
        self.assertEqual([(r['date'],r['shift']) for r in rows],[('2026-11-02','晚班'),('2026-11-03','白班')])
        source['calendar']['timeColumn'] = self.column(source,'报告时间')
        with self.assertRaisesRegex(ValueError,'仍按其他时间列归日'):
            tabular.read_records(self.path,source)
        source['calendar']['dateBasis'] = 'mapped'
        self.assertTrue(all(r['date']=='2026-11-03' for r in tabular.read_records(self.path,source)[0]))

    def test_home_daily_preview_and_rates_share_judgment_dates(self):
        self.write([{'数量':2}])
        source, _ = self.source()
        store.import_files(self.db,source)
        folder = self.root/'production'
        folder.mkdir()
        path = folder/'production.csv'
        path.write_text('日期,工序,班次,产量\n2026-11-01,装管,白班,999\n2026-11-02,装管,白班,100\n',encoding='utf-8-sig')
        production = {**source,'id':'production','name':'合成产量','kind':'production','folder':str(folder),'sheet':'','headerRow':0}
        info = tabular.inspect(path,production)
        production.update({key:info[key] for key in ('sheet','headerRow','mapping','columns','schema')})
        self.assertEqual(store.import_files(self.db,production)['errors'],0)
        query = {'range':'custom','start':'2026-11-02','end':'2026-11-02','filters':[]}
        config = {'sources':[source,production],'activeSource':'defects',
                  'sharedAnalysis':{'sourceId':'defects','period':'day','query':query},
                  'dailyReports':{'defects':{'includeRate':True,'productionId':'production'}}}
        result = analysis.analyze(self.db,source,production,query)
        self.assertEqual((result['quantity'],result['production'],result['rate']['value']),(2,100,.02))
        preview = service.handle(self.db,{'action':'previewDailyRate','config':config,'sourceId':'defects',
                    'query':query,'revision':store.revision(self.db)})
        self.assertEqual(preview['trend'][0]['rate'],.02)
        home = service.handle(self.db,{'action':'home','config':config,
                    'query':{'start':'2026-11-02','end':'2026-11-02','grain':'day','filters':{}}})
        self.assertEqual(home['quantity'],2)
        self.assertEqual(home['availableRange'],{'start':'2026-11-02','end':'2026-11-02'})

    def test_original_bi_fallback_and_production_preference_are_unchanged(self):
        path=self.root/'bi.csv'
        path.write_text('Check Date,Work Date,Failure Code,Quantity\n,2026-11-02,合成不良,1\n',encoding='utf-8-sig')
        info=tabular.inspect(path,{'kind':'defects','sheet':'','headerRow':0,'dateFormat':'ymd'})
        self.assertEqual(next(c['label'] for c in info['columns'] if c['id']==info['mapping']['date']),'Work Date')
        self.assertEqual(info['dateFallback']['missingCheckDates'],1)
        path.write_text('日期,判定时间,工序,班次,产量\n2026-11-02,2026-11-03,装管,白班,100\n',encoding='utf-8-sig')
        info=tabular.inspect(path,{'kind':'production','sheet':'','headerRow':0})
        self.assertEqual(next(c['label'] for c in info['columns'] if c['id']==info['mapping']['date']),'日期')

    @unittest.skipUnless(os.environ.get('BK_ORIGINAL_TEMPLATE'), 'Local target workbook not supplied')
    def test_real_workbook_judgment_dates_read_only(self):
        path=Path(os.environ['BK_ORIGINAL_TEMPLATE'])
        before=hashlib.sha256(path.read_bytes()).hexdigest()
        source={'kind':'defects','sheet':'container','headerRow':0,'dateFormat':'ymd','cutoff':0}
        info=tabular.inspect(path,source)
        source.update({key:info[key] for key in ('mapping','columns','schema','headerRow')})
        self.assertEqual(source['mapping']['date'],info['decisionDateColumn'])
        rows, report, dates=tabular.read_records(path,source)
        self.assertTrue(rows)
        judgment=self.column(source,'判定时间')
        self.assertTrue(all(row['date']==tabular.parse_date(row['values'][judgment],fmt='ymd') for row in rows))
        self.assertNotIn('',dates)
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),before)


if __name__=='__main__':
    unittest.main()

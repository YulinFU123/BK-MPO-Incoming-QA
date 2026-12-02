"""Five rule rates use explicit actual output, never a person/shift guess."""

import csv
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from openpyxl import load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import analysis, daily_report_builder as builder, daily_template_report as daily, service, store, tabular


class FiveProcessRateTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory(dir=os.environ.get('PLATFORM_TEST_ROOT'))
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.db = store.connect(self.root / 'db')
        self.addCleanup(self.db.close)
        self.number = 0

    def row(self, process, reason='', *, quantity=1, day='2026-11-10', shift='', serial=None):
        self.number += 1
        return [serial or f'SN{self.number:05}', quantity, day + ' 12:00:00', reason, process, shift, '员工甲']

    def source(self, rows, *, kind='defects', identity=None, shift=False, coverage='daily_complete'):
        identity = identity or kind
        folder = self.root / identity
        folder.mkdir()
        file = folder / 'isolated.csv'
        with file.open('w', encoding='utf-8-sig', newline='') as stream:
            csv.writer(stream).writerows([
                ['容器号', '数量', '判定时间', '判定原因', '责任工序', '班次', '责任人'], *rows])
        spec = dict(id=identity, name=identity, kind=kind, folder=str(folder), sheet='', headerRow=1,
                    cutoff=7 if kind == 'defects' else 0, dateFormat='ymd', unit='units', coverage=coverage,
                    uniqueColumns=[], updateMode='replace_dates', dateFromFilename=False, confirmed=True)
        info = tabular.inspect(file, spec)
        fields = {column['label']: column['id'] for column in info['columns']}
        spec.update(columns=info['columns'], sheet=info['sheet'], schema=info['schema'], mapping={
            role: fields[label] for role, label in (('date', '判定时间'), ('quantity', '数量'),
                ('serial', '容器号'), ('process', '责任工序'), ('defect', '判定原因'))})
        if shift or kind == 'production':
            spec['mapping']['shift'] = fields['班次']
        if kind == 'defects':
            spec['mapping']['employee'] = fields['责任人']
        self.assertEqual(store.import_files(self.db, spec)['errors'], 0)
        return spec, fields

    def samples(self, *, shift=False):
        defects = [self.row('MPO剪线', 'MPO物料穿错', shift='白班' if shift else ''),
                   self.row('MPO并带', 'MPO并纤反', shift='白班' if shift else ''),
                   self.row('MPO装管', 'MPO装管反', shift='晚班' if shift else ''),
                   self.row('MPO装管', 'MPO内断', shift='白班' if shift else ''),
                   self.row('MPO装管', 'MPO纤缩', shift='白班' if shift else '')]
        outputs = [self.row(process, quantity=amount, shift=which) for process, amounts in (
            ('剪线', (100, 200)), ('并带', (300, 400)), ('装管', (500, 600)))
            for which, amount in zip(('白班', '晚班'), amounts)]
        source, fields = self.source(defects, shift=shift)
        production, _ = self.source(outputs, kind='production')
        return source, fields, production

    def run_report(self, source, production, *, filters=(), day='2026-11-10', extra=None):
        query = {'range': 'custom', 'start': day, 'end': day, 'filters': list(filters)}
        _, span, base, _ = analysis.core(self.db, source, query)
        settings = builder.with_five_process_preset({
            'fiveProcessPreset': True, 'includeRate': True, 'productionId': production['id'], **(extra or {})})
        snapshot = repr(base)
        report = daily.prepare(self.db, source, {production['id']: production}, query,
                               settings, span, base, None, ())[3]
        self.assertEqual(repr(base), snapshot)
        return report

    def test_default_both_shifts_need_no_numerator_roster_and_tubing_is_counted_once(self):
        source, _, production = self.samples()
        report = self.run_report(source, production)
        self.assertEqual((report['days'][0]['quantity'], report['days'][0]['production']), (5, 2100))
        self.assertEqual((report['days'][0]['dayCapacity'], report['days'][0]['nightCapacity']), (900, 1200))
        sections = {section['id']: section['days'][0] for section in report['sections']}
        self.assertEqual([sections[key]['production'] for key in (
            'material', 'parallel', 'tube-reverse', 'internal-break', 'shrink')], [300, 700, 1100, 1100, 1100])
        self.assertEqual([sections[key]['quantity'] for key in sections], [5, 1, 1, 1, 1, 1])

    def test_each_section_keeps_only_its_own_series_and_reconciles_short_aliases(self):
        source, _, production = self.samples()
        report = self.run_report(source, production, extra={'rateKeywords': [
            {'label': '不应进入五类预设的PIN', 'keywords': ['PIN孔堵']},
        ]})
        sections = {section['id']: section for section in report['sections']}
        self.assertEqual(sections['overall']['label'], '五类整体')
        self.assertEqual(sections['shrink']['label'], '纤缩-无纤')
        shrink = sections['shrink']
        self.assertEqual({rule['label'] for rule in shrink['rules']},
                         {'MPO纤缩/无纤', 'MMC纤缩/无纤', 'LCD纤缩/无纤'})
        self.assertEqual(shrink['days'][0]['rates'],
                         {'MPO纤缩/无纤': 1, 'MMC纤缩/无纤': 0, 'LCD纤缩/无纤': 0})
        self.assertEqual(sections['internal-break']['days'][0]['rates']['MPO内断'], 1)
        self.assertTrue(all(sum(point['rates'].values()) == point['quantity']
                            for section in sections.values() for point in section['days']))
        self.assertFalse(any('PIN' in rule['label'] for rule in report['rules']))

    def test_missing_night_keeps_known_day_capacity_but_not_a_partial_rate(self):
        source, _, production = self.samples()
        original = store.load_rows
        def load(db, spec, *args):
            rows = original(db, spec, *args)
            return [row for row in rows if not (row['process'] == '剪线' and row['shift'] == '晚班')] if spec['id'] == production['id'] else rows
        with patch.object(store, 'load_rows', load):
            report = self.run_report(source, production)
        self.assertIsNone(report['days'][0]['production'])
        self.assertEqual(report['days'][0]['dayCapacity'], 900)
        self.assertIsNone(report['days'][0]['nightCapacity'])
        self.assertEqual(report['sections'][2]['days'][0]['production'], 700)

    def test_duplicate_and_pending_actual_cohorts_are_not_summed(self):
        source, _, production = self.samples()
        original = store.load_rows
        for mode in ('duplicate', 'pending'):
            def load(db, spec, *args):
                rows = original(db, spec, *args)
                if spec['id'] != production['id']:
                    return rows
                if mode == 'duplicate':
                    return [*rows, {**rows[0], 'id': 'separate-row'}]
                return [{**row, 'productionMissing': True} if row['process'] == '剪线' else row for row in rows]
            with patch.object(store, 'load_rows', load):
                point = self.run_report(source, production)['days'][0]
            self.assertIsNone(point['production'])
            self.assertTrue(point['rateReason'])

    def test_process_selection_does_not_depend_on_surviving_reason_count(self):
        source, fields, production = self.samples()
        filters = [{'field': fields['责任工序'], 'op': 'equals', 'values': ['MPO剪线']},
                   {'field': fields['判定原因'], 'op': 'contains', 'values': ['不存在']}]
        point = self.run_report(source, production, filters=filters)['days'][0]
        self.assertEqual((point['quantity'], point['production']), (0, 300))

    def test_explicit_shift_requires_bound_numerator_but_defaults_are_pooled(self):
        source, fields, production = self.samples()
        point = self.run_report(source, production, filters=[
            {'field': 'shift', 'op': 'equals', 'values': ['白班']}])['days'][0]
        self.assertIsNone(point['production'])
        source['mapping']['shift'] = fields['班次']
        self.assertEqual(store.import_files(self.db, source)['errors'], 0)
        # All source shift cells are deliberately empty; no person/time inference.
        point = self.run_report(source, production, filters=[
            {'field': 'shift', 'op': 'equals', 'values': ['白班']}])['days'][0]
        self.assertEqual(point['quantity'], 0)
        self.assertIsNone(point['production'])
        self.assertIn('未归班', point['rateReason'])

    def test_bound_shift_selects_only_its_actual_amount_and_compatible_reason_filter(self):
        source, fields, production = self.samples(shift=True)
        point = self.run_report(source, production, filters=[
            {'field': 'shift', 'op': 'equals', 'values': ['白班']}])['days'][0]
        self.assertEqual((point['quantity'], point['production']), (4, 900))
        point = self.run_report(source, production, filters=[
            {'field': fields['判定原因'], 'op': 'contains', 'values': ['装管反']}])['days'][0]
        self.assertEqual((point['quantity'], point['production']), (1, 2100))

    def test_quantity_filter_unmapped_person_and_no_date_overlap_cannot_borrow_output(self):
        source, fields, production = self.samples()
        for field, values in ((fields['数量'], ['1']), (fields['责任人'], ['员工甲'])):
            point = self.run_report(source, production, filters=[
                {'field': field, 'op': 'equals', 'values': values}])['days'][0]
            self.assertIsNone(point['production'])
        point = self.run_report(source, production, day='2026-11-11')['days'][0]
        self.assertIsNone(point['quantity'])
        self.assertIsNone(point['production'])

    def test_count_unit_and_duplicate_sn_guards_and_explicit_manual_production(self):
        source, _, production = self.samples()
        point = self.run_report({**source, 'unit': 'events'}, production)['days'][0]
        self.assertIsNone(point['production'])
        manual = [{'date': '2026-11-10', 'process': process, 'shift': shift, 'quantity': 100}
                  for process in ('剪线', '并带', '装管') for shift in ('白班', '晚班')]
        point = self.run_report(source, production, extra={'productionMode': 'manual', 'manualProduction': manual})['days'][0]
        self.assertEqual(point['production'], 600)
        original = store.load_rows
        def load(db, spec, *args):
            rows = original(db, spec, *args)
            if spec['id'] != source['id']:
                return rows
            serial = source['mapping']['serial']
            return [{**row, 'values': {**row['values'], serial: 'SAME'}} for row in rows]
        with patch.object(store, 'load_rows', load):
            point = self.run_report(source, production)['days'][0]
        self.assertIsNone(point['production'])
        self.assertIn('重复', point['rateReason'])

    def test_production_chinese_process_and_night_alias_are_exact_and_collision_safe(self):
        source, _, production = self.samples()
        original = store.load_rows
        for mode in ('prefix', 'collision', 'rework'):
            def load(db, spec, *args):
                rows = original(db, spec, *args)
                if spec['id'] != production['id']:
                    return rows
                mapped = [{**row, 'process': 'MPO_' + row['process'],
                           'shift': '夜班' if row['shift'] == '晚班' else row['shift']} for row in rows]
                if mode == 'collision':
                    mapped.append({**mapped[0], 'process': 'MMC_剪线', 'id': 'other-product'})
                elif mode == 'rework':
                    mapped = [{**row, 'process': 'MPO_装管返修'} if row['process'] == 'MPO_装管' else row for row in mapped]
                return mapped
            with patch.object(store, 'load_rows', load):
                point = self.run_report(source, production)['days'][0]
            self.assertEqual(point['production'], 2100 if mode == 'prefix' else None)

    def test_bound_production_requires_a_saved_sheet_and_does_not_guess_a_month(self):
        source, _, production = self.samples()
        original = store.load_rows
        def load(db, spec, *args):
            self.assertNotEqual(spec['id'], production['id'], 'Unselected production worksheet must not be loaded')
            return original(db, spec, *args)
        # Prepare's inherited preliminary rate branch may read the legacy source;
        # directly exercise the preset adapter's independent source contract.
        from lab_engine import five_process_rates
        query = {'range': 'custom', 'start': '2026-11-10', 'end': '2026-11-10', 'filters': []}
        _, span, base, _ = analysis.core(self.db, source, query)
        settings = builder.with_five_process_preset({'fiveProcessPreset': True, 'includeRate': True,
                                                     'productionId': production['id']})
        opened, matched = builder.judgment_scope(self.db, source, query, span, base, None, settings['reportBuilder'])
        from lab_engine import original_report
        columns = original_report.resolve_columns(source, None)
        with patch.object(store, 'load_rows', load):
            report = five_process_rates.attach(self.db, source, {production['id']: {**production, 'sheet': ''}},
                query, settings, span, opened, matched, columns,
                {'days': [{'date': '2026-11-10'}], 'rules': []})
        self.assertIsNone(report['days'][0]['production'])
        self.assertIn('工作表', report['days'][0]['rateReason'])

    def test_common_rules_export_native_excel_without_an_external_template(self):
        source, _, production = self.samples()
        settings = {'fiveProcessPreset': True, 'includeRate': False, 'usualProcessRules': [
            {'id': 'combined', 'label': '双工序规则', 'processKeywords': ['装管', '并带'],
             'reasonKeywords': ['装管反', '并纤反']},
            {'id': 'duplicate', 'label': '已由前条匹配', 'processKeywords': ['并带'],
             'reasonKeywords': ['并纤反']},
            {'id': 'material', 'label': '材料入选', 'processKeywords': ['剪线'],
             'reasonKeywords': ['物料穿错']},
        ]}
        query = {'range': 'custom', 'start': '2026-11-10', 'end': '2026-11-10',
                 'filters': [{'field': 'process', 'op': 'contains', 'values': ['装管']}]}
        # Scope both the editable rules and the currently applied analysis filter.
        path = self.root / 'direct.xlsx'
        result = service.handle(self.db, {'action': 'exportOriginalReport', 'sourceId': source['id'],
            'config': {'sources': [source, production], 'dailyReports': {source['id']: settings}},
            'query': query, 'revision': store.revision(self.db), 'template': None, 'output': str(path)})
        self.assertEqual(result['recordCount'], 1)
        self.assertEqual(result['groups'], {'双工序规则': 1})
        book = load_workbook(path, data_only=True)
        try:
            self.assertIn('总表', book.sheetnames)
            self.assertIn('每日工序失效人员', book.sheetnames)
            self.assertIn('双工序规则', book.sheetnames)
            self.assertEqual(str(book['总表'].page_setup.paperSize), book['总表'].PAPERSIZE_A4)
        finally:
            book.close()
        with ZipFile(path) as archive:
            charts = [name for name in archive.namelist() if name.startswith('xl/charts/')]
            self.assertTrue(any(b'barChart' in archive.read(name) for name in charts))

        query['filters'] = []
        second = service.handle(self.db, {'action': 'exportOriginalReport', 'sourceId': source['id'],
            'config': {'sources': [source], 'dailyReports': {source['id']: settings}},
            'query': query, 'revision': store.revision(self.db), 'output': str(self.root / 'combined.xlsx')})
        self.assertEqual(second['recordCount'], 3)
        self.assertEqual(sum(second['groups'].values()), 3)
        self.assertEqual(second['groups']['双工序规则'], 2)


if __name__ == '__main__':
    unittest.main()

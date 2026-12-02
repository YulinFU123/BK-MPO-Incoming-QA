"""Isolated process scopes and editable native rate curves; no business data."""

import csv
from datetime import date
from io import BytesIO
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile

from openpyxl import Workbook, load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import analysis, daily_report_builder, daily_template_report as daily, rate_report, store, tabular


RULES = [
    {'id': 'cut', 'label': '剪线', 'defectKeywords': ['MPO', '剪线'], 'productionKeywords': ['剪线']},
    {'id': 'merge', 'label': '并纤', 'defectKeywords': ['MPO', '并纤'], 'productionKeywords': ['并纤']},
    {'id': 'tube', 'label': '装管', 'defectKeywords': ['MPO', '装管'], 'productionKeywords': ['装管']},
]
REASONS = [{'label': '装管反', 'keywords': ['MPO', '装管反']},
           {'label': '断纤', 'keywords': ['断纤']}]


def blank_workbook(slots=()):
    book = Workbook()
    book.active.title = '总表'
    book.create_sheet('每日工序失效人员')
    book.create_sheet('分类')
    stream = BytesIO()
    book.save(stream)
    book.close()
    if not slots:
        return stream.getvalue()
    target = BytesIO()
    with ZipFile(BytesIO(stream.getvalue())) as source, ZipFile(target, 'w', ZIP_DEFLATED) as archive:
        for item in source.infolist():
            archive.writestr(item, source.read(item.filename))
        for slot in slots:
            archive.writestr(slot, b'')
    return target.getvalue()


class ProcessRateTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory(dir=os.environ.get('PLATFORM_TEST_ROOT'))
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.db = store.connect(self.root / 'db')
        self.addCleanup(self.db.close)
        self.serial = 0

    def source(self, rows, *, identity='defects', kind='defects', coverage='daily_complete', cutoff=None):
        folder = self.root / identity
        folder.mkdir()
        path = folder / 'synthetic.csv'
        headers = ['容器号', '数量', '判定时间', '报告时间', '判定原因', '责任工序', '班次', '责任人']
        with path.open('w', encoding='utf-8-sig', newline='') as handle:
            csv.writer(handle).writerows([headers, *rows])
        spec = dict(id=identity, name=identity, kind=kind, folder=str(folder), sheet='', headerRow=0,
                    cutoff=(7 if kind == 'defects' else 0) if cutoff is None else cutoff,
                    dateFormat='ymd', unit='units', coverage=coverage, dateFromFilename=False,
                    uniqueColumns=[], updateMode='replace_dates')
        info = tabular.inspect(path, spec)
        fields = {column['label']: column['id'] for column in info['columns']}
        mapping = {role: fields[label] for role, label in (
            ('date', '判定时间'), ('quantity', '数量'), ('process', '责任工序'), ('shift', '班次'),
            ('employee', '责任人'), ('defect', '判定原因'), ('serial', '容器号'))}
        spec.update(sheet=info['sheet'], headerRow=info['headerRow'], schema=info['schema'],
                    columns=info['columns'], mapping=mapping, confirmed=True)
        imported = store.import_files(self.db, spec)
        self.assertEqual(imported['errors'], 0, imported)
        return spec, fields

    def defect(self, process, *, day='2026-11-17', reason='MPO断纤', quantity=1, serial=None, shift='白班'):
        self.serial += 1
        return [serial or f'SN{self.serial:06}', quantity, day + ' 08:00:00', day, reason, process, shift, '人员甲']

    def production(self, process, amount, *, day='2026-11-17', shift='白班'):
        self.serial += 1
        return [f'P{self.serial:06}', amount, day + ' 12:00:00', day, '', process, shift, '']

    def prepare(self, source, production, *, filters=(), start='2026-11-17', end='2026-11-17', rules=RULES,
                include=True, extra=None):
        query = {'range': 'custom', 'start': start, 'end': end, 'filters': list(filters)}
        _, span, base, _ = analysis.core(self.db, source, query)
        settings = {'includeRate': include, 'productionId': production['id'], 'rateKeywords': REASONS,
                    'reportBuilder': {'processField': source['mapping']['process'], 'processRules': rules,
                                      'dailyRateIds': ['overall', 'cut', 'reason:cut:断纤']}}
        settings.update(extra or {})
        before = repr(base)
        result = daily.prepare(self.db, source, {production['id']: production}, query, settings,
                               span, base, None, ())
        self.assertEqual(repr(base), before, 'Must not redate the caller snapshot in place')
        return result[3], query, span, base

    def sample(self):
        rows, outputs = [], []
        for index, (total, counts) in enumerate(((109319, (50, 20, 100, 96)),
                                                (110000, (45, 30, 110, 82)),
                                                (105000, (60, 40, 80, 88)))):
            day = f'2026-11-{17 + index}'
            amounts = (31540, 13881, 32098, total - 31540 - 13881 - 32098)
            for process, count, amount in zip(('剪线', '并纤', '装管', '检验'), counts, amounts, strict=True):
                actual = 'MPO' + process + ('工序' if process != '检验' else '')
                rows.extend(self.defect(actual, day=day,
                                        reason='MPO装管反' if process == '装管' else 'MPO断纤') for _ in range(count))
                outputs.append(self.production('MPO' + process, amount, day=day))
        source, fields = self.source(rows)
        production, _ = self.source(outputs, identity='production', kind='production')
        return source, fields, production

    def test_overall_keeps_extra_production_instead_of_summing_three_processes(self):
        source, _, production = self.sample()
        report, _, _, _ = self.prepare(source, production, end='2026-11-19')
        sections = {section['id']: section for section in report['sections']}
        self.assertEqual([point['quantity'] for point in report['days']], [266, 267, 268])
        self.assertEqual([point['production'] for point in report['days']], [109319, 110000, 105000])
        self.assertEqual([sections[key]['days'][0]['production'] for key in ('cut', 'merge', 'tube')],
                         [31540, 13881, 32098])
        self.assertNotEqual(sum(sections[key]['days'][0]['production'] for key in ('cut', 'merge', 'tube')),
                            report['days'][0]['production'])
        self.assertEqual(sections['cut']['days'][0]['rates'], {'装管反': 0, '断纤': 50})
        prototype = None
        if os.environ.get('BK_ANALYZED_TEMPLATE'):
            with ZipFile(os.environ['BK_ANALYZED_TEMPLATE']) as archive:
                prototype = rate_report.template_prototype(archive, rate_report.native.template_sheet_parts(archive))
            self.assertIsNotNone(prototype)
        before = ET.tostring(prototype) if prototype is not None else None
        payload, summary = rate_report.append_template_rate(blank_workbook(), report, prototype=prototype)
        self.assertEqual(ET.tostring(prototype) if prototype is not None else None, before)
        self.assertAlmostEqual(summary['overallRate'], 801 / 324319)
        save = os.environ.get('BK_SAVE_PROCESS_SAMPLE')
        if save:
            Path(save).write_bytes(payload)
        book = load_workbook(BytesIO(payload), data_only=True)
        self.addCleanup(book.close)
        self.assertEqual(book.sheetnames, ['总表', '每日工序失效人员', '不良率', '分类'])
        self.assertEqual(book['不良率']['B2'].value, 109319)
        self.assertAlmostEqual(book['不良率']['B4'].value, 266 / 109319)
        self.assertEqual(len(book['不良率']._charts), 8)

    def test_process_filter_scopes_factory_output_even_when_no_selected_reason_survives(self):
        source, fields, production = self.sample()
        filters = [{'field': fields['责任工序'], 'op': 'equals', 'values': ['MPO剪线工序']}]
        report, _, _, _ = self.prepare(source, production, filters=filters)
        self.assertEqual((report['days'][0]['quantity'], report['days'][0]['production']), (50, 31540))
        self.assertEqual(report['sections'][1]['days'][0]['production'], 31540)
        filters.append({'field': fields['判定原因'], 'op': 'equals', 'values': ['不存在']})
        report, _, _, _ = self.prepare(source, production, filters=filters, extra={'rateBasis': 'selected-defects'})
        self.assertEqual((report['days'][0]['quantity'], report['days'][0]['production']), (0, 31540))
        self.assertNotEqual(report['days'][0]['production'], 109319)

    def test_broad_production_alias_cannot_cross_selected_and_unselected_processes(self):
        source, fields = self.source([self.defect('MPO剪线'), self.defect('MPO装管')])
        production, _ = self.source([self.production('综合产线', 1000)], identity='production', kind='production')
        broad = [{'id': 'broad', 'label': '综合', 'defectKeywords': ['MPO'], 'productionKeywords': ['产线']}]
        report, _, _, _ = self.prepare(source, production, rules=broad, filters=[
            {'field': fields['责任工序'], 'op': 'equals', 'values': ['MPO剪线']}])
        self.assertIsNone(report['days'][0]['production'])
        self.assertIn('已选和未选', report['days'][0]['rateReason'])
        self.assertIsNone(report['sections'][1]['days'][0]['production'])

    def test_unmapped_output_cannot_be_silently_dropped_from_a_filtered_denominator(self):
        source, fields = self.source([self.defect('MPO剪线')])
        production, _ = self.source([self.production('MPO剪线', 100), self.production('未知工序', 500)],
                                    identity='production', kind='production')
        report, _, _, _ = self.prepare(source, production, filters=[
            {'field': fields['责任工序'], 'op': 'notEquals', 'values': ['MPO装管']}])
        self.assertIsNone(report['days'][0]['production'])
        self.assertIn('无法对应', report['days'][0]['rateReason'])

    def test_exact_output_name_cannot_hide_a_broad_configured_alias(self):
        source, fields = self.source([self.defect('MPO剪线'), self.defect('MPO装管')])
        production, _ = self.source([self.production('MPO剪线', 1000)], identity='production', kind='production')
        broad = [{'id': 'broad', 'label': '综合', 'defectKeywords': ['MPO'], 'productionKeywords': ['MPO']}]
        report, _, _, _ = self.prepare(source, production, rules=broad, filters=[
            {'field': fields['责任工序'], 'op': 'equals', 'values': ['MPO剪线']}])
        self.assertIsNone(report['days'][0]['production'])
        self.assertIn('已选和未选', report['days'][0]['rateReason'])

    def test_unobserved_exact_selected_name_does_not_override_a_coarse_alias(self):
        source, fields = self.source([self.defect('MPO剪线工序')])
        production, _ = self.source([self.production('剪线', 100)], identity='production', kind='production')
        report, _, _, _ = self.prepare(source, production, filters=[
            {'field': fields['责任工序'], 'op': 'equals', 'values': ['剪线']}])
        self.assertIsNone(report['days'][0]['production'])
        self.assertIn('已选和未选', report['days'][0]['rateReason'])

    def test_zero_requires_observed_same_clock_complete_file_and_explicit_process_scope(self):
        source, fields = self.source([self.defect('MPO装管')])
        production, _ = self.source([self.production('MPO剪线', 100)], identity='production', kind='production')
        filters = [{'field': fields['责任工序'], 'op': 'equals', 'values': ['MPO剪线']}]
        report, _, _, _ = self.prepare(source, production, filters=filters, end='2026-11-18')
        self.assertEqual((report['days'][0]['quantity'], report['days'][0]['production']), (0, 100))
        self.assertIsNone(report['days'][1]['quantity'])
        self.assertIsNone(report['days'][1]['production'])
        for changed in ({'coverage': 'rows'}, {'cutoff': 0}):
            revised = {**source, **changed}
            self.assertEqual(store.import_files(self.db, revised)['errors'], 0)
            report, _, _, _ = self.prepare(revised, production, filters=filters)
            self.assertIsNone(report['days'][0]['quantity'])
            self.assertIsNone(report['days'][0]['production'])

    def test_unknown_full_day_process_zero_and_incomplete_extra_output_are_distinct(self):
        source, _ = self.source([self.defect('MPO装管')])
        production, _ = self.source([self.production('MPO装管', 500), self.production('MPO剪线', 100)],
                                    identity='production', kind='production')
        report, _, _, _ = self.prepare(source, production)
        self.assertEqual(report['sections'][1]['days'][0]['production'], 100)
        self.assertEqual(report['sections'][1]['days'][0]['quantity'], 0)
        self.assertEqual(report['days'][0]['production'], 600)
        report, _, _, _ = self.prepare({**source, 'coverage': 'rows'}, production)
        self.assertIsNone(report['days'][0]['production'])
        self.assertIn('完整不良覆盖', report['days'][0]['rateReason'])

    def test_count_unit_mismatch_repeated_serial_and_missing_shift_block_automatic_rates(self):
        for identity, rows in (
            ('quantity', [self.defect('MPO剪线', quantity=9)]),
            ('duplicate', [self.defect('MPO剪线', serial='same'),
                           self.defect('MPO剪线', serial='same', reason='MPO装管反')]),
            ('shift', [self.defect('MPO剪线', shift='晚班')]),
        ):
            source, _ = self.source(rows, identity=identity)
            production, _ = self.source([self.production('MPO剪线', 100)],
                                        identity=identity + '-production', kind='production')
            report, _, _, _ = self.prepare(source, production)
            self.assertIsNone(report['days'][0]['production'], identity)
            self.assertTrue(report['days'][0]['rateReason'], identity)
        source, _ = self.source([self.defect('MPO剪线')], identity='unconfirmed-unit')
        production, _ = self.source([self.production('MPO剪线', 100)], identity='unit-prod', kind='production')
        report, _, _, _ = self.prepare({**source, 'unit': 'events'}, production)
        self.assertIsNone(report['days'][0]['production'])

    def test_same_rule_keywords_are_and_and_disabled_source_never_auto_enables(self):
        self.assertTrue(daily.process_matches('MPO剪线', ['MPO', '剪线']))
        self.assertFalse(daily.process_matches('MPO装管', ['MPO', '剪线']))
        self.assertFalse(daily.process_matches('剪线', ['MPO', '剪线']))
        source, _, production = self.sample()
        report, _, _, _ = self.prepare(source, production, include=False)
        self.assertTrue(all(point['production'] is None for section in report['sections'] for point in section['days']))

    def test_shared_judgment_filters_and_date_scope_cannot_turn_excluded_day_into_zero(self):
        source, fields, production = self.sample()
        filters = [{'field': fields['判定时间'], 'op': 'gte', 'values': ['2026-11-18']}]
        report, query, span, base = self.prepare(source, production, filters=filters, end='2026-11-19')
        _, matched = daily_report_builder.judgment_scope(self.db, source, query, span, base, None)
        self.assertEqual(sum(len(rows) for rows in matched.values()), 535)
        self.assertIsNone(report['days'][0]['quantity'])
        self.assertIsNone(report['days'][0]['production'])
        self.assertEqual(report['days'][1]['production'], 110000)

    def test_all_sections_reason_formulas_and_daily_slots_cover_every_date_chunk(self):
        days = [{'date': f'2026-11-{day:02}', 'quantity': 2, 'production': 100,
                 'rates': {'装管反': 1, '断纤': 0}} for day in range(1, 12)]
        report = {'days': days, 'rules': REASONS, 'sections': [
            {'id': 'overall', 'label': '整体', 'days': days, 'rules': REASONS},
            {'id': 'cut', 'label': '剪线', 'days': [
                {**point, 'production': 50} for point in days], 'rules': REASONS}],
            'dailyRateIds': ['overall', 'reason:overall:装管反', 'cut', 'reason:cut:断纤']}
        self.assertEqual(rate_report.template_rate_chart_count(report), 8)
        self.assertEqual(rate_report.template_daily_rate_chart_count(report), 8)
        main_slots = [f'xl/charts/overallReserved{i}.xml' for i in range(8)]
        daily_slots = [f'xl/charts/dailyReserved{i}.xml' for i in range(8)]
        payload, _ = rate_report.append_template_rate(blank_workbook([*main_slots, *daily_slots]), report,
                                                     overview_slots=main_slots, daily_slots=daily_slots)
        book = load_workbook(BytesIO(payload), data_only=False)
        self.addCleanup(book.close)
        sheet = book['不良率']
        self.assertEqual(len(sheet._charts), 8)
        self.assertEqual([len(chart.series) for chart in sheet._charts], [1, 1, 1, 1, 1, 2, 1, 2])
        section_rows = [row[0].row for row in sheet if row[0].value in {'整体日期', '剪线日期'}]
        self.assertEqual(len(section_rows), 4)
        for row in section_rows:
            self.assertIn(f'B{row + 2}/B{row + 1}', sheet.cell(row + 3, 2).value)
            self.assertIn(f'B{row + 4}/B{row + 1}', sheet.cell(row + 5, 2).value)
        with ZipFile(BytesIO(payload)) as archive:
            ns = {'c': rate_report.C}
            self.assertIsNone(archive.testzip())
            for index, slot in enumerate(daily_slots):
                root = ET.fromstring(archive.read(slot))
                references = [node.text for node in root.findall('.//c:val/c:numRef/c:f', ns)]
                self.assertEqual(len(references), 1)
                self.assertTrue(references[0].startswith("'不良率'!"))
                body = root.find('.//c:dateAx/c:txPr/{' + rate_report.A + '}bodyPr', ns)
                self.assertEqual((body.get('vert'), body.get('rot')), ('horz', '0'))
                self.assertEqual(root.find('.//c:dateAx/c:majorUnit', ns).get('val'), '1')
                points = root.findall('.//c:val/c:numRef/c:numCache/c:pt/c:v', ns)
                expected = .02 if index < 2 else (.01 if index < 4 else (.04 if index < 6 else 0))
                self.assertTrue(all(abs(float(point.text) - expected) < 1e-12 for point in points))
            self.assertTrue(all(archive.read(slot) for slot in main_slots))

    def test_stale_curve_and_bad_slot_validation_is_explicit(self):
        report = {'days': [{'date': '2026-11-17', 'quantity': 1, 'production': 100}], 'rules': []}
        for bad in (['missing'], [None], [{}], ['overall', 'overall']):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                rate_report.template_daily_rate_chart_count({**report, 'dailyRateIds': bad})
        with self.assertRaises(ValueError):
            rate_report.append_template_rate(blank_workbook(), report, daily_slots=['xl/charts/not-reserved.xml'])

    def test_compact_fourteen_reason_table_keeps_formula_rows_hidden_and_dates_numeric(self):
        rules = [{'label': f'原因{i}', 'keywords': [f'词{i}']} for i in range(14)]
        days = [{'date': f'2026-11-{day}', 'quantity': 14, 'production': 1000,
                 'rates': {rule['label']: 1 for rule in rules}} for day in (17, 18, 19)]
        process_days = [{**point, 'quantity': 1,
                         'rates': {rule['label']: int(index == 0) for index, rule in enumerate(rules)}}
                        for point in days]
        report = {'days': days, 'rules': rules, 'sections': [
            {'id': 'overall', 'label': '整体', 'days': days, 'rules': rules},
            {'id': 'cut', 'label': '剪线', 'days': process_days, 'rules': rules}],
            'dailyRateIds': ['reason:cut:原因13']}
        payload, _ = rate_report.append_template_rate(blank_workbook(), report)
        book = load_workbook(BytesIO(payload), data_only=False)
        self.addCleanup(book.close)
        sheet = book['不良率']
        overall_start, process_start = [row[0].row for row in sheet
                                        if row[0].value in {'整体日期', '剪线日期'}]
        overall_reasons = [sheet.cell(overall_start + 4 + 2 * i, 1) for i in range(14)]
        self.assertTrue(all(not sheet.row_dimensions[cell.row].hidden for cell in overall_reasons))
        self.assertFalse(any(brk.id < overall_reasons[-1].row for brk in sheet.row_breaks.brk))
        formula_rows = [overall_start + 5 + 2 * i for i in range(14)]
        self.assertTrue(all(sheet.row_dimensions[row].hidden for row in formula_rows))
        self.assertTrue(all(sheet.cell(row, 2).value.startswith('=IF(') for row in formula_rows))
        self.assertEqual(sheet.cell(overall_start, 2).number_format, rate_report.COMPACT_DATE_FORMAT)
        self.assertFalse(sheet.row_dimensions[process_start + 4].hidden)
        self.assertTrue(all(sheet.row_dimensions[process_start + 4 + 2 * i].hidden for i in range(1, 13)))
        self.assertFalse(sheet.row_dimensions[process_start + 4 + 2 * 13].hidden)
        self.assertEqual(rate_report.template_daily_rate_chart_count(report), 1)
        breaks = {brk.id for brk in sheet.row_breaks.brk}
        for index in (1, 3):
            previous, comparison = sheet._charts[index - 1:index + 1]
            self.assertIn(previous.anchor.to.row, breaks)
            self.assertGreater(comparison.anchor._from.row, previous.anchor.to.row)
            self.assertLessEqual(comparison.anchor.to.row - comparison.anchor._from.row, 16)
        with ZipFile(BytesIO(payload)) as archive:
            raw = ET.fromstring(archive.read('xl/worksheets/rateTrend1.xml'))
            cell = raw.find('.//{' + rate_report.X + '}c[@r="B1"]')
            self.assertNotEqual(cell.get('t'), 'inlineStr')
            self.assertEqual(float(cell.find('{' + rate_report.X + '}v').text),
                             rate_report.excel_day(date(2026, 11, 17), False))


if __name__ == '__main__':
    unittest.main()

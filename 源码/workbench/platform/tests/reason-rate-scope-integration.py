"""Native reason-rate series must belong to their subgroup, including slots."""

from io import BytesIO
import os
from pathlib import Path
import sys
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile

from openpyxl import Workbook, load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import rate_report

LABELS = ['物料穿错', 'MPO并纤反', 'MMC并纤反', 'MPO装管反', 'MMC装管反', 'LCD装管反',
          'MPO插芯内断纤', 'MMC插芯内断纤', 'LCD插芯内断纤',
          'MPO纤缩/无纤', 'MMC纤缩/无纤', 'LCD纤缩/无纤', 'MPO PIN孔堵', 'MMC PIN孔堵']
RULES = [{'label': label, 'keywords': [label]} for label in LABELS]
NS = {'c': rate_report.C}


def workbook(slots=()):
    book = Workbook()
    book.active.title = '总表'
    book.create_sheet('每日工序失效人员')
    stream = BytesIO()
    book.save(stream)
    book.close()
    if not slots:
        return stream.getvalue()
    target = BytesIO()
    with ZipFile(BytesIO(stream.getvalue())) as old, ZipFile(target, 'w', ZIP_DEFLATED) as new:
        for item in old.infolist():
            new.writestr(item, old.read(item.filename))
        for slot in slots:
            new.writestr(slot, b'')
    return target.getvalue()


def point(day=1, *, active=None, missing=False, quantity=2, production=100):
    return {'date': f'2026-11-{day:02}', 'quantity': None if missing else quantity,
            'production': None if missing else production,
            'rates': {label: None if missing else (active or {}).get(label, 0) for label in LABELS}}


def report(section, selected=()):
    return {'days': section['days'], 'rules': section['rules'], 'sections': [section], 'dailyRateIds': list(selected)}


def charts(payload):
    with ZipFile(BytesIO(payload)) as archive:
        return [ET.fromstring(archive.read(name)) for name in archive.namelist()
                if name.startswith('xl/charts/rateTrend') and name.endswith('.xml')]


def series_labels(chart):
    return [node.text for node in chart.findall('.//c:lineChart/c:ser/c:tx/c:strRef/c:strCache/c:pt/c:v', NS)]


class ReasonRateScopeTests(unittest.TestCase):
    def test_overview_roles_match_writer_order_across_date_chunks_and_scopes(self):
        days = [point(day, active={'MPO纤缩/无纤': 2}) for day in range(1, 12)]
        data = {
            'days': days, 'rules': RULES,
            'sections': [
                {'id': 'overall', 'label': '整体', 'days': days, 'rules': RULES},
                {'id': 'cut', 'label': '剪线', 'days': [point(quantity=0)], 'rules': RULES},
            ],
        }
        roles = rate_report.template_rate_overview_roles(data)
        self.assertEqual(roles, ('summary', 'detail', 'summary', 'detail', 'summary'))
        slots = [f'xl/charts/overviewReserved{i}.xml' for i in range(len(roles))]
        payload, _ = rate_report.append_template_rate(workbook(slots), data, overview_slots=slots)
        with ZipFile(BytesIO(payload)) as archive:
            for slot, role in zip(slots, roles, strict=True):
                chart = ET.fromstring(archive.read(slot))
                title = ''.join(item.text or '' for item in chart.findall('.//c:title//{*}t', NS))
                self.assertEqual('分原因' in title, role == 'detail')

    def test_shrink_subgroup_contains_only_declared_applicable_reasons_including_genuine_zero(self):
        labels = LABELS[9:12]
        relevant = [rule for rule in RULES if rule['label'] in labels]
        days = [{**point(active={'LCD纤缩/无纤': 2}),
                 'rates': {label: (2 if label == 'LCD纤缩/无纤' else 0) for label in labels}}]
        data = report({'id': 'shrink', 'label': '纤缩-无纤', 'days': days,
                       'rules': relevant, 'reasonScope': 'applicable'})
        prototype = None
        if os.environ.get('BK_ANALYZED_TEMPLATE'):
            with ZipFile(os.environ['BK_ANALYZED_TEMPLATE']) as archive:
                prototype = rate_report.template_prototype(archive, rate_report.native.template_sheet_parts(archive))
            self.assertIsNotNone(prototype)
        original = ET.tostring(prototype) if prototype is not None else None
        payload, _ = rate_report.append_template_rate(workbook(), data, prototype=prototype)
        self.assertEqual(ET.tostring(prototype) if prototype is not None else None, original)
        self.assertEqual(rate_report.template_rate_chart_count(data), 2)
        primary, comparison = charts(payload)
        self.assertEqual(series_labels(comparison), labels)
        self.assertEqual(len(comparison.findall('.//c:lineChart/c:ser', NS)), 3)
        self.assertFalse(set(series_labels(comparison)).intersection(LABELS[:9] + LABELS[12:]))
        self.assertEqual([node.text for node in comparison.findall('.//c:val/c:numRef/c:numCache/c:pt/c:v', NS)],
                         ['0.0', '0.0', '0.02'])

    def test_generic_subgroup_filters_fourteen_rules_to_active_curve_and_names_it(self):
        data = report({'id': 'custom', 'label': '自定义组', 'days': [point(active={'LCD纤缩/无纤': 2})], 'rules': RULES})
        payload, _ = rate_report.append_template_rate(workbook(), data)
        comparison = charts(payload)[1]
        self.assertEqual(series_labels(comparison), ['LCD纤缩/无纤'])
        self.assertIsNotNone(comparison.find('c:chart/c:legend', NS))

    def test_all_zero_generic_scope_has_no_empty_comparison_or_unused_native_slot(self):
        data = report({'id': 'custom', 'label': '自定义组', 'days': [point(quantity=0)], 'rules': RULES})
        self.assertEqual(rate_report.template_rate_chart_count(data), 1)
        slots = ['xl/charts/overviewReserved.xml']
        payload, summary = rate_report.append_template_rate(workbook(slots), data, overview_slots=slots)
        self.assertEqual(len(charts(payload)), 1)
        with ZipFile(BytesIO(payload)) as archive:
            self.assertEqual(archive.read(slots[0]), archive.read('xl/charts/rateTrend1.xml'))
        self.assertEqual(summary['overallRate'], 0)
        with self.assertRaisesRegex(ValueError, '槽数量'):
            rate_report.append_template_rate(workbook(), data,
                overview_slots=['xl/charts/a.xml', 'xl/charts/b.xml'])

    def test_explicit_selected_zero_curve_stays_in_comparison_and_daily_slot(self):
        label = 'MPO纤缩/无纤'
        data = report({'id': 'custom', 'label': '自定义组', 'days': [point(quantity=0)], 'rules': RULES},
                      selected=['reason:custom:' + label])
        self.assertEqual(rate_report.template_rate_chart_count(data), 2)
        self.assertEqual(rate_report.template_daily_rate_chart_count(data), 1)
        slots = ['xl/charts/main1.xml', 'xl/charts/main2.xml', 'xl/charts/daily1.xml']
        payload, _ = rate_report.append_template_rate(workbook(slots), data,
                                                     overview_slots=slots[:2], daily_slots=slots[2:])
        self.assertEqual(series_labels(charts(payload)[1]), [label])
        with ZipFile(BytesIO(payload)) as archive:
            daily = ET.fromstring(archive.read(slots[2]))
            self.assertEqual(series_labels(daily), [label])
            self.assertEqual(daily.find('.//c:val/c:numRef/c:numCache/c:pt/c:v', NS).text, '0.0')

    def test_whole_range_plans_same_series_for_each_date_chunk(self):
        label = 'LCD纤缩/无纤'
        days = [point(day, active={label: 2} if day == 11 else {}, quantity=2 if day == 11 else 0)
                for day in range(1, 12)]
        data = report({'id': 'custom', 'label': '跨块组', 'days': days, 'rules': RULES})
        self.assertEqual(rate_report.template_rate_chart_count(data), 4)
        payload, _ = rate_report.append_template_rate(workbook(), data)
        first, second = charts(payload)[1::2]
        self.assertEqual(series_labels(first), [label])
        self.assertEqual(series_labels(second), [label])
        self.assertEqual([node.text for node in first.findall('.//c:val/c:numRef/c:numCache/c:pt/c:v', NS)], ['0.0'] * 10)

    def test_selected_missing_value_stays_missing_and_formula_is_retained(self):
        label = 'MPO纤缩/无纤'
        data = report({'id': 'custom', 'label': '缺数据组', 'days': [point(missing=True)], 'rules': RULES},
                      selected=['reason:custom:' + label])
        payload, summary = rate_report.append_template_rate(workbook(), data)
        self.assertIsNone(summary['overallRate'])
        comparison = charts(payload)[1]
        self.assertEqual(series_labels(comparison), [label])
        self.assertFalse(comparison.findall('.//c:val/c:numRef/c:numCache/c:pt', NS))
        book = load_workbook(BytesIO(payload), data_only=True)
        self.addCleanup(book.close)
        self.assertTrue(any(cell.value == '#N/A' for row in book['不良率'] for cell in row))

    def test_overall_table_keeps_fourteen_counts_but_chart_filters_and_weighting_stays_correct(self):
        days = [point(1, active={'LCD纤缩/无纤': 2}), point(2, quantity=0, production=900)]
        data = report({'id': 'overall', 'label': '整体', 'days': days, 'rules': RULES})
        payload, summary = rate_report.append_template_rate(workbook(), data)
        self.assertAlmostEqual(summary['overallRate'], .002)
        self.assertEqual(series_labels(charts(payload)[1]), ['LCD纤缩/无纤'])
        book = load_workbook(BytesIO(payload))
        self.addCleanup(book.close)
        sheet = book['不良率']
        for label in LABELS:
            cells = [row[0] for row in sheet if row[0].value == label]
            self.assertEqual(len(cells), 2)  # Count row and keyword explanation.
            self.assertFalse(sheet.row_dimensions[cells[0].row].hidden)

    def test_arbitrary_user_labels_use_data_and_explicit_choice_not_name_guessing(self):
        rules = [{'label': '客户自定义A', 'keywords': ['甲']}, {'label': '保留零值B', 'keywords': ['乙']},
                 {'label': '无关C', 'keywords': ['丙']}]
        days = [{'date': '2026-11-01', 'quantity': 1, 'production': 100,
                 'rates': {'客户自定义A': 1, '保留零值B': 0, '无关C': 0}}]
        data = report({'id': 'user', 'label': '用户组', 'days': days, 'rules': rules},
                      ['reason:user:保留零值B'])
        payload, _ = rate_report.append_template_rate(workbook(), data)
        self.assertEqual(series_labels(charts(payload)[1]), ['客户自定义A', '保留零值B'])

    def test_appending_rate_keeps_namespace_bindings_referenced_only_by_style_compatibility(self):
        with ZipFile(BytesIO(workbook())) as archive:
            parts = {item.filename: archive.read(item.filename) for item in archive.infolist()}
        styles = parts['xl/styles.xml'].decode('utf-8')
        start = styles.index('<', styles.index('?>') + 2) if '?>' in styles else styles.index('<')
        end = styles.index('>', start)
        mc = 'http://schemas.openxmlformats.org/markup-compatibility/2006'
        declaration = (' xmlns:mc="' + mc + '" mc:Ignorable="x14ac x16r2 xr"'
                       ' xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac"'
                       ' xmlns:x16r2="http://schemas.microsoft.com/office/spreadsheetml/2015/02/main"'
                       ' xmlns:xr="http://schemas.microsoft.com/office/spreadsheetml/2014/revision"')
        parts['xl/styles.xml'] = (styles[:end] + declaration + styles[end:]).encode('utf-8')
        staged = BytesIO()
        with ZipFile(staged, 'w', ZIP_DEFLATED) as archive:
            for name, content in parts.items():
                archive.writestr(name, content)
        data = report({'id': 'overall', 'label': '整体', 'days': [point()], 'rules': RULES})
        payload, _ = rate_report.append_template_rate(staged.getvalue(), data)
        with ZipFile(BytesIO(payload)) as archive:
            original = ET.fromstring(parts['xl/styles.xml'])
            saved = archive.read('xl/styles.xml')
            result = ET.fromstring(saved)
        bindings = {}
        for event, value in ET.iterparse(BytesIO(saved), events=('start-ns', 'start')):
            if event == 'start':
                break
            bindings[value[0]] = value[1]
        self.assertEqual(result.get('{' + mc + '}Ignorable'), 'x14ac x16r2 xr')
        self.assertTrue({'x14ac', 'x16r2', 'xr'} <= set(bindings))
        self.assertEqual(ET.tostring(result.find('{' + rate_report.X + '}borders')),
                         ET.tostring(original.find('{' + rate_report.X + '}borders')))
        old_formats = list(original.find('{' + rate_report.X + '}cellXfs'))
        new_formats = list(result.find('{' + rate_report.X + '}cellXfs'))
        self.assertEqual([ET.tostring(node) for node in new_formats[:len(old_formats)]],
                         [ET.tostring(node) for node in old_formats])


if __name__ == '__main__':
    unittest.main()

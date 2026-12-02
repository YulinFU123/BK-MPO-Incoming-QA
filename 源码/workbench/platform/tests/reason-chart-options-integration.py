"""Exercise configurable native charts against the unchanged local reference."""

from collections import defaultdict
from io import BytesIO
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import original_report as report, reason_column_report as engine


NS = {'c': report.C, 'a': report.A, 'x': report.X, 'd': report.D}
REFERENCE = Path(os.environ.get('BK_ANALYZED_TEMPLATE', ''))


def row(owner, quantity, reason, suffix=''):
    values = [None] * len(report.HEADERS)
    for header, value in (('责任人', owner), ('数量', quantity), ('判定原因', reason), ('容器号', suffix or owner)):
        values[report.HEADERS.index(header)] = value
    return [*values, '保留检查项', '测试工序']


def charts(archive, sheet):
    drawing = report.one_part(report.part_links(archive, sheet), 'drawing', sheet)
    links = report.part_links(archive, drawing)
    for anchor in report.read(archive, drawing):
        for reference in anchor.findall('.//c:chart', NS):
            part = links[reference.get(report.tag(report.R, 'id'))][1]
            yield anchor, report.read(archive, part), part


def series(chart):
    plot = chart.find('c:chart/c:plotArea', NS)
    return next(item for item in plot if item.tag in
                {report.tag(report.C, 'barChart'), report.tag(report.C, 'lineChart')}).findall('c:ser', NS)


def labels(chart):
    return tuple(item.text for item in series(chart)[0].findall('c:cat/c:strRef/c:strCache/c:pt/c:v', NS))


def totals(chart):
    result = defaultdict(float)
    for member in series(chart):
        for point in member.findall('c:val/c:numRef/c:numCache/c:pt', NS):
            result[int(point.get('idx'))] += float(point.findtext('c:v', namespaces=NS))
    return tuple(result[index] for index in range(len(labels(chart))))


@unittest.skipUnless(REFERENCE.is_file(), 'Local immutable chart reference not supplied')
class ConfigurableReasonCharts(unittest.TestCase):
    def fixture(self, **kwargs):
        records = [row('测试少量', 1, 'CN_甲'), row('测试大量', 10, 'CN_乙'),
                   row('测试中量', 3, 'CN_甲'), row('测试大量', 2, 'CN_甲')]
        groups = [
            {'id': 'column-id', 'name': '切管/组合', 'records': records,
             'series': ['选定甲', '选定乙', '选定甲', '选定甲']},
            {'id': 'line-id', 'name': '工序折线', 'records': records},
            {'id': 'stacked-id', 'name': '堆积图', 'records': records},
            {'id': 'blank-id', 'name': '待判定', 'records': [row('测试待判', 5, None)]},
        ]
        options = {'default': {'labels': 'auto'}, 'groups': {
            'column-id': {'sort': 'quantity-desc'},
            'line-id': {'type': 'line', 'sort': 'name-desc', 'labels': 'vertical'},
            'stacked-id': {'type': 'stacked', 'sort': 'quantity-asc'},
        }}
        with ZipFile(REFERENCE) as archive:
            spec = engine.reference_template(archive, REFERENCE, report.template_sheet_parts(archive))
            arguments = dict(custom_groups=groups, chart_options=options,
                             extra_headers=('检查项', '工序类型'))
            arguments.update(kwargs)
            content, counts, sheet_names, chart_count, pages = engine.build(archive, spec, records, **arguments)
        return content, counts, sheet_names, chart_count, pages, records, groups

    def test_native_types_sum_quantity_sort_and_preserve_source_columns(self):
        content, counts, names, chart_count, pages, records, _ = self.fixture()
        self.assertEqual(counts, {'切管-组合': 4, '工序折线': 4, '堆积图': 4, '待判定': 1})
        self.assertEqual(chart_count, 4)
        self.assertGreater(pages, 0)
        with ZipFile(BytesIO(content)) as archive:
            parts = report.template_sheet_parts(archive)
            by_name = {}
            for name in counts:
                _, chart, _ = next(charts(archive, parts[name]))
                self.assertEqual(''.join(chart.findall('.//c:title//a:t', NS)[0].itertext()), name)
                self.assertEqual(len(list(charts(archive, parts[name]))), 1)
                by_name[name] = chart
                self.assertEqual(chart.find('.//c:catAx/c:tickLblSkip', NS).get('val'), '1')
            column = by_name['切管-组合']
            self.assertEqual(labels(column), ('测试大量', '测试中量', '测试少量'))
            self.assertEqual(totals(column), (12, 3, 1))
            self.assertEqual(column.find('.//c:catAx/c:txPr/a:bodyPr', NS).get('vert'), 'horz')
            self.assertEqual([s.findtext('c:tx/c:strRef/c:strCache/c:pt/c:v', namespaces=NS)
                              for s in series(column)], ['选定甲', '选定乙'])
            line = by_name['工序折线']
            self.assertIsNotNone(line.find('.//c:lineChart', NS))
            self.assertIsNone(line.find('.//c:barChart', NS))
            self.assertEqual(labels(line), tuple(sorted(labels(column), reverse=True)))
            self.assertEqual(line.find('.//c:catAx/c:txPr/a:bodyPr', NS).get('vert'), 'eaVert')
            self.assertTrue(all(s.find('c:marker', NS) is not None for s in series(line)))
            self.assertTrue(all(p.get('val') == 't' for p in line.findall('.//c:dLbls/c:dLblPos', NS)))
            stacked = by_name['堆积图']
            self.assertEqual(stacked.find('.//c:barChart/c:grouping', NS).get('val'), 'stacked')
            self.assertEqual(stacked.find('.//c:barChart/c:overlap', NS).get('val'), '100')
            self.assertTrue(all(p.get('val') == 'ctr' for p in stacked.findall('.//c:dLbls/c:dLblPos', NS)))
            self.assertEqual(series(stacked)[0].find('c:spPr/a:solidFill/a:srgbClr', NS).get('val'), 'FFFFFF')
            self.assertEqual(totals(stacked), (1, 3, 12))
            total_charts = {''.join(x.text or '' for x in chart.findall('.//c:title//a:t', NS)): chart
                            for _, chart, _ in charts(archive, parts['总表'])}
            self.assertEqual(set(total_charts), set(counts))
            for name in counts:
                self.assertEqual(report.xml(total_charts[name]), report.xml(by_name[name]))
        book = openpyxl.load_workbook(BytesIO(content), read_only=False, data_only=False)
        try:
            self.assertEqual(list(book['切管-组合'].values)[0], (*report.HEADERS, '检查项', '工序类型'))
            self.assertEqual(book['切管-组合']['AA2'].value, '测试工序')
            self.assertTrue(book['切管-组合'].auto_filter.ref.startswith('A1:AA'))
            self.assertEqual(book['切管-组合']['U2'].value, records[0][report.REASON])
            self.assertEqual(book['总表'].max_row >= len(records) + 1, True)
        finally:
            book.close()

    def test_daily_selection_by_id_keeps_rate_placeholders_full_width(self):
        _, _, _, _, _, records, groups = self.fixture()
        slot = 'xl/charts/dailyRateCheck1.xml'
        content, _, _, _, _, _, _ = self.fixture(
            daily_rows=records, daily_custom_groups=groups, daily_group_ids=['line-id'],
            daily_rate_slots=[slot], daily_title='测试业务日工序日报')
        with ZipFile(BytesIO(content)) as archive:
            parts = report.template_sheet_parts(archive)
            self.assertEqual(archive.read(slot), b'')
            self.assertEqual(list(parts)[1], engine.CUSTOM_DAILY_SHEET)
            self.assertNotIn('责任人图表', parts)
            sheet = report.read(archive, parts[engine.CUSTOM_DAILY_SHEET])
            drawing = report.one_part(report.part_links(archive, parts[engine.CUSTOM_DAILY_SHEET]), 'drawing', '')
            links = report.part_links(archive, drawing)
            anchors = list(report.read(archive, drawing))
            self.assertEqual(len(anchors), 1)
            frames = anchors[0].findall('d:grpSp/d:graphicFrame', NS)
            self.assertEqual(len(frames), 2)
            chart_ids = [a.find('.//c:chart', NS).get(report.tag(report.R, 'id')) for a in frames]
            paths = [links[rid][1] for rid in chart_ids]
            plotted = report.read(archive, next(path for path in paths if path != slot))
            self.assertEqual(labels(plotted), tuple(sorted({'测试少量', '测试大量', '测试中量'}, reverse=True)))
            self.assertEqual(''.join(t.text for t in plotted.findall('.//c:title//a:t', NS)), '工序折线')
            self.assertEqual(sheet.find('x:pageSetup', NS).get('orientation'), 'landscape')
            self.assertEqual(sheet.find('x:pageSetup', NS).get('paperSize'), '9')
            # The common A4 board can place a short selected chart beside the
            # rate curve; both remain native and have a physical 2 mm gutter.
            rectangles = []
            for frame in frames:
                origin = frame.find('d:xfrm/a:off', NS)
                extent = frame.find('d:xfrm/a:ext', NS)
                rectangles.append(tuple(int(node.get(key)) for node, key in
                    ((origin, 'x'), (origin, 'y'), (extent, 'cx'), (extent, 'cy'))))
            first, second = sorted(rectangles)
            if first[1] == second[1]:
                self.assertEqual(second[0] - first[0] - first[2], 72000)
            else:
                first, second = sorted(rectangles, key=lambda item: item[1])
                self.assertEqual(second[1] - first[1] - first[3], 72000)
            title = anchors[0].find('d:grpSp/d:sp/d:txBody/a:p/a:r/a:t', NS)
            self.assertEqual(title.text, '测试业务日工序日报')
            self.assertEqual(sheet.find('x:sheetData/x:row', NS).get('hidden'), '1')

    def test_many_long_labels_auto_stacks_without_skip(self):
        records = [row(f'测试较长姓名{index:02d}', index + 1, 'CN_甲') for index in range(24)]
        content, *_ = self.fixture(custom_groups=[{'id': 'long', 'name': '完整姓名', 'records': records}])
        with ZipFile(BytesIO(content)) as archive:
            parts = report.template_sheet_parts(archive)
            _, chart, _ = next(charts(archive, parts['完整姓名']))
            self.assertEqual(len(labels(chart)), 24)
            self.assertEqual(chart.find('.//c:catAx/c:txPr/a:bodyPr', NS).get('vert'), 'eaVert')
            self.assertEqual(chart.find('.//c:catAx/c:tickLblSkip', NS).get('val'), '1')
            self.assertEqual(totals(chart), tuple(range(24, 0, -1)))

    def test_template_without_pivots_does_not_add_a_duplicate_custom_dashboard(self):
        _, _, _, _, _, records, groups = self.fixture()
        with patch.object(engine, 'reference_pivot', return_value=None):
            content, _, names, _, _, _, _ = self.fixture(daily_rows=records, daily_custom_groups=groups)
        self.assertNotIn('责任人图表', names)
        self.assertEqual(names[0:2], ['总表', engine.CUSTOM_DAILY_SHEET])
        with ZipFile(BytesIO(content)) as archive:
            self.assertFalse(any(path.startswith('xl/pivotTables/') for path in archive.namelist()))

    def test_invalid_options_and_mismatched_series_fail_before_output(self):
        for options in ({'default': {'type': 'unsupported'}}, {'groups': {'column-id': {'sort': 'unknown'}}}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                self.fixture(chart_options=options)
        with self.assertRaisesRegex(ValueError, '数量与明细行不一致'):
            self.fixture(custom_groups=[{'id': 'bad', 'name': '错误配置', 'records': [row('测试', 1, '')], 'series': []}])


class PhysicalGutterTests(unittest.TestCase):
    def test_sort_modes_and_quantity_contract_do_not_change_legacy_count(self):
        records = [row('B', 5, 'code'), row('A', 2, 'code'), row('B', 4, 'code'), row('C', 0, 'code')]
        expected = {
            'quantity-desc': ('B', 'A', 'C'), 'quantity-asc': ('C', 'A', 'B'),
            'name-asc': ('A', 'B', 'C'), 'name-desc': ('C', 'B', 'A'), 'template': ('C', 'A', 'B'),
        }
        for mode, names in expected.items():
            with self.subTest(sort=mode):
                ranked = engine.rank_members(records, ('code',), {'C': 0}, sort=mode, quantity_sum=True)
                self.assertEqual(tuple(item[0] for item in ranked), names)
                self.assertEqual(dict((item[0], item[1]) for item in ranked), {'A': 2, 'B': 9, 'C': 0})
        legacy = engine.rank_members(records, ('code',))
        self.assertEqual(legacy, [('B', 2), ('A', 1), ('C', 1)])
        for invalid in (-1, '非数量', float('inf'), float('nan')):
            with self.subTest(quantity=invalid), self.assertRaises(ValueError):
                engine.record_quantity(invalid)

    def test_custom_2mm_and_legacy_5mm_are_independent_at_print_scale(self):
        for expected, gap in ((2, engine.CUSTOM_PAPER_GAP_PT), (5, engine.PAPER_GAP_PT)):
            order, layout = engine.total_overview_placement([(200, 230)] * 6, paper_gap_pt=gap)
            self.assertEqual(sorted(order), list(range(6)))
            nominal_gap = layout.column_offsets[1] - layout.placements[0][2]
            physical = nominal_gap * layout.print_scale / 100 * 1.04 * 25.4 / 72
            self.assertAlmostEqual(physical, expected, delta=.25)
            first, second = layout.placements[0], layout.placements[2]
            start = (second[0] - first[0]) * 15 + layout.row_offsets[2] - layout.row_offsets[0]
            physical = (start - first[3]) * (13.08 / 15) * layout.print_scale / 100 * 25.4 / 72
            self.assertAlmostEqual(physical, expected, delta=.25)


if __name__ == '__main__':
    unittest.main()

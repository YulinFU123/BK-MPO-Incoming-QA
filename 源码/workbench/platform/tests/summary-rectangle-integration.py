"""One summary rectangle, physical worksheet gutters, retained native charts."""

from collections import defaultdict
from io import BytesIO
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import builtin_daily_layout, original_report as report, reason_column_report as engine

NS = {'x': report.X, 'd': report.D, 'c': report.C, 'a': report.A}


def geometry(anchor, sheet, factor):
    point, extent = anchor.find('d:from', NS), anchor.find('d:ext', NS)
    column, row = int(point.findtext('d:col', namespaces=NS)), int(point.findtext('d:row', namespaces=NS))
    widths = {i: float(node.get('width')) for node in sheet.findall('x:cols/x:col', NS)
              for i in range(int(node.get('min')), int(node.get('max')) + 1)}
    heights = {int(node.get('r')): float(node.get('ht', '15')) for node in sheet.findall('x:sheetData/x:row', NS)}
    return (sum(widths.get(i, 8) for i in range(1, column + 1)) * factor +
            int(point.findtext('d:colOff', namespaces=NS)) / report.EMU_PER_POINT,
            sum(heights.get(i, 15) for i in range(1, row + 1)) +
            int(point.findtext('d:rowOff', namespaces=NS)) / report.EMU_PER_POINT,
            int(extent.get('cx')) / report.EMU_PER_POINT, int(extent.get('cy')) / report.EMU_PER_POINT)


class SingleRectangle(unittest.TestCase):
    def test_varied_chart_counts_form_one_exact_a4_rectangle_without_empty_slots(self):
        for count in (1, 2, 3, 5, 6, 11, 29):
            with self.subTest(charts=count):
                sizes = [(180 + index % 4 * 100, 216 + index % 3 * 30) for index in range(count)]
                order, layout = engine.summary_rectangle_placement(sizes)
                self.assertEqual(order, list(range(count)))
                self.assertTrue(layout.fit_one_page)
                self.assertFalse(layout.breaks)
                self.assertEqual(len(layout.point_positions), count)
                rows = defaultdict(list)
                for number, (left, top, width, height) in enumerate(layout.point_positions):
                    self.assertGreaterEqual(width + .0001, sizes[number][0])
                    self.assertGreaterEqual(height + .0001, sizes[number][1])
                    rows[top].append((left, left + width, height))
                right = max(x + w for x, _, w, _ in layout.point_positions)
                bottom = max(y + h for _, y, _, h in layout.point_positions)
                self.assertAlmostEqual(right / bottom, 297 / 210, places=7)
                self.assertAlmostEqual(min(x for x, _, _, _ in layout.point_positions), 0)
                self.assertAlmostEqual(min(y for _, y, _, _ in layout.point_positions), 0)
                self.assertLessEqual(2, layout.row_span * 15 - bottom)
                self.assertLess(layout.row_span * 15 - bottom, 17)
                ordered_rows = sorted(rows.items())
                for top, tiles in ordered_rows:
                    tiles.sort()
                    self.assertAlmostEqual(tiles[0][0], 0)
                    self.assertAlmostEqual(tiles[-1][1], right)
                    for left, next_tile in zip(tiles, tiles[1:]):
                        gap_mm = (next_tile[0] - left[1]) * 25.4 / 72
                        self.assertAlmostEqual(gap_mm, 2, places=6)
                for (top, upper), (next_top, _) in zip(ordered_rows, ordered_rows[1:]):
                    self.assertAlmostEqual((next_top - top - upper[0][2]) * 25.4 / 72, 2, places=6)

    def test_personnel_rows_preserve_priority_and_weight_larger_groups(self):
        sizes = [(420, 215)] * 2 + [(90, 216), (105, 216), (120, 216),
                                   (88, 216), (110, 216), (140, 216)]
        order, layout = engine.summary_rectangle_placement(sizes, leading_count=2, personnel_start=2)
        self.assertEqual(order, list(range(len(sizes))))
        rows = defaultdict(list)
        for index, (left, top, width, height) in enumerate(layout.point_positions):
            rows[top].append((left, width, height, sizes[index][0]))
        self.assertEqual([len(row) for row in rows.values()], [2, 3, 3])
        board_width = max(x + width for x, _, width, _ in layout.point_positions)
        board_height = max(y + height for _, y, _, height in layout.point_positions)
        self.assertAlmostEqual(board_width / board_height, 297 / 210, places=6)
        for row in rows.values():
            self.assertAlmostEqual(row[-1][0] + row[-1][1], board_width)
            for (left, width, _, demand), (next_left, next_width, _, next_demand) in zip(row, row[1:]):
                self.assertAlmostEqual((next_left - left - width) * 25.4 / 72, 2, places=6)
                if demand < next_demand:
                    self.assertLess(width, next_width)

    def test_short_process_plots_share_pages_and_reserve_rate_space_only_on_first(self):
        sizes = [(220, 180)] * 5
        title = '11月12日 装管失效人员'
        groups = engine.process_board_groups(sizes, title, True, engine.REPORT_CELL_PT)
        self.assertEqual(groups, [(0, 3), (3, 5)])
        for start, end in groups:
            has_rate = start == 0
            board = engine.process_board(sizes[start:end], title, has_rate, engine.REPORT_CELL_PT)
            self.assertEqual(len(board.point_positions), end - start + int(has_rate))
            width = max(x + w for x, _, w, _ in board.point_positions)
            height = max(y + h for _, y, _, h in board.point_positions)
            self.assertAlmostEqual(width / height, 297 / 210, places=6)
            if has_rate:
                left, top, rate_width, _ = board.point_positions[-1]
                self.assertEqual(left, 0)
                self.assertTrue(all(y + h < top for _, y, _, h in board.point_positions[:-1]))
                self.assertAlmostEqual(rate_width, width)

    def test_personnel_width_uses_distinct_names_and_cluster_demand_in_both_sheets(self):
        factory = runpy.run_path(str(Path(__file__).with_name('reason-chart-options-integration.py')))
        row = factory['row']
        fields = [('简组', 5, 2), ('六系列', 12, 6), ('两系列', 12, 2)]
        groups = []
        expected = {}
        for label, people, code_count in fields:
            names = [f'{label}模拟人员姓名/{1000 + number}' for number in range(people)]
            codes = [f'判定原因{number + 1}' for number in range(code_count)]
            records = [row(name, number + 1, codes[number % code_count]) for number, name in enumerate(names)]
            records.extend(row(names[0], 1, code) for code in codes)
            groups.append({'id': label, 'name': label, 'records': records})
            expected[label] = set(names)
        records = [record for group in groups for record in group['records']]
        with builtin_daily_layout.workbook() as seed, ZipFile(seed) as archive:
            spec = engine.reference_template(archive, None, report.template_sheet_parts(archive))
            content, *_ = engine.build(archive, spec, records, custom_groups=groups,
                                       daily_rows=records, daily_custom_groups=groups,
                                       daily_title='模拟日报', personnel_layout=True)
        with ZipFile(BytesIO(content)) as archive:
            parts = report.template_sheet_parts(archive)
            for sheet in ('总表', engine.CUSTOM_DAILY_SHEET):
                with self.subTest(sheet=sheet):
                    drawing = report.one_part(report.part_links(archive, parts[sheet]), 'drawing', sheet)
                    anchor, = list(report.read(archive, drawing))
                    frames = anchor.findall('d:grpSp/d:graphicFrame', NS)
                    sizes = [int(frame.find('d:xfrm/a:ext', NS).get('cx')) for frame in frames]
                    self.assertEqual(len(sizes), 3)
                    self.assertEqual(len({frame.find('d:xfrm/a:off', NS).get('y') for frame in frames}), 1)
                    self.assertLess(sizes[0], sizes[2])
                    self.assertLess(sizes[2], sizes[1])
                    for _, chart, _ in factory['charts'](archive, parts[sheet]):
                        label = ''.join(node.text or '' for node in chart.findall('.//c:title//a:t', NS))
                        self.assertEqual(set(factory['labels'](chart)), expected[label])
                        self.assertEqual(chart.find('.//c:catAx/c:tickLblSkip', NS).get('val'), '1')
                        self.assertEqual(chart.find('.//c:catAx/c:txPr/a:bodyPr', NS).get('vert'), 'eaVert')

    def test_empty_and_invalid_sizes_do_not_create_placeholder_charts(self):
        self.assertEqual(engine.summary_rectangle_placement([]), ([], None))
        for sizes in ([(0, 2)], [(2, float('inf'))], [(-1, 4)]):
            with self.assertRaises(ValueError):
                engine.summary_rectangle_placement(sizes)

    def test_long_detail_text_and_headers_can_wrap_without_smaller_text(self):
        factory = runpy.run_path(str(Path(__file__).with_name('reason-chart-options-integration.py')))
        header = '客户对本次异常处理与复查的专项说明' * 4
        note = '收货、装管和包装工序均需要逐项复查后，再与实际工作记录交叉核对。' * 5
        row = [*factory['row']('复查员工', 2, 'CN_断纤')[:len(report.HEADERS)], note]
        groups = [{'id': '复查', 'name': '复查', 'records': [row]}]
        with builtin_daily_layout.workbook() as seed, ZipFile(seed) as archive:
            spec = engine.reference_template(archive, None, report.template_sheet_parts(archive))
            content, *_ = engine.build(archive, spec, [row], custom_groups=groups,
                                       extra_headers=(header,), personnel_layout=True)
        workbook = openpyxl.load_workbook(BytesIO(content))
        self.addCleanup(workbook.close)
        for sheet in (workbook['总表'], workbook['复查']):
            self.assertEqual([sheet['Z1'].value, sheet['Z2'].value], [header, note])
            self.assertGreater(sheet.row_dimensions[1].height, 24)
            self.assertGreater(sheet.row_dimensions[2].height, sheet.row_dimensions[1].height)
            for address in ('Z1', 'Z2'):
                self.assertTrue(sheet[address].alignment.wrap_text)
                self.assertFalse(sheet[address].alignment.shrink_to_fit)
                self.assertEqual(sheet[address].alignment.indent, 0)

    def test_custom_summary_and_daily_title_are_each_one_landscape_a4_board(self):
        factory = runpy.run_path(str(Path(__file__).with_name('reason-chart-options-integration.py')))
        case = factory['ConfigurableReasonCharts']()
        _, _, _, _, _, records, groups = case.fixture()
        content, _, _, chart_count, pages, _, _ = case.fixture(
            daily_rows=records, daily_custom_groups=groups, daily_title='测试日报')
        self.assertEqual(chart_count, 4)
        self.assertEqual(pages, 1)
        with ZipFile(BytesIO(content)) as archive:
            parts = report.template_sheet_parts(archive)
            sheet = report.read(archive, parts['总表'])
            page = sheet.find('x:pageSetup', NS)
            self.assertEqual((page.get('paperSize'), page.get('orientation')), ('9', 'landscape'))
            self.assertEqual((page.get('fitToWidth'), page.get('fitToHeight')), ('1', '1'))
            self.assertIsNone(sheet.find('x:rowBreaks', NS))
            drawing = report.one_part(report.part_links(archive, parts['总表']), 'drawing', '')
            anchors = list(report.read(archive, drawing))
            self.assertEqual(len(anchors), 1)
            self.assertEqual(anchors[0].tag, report.tag(report.D, 'oneCellAnchor'))
            frames = anchors[0].findall('d:grpSp/d:graphicFrame', NS)
            self.assertEqual(len(frames), 4)
            ids = [node.get('id') for node in anchors[0].findall('.//d:cNvPr', NS)]
            self.assertEqual(len(ids), len(set(ids)))
            self.assertEqual(len(anchors[0].findall('.//c:chart', NS)), 4)
            with ZipFile(factory['REFERENCE']) as reference:
                factor = engine.summary_column_points(reference)
            bounds = [geometry(anchor, sheet, factor) for anchor in anchors]
            top = min(y for _, y, _, _ in bounds)
            self.assertAlmostEqual(top, (len(records) + 3) * 15 + 9, places=5)
            self.assertGreater(top, 24 + len(records) * 15)
            width = max(x + w for x, _, w, _ in bounds)
            height = max(y + h for _, y, _, h in bounds) - top
            self.assertAlmostEqual(width / height, 297 / 210, places=6)
            daily_drawing = report.one_part(report.part_links(archive, parts[engine.CUSTOM_DAILY_SHEET]), 'drawing', '')
            daily_anchor, = list(report.read(archive, daily_drawing))
            self.assertEqual(daily_anchor.tag, report.tag(report.D, 'oneCellAnchor'))
            daily_group = daily_anchor.find('d:grpSp', NS)
            self.assertEqual(len(daily_group.findall('d:graphicFrame', NS)), 4)
            self.assertEqual(daily_group.findtext('d:sp/d:txBody/a:p/a:r/a:t', namespaces=NS), '测试日报')
            daily_size = daily_anchor.find('d:ext', NS)
            self.assertAlmostEqual(int(daily_size.get('cx')) / int(daily_size.get('cy')), 297 / 210, places=6)
            daily_sheet = report.read(archive, parts[engine.CUSTOM_DAILY_SHEET])
            self.assertEqual(daily_sheet.find('x:sheetData/x:row', NS).get('hidden'), '1')
            self.assertEqual(daily_sheet.find('x:pageSetup', NS).get('fitToHeight'), '1')
        book = openpyxl.load_workbook(BytesIO(content))
        try:
            # openpyxl does not enumerate grouped charts; native Excel and the
            # recursive OOXML references above remain the authoritative count.
            self.assertTrue(all(len(book[name]._charts) == 1 for name in ('切管-组合', '工序折线', '堆积图', '待判定')))
            self.assertEqual(tuple(book['总表'].values)[0][:25], report.HEADERS)
            self.assertNotIn('$1:', str(book['总表'].print_area))
        finally:
            book.close()

    def test_leading_summary_rows_and_section_boundaries_never_mix_detail_cards(self):
        sizes = [(420, 215)] * 6 + [(250, 240)] * 5 + [(600, 215)] * 3
        order, layout = engine.summary_rectangle_placement(sizes, leading_count=6, leading_rows=2,
            section_breaks=(6, 11), section_labels={0: '关键不良率', 6: '人员分布', 11: '细分不良率'})
        self.assertEqual(order, list(range(14)))
        positions = layout.point_positions
        self.assertEqual(len({position[1] for position in positions[:6]}), 2)
        for previous, following in ((positions[:6], positions[6:11]), (positions[6:11], positions[11:])):
            self.assertLess(max(y + h for _, y, _, h in previous), min(y for _, y, _, _ in following))
        self.assertEqual([box['text'] for box in layout.text_boxes], ['关键不良率', '人员分布', '细分不良率'])
        all_boxes = [*(tuple(box[key] for key in ('left', 'top', 'width', 'height')) for box in layout.text_boxes), *positions]
        width = max(x + w for x, _, w, _ in all_boxes)
        height = max(y + h for _, y, _, h in all_boxes)
        self.assertAlmostEqual(width / height, 297 / 210, places=6)
        self.assertEqual(min(y for _, y, _, _ in all_boxes), 0)

    def test_native_leading_rate_parts_precede_personnel_and_remaining_rate_parts(self):
        factory = runpy.run_path(str(Path(__file__).with_name('reason-chart-options-integration.py')))
        slots = tuple(f'xl/charts/testRate{index}.xml' for index in range(8))
        leading = tuple(reversed(slots[:6]))
        content, *_ = factory['ConfigurableReasonCharts']().fixture(rate_slots=slots,
            leading_rate_slots=leading, leading_rows=2)
        with ZipFile(BytesIO(content)) as archive:
            part = report.template_sheet_parts(archive)['总表']
            drawing = report.one_part(report.part_links(archive, part), 'drawing', '')
            links = report.part_links(archive, drawing)
            root = report.read(archive, drawing)
            paths = [links[node.get(report.tag(report.R, 'id'))][1] for node in root.findall('.//c:chart', NS)]
            self.assertEqual(paths, [*leading, *(f'xl/charts/reasonOverview{i}.xml' for i in range(1, 5)), *slots[6:]])

    def test_noncustom_daily_keeps_existing_title_row_and_cell_anchors(self):
        factory = runpy.run_path(str(Path(__file__).with_name('reason-chart-options-integration.py')))
        case = factory['ConfigurableReasonCharts']()
        _, _, _, _, _, records, _ = case.fixture()
        content, *_ = case.fixture(custom_groups=None, chart_options=None, daily_rows=records,
                                    daily_custom_groups=None, daily_title='旧式日报')
        with ZipFile(BytesIO(content)) as archive:
            part = report.template_sheet_parts(archive)[engine.DAILY_SHEET]
            sheet = report.read(archive, part)
            self.assertNotEqual(sheet.find('x:sheetData/x:row', NS).get('hidden'), '1')
            drawing = report.one_part(report.part_links(archive, part), 'drawing', '')
            self.assertTrue(all(a.tag == report.tag(report.D, 'twoCellAnchor') for a in report.read(archive, drawing)))

    def test_grouped_output_can_be_inspected_and_reused_as_a_style_template(self):
        factory = runpy.run_path(str(Path(__file__).with_name('reason-chart-options-integration.py')))
        content, _, _, _, _, records, _ = factory['ConfigurableReasonCharts']().fixture()
        with TemporaryDirectory() as directory:
            template = Path(directory) / 'grouped-style.xlsx'
            template.write_bytes(content)
            self.assertTrue(report.inspect_template(template)['layoutOnly'])
            source = {'columns': [{'id': title, 'label': title} for title in report.HEADERS]}
            values = [{'values': dict(zip(report.HEADERS, row[:25]))} for row in records]
            result = report.export(template, Path(directory) / 'reused.xlsx', source, values,
                                   chart_layout='reason-columns')
            self.assertEqual(result['recordCount'], len(records))
            self.assertEqual(template.read_bytes(), content)


if __name__ == '__main__':
    unittest.main()

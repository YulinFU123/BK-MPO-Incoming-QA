"""Exercise the native daily rate sheet with synthetic quantities."""

from datetime import date, datetime, timedelta
from io import BytesIO
from pathlib import Path
import os
import sys
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile

from openpyxl import Workbook, load_workbook
from openpyxl.chart import LineChart, Reference

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import rate_report


def workbook():
    data = Workbook()
    data.active.title = '总表'
    data.active['A1'] = '原资料'
    daily = data.create_sheet('每日装管失效人员')
    daily.print_area = 'A1:B10'
    detail = data.create_sheet('装管反')
    detail.print_area = 'A1:H20'
    data.active = detail
    stream = BytesIO()
    data.save(stream)
    return stream.getvalue()


class TemplateRateTests(unittest.TestCase):
    def test_grouped_daily_rate_has_one_horizontal_trend_per_scope(self):
        def section(identity, label, qty, amount, reasons):
            return {'id': identity, 'label': label, 'reasonScope': 'quantities',
                    'rules': [{'label': reason} for reason in reasons], 'days': [
                {'date': f'2026-11-{16 + index}', 'quantity': count, 'production': total,
                 'rates': {reason: daily[index] for reason, daily in reasons.items()}}
                for index, (count, total) in enumerate(zip(qty, amount, strict=True))
            ]}
        cut = {'物料穿错': (13, 13, 9)}
        join = {'MPO并纤反': (28, 26, 11), 'MMC并纤反': (36, 2, 30)}
        tube = {
            'MPO装管反': (25, 27, 10), 'MMC装管反': (3, 3, 4), 'LCD装管反': (30, 21, 31),
            'MPO插芯内断纤': (6, 4, 8), 'MMC插芯内断纤': (14, 13, 11), 'LCD插芯内断纤': (15, 23, 20),
            'MPO纤缩/无纤': (58, 25, 3), 'MMC纤缩/无纤': (5, 16, 22), 'LCD纤缩/无纤': (26, 11, 12),
            'MPO PIN孔堵': (4, 17, 17), 'MMC PIN孔堵': (3, 7, 19),
        }
        sections = [
            section('overall', '总', [266, 208, 207], [109319, 105023, 120309], {**cut, **join, **tube}),
            section('cut', '剪线', [13, 13, 9], [31540, 33979, 35840], cut),
            section('join', '并带', [64, 28, 41], [13881, 6578, 6039], join),
            section('tube', '装管', [189, 167, 157], [32098, 30882, 40114], tube),
        ]
        report = {'layout': 'groupedDaily', 'sections': sections, 'productionName': '总产量手填',
                  'scope': '总产量为独立口径'}
        self.assertEqual(rate_report.template_rate_chart_count(report), 4)
        payload, result = rate_report.append_template_rate(workbook(), report)
        self.assertEqual(result['chartCount'], 4)
        self.assertAlmostEqual(result['overallRate'], (266 + 208 + 207) / (109319 + 105023 + 120309))
        result = load_workbook(BytesIO(payload), data_only=True)
        sheet = result['不良率']
        starts = [row[0].row for row in sheet.iter_rows(max_col=2)
                  if row[0].value == '日期' or row[1].value == '日期']
        self.assertEqual(starts[0], 1)
        self.assertEqual(len(starts), len(sections))
        self.assertEqual({str(merge) for merge in sheet.merged_cells.ranges},
                         {f'A{start}:A{start + len(item["rules"]) + 3}'
                          for start, item in zip(starts[1:], sections[1:], strict=True)})
        self.assertEqual([sheet[f'A{start}'].value for start in starts[1:]], ['剪\n线', '并\n带', '装\n管'])
        self.assertEqual(sheet[f'A{starts[1]}'].font.name, 'Microsoft YaHei')
        self.assertEqual(sheet[f'A{starts[1]}'].font.sz, 18)
        self.assertTrue(sheet[f'A{starts[1]}'].alignment.wrap_text)
        self.assertEqual(sheet['A1'].font.name, 'Aptos')
        self.assertEqual(sheet['A1'].fill.fgColor.rgb, 'FF9BC2E6')
        self.assertEqual(sheet[f'A{starts[1]}'].fill.fgColor.rgb, 'FF9BC2E6')
        self.assertEqual(sheet[f'E{starts[3] + len(tube) + 3}'].border.right.style, 'thin')
        self.assertTrue(sheet['A12'].alignment.shrink_to_fit)
        self.assertEqual((sheet.page_setup.orientation, sheet.page_setup.fitToHeight), ('landscape', 1))
        self.assertFalse(sheet.sheet_view.showGridLines)
        date_widths = {column: dim.width for dim in sheet.column_dimensions.values()
                       for column in range(dim.min, dim.max + 1)}
        self.assertTrue(all(date_widths[column] >= 11 for column in range(2, 6)))
        for start, item in zip(starts, sections, strict=True):
            label_column = 1 if item['id'] == 'overall' else 2
            self.assertEqual([sheet.cell(i, label_column).value for i in range(start, start + 4)],
                             ['日期', '产量', '不良数', '不良率'])
            self.assertEqual([sheet.cell(start, j).value for j in range(label_column + 1, label_column + 4)],
                             [datetime(2026, 11, day) for day in (16, 17, 18)])
            for column, point in enumerate(item['days'], label_column + 1):
                self.assertEqual(sheet.cell(start + 1, column).value, point['production'])
                self.assertEqual(sheet.cell(start + 2, column).value, point['quantity'])
                self.assertAlmostEqual(sheet.cell(start + 3, column).value,
                                       point['quantity'] / point['production'])
                for offset, reason in enumerate(point['rates'], start + 4):
                    self.assertEqual(sheet.cell(offset, label_column).value, reason)
                    self.assertEqual(sheet.cell(offset, column).value, point['rates'][reason])
        self.assertEqual(len(sheet._charts), 4)
        chart_helpers = [row[1] for row in sheet.iter_rows(min_col=1, max_col=2)
                         if row[0].value == '趋势数据']
        self.assertEqual(len(chart_helpers), 4)
        # Desktop Excel reads the helper cell's format when rendering point labels.
        self.assertTrue(all(cell.number_format == '0.00%' for cell in chart_helpers))
        for chart, start in zip(sheet._charts, starts, strict=True):
            # One gutter column separates the widest matrix (A:E) from its chart (G:...).
            self.assertEqual((chart.anchor._from.col, chart.anchor._from.row), (6, start - 1))
            self.assertLessEqual(chart.anchor.to.col - chart.anchor._from.col, 6)
            self.assertTrue(chart.series[0].dLbls.showVal)
            self.assertEqual(chart.x_axis.numFmt.formatCode, rate_report.GROUPED_SHORT_DATE_FORMAT)
            self.assertEqual(chart.series[0].spPr.line.solidFill.srgbClr, '156082')
        self.assertTrue(all(left.anchor.to.row < right.anchor._from.row
                            for left, right in zip(sheet._charts, sheet._charts[1:])))
        result.close()
        formulas = load_workbook(BytesIO(payload))
        self.addCleanup(formulas.close)
        sheet = formulas['不良率']
        self.assertEqual(sheet['B3'].value, 266)
        self.assertIn('B3/B2', sheet['B4'].value)
        cut_start, join_start, tube_start = starts[1:]
        self.assertEqual(sheet[f'C{cut_start + 2}'].value, f'=SUM(C{cut_start + 4})')
        self.assertEqual(sheet[f'C{join_start + 2}'].value, f'=SUM(C{join_start + 4}:C{join_start + 5})')
        self.assertEqual(sheet[f'C{tube_start + 2}'].value,
                         f'=SUM(C{tube_start + 4}:C{tube_start + len(tube) + 3})')

    def test_grouped_daily_keeps_totals_when_detail_is_partial_and_sums_known_zero(self):
        days = [{'date': '2026-11-16', 'quantity': 7, 'production': 100, 'rates': {'原因': 6}},
                {'date': '2026-11-17', 'quantity': 0, 'production': 100, 'rates': {'原因': 0}},
                {'date': '2026-11-18', 'quantity': 0, 'production': 100}]
        group = {'rules': [{'label': '原因'}], 'days': days}
        payload, _ = rate_report.append_template_rate(workbook(), {
            'layout': 'groupedDaily',
            'sections': [{'id': 'overall', 'label': '总', **group}, {'id': 'cut', 'label': '剪线', **group}],
        })
        report = load_workbook(BytesIO(payload))
        self.addCleanup(report.close)
        sheet = report['不良率']
        start = next(cell.row for cell in sheet['B'] if cell.value == '日期')
        self.assertEqual((sheet[f'C{start + 2}'].value, sheet[f'D{start + 2}'].value, sheet[f'E{start + 2}'].value),
                         (7, f'=SUM(D{start + 4})', 0))
        cache = load_workbook(BytesIO(payload), data_only=True)
        self.addCleanup(cache.close)
        self.assertEqual(cache['不良率'][f'D{start + 2}'].value, 0)

    def test_grouped_daily_rate_missing_value_and_long_window(self):
        days = [{'date': f'2026-11-{day:02}', 'quantity': 1, 'production': None if day == 2 else 1000,
                 'rateReason': '请填写总产量' if day == 2 else ''} for day in range(1, 10)]
        payload, summary = rate_report.append_template_rate(workbook(), {
            'layout': 'groupedDaily', 'sections': [{'id': 'overall', 'label': '总', 'days': days}],
        })
        self.assertEqual(summary['validPoints'], 8)
        self.assertIsNone(summary['overallRate'])
        result = load_workbook(BytesIO(payload))
        sheet = result['不良率']
        self.assertEqual(len(sheet._charts), 1)
        self.assertFalse(sheet.sheet_properties.pageSetUpPr.fitToPage)
        self.assertIsNotNone(sheet.page_setup.scale)
        self.assertIn('C3/C2', sheet['C4'].value)
        self.assertIsNone(sheet['C5'].value)
        self.assertNotIn('产量核对', [row[0].value for row in sheet.iter_rows(min_col=1, max_col=1)])
        self.assertEqual(sum(row[0].value == '日期' for row in sheet.iter_rows(min_col=1, max_col=1)), 2)
        series = sheet._charts[0].series[0]
        self.assertEqual(series.val.numRef.numCache.ptCount, 9)
        self.assertEqual([point.idx for point in series.val.numRef.numCache.pt], [0, 2, 3, 4, 5, 6, 7, 8])
        result.close()

    def test_grouped_chart_sizes_and_daily_axis_cover_short_sparse_and_long_periods(self):
        def dimensions(chart):
            return (chart.anchor.to.col - chart.anchor._from.col,
                    chart.anchor.to.row - chart.anchor._from.row)

        start = date(2026, 11, 4)
        totals = []
        for offsets in (range(3), (0, 2, 4, 6), range(14), range(31)):
            with self.subTest(days=len(offsets)):
                dates = [start + timedelta(days=offset) for offset in offsets]
                days = [{'date': d.isoformat(), 'quantity': 5 if index % 2 else 0, 'production': 1000}
                        for index, d in enumerate(dates)]
                base = {'days': days}
                sections = [{'id': 'overall', 'label': '总', **base}, {'id': 'cut', 'label': '剪线', **base}]
                report = {'layout': 'groupedDaily', 'sections': sections}
                payload, summary = rate_report.append_template_rate(workbook(), report)
                loaded = load_workbook(BytesIO(payload))
                self.addCleanup(loaded.close)
                sheet = loaded['不良率']
                segment_count = (len(dates) + 13) // 14
                self.assertEqual(len(sheet._charts), 2 * segment_count)
                self.assertEqual(summary['chartCount'], len(sheet._charts))
                self.assertEqual(summary['points'], len(dates))
                self.assertEqual(rate_report.template_rate_chart_count(report), 2)
                totals.append(dimensions(sheet._charts[0]))
                self.assertTrue(all(left.anchor.to.row < right.anchor._from.row
                                    for left, right in zip(sheet._charts, sheet._charts[1:])))
                if len(dates) <= 3:
                    chart = sheet._charts[0]
                    self.assertEqual(chart.x_axis.majorUnit, 1)
                    self.assertEqual(chart.series[0].cat.numRef.numCache.ptCount, len(dates))
                    continue
                if len(dates) > 14:
                    positions = {chart.anchor._from.row for chart in sheet._charts}
                    self.assertTrue(sheet.row_breaks.brk)
                    self.assertTrue(all(edge.man and edge.id in positions for edge in sheet.row_breaks.brk))
                    self.assertFalse(sheet.sheet_properties.pageSetUpPr.fitToPage)
                labels = [f'{d.month}/{d.day}' for d in dates]
                self.assertEqual(sheet['B1'].number_format, rate_report.GROUPED_SHORT_DATE_FORMAT)
                for position in range(0, len(sheet._charts), segment_count):
                    actual = []
                    for chart in sheet._charts[position:position + segment_count]:
                        self.assertEqual(chart.x_axis.tickLblSkip, 1)
                        values = [point.v for point in chart.series[0].cat.strRef.strCache.pt]
                        self.assertLessEqual(len(values), 14)
                        self.assertEqual(chart.series[0].val.numRef.numCache.ptCount, len(values))
                        actual.extend(values)
                    self.assertEqual(actual, labels)
        self.assertGreaterEqual(totals[1][0], totals[0][0])
        self.assertGreater(totals[1][1], totals[0][1])
        self.assertGreater(totals[2][0], totals[1][0])
        self.assertGreater(totals[2][1], totals[1][1])
        self.assertEqual(totals[3], totals[2])

    def test_grouped_compact_styles_wrap_long_labels_and_keep_tiny_positive_rates_visible(self):
        reason = '装管工站连接器外壳' * 5 + ' / LX-480A'
        start = date(2026, 11, 9)
        days = [{'date': (start + timedelta(days=i)).isoformat(), 'quantity': count,
                 'production': production, 'rates': {reason: count}}
                for i, (count, production) in enumerate(zip((1, 0, 3, 1), (2000000, 2000000, None, 1000000), strict=True))]
        payload, _ = rate_report.append_template_rate(workbook(), {
            'layout': 'groupedDaily', 'sections': [
                {'id': 'overall', 'label': '总', 'rules': [{'label': reason}], 'days': days},
            ],
        })
        book = load_workbook(BytesIO(payload), data_only=True)
        self.addCleanup(book.close)
        sheet = book['不良率']
        self.assertEqual(sheet['A5'].value, reason)
        self.assertTrue(sheet['A5'].alignment.wrap_text)
        self.assertGreater(sheet.row_dimensions[5].height, 30)
        self.assertEqual([sheet.cell(4, i).value for i in range(2, 6)], [0.0000005, 0, None, 0.000001])
        self.assertEqual(sheet['B4'].number_format, '[>=0.00005]0.00%;[>0]0.00000%;0.00%')
        chart = sheet._charts[0]
        self.assertEqual(chart.series[0].dLbls.numFmt, sheet['B4'].number_format)
        self.assertEqual(chart.y_axis.numFmt.formatCode, '0.00000%')

    def test_daily_sheet_preserves_missing_values_and_uses_dynamic_formula_and_native_chart(self):
        payload, summary = rate_report.append_template_rate(workbook(), {
            'days': [
                {'date': '2026-11-18', 'production': None, 'quantity': 6, 'rates': {'项目甲': 6}},
                {'date': '2026-11-17', 'production': 1000, 'quantity': 2, 'rates': {'项目甲': 0, '项目乙': 2}},
                {'date': '2026-11-19', 'production': 500, 'quantity': 0, 'rates': {'项目甲': 0, '项目乙': 0}},
                {'date': '2026-11-20', 'production': 0, 'quantity': None},
                {'date': '2026-11-21', 'production': 8, 'quantity': 9},
            ],
            'rules': [
                {'label': '项目甲', 'keywords': ['甲', '甲']},
                {'label': '项目乙', 'keywords': ['乙']},
                {'label': '项目甲', 'keywords': ['甲补充']},
            ],
        })
        self.assertEqual(summary['sheetIndex'], 2)
        self.assertEqual(summary['validPoints'], 2)
        self.assertIsNone(summary['overallRate'])
        report = load_workbook(BytesIO(payload), data_only=False)
        self.assertEqual(report.sheetnames, ['总表', '每日装管失效人员', '不良率', '装管反'])
        self.assertEqual(report.active.title, '装管反')
        self.assertIn('$A$1:$B$10', report['每日装管失效人员'].print_area)
        self.assertIn('$A$1:$H$20', report['装管反'].print_area)
        self.assertEqual(report.calculation.calcMode, 'auto')
        sheet = report['不良率']
        self.assertEqual([sheet.cell(i, 1).value for i in range(1, 7)],
                         ['日期', '产量', '不良数', '不良率', '项目甲', '项目乙'])
        self.assertEqual(sheet['B1'].value, datetime(2026, 11, 17))
        self.assertEqual(sheet['B2'].value, 1000)
        self.assertEqual(sheet['B5'].value, 0)
        self.assertIsNone(sheet['C2'].value)
        self.assertIsNone(sheet['C6'].value)
        self.assertEqual(sheet['E2'].value, 0)
        self.assertTrue(sheet['C4'].value.startswith('=IF(AND(ISNUMBER(C3),ISNUMBER(C2),'))
        self.assertIn('C3/C2', sheet['C4'].value)
        self.assertIn('F3<=F2', sheet['F4'].value)
        self.assertTrue(sheet.row_dimensions[8].hidden)
        self.assertEqual(sheet['C8'].value, '=IF(ISNUMBER(C4),C4,NA())')
        self.assertEqual(len(sheet._charts), 1)
        self.assertEqual(sheet._charts[0].series[0].val.numRef.f, "'不良率'!$B$8:$F$8")
        self.assertTrue(sheet._charts[0].series[0].dLbls.showVal)
        self.assertTrue(any(cell.value == '甲 ／ 甲补充' for row in sheet.iter_rows() for cell in row))
        report.close()
        cached = load_workbook(BytesIO(payload), data_only=True)
        sheet = cached['不良率']
        self.assertEqual([sheet.cell(4, i).value for i in range(2, 7)], [.002, None, 0, None, None])
        self.assertEqual(sheet['C8'].value, '#N/A')
        cached.close()
        with ZipFile(BytesIO(payload)) as archive:
            self.assertIsNone(archive.testzip())
            root = ET.fromstring(archive.read('xl/charts/rateTrend1.xml'))
            namespace = {'c': rate_report.C}
            self.assertEqual(root.find('.//c:plotVisOnly', namespace).get('val'), '0')
            self.assertEqual(root.find('.//c:dispBlanksAs', namespace).get('val'), 'gap')
            self.assertEqual([pt.get('idx') for pt in root.findall('.//c:val/c:numRef/c:numCache/c:pt', namespace)],
                             ['0', '2'])

    def test_weighted_summary_and_continued_pages(self):
        days = [{'date': f'2026-11-{i:02}', 'production': i * 100, 'quantity': 1}
                for i in range(1, 12)]
        payload, summary = rate_report.append_template_rate(workbook(), {'days': days, 'rules': []})
        self.assertEqual(summary['pages'], 2)
        self.assertTrue(summary['complete'])
        self.assertAlmostEqual(summary['overallRate'], 11 / 6600)
        report = load_workbook(BytesIO(payload))
        sheet = report['不良率']
        self.assertEqual(len(sheet._charts), 2)
        self.assertEqual(len(sheet.row_breaks.brk), 1)
        self.assertLess(sheet._charts[0].anchor.to.row, sheet._charts[1].anchor._from.row)
        self.assertEqual([row[1].value for row in sheet.iter_rows() if row[0].value == '日期'],
                         [datetime(2026, 11, 1), datetime(2026, 11, 11)])
        report.close()

    @unittest.skipUnless(os.environ.get('BK_ANALYZED_TEMPLATE'), 'Native reference workbook required')
    def test_reference_rate_chart_keeps_visual_geometry_and_formula_editability(self):
        source = Path(os.environ['BK_ANALYZED_TEMPLATE'])
        with ZipFile(source) as archive:
            parts = rate_report.native.template_sheet_parts(archive)
            prototype = rate_report.template_prototype(archive, parts)
            visual = rate_report.template_visual(archive, parts)
        self.assertIsNotNone(visual)
        before = ET.tostring(prototype)
        rules = [{'label': f'项目{i}', 'keywords': [f'词{i}']} for i in range(14)]
        report = {'days': [{'date': '2026-11-16', 'production': 109319, 'quantity': 266,
                            'rates': {rule['label']: 1 for rule in rules}}], 'rules': rules}
        payload, summary = rate_report.append_template_rate(workbook(), report, prototype=prototype,
                                                            reference_visual=visual)
        self.assertEqual(ET.tostring(prototype), before)
        data = load_workbook(BytesIO(payload), data_only=False)
        self.addCleanup(data.close)
        sheet = data['不良率']
        self.assertEqual(sheet['B2'].value, 109319)
        self.assertIn('B3/B2', sheet['B4'].value)
        self.assertEqual(sheet.row_dimensions[1].height, visual['rowHeight'])
        self.assertEqual(data.sheetnames.index('不良率'), data.sheetnames.index('每日装管失效人员') + 1)
        chart, = sheet._charts
        widths = {col: dim.width * 6 for dim in sheet.column_dimensions.values()
                  for col in range(dim.min, dim.max + 1)}
        heights = {row: (0 if dim.hidden else dim.height or 15) for row, dim in sheet.row_dimensions.items()}
        def point(marker):
            return (sum(widths.get(col, 8.43 * 6) for col in range(1, marker.col + 1))
                    + marker.colOff / rate_report.native.EMU_PER_POINT,
                    sum(heights.get(row, 15) for row in range(1, marker.row + 1))
                    + marker.rowOff / rate_report.native.EMU_PER_POINT)
        left, top = point(chart.anchor._from)
        right, bottom = point(chart.anchor.to)
        self.assertAlmostEqual(left, visual['left'], places=3)
        self.assertAlmostEqual(top, 18 * visual['rowHeight'] + visual['gap'], places=3)
        self.assertAlmostEqual(right - left, visual['width'], places=3)
        self.assertAlmostEqual(bottom - top, visual['height'], places=3)
        notes = [cell for row in sheet for cell in row if cell.value == '填写说明']
        self.assertEqual(len(notes), 1)
        self.assertGreater(sum(heights.get(row, 15) for row in range(1, notes[0].row)), bottom)
        with ZipFile(BytesIO(payload)) as archive:
            root = ET.fromstring(archive.read('xl/charts/rateTrend1.xml'))
            ns = {'c': rate_report.C}
            title = root.find('c:chart/c:title', ns)
            original_title = prototype.find('c:chart/c:title', ns)
            self.assertEqual(ET.tostring(title) if title is not None else None,
                             ET.tostring(original_title) if original_title is not None else None)
        bare = load_workbook(BytesIO(workbook()))
        bare.remove(bare['每日装管失效人员'])
        staged = BytesIO()
        bare.save(staged)
        bare.close()
        without_daily, _ = rate_report.append_template_rate(staged.getvalue(), report, prototype=prototype,
                                                           reference_visual=visual)
        data = load_workbook(BytesIO(without_daily))
        self.addCleanup(data.close)
        self.assertEqual(data.sheetnames, ['总表', '不良率', '装管反'])
        days = [{'date': f'2026-11-{day:02}', 'quantity': 1, 'production': 100} for day in range(1, 12)]
        continued, _ = rate_report.append_template_rate(workbook(), {'days': days, 'rules': []},
                                                        prototype=prototype, reference_visual=visual)
        many = load_workbook(BytesIO(continued))
        self.addCleanup(many.close)
        sheet = many['不良率']
        widths = {col: dim.width * 6 for dim in sheet.column_dimensions.values()
                  for col in range(dim.min, dim.max + 1)}
        heights = {row: (0 if dim.hidden else dim.height or 15) for row, dim in sheet.row_dimensions.items()}
        self.assertEqual(len(sheet._charts), 2)
        for chart in sheet._charts:
            from openpyxl.utils.cell import range_to_tuple
            _, (_, date_row, _, _) = range_to_tuple(chart.series[0].cat.numRef.f)
            expected_top = sum(heights.get(row, 15) for row in range(1, date_row + 4)) + visual['gap']
            self.assertAlmostEqual(point(chart.anchor._from)[1], expected_top, places=3)
            self.assertAlmostEqual(point(chart.anchor.to)[1] - point(chart.anchor._from)[1], visual['height'], places=3)

    def test_duplicate_days_and_unconfigured_breakdown_cannot_corrupt_the_report(self):
        day = {'date': '2026-11-18', 'quantity': 2, 'production': 100}
        for report in (
            {'days': [day, day]},
            {'days': [{**day, 'date': '2026-11-31'}]},
            {'days': [{**day, 'rates': {'无对应规则': 2}}]},
        ):
            with self.subTest(report=report):
                with self.assertRaises(ValueError):
                    rate_report.append_template_rate(workbook(), report)

    @unittest.skipUnless(os.environ.get('BK_ANALYZED_TEMPLATE'), 'Native reference workbook required')
    def test_reference_line_style_and_total_slots_share_formula_backed_rate_table(self):
        source = Path(os.environ['BK_ANALYZED_TEMPLATE'])
        with ZipFile(source) as archive:
            prototype = rate_report.template_prototype(archive, rate_report.native.template_sheet_parts(archive))
        self.assertIsNotNone(prototype)
        original_prototype = ET.tostring(prototype)
        book = load_workbook(BytesIO(workbook()))
        total = book['总表']
        total['B1'] = '占位'
        total['B2'] = 1
        for index in range(2):
            placeholder = LineChart()
            placeholder.add_data(Reference(total, min_col=2, min_row=1, max_row=2), titles_from_data=True)
            total.add_chart(placeholder, f'A{5 + index * 20}')
        staged = BytesIO()
        book.save(staged)
        book.close()
        slots = ['xl/charts/chart1.xml', 'xl/charts/chart2.xml']
        # An empty native slot is a supported intermediate construction state.
        with ZipFile(BytesIO(staged.getvalue())) as archive:
            parts = {item.filename: archive.read(item.filename) for item in archive.infolist()}
        parts[slots[1]] = b''
        staged = BytesIO()
        with ZipFile(staged, 'w', ZIP_DEFLATED) as archive:
            for name, value in parts.items():
                archive.writestr(name, value)
        days = [{'date': f'2026-11-{day:02}', 'quantity': 1, 'production': None if day == 4 else 100}
                for day in range(1, 12)]
        report = {'days': days, 'rules': []}
        self.assertEqual(rate_report.template_rate_chart_count(report), 2)
        payload, summary = rate_report.append_template_rate(
            staged.getvalue(), report, prototype=prototype, overview_slots=slots)
        self.assertEqual(ET.tostring(prototype), original_prototype)
        self.assertEqual(summary['points'], 11)
        with ZipFile(BytesIO(payload)) as archive:
            self.assertIsNone(archive.testzip())
            for index, slot in enumerate(slots, 1):
                self.assertEqual(archive.read(slot), archive.read(f'xl/charts/rateTrend{index}.xml'))
                chart = ET.fromstring(archive.read(slot))
                ns = {'c': rate_report.C, 'a': rate_report.A}
                original = prototype.find('.//c:lineChart/c:ser/c:spPr', ns)
                self.assertEqual(ET.tostring(chart.find('.//c:lineChart/c:ser/c:spPr', ns)), ET.tostring(original))
                self.assertEqual(chart.find('.//c:marker/c:symbol', ns).get('val'), 'circle')
                self.assertEqual(chart.find('.//c:valAx/c:numFmt', ns).get('formatCode'), '0.00%')
                self.assertIsNone(chart.find('.//c:valAx/c:scaling/c:max', ns))
                self.assertIn("'不良率'!", chart.find('.//c:lineChart/c:ser/c:val/c:numRef/c:f', ns).text)
        book = load_workbook(BytesIO(payload))
        self.assertEqual(len(book['总表']._charts), 2)
        self.assertEqual(len(book['不良率']._charts), 2)
        self.assertEqual(book['总表']._charts[0].series[0].val.numRef.f,
                         book['不良率']._charts[0].series[0].val.numRef.f)
        book.close()

    def test_rate_slot_mismatch_is_rejected_before_writing_an_incomplete_workbook(self):
        report = {'days': [{'date': '2026-11-18', 'quantity': 1, 'production': 10}]}
        with self.assertRaisesRegex(ValueError, '槽数量'):
            rate_report.append_template_rate(workbook(), report, overview_slots=['xl/charts/a.xml', 'xl/charts/b.xml'])
        with self.assertRaisesRegex(ValueError, '尚未创建'):
            rate_report.append_template_rate(workbook(), report, overview_slots=['xl/charts/missing.xml'])


if __name__ == '__main__':
    unittest.main()

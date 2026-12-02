"""Native column charts and separate detail sheets for the filtered reasons."""

from collections import Counter, defaultdict
from copy import deepcopy
from dataclasses import dataclass, replace
from io import BytesIO
from itertools import chain, product
from math import ceil, isfinite
import re
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile

import openpyxl
from openpyxl.utils import column_index_from_string, get_column_letter

from .daily_display import reason_labels
from .original_report import (
    A, C, D, R, X, CHART_PATTERNS, CONTENT_TYPES, EMU_PER_POINT, HEADERS, OWNER, QUANTITY, REASON, Category, Template,
    add, chart_reference, chart_source, clean, detail_border_formats, drawing_charts, monochrome_series, office_text, one_part,
    owner_key, part_links, read,
    rel_part, rel_target, relationships, tag, write_pivot, write_row, xml,
)
from .tabular import display
from . import process_daily_print, process_personnel_matrix

OVERVIEW_CHART_WIDTH = 333
REPORT_GAP = 15
REPORT_CELL_PT = 5.25
REPORT_WIDE_CELL_PT = 6
OVERVIEW_SECOND_COLUMN = 4
OVERVIEW_COLUMN_OFFSET = 57
PRINT_HEIGHT_PT = 535
WORKSHEET_ROW_PT = 15
LEGACY_PRINT_ROW_PT = 12.5
PAPER_GAP_PT = 5 * 72 / 25.4
CUSTOM_PAPER_GAP_PT = 2 * 72 / 25.4
PERSONNEL_CHARTS_PER_ROW = 3
PROCESS_CHARTS_PER_PAGE = 4
DAILY_SHEET = '每日装管失效人员'
CUSTOM_DAILY_SHEET = '每日工序失效人员'
DAILY_TITLE_HEIGHT = 30
COLUMN_WIDTHS = (18, 8, 16, 14, 14, 14, 12, 18, 12, 18, 12, 18, 14,
                 18, 20, 14, 22, 21, 14, 21, 30, 22, 20, 15, 13)
PREFIX = re.compile(r'^(?:(?:CN|T)[_-]+)(?:(?:MMC24|MMC|MPO|LCD)(?:[_-]+|(?=[\u3400-\u9fff])))?', re.I)
INVALID_SHEET = re.compile(r"[\x00-\x1f\\/:?*\[\]]")
RESERVED_SHEETS = {'总表', '责任人图表', '不良率', '不良率趋势', '判定原因汇总',
                   DAILY_SHEET, CUSTOM_DAILY_SHEET, '全员统计', 'history'}
EXTRA_PATTERNS = ('pct20', 'pct40', 'pct60', 'pct80', 'dkDnDiag', 'dkUpDiag',
                  'ltHorz', 'ltVert', 'diagCross')


@dataclass(frozen=True)
class ChartLayout:
    placements: list
    row_span: int
    breaks: list
    last_column: str
    print_scale: int
    column_offsets: tuple | None = None
    row_offsets: tuple = ()
    point_positions: tuple = ()
    fit_one_page: bool = False
    point_column_width: float = REPORT_CELL_PT
    text_boxes: tuple = ()


@dataclass(frozen=True)
class ChartGroup:
    identifier: str
    label: str
    codes: tuple
    records: list
    series: tuple | None = None
    quantity_sum: bool = False


def chart_configuration(options, identifier, name):
    """Resolve caller-owned configuration without changing any persisted state."""
    configured = options is not None
    options = options or {}
    result = {'type': 'column', 'sort': 'quantity-desc', 'labels': 'auto' if configured else 'vertical'}
    result.update(options.get('default') or {})
    overrides = options.get('groups') or {}
    result.update(overrides.get(identifier, overrides.get(name, {})) or {})
    for key, allowed in (
            ('type', {'column', 'line', 'stacked'}),
            ('sort', {'quantity-desc', 'quantity-asc', 'name-asc', 'name-desc', 'template'}),
            ('labels', {'auto', 'vertical', 'horizontal'})):
        if result[key] not in allowed:
            raise ValueError(f'图表配置 {key} 不受支持：{result[key]}')
    return result


def label_orientation(items, requested='vertical'):
    if requested != 'auto':
        return requested
    # Short lists of ordinary names read better horizontally. Longer names or
    # denser charts retain every label, with upright top-to-bottom characters.
    return 'horizontal' if len(items) <= 8 and max((len(row[0]) for row in items), default=0) <= 6 else 'vertical'


def reference_template(archive, path, sheet_parts):
    total = sheet_parts.get('总表')
    if not total:
        raise ValueError('参考报表需要包含「总表」。')
    if path is not None:
        with path.open('rb') as file:
            book = openpyxl.load_workbook(file, read_only=True, data_only=True, keep_links=False)
            try:
                header = next(book['总表'].iter_rows(min_row=1, max_row=1, max_col=len(HEADERS), values_only=True))
            finally:
                book.close()
        if header != HEADERS:
            raise ValueError('参考报表的「总表」需要原异常品查询表头。')
    drawing = one_part(part_links(archive, total), 'drawing', '总表')
    charts = {}
    for rid, part in drawing_charts(archive, drawing, '总表').items():
        root = read(archive, part)
        bars = root.find(f'.//{tag(C, "barChart")}')
        if bars is None or bars.find(tag(C, 'barDir')).get('val') != 'col':
            continue
        series = bars.find(tag(C, 'ser'))
        if series is not None and all(series.find(f'{tag(C, field)}/{tag(C, ref)}') is not None
                                      for field, ref in (('tx','strRef'), ('cat','strRef'), ('val','numRef'))):
            charts[rid] = part
    if not charts:
        raise ValueError('参考报表的「总表」需要一张带姓名与数量数据的 Excel 竖向柱形图。')
    return Template(total, drawing, charts, ())


def reason_label(value):
    return PREFIX.sub('', str(value or '').strip()).strip()


def sheet_name(label, used):
    base = INVALID_SHEET.sub('-', label).strip(" '") or '未命名原因'
    def truncate(value, units):
        return value.encode('utf-16-le')[:units * 2].decode('utf-16-le', errors='ignore').rstrip(" '")
    result = truncate(base, 31)
    counter = 1
    while result.casefold() in used:
        counter += 1
        suffix = f'（{counter}）'
        result = truncate(base, 31 - len(suffix)) + suffix
    used.add(result.casefold())
    return result


def reason_series(bars, name, header, start, items, codes, first_value_column):
    series_model, *other_series = bars.findall(tag(C, 'ser'))
    position = list(bars).index(series_model)
    for item in (series_model, *other_series):
        bars.remove(item)
    escaped = name.replace("'", "''")
    sheet = f"'{escaped}'!"
    end = start + len(items) - 1
    labels = [row[0] for row in items]
    for index, code in enumerate(codes):
        series = deepcopy(series_model)
        series.find(tag(C, 'idx')).set('val', str(index))
        series.find(tag(C, 'order')).set('val', str(index))
        if index <= len(CHART_PATTERNS):
            monochrome_series(series, index)
        else:
            monochrome_series(series, 1)
            series.find(f'{tag(C, "spPr")}/{tag(A, "pattFill")}').set(
                'prst', EXTRA_PATTERNS[(index - len(CHART_PATTERNS) - 1) % len(EXTRA_PATTERNS)])
        column = get_column_letter(index + first_value_column)
        chart_reference(series, 'tx', False, f'{sheet}${column}${header}', [code])
        chart_reference(series, 'cat', False, f'{sheet}$A${start}:$A${end}', labels)
        chart_reference(series, 'val', True, f'{sheet}${column}${start}:${column}${end}',
                        [row[index + 1] or None for row in items])
        bars.insert(position + index, series)


def line_chart(bars):
    """Convert the fully rebound native column series into native line series."""
    line = ET.Element(tag(C, 'lineChart'))
    add(line, C, 'grouping', val='standard')
    add(line, C, 'varyColors', val='0')
    markers = ('circle', 'square', 'diamond', 'triangle', 'x', 'plus')
    dashes = ('solid', 'dash', 'dot', 'dashDot', 'lgDash', 'lgDashDotDot')
    for index, old in enumerate(bars.findall(tag(C, 'ser'))):
        series = deepcopy(old)
        for element in list(series):
            if element.tag not in {tag(C, key) for key in
                                   ('idx', 'order', 'tx', 'dLbls', 'cat', 'val', 'extLst')}:
                series.remove(element)
        position = 3 if series.find(tag(C, 'tx')) is not None else 2
        shape = ET.Element(tag(C, 'spPr'))
        stroke = add(shape, A, 'ln', w='19050')
        add(add(stroke, A, 'solidFill'), A, 'srgbClr', val='000000')
        add(stroke, A, 'prstDash', val=dashes[index % len(dashes)])
        series.insert(position, shape)
        marker = ET.Element(tag(C, 'marker'))
        add(marker, C, 'symbol', val=markers[index % len(markers)])
        add(marker, C, 'size', val='5')
        marker_shape = add(marker, C, 'spPr')
        add(add(marker_shape, A, 'solidFill'), A, 'srgbClr', val='FFFFFF')
        add(add(add(marker_shape, A, 'ln', w='12700'), A, 'solidFill'), A, 'srgbClr', val='000000')
        series.insert(position + 1, marker)
        for placement in series.findall(f'{tag(C, "dLbls")}/{tag(C, "dLblPos")}'):
            placement.set('val', 't')
        add(series, C, 'smooth', val='0')
        line.append(series)
    labels = bars.find(tag(C, 'dLbls'))
    if labels is not None:
        labels = deepcopy(labels)
        placement = labels.find(tag(C, 'dLblPos'))
        if placement is not None:
            placement.set('val', 't')
        line.append(labels)
    add(line, C, 'marker', val='1')
    add(line, C, 'smooth', val='0')
    for axis in bars.findall(tag(C, 'axId')):
        line.append(deepcopy(axis))
    return line


def reason_chart(prototype, title, name, header, start, items, codes, *, chart_type='column', labels='vertical',
                 always_show_legend=False, process_print=False, first_value_column=2, process_height=0):
    chart = deepcopy(prototype)
    for element in ('externalData', 'pivotSource', 'userShapes'):
        old = chart.find(tag(C, element))
        if old is not None:
            chart.remove(old)
    content = chart.find(tag(C, 'chart'))
    plot = content.find(tag(C, 'plotArea'))
    layout = plot.find(tag(C, 'layout'))
    if layout is not None:
        layout.clear()
    bars = plot.find(tag(C, 'barChart'))
    bars.find(tag(C, 'barDir')).set('val', 'col')
    grouping = bars.find(tag(C, 'grouping'))
    if grouping is None:
        grouping = ET.Element(tag(C, 'grouping'), val='stacked' if chart_type == 'stacked' else 'clustered')
        bars.insert(list(bars).index(bars.find(tag(C, 'barDir'))) + 1, grouping)
    else:
        grouping.set('val', 'stacked' if chart_type == 'stacked' else 'clustered')
    overlap = bars.find(tag(C, 'overlap'))
    if overlap is None:
        overlap = ET.Element(tag(C, 'overlap'), val='100' if chart_type == 'stacked' else '0')
        first_axis = bars.find(tag(C, 'axId'))
        bars.insert(list(bars).index(first_axis) if first_axis is not None else len(bars), overlap)
    else:
        overlap.set('val', '100' if chart_type == 'stacked' else '0')
    reason_series(bars, name, header, start, items, codes, first_value_column)
    if process_print:
        gap = bars.find(tag(C, 'gapWidth'))
        if gap is not None:
            gap.set('val', '210' if len(items) <= 6 else '110')
        set_chart_text(bars.find(tag(C, 'dLbls')), 1400, 'dLblPos')
    if chart_type == 'stacked':
        # Excel rejects the clustered-column "outEnd" placement on stacked
        # columns. A white base with a black outline keeps inside labels visible
        # even when Excel's black-and-white printer mode converts white text.
        for placement in bars.findall(f'.//{tag(C, "dLbls")}/{tag(C, "dLblPos")}'):
            placement.set('val', 'ctr')
        for index, series in enumerate(bars.findall(tag(C, 'ser'))):
            if index == 0:
                fill = series.find(f'{tag(C, "spPr")}/{tag(A, "solidFill")}')
                if fill is not None:
                    fill.clear()
                    add(fill, A, 'srgbClr', val='FFFFFF')
            for font in series.findall(f'{tag(C, "dLbls")}/{tag(C, "txPr")}//{tag(A, "defRPr")}'):
                fill = font.find(tag(A, 'solidFill'))
                if fill is not None:
                    font.remove(fill)
                add(add(font, A, 'solidFill'), A, 'srgbClr', val='000000')
    # Stack the characters upright, in reading order from top to bottom.
    axis = plot.find(tag(C, 'catAx'))
    axis.find(tag(C, 'axPos')).set('val', 'b')
    axis.find(tag(C, 'tickLblPos')).set('val', 'low')
    axis.find(f'{tag(C, "scaling")}/{tag(C, "orientation")}').set('val', 'minMax')
    for key in ('tickLblSkip', 'tickMarkSkip', 'txPr'):
        previous = axis.find(tag(C, key))
        if previous is not None:
            axis.remove(previous)
    crossed = axis.find(tag(C, 'crossAx'))
    axis_text = ET.Element(tag(C, 'txPr'))
    axis.insert(list(axis).index(crossed), axis_text)
    orientation = label_orientation(items, labels)
    if process_height and orientation == 'vertical':
        reserve_process_labels(plot, layout, items, process_height)
    add(axis_text, A, 'bodyPr', rot='0', vert='eaVert' if orientation == 'vertical' else 'horz',
        wrap='none', vertOverflow='overflow')
    add(axis_text, A, 'lstStyle')
    font = add(add(add(axis_text, A, 'p'), A, 'pPr'), A, 'defRPr', sz='1400' if process_print else '900')
    add(add(font, A, 'solidFill'), A, 'srgbClr', val='262626')
    offset = axis.find(tag(C, 'lblOffset'))
    axis.insert(list(axis).index(offset) + 1, ET.Element(tag(C, 'tickLblSkip'), val='1'))

    axis = plot.find(tag(C, 'valAx'))
    axis.find(tag(C, 'axPos')).set('val', 'l')
    axis.find(tag(C, 'crosses')).set('val', 'autoZero')
    if process_print:
        set_chart_text(axis, 1150, 'crossAx')
        grid = axis.find(f'{tag(C, "majorGridlines")}//{tag(A, "srgbClr")}')
        if grid is not None:
            grid.set('val', 'DDDDDD')
        quantities = [row[1] for row in items]
        if max(quantities) <= 6 and all(float(quantity).is_integer() for quantity in quantities):
            major_unit = axis.find(tag(C, 'majorUnit'))
            if major_unit is None:
                major_unit = ET.Element(tag(C, 'majorUnit'))
                following = next((child for child in axis if child.tag in {
                    tag(C, 'minorUnit'), tag(C, 'dispUnits'), tag(C, 'extLst')
                }), None)
                axis.insert(list(axis).index(following) if following is not None else len(axis), major_unit)
            major_unit.set('val', '1')
    crossing = axis.find(tag(C, 'crossBetween'))
    if crossing is not None:
        crossing.set('val', 'midCat' if chart_type == 'line' else 'between')
    if chart_type == 'line':
        position = list(plot).index(bars)
        plot.remove(bars)
        plot.insert(position, line_chart(bars))
    chart_title = content.find(tag(C, 'title'))
    chart_title.clear()
    rich = add(add(chart_title, C, 'tx'), C, 'rich')
    add(rich, A, 'bodyPr')
    add(rich, A, 'lstStyle')
    run = add(add(rich, A, 'p'), A, 'r')
    add(run, A, 'rPr', lang='zh-CN', sz='1600' if process_print else '1050', b='1')
    add(run, A, 't').text = office_text(title)
    add(chart_title, C, 'overlay', val='0')
    # A process-titled chart also needs to identify a single finding.
    legend = content.find(tag(C, 'legend'))
    if legend is not None:
        content.remove(legend)
    if len(codes) > 1 or always_show_legend:
        blanks = content.find(tag(C, 'dispBlanksAs'))
        if blanks is not None:
            blanks.set('val', 'gap')
        legend = ET.Element(tag(C, 'legend'))
        add(legend, C, 'legendPos', val='b')
        add(legend, C, 'overlay', val='0')
        content.insert(list(content).index(plot) + 1, legend)
    return xml(chart)


def reserve_process_labels(plot, layout, items, chart_height):
    """Reduce only the plot area when a tall employee label needs more space."""
    longest = max(process_personnel_matrix.font_width(owner[0]) for owner in items)
    available = .76 - (longest * 14 + 12) / chart_height
    if available >= .26:
        return
    if layout is None:
        layout = ET.Element(tag(C, 'layout'))
        plot.insert(0, layout)
    manual = add(layout, C, 'manualLayout')
    for key, value in (('layoutTarget', 'inner'), ('xMode', 'edge'), ('yMode', 'edge'),
                       ('wMode', 'factor'), ('hMode', 'factor'), ('x', '0.055'), ('y', '0.16'),
                       ('w', '0.82'), ('h', str(max(.12, int(available * 100) / 100)))):
        add(manual, C, key, val=value)


def set_chart_text(element, font_size, before):
    if element is None:
        return
    text = element.find(tag(C, 'txPr'))
    if text is not None:
        element.remove(text)
    text = ET.Element(tag(C, 'txPr'))
    after = element.find(tag(C, before))
    element.insert(list(element).index(after) if after is not None else len(element), text)
    add(text, A, 'bodyPr')
    add(text, A, 'lstStyle')
    paragraph = add(text, A, 'p')
    prop = add(add(paragraph, A, 'pPr'), A, 'defRPr', sz=font_size)
    add(add(prop, A, 'solidFill'), A, 'srgbClr', val='222222')
    add(paragraph, A, 'endParaRPr', lang='zh-CN', sz=font_size)


def board_text(parent, identifier, specification, origin_top):
    shape = add(parent, D, 'sp')
    metadata = add(shape, D, 'nvSpPr')
    add(metadata, D, 'cNvPr', id=identifier, name='日报标题' if specification.get('kind') == 'title' else '分析分区标题')
    add(metadata, D, 'cNvSpPr', txBox='1')
    properties = add(shape, D, 'spPr')
    transform = add(properties, A, 'xfrm')
    add(transform, A, 'off', x=round(specification['left'] * EMU_PER_POINT),
        y=round((origin_top + specification['top']) * EMU_PER_POINT))
    add(transform, A, 'ext', cx=round(specification['width'] * EMU_PER_POINT),
        cy=round(specification['height'] * EMU_PER_POINT))
    add(add(properties, A, 'prstGeom', prst='rect'), A, 'avLst')
    add(properties, A, 'noFill')
    add(add(properties, A, 'ln'), A, 'noFill')
    body = add(shape, D, 'txBody')
    add(body, A, 'bodyPr', wrap='square', lIns='76200', rIns='76200', tIns='0', bIns='0', anchor='ctr')
    add(body, A, 'lstStyle')
    paragraph = add(body, A, 'p')
    add(paragraph, A, 'pPr', algn='ctr' if specification.get('kind') == 'title' else 'l')
    run = add(paragraph, A, 'r')
    font = add(run, A, 'rPr', lang='zh-CN', sz=str(specification['font_size'] * 100), b='1')
    add(add(font, A, 'solidFill'), A, 'srgbClr', val='172536')
    add(run, A, 't').text = office_text(specification['text'])


def append_drawing(drawing, frame, charts, first_chart_row, layout, origin_top, path, links, first_id):
    placements, column_offsets, row_offsets = layout.placements, layout.column_offsets, layout.row_offsets
    point_positions, text_boxes = layout.point_positions, layout.text_boxes
    def column_marker(point, factor=REPORT_CELL_PT):
        left = 0
        for column in range(16384):
            width = (COLUMN_WIDTHS[column] if column < len(COLUMN_WIDTHS) else 8) * factor
            if point < left + width:
                return column, int((point - left) * EMU_PER_POINT)
            left += width
        raise ValueError('总表图表超出 Excel 列数限制。')

    def marker(parent, element, column, column_offset, row, row_offset=0):
        target = add(parent, D, element)
        for key, value in (('col', column), ('colOff', column_offset), ('row', row), ('rowOff', row_offset)):
            add(target, D, key).text = str(value)

    group = None
    if point_positions:
        width = max(left + width for left, _, width, _ in point_positions)
        height = max(top + height for _, top, _, height in point_positions)
        group_anchor = add(drawing, D, 'oneCellAnchor')
        marker(group_anchor, 'from', 0, 0, first_chart_row - 1)
        add(group_anchor, D, 'ext', cx=round(width * EMU_PER_POINT), cy=round(height * EMU_PER_POINT))
        group = add(group_anchor, D, 'grpSp')
        nonvisual = add(group, D, 'nvGrpSpPr')
        add(nonvisual, D, 'cNvPr', id=first_id + len(charts) + len(text_boxes), name='A4矩形图板')
        add(nonvisual, D, 'cNvGrpSpPr')
        transform = add(add(group, D, 'grpSpPr'), A, 'xfrm')
        for name, attributes in (
                ('off', {'x': 0, 'y': round(origin_top * EMU_PER_POINT)}),
                ('ext', {'cx': round(width * EMU_PER_POINT), 'cy': round(height * EMU_PER_POINT)}),
                ('chOff', {'x': 0, 'y': round(origin_top * EMU_PER_POINT)}),
                ('chExt', {'cx': round(width * EMU_PER_POINT), 'cy': round(height * EMU_PER_POINT)})):
            add(transform, A, name, **attributes)
    for position, (chart, placement) in enumerate(zip(charts, placements, strict=True)):
        row, column, width, height = placement
        col, offset = (OVERVIEW_SECOND_COLUMN, OVERVIEW_COLUMN_OFFSET * EMU_PER_POINT) if column else (0, 0)
        start_row = first_chart_row - 1 + row
        if point_positions:
            # One group transform keeps all native charts proportional in Excel
            # printing. Separate chart anchors undergo different row/column
            # conversions and can overlap despite correct worksheet geometry.
            left, top, width, height = point_positions[position]
            anchor = group
        elif column_offsets is None:
            anchor = add(drawing, D, 'oneCellAnchor')
            marker(anchor, 'from', col, offset, start_row)
            add(anchor, D, 'ext', cx=width * EMU_PER_POINT, cy=height * EMU_PER_POINT)
        else:
            # Both adjacent and spanning charts end at the same cell markers.
            # This preserves aligned edges when Excel recalculates print metrics.
            anchor = add(drawing, D, 'twoCellAnchor', editAs='twoCell')
            left = column_offsets[column]
            row_offset = row_offsets[position] if row_offsets else 0
            col, offset = column_marker(left)
            marker(anchor, 'from', col, offset, start_row, row_offset * EMU_PER_POINT)
            col, offset = column_marker(left + width)
            whole_rows, remainder = divmod(row_offset + height, WORKSHEET_ROW_PT)
            marker(anchor, 'to', col, offset, start_row + whole_rows, remainder * EMU_PER_POINT)
        graphic = deepcopy(frame)
        chart_number = len(links) + 1
        graphic.find(f'.//{tag(D, "cNvPr")}').attrib.update(id=str(position + first_id),
                                                         name=f'不良柱形图 {chart_number}')
        rid = f'rId{chart_number}'
        graphic.find(f'.//{tag(C, "chart")}').set(tag(R, 'id'), rid)
        if point_positions:
            transform = graphic.find(tag(D, 'xfrm'))
            transform.find(tag(A, 'off')).attrib.update(x=str(round(left * EMU_PER_POINT)),
                y=str(round((origin_top + top) * EMU_PER_POINT)))
            transform.find(tag(A, 'ext')).attrib.update(cx=str(round(width * EMU_PER_POINT)),
                                                       cy=str(round(height * EMU_PER_POINT)))
        anchor.append(graphic)
        if not point_positions:
            add(anchor, D, 'clientData')
        links.append((rid, 'chart', rel_target(path, chart)))
    if point_positions:
        for number, specification in enumerate(text_boxes, first_id + len(charts)):
            board_text(group, number, specification, origin_top)
        add(group_anchor, D, 'clientData', fPrintsWithSheet='1')
    return first_id + len(charts) + len(text_boxes) + bool(point_positions)


def write_drawing(parts, frame, index, charts, pages, origin_top):
    drawing = ET.Element(tag(D, 'wsDr'))
    path = f'xl/drawings/reasonSheet{index}.xml'
    links = []
    start, first_id = 0, 2
    for row, layout in pages:
        end = start + len(layout.placements)
        first_id = append_drawing(drawing, frame, charts[start:end], row, layout, origin_top,
                                  path, links, first_id)
        start = end
    if start != len(charts):
        raise ValueError('图表数量与打印区域不一致。')
    parts[path] = xml(drawing)
    parts[rel_part(path)] = relationships(links)
    return path


def detail_widths(headers, records):
    minimums = (16, 8, 9, 12, 12, 14, 12, 21, 12, 16, 10, 10, 12,
                17, 12, 12, 21, 12, 12, 16, 16, 18, 12, 12, 15)
    maximums = (25, 16, 20, 24, 23, 28, 22, 24, 39, 31, 24, 26, 23,
                32, 38, 21, 24, 42, 23, 30, 42, 31, 38, 27, 24)
    return tuple(
        process_daily_print.text_column(
            chain((header,), (row[index] for row in records if index < len(row))),
            max(minimums[index], COLUMN_WIDTHS[index]) if index < len(minimums) else 12,
            maximums[index] if index < len(maximums) else 32)
        for index, header in enumerate(headers))


def width_adjusted_layout(layout, widths):
    # The charts use fixed point extents. Recalculate their printable right
    # edge from the same width metrics when the detail columns change.
    old_count = column_index_from_string(layout.last_column)
    target = sum(COLUMN_WIDTHS[:old_count]) + 8 * max(0, old_count - len(COLUMN_WIDTHS))
    accumulated = 0
    for index in range(1, 16385):
        accumulated += widths[index - 1] if index <= len(widths) else 8
        if accumulated >= target:
            return replace(layout, last_column=get_column_letter(index))
    raise ValueError('总表图表超出 Excel 列数限制。')


def wrap_detail_styles(styles, formats):
    collection = styles.find(tag(X, 'cellXfs'))
    result = []
    for format_id in formats:
        record = deepcopy(collection[int(format_id)])
        record.set('applyAlignment', '1')
        alignment = record.find(tag(X, 'alignment'))
        if alignment is None:
            alignment = add(record, X, 'alignment')
        alignment.attrib.update(wrapText='1', vertical='center', indent='0', shrinkToFit='0')
        result.append(str(len(collection)))
        collection.append(record)
    collection.set('count', str(len(collection)))
    return tuple(result)


def write_sheet(parts, frame, index, name, records, charts, *, chart_tables=(), pivot=None,
                layout=None, title='', title_style=None, extra_headers=(), detail_styles=None, matrix=None,
                extra_chart_pages=(), owner_total_heading=None, compact_details=False):
    compact_details = bool(compact_details and records and not pivot and
                           (not layout or layout.column_offsets is None))
    detail_headers = (*HEADERS, *extra_headers)
    path = f'xl/worksheets/reasonSheet{index}.xml'
    widths = detail_widths(detail_headers, records) if compact_details else COLUMN_WIDTHS
    if compact_details and layout:
        layout = width_adjusted_layout(layout, widths)
    first_chart = matrix.end + 2 if matrix else (2 if title else (len(records) + 4 if records else 1))
    pages = []
    next_row = first_chart
    if layout:
        for page in (layout, *extra_chart_pages):
            pages.append((next_row, page))
            next_row += page.row_span + 1
    chart_end = next_row - 2 if pages else 0
    last_detail = 1 + len(records)
    last_base = max(last_detail, chart_end)
    last_row = last_base + sum(len(owners) + 2 for owners, _ in chart_tables) + 1 if chart_tables else last_base
    pivot_rows = 0
    if pivot:
        _, start, owners, codes = pivot
        pivot_rows = start + len(owners) + 2
        last_row = max(last_row, pivot_rows)
    chart_col = max((column_index_from_string(page.last_column) for _, page in pages), default=0)
    owner_totals = owner_total_heading is not None
    table_col = max((1 + len(codes) + owner_totals for _, codes in chart_tables), default=0)
    last_col = get_column_letter(max(len(detail_headers), chart_col, table_col, len(pivot[3]) + 2 if pivot else 0))
    sheet = ET.Element(tag(X, 'worksheet'))
    if layout and layout.fit_one_page:
        add(add(sheet, X, 'sheetPr'), X, 'pageSetUpPr', fitToPage='1')
    add(sheet, X, 'dimension', ref=f'A1:{last_col}{last_row}')
    view = add(add(sheet, X, 'sheetViews'), X, 'sheetView', workbookViewId='0', showGridLines='0')
    if compact_details:
        add(view, X, 'pane', ySplit=1, topLeftCell='A2', activePane='bottomLeft', state='frozen')
        add(view, X, 'selection', pane='bottomLeft', activeCell='A2', sqref='A2')
    else:
        add(view, X, 'selection', activeCell='A1', sqref='A1')
    formatting = {'defaultRowHeight': '15', 'defaultColWidth': '8'}
    if layout and layout.fit_one_page:
        formatting['customHeight'] = '1'
    add(sheet, X, 'sheetFormatPr', **formatting)
    columns = add(sheet, X, 'cols')
    for col, width in enumerate(widths, 1):
        add(columns, X, 'col', min=col, max=col, width=width, customWidth='1')
    data = add(sheet, X, 'sheetData')
    matrix_merges, matrix_areas = (matrix.write(data) if matrix else ([], []))
    if title and not matrix:
        write_row(data, 1, (title,), (title_style,), str(DAILY_TITLE_HEIGHT))
        if layout and any(box.get('kind') == 'title' for box in layout.text_boxes):
            # Preserve A1 for consumers, while printing the one title inside the
            # unified board instead of a second independently scaled cell title.
            data[-1].set('hidden', '1')
    if records:
        header_style, body_style = detail_styles
        header_height = 24
        if compact_details:
            header_height = max(header_height, *(process_daily_print.wrapped_height(label, width)
                                                 for label, width in zip(detail_headers, widths)))
        write_row(data, 1, detail_headers, (header_style,) * len(detail_headers), str(header_height))
        row_styles = (body_style,) * len(detail_headers)
        detail_height = '15' if layout and layout.fit_one_page else None
        for row, record in enumerate(records, 2):
            if compact_details:
                detail_height = max(process_daily_print.wrapped_height(value, width)
                                    for value, width in zip(record, widths))
            write_row(data, row, record, row_styles, str(detail_height) if detail_height else None)
    if layout:
        if layout.fit_one_page:
            for row in range((matrix.end if matrix else last_detail) + 1, first_chart):
                add(data, X, 'row', r=row, ht=15, customHeight='1')
        for row in range(first_chart, chart_end + 1):
            add(data, X, 'row', r=row, ht=15, customHeight='1')
    elif title:
        message = '所选业务日没有命中工序筛选的记录' if name == CUSTOM_DAILY_SHEET else '所选业务日没有装管判定记录'
        write_row(data, 2, (message,), ('2',), '22')
        sheet.find(tag(X, 'dimension')).set('ref', 'A1:Y2')
    data_row = last_base + 3
    for owners, codes in chart_tables:
        headers = ('责任人', '不良合计', *codes) if owner_totals else ('责任人', *codes)
        style, height = (owner_total_heading, '30') if owner_totals else ('2', '22')
        write_row(data, data_row, headers, (style,) * len(headers), height)
        data_row += 1
        for label, *counts in owners:
            totals = (sum(counts),) if owner_totals else ()
            if len(codes) > 1:
                counts = [count or None for count in counts]
            write_row(data, data_row, (label, *totals, *counts))
            data_row += 1
        data_row += 1
    if pivot:
        _, start, owners, codes = pivot
        values = Counter((owner_key(record), record[REASON]) for record in records
                         if record[QUANTITY] not in (None, ''))
        write_row(data, start, ('计数项:数量', '列标签'), ('2', '2'))
        write_row(data, start + 1, ('行标签', *codes, '总计'), ('2',))
        for position, owner in enumerate(owners, start + 2):
            counts = [values[owner, code] for code in codes]
            write_row(data, position, (owner or '(空白)', *(count or None for count in counts), sum(counts)))
        totals = [sum(values[owner, code] for owner in owners) for code in codes]
        write_row(data, pivot_rows, ('总计', *totals, sum(totals)), ('2',))
    if records:
        add(sheet, X, 'autoFilter', ref=f'A1:{get_column_letter(len(detail_headers))}{last_detail}')
    merged_ranges = matrix_merges
    if title and not matrix:
        title_last_col = layout.last_column if layout else 'I'
        merged_ranges.append(f'A1:{title_last_col}1')
    if merged_ranges:
        merges = add(sheet, X, 'mergeCells', count=len(merged_ranges))
        for area in merged_ranges:
            add(merges, X, 'mergeCell', ref=area)
    print_area = None
    if layout:
        add(sheet, X, 'printOptions', horizontalCentered='1')
        add(sheet, X, 'pageMargins', left='0.30', right='0.30', top='0.35', bottom='0.35',
            header='0.15', footer='0.15')
        if layout.fit_one_page:
            add(sheet, X, 'pageSetup', paperSize='9', orientation='landscape', fitToWidth='1', fitToHeight='1',
                blackAndWhite='0' if matrix else '1')
        else:
            add(sheet, X, 'pageSetup', paperSize='9', orientation='landscape', scale=layout.print_scale, blackAndWhite='1')
        if layout.breaks:
            breaks = add(sheet, X, 'rowBreaks', count=len(layout.breaks), manualBreakCount=len(layout.breaks))
            for row in layout.breaks:
                add(breaks, X, 'brk', id=first_chart - 1 + row, min='0', max='16383', man='1')
        origin_top = (first_chart - 1) * WORKSHEET_ROW_PT + (DAILY_TITLE_HEIGHT - WORKSHEET_ROW_PT if title else
                     24 - WORKSHEET_ROW_PT if records else 0)
        if title and any(box.get('kind') == 'title' for box in layout.text_boxes):
            origin_top = 0
        drawing = write_drawing(parts, frame, index, charts, pages, origin_top)
        add(sheet, X, 'drawing').set(tag(R, 'id'), 'rId1')
        links = [(1, 'drawing', rel_target(path, drawing))]
        if pivot:
            links.append((2, 'pivotTable', rel_target(path, pivot[0])))
        parts[rel_part(path)] = relationships(links)
        print_start = 1 if title and not matrix else first_chart
        ranges = [*matrix_areas, f'$A${print_start}:${layout.last_column}${first_chart + layout.row_span - 1}',
                  *(f'$A${row}:${page.last_column}${row + page.row_span - 1}' for row, page in pages[1:])]
        quoted = "'" + name.replace("'", "''") + "'!"
        print_area = ','.join(quoted + area for area in ranges)
    parts[path] = xml(sheet)
    return name, path, print_area


def selected_categories(rows, reason_groups, reason_order, sheet_reasons=None):
    """Select exact source values; only explicit groups can share a sheet."""
    allowed = None if sheet_reasons is None else set(sheet_reasons)
    by_reason = defaultdict(list)
    for row in rows:
        code = display(row[REASON])
        if code and (allowed is None or code in allowed):
            by_reason[code].append(row)
    groups = []
    claimed = set()
    for group in reason_groups:
        wanted = tuple(display(raw) for raw in group['reasons'])
        if len(wanted) != len(set(wanted)) or claimed.intersection(wanted):
            raise ValueError('同一个判定原因只能放进一个分组。')
        codes = tuple(code for code in wanted if code in by_reason)
        claimed.update(wanted)
        if not codes:
            continue
        short_names = dict.fromkeys((reason_label(code) or '判定原因') for code in
                                    (wanted if allowed is None else codes))
        name = group.get('name', '').strip() or '、'.join(short_names)
        groups.append((name, codes, [row for code in codes for row in by_reason[code]]))
    order = {value: index for index, value in enumerate(reason_order)}
    for code in sorted(by_reason.keys() - claimed, key=lambda value: (
            order.get(value, order.get(reason_label(value), len(order))),
            -len(by_reason[value]), reason_label(value).casefold(), value)):
        groups.append((reason_label(code) or '判定原因', (code,), by_reason[code]))
    return groups


def report_groups(rows, reason_groups, reason_order, sheet_reasons=None, custom_groups=None):
    if custom_groups is None:
        return [ChartGroup(label, label, codes, records) for label, codes, records in
                selected_categories(rows, reason_groups, reason_order, sheet_reasons)]
    groups, identifiers = [], set()
    for configured in custom_groups:
        identifier = str(configured['id']).strip()
        if not identifier or identifier in identifiers:
            raise ValueError('自定义分表需要非空且不重复的 ID。')
        identifiers.add(identifier)
        label = str(configured.get('name', '')).strip() or '未命名原因'
        records = list(configured['records'])
        supplied = configured.get('series')
        if supplied is not None and len(supplied) != len(records):
            raise ValueError(f'「{label}」图表分类值数量与明细行不一致。')
        values = tuple(display(value) or label for value in supplied) if supplied is not None else tuple(
            display(row[REASON]) or label for row in records)
        codes = tuple(dict.fromkeys(values))
        if records:
            groups.append(ChartGroup(identifier, label, codes, records, values, True))
    return groups


def record_quantity(value):
    if value in (None, ''):
        return 0
    try:
        quantity = float(str(value).replace(',', '').strip())
    except (TypeError, ValueError):
        raise ValueError('自定义图表的数量必须是有效非负数字。') from None
    if not isfinite(quantity) or quantity < 0:
        raise ValueError('自定义图表的数量必须是有效非负数字。')
    return int(quantity) if quantity.is_integer() else quantity


def rank_members(records, codes, template_order=None, *, sort='quantity-desc', series_values=None,
                 quantity_sum=False):
    template_order = template_order or {}
    names, members = Counter(), Counter()
    values = (display(row[REASON]) for row in records) if series_values is None else series_values
    for row, code in zip(records, values, strict=True):
        owner = owner_key(row) or '（空白）'
        quantity = record_quantity(row[QUANTITY]) if quantity_sum else int(row[QUANTITY] not in (None, ''))
        names[owner] += quantity
        members[owner, code] += quantity
    name_key = lambda name: (name.casefold(), name)
    if sort.startswith('name-'):
        ordered = sorted(names, key=name_key, reverse=sort == 'name-desc')
    elif sort == 'template':
        ordered = sorted(names, key=lambda name: (template_order.get(name, len(template_order)), *name_key(name)))
    else:
        direction = 1 if sort == 'quantity-asc' else -1
        ordered = sorted(names, key=lambda name: (direction * names[name],
                         template_order.get(name, len(template_order)), *name_key(name)))
    return [(name, *(members[name, code] for code in codes))
            for name in ordered]


def chart_metrics(owners, codes, *, overview=False, labels='vertical', always_show_legend=False,
                  clustered=False, process_print=False):
    pitch = max(11, 6 + len(codes)) if overview else max(13, 7 + 2 * len(codes))
    if clustered:
        pitch = max(pitch, 10 + len(codes))
    orientation = label_orientation(owners, labels)
    if orientation == 'horizontal':
        longest = max([1, *(len(row[0]) for row in owners)])
        pitch = max(pitch, 10 + longest * 9)
    label_height = max([4, *(len(row[0]) for row in owners)]) * 11 if orientation == 'vertical' else 26
    width = 74 + pitch * len(owners)
    if process_print:
        width = max(245, 68 + 19 * len(owners), width)
        if orientation == 'vertical':
            longest = max((process_personnel_matrix.font_width(owner[0]) for owner in owners), default=0)
            label_height = max(label_height, ceil(longest * 14) + 12)
        return width, max(244, 121 + label_height)
    if not overview:
        width = max(425, width)
    legend_height = 0
    if len(codes) > 1 or always_show_legend:
        legend_width = sum(process_personnel_matrix.font_width(code) * 9 + 35 for code in codes)
        legend_height = max(ceil(len(codes) / (3 if overview else 4)),
                            ceil(legend_width / max(1, width - 18))) * 17
    height = (121 if overview else 225) + label_height + legend_height
    return width, max(216 if overview else 300, height)


def print_width(right, max_scale=94):
    # Use a conservative 7-pixel digit width to cover the chart, and a wider
    # 8-pixel digit width to bound the physical print width.
    width = 0
    for col in range(1, 16385):
        width += (COLUMN_WIDTHS[col - 1] if col <= len(COLUMN_WIDTHS) else 8) * REPORT_CELL_PT
        if width >= right + 6:
            return get_column_letter(col), max(10, min(max_scale, int(780 / (width * 8 / 7 + 6) * 100)))
    raise ValueError('图表宽度超出 Excel 工作表范围，请缩小筛选范围。')


def category_placement(width, height, *, compact=False):
    col, scale = print_width(width, max_scale=100 if compact else 94)
    if compact:
        row_span = 1 + ceil((height + 4) / WORKSHEET_ROW_PT)
    else:
        row_span = ceil((LEGACY_PRINT_ROW_PT + height + REPORT_GAP) / LEGACY_PRINT_ROW_PT)
    scale = max(10, min(scale, int(PRINT_HEIGHT_PT / (row_span * WORKSHEET_ROW_PT) * 100)))
    return ChartLayout([(1, 0, width, height)], row_span, [], col, scale)


def total_overview_placement(sizes, *, header_height=0, full_width_count=0, paper_gap_pt=PAPER_GAP_PT):
    """Arrange complete charts on landscape A4 with gutters sized at print scale."""
    canvas = max(OVERVIEW_CHART_WIDTH * 2 + 24, *(width for width, _ in sizes))
    height = max(height for _, height in sizes)
    last_column, width_scale = print_width(canvas)
    first_rate = len(sizes) - full_width_count

    def small(index):
        return index < first_rate and sizes[index][0] <= min(OVERVIEW_CHART_WIDTH, half)

    # Leave room for the gutter and round the print area to full rows at each break.
    scale = min(width_scale, int(100 * (PRINT_HEIGHT_PT - paper_gap_pt * 1.2)
                                / (height * min(2, len(sizes)) + header_height + 2 * WORKSHEET_ROW_PT)))
    if scale < 10:
        raise ValueError('完整图表超出 Excel 支持的打印比例，请缩小筛选范围。')
    # Excel normally uses wider columns and shorter rows in the printed range.
    # The horizontal and vertical offsets compensate for those two measurements.
    horizontal_gap = max(1, round(paper_gap_pt * 100 / scale / 1.04))
    vertical_gap = max(1, round(paper_gap_pt * 100 / scale / (13.08 / WORKSHEET_ROW_PT)))
    half = (canvas - horizontal_gap) // 2
    pending = list(range(len(sizes)))
    rows = []
    while pending:
        first = pending.pop(0)
        row = [first]
        if small(first):
            partner = next((index for index in pending if small(index)), None)
            if partner is not None:
                pending.remove(partner)
                row.append(partner)
        rows.append(row)
    target_rows = min(2, len(rows))
    ordered, placements, breaks = [], [], []
    row_offsets = []
    stride = height + vertical_gap
    # Keep one blank row before the break so Excel does not print the previous
    # chart's bottom border along the top clip edge of the following page.
    page_rows = 2 + ceil((target_rows * height + (target_rows - 1) * vertical_gap) / WORKSHEET_ROW_PT)
    for row_index, row in enumerate(rows):
        page, page_row = divmod(row_index, target_rows)
        page_start = page * page_rows
        if page and not page_row:
            breaks.append(page_start)
        row_start, row_offset = divmod(page_row * stride, WORKSHEET_ROW_PT)
        for slot, index in enumerate(row):
            width = half if len(row) == 2 else canvas
            placements.append((page_start + 1 + row_start, slot, width, height))
            row_offsets.append(row_offset)
            ordered.append(index)
    row_span = page_start + 1 + ceil((page_row * stride + height) / WORKSHEET_ROW_PT)
    return ordered, ChartLayout(placements, row_span, breaks, last_column, scale,
                                (0, canvas - half), tuple(row_offsets))


def summary_column_points(archive):
    """Use the measured Windows metric of the supplied DengXian-11 template.

    Unknown fonts retain the conservative existing width so a new template
    cannot silently crop the right side of the fixed chart board.
    """
    try:
        styles = read(archive, 'xl/styles.xml')
        normal = next((node for node in styles.find(tag(X, 'cellStyles'))
                       if node.get('builtinId') == '0'), None)
        identifier = int(normal.get('xfId', '0')) if normal is not None else 0
        font_id = int(styles.find(tag(X, 'cellStyleXfs'))[identifier].get('fontId', '0'))
        font = styles.find(tag(X, 'fonts'))[font_id]
        name = font.find(tag(X, 'name')).get('val', '').strip().casefold()
        size = float(font.find(tag(X, 'sz')).get('val'))
        if name in {'等线', 'dengxian'} and size == 11:
            return REPORT_WIDE_CELL_PT
    except (AttributeError, IndexError, KeyError, TypeError, ValueError):
        pass
    return REPORT_CELL_PT


def personnel_rows(hints, row_count):
    """Balance consecutive chart widths using their actual personnel demands."""
    rows = []
    start = 0
    remaining_width = sum(width for width, _ in hints)
    for remaining_rows in range(row_count, 0, -1):
        cards = len(hints) - start
        least = max(1, cards - (remaining_rows - 1) * PERSONNEL_CHARTS_PER_ROW)
        most = min(PERSONNEL_CHARTS_PER_ROW, cards - remaining_rows + 1)
        widths = [sum(width for width, _ in hints[start:start + count])
                  for count in range(least, most + 1)]
        width, count = min(zip(widths, range(least, most + 1), strict=True),
                           key=lambda item: (abs(item[0] * remaining_rows - remaining_width), -item[1]))
        rows.append(hints[start:start + count])
        remaining_width -= width
        start += count
    return rows


def summary_rectangle_placement(sizes, *, gap_mm=2, column_point_width=REPORT_CELL_PT,
                                leading_count=0, leading_rows=1, title='',
                                section_breaks=(), section_labels=None, personnel_start=None, minimum_width=0):
    """Pack all summary charts into one 297:210 board, with no empty slot.

    Gutters are physical 2 mm on the worksheet. For crowded or long-name reports
    the source board grows to retain its contents; one-page A4 printing scales
    the complete board, so printed gutters and text shrink by the same factor.
    Customized daily reports include their title in this same board. Legacy
    exports retain their existing separate layout.
    """
    if not sizes:
        return [], None
    if not isfinite(gap_mm) or not 0 < gap_mm <= 20:
        raise ValueError('总表图表间距必须为有效的正数。')
    if not isfinite(column_point_width) or column_point_width <= 0:
        raise ValueError('总表打印列宽必须为有效的正数。')
    if any(not isfinite(value) or value <= 0 for size in sizes for value in size):
        raise ValueError('总表图表尺寸必须为有效的正数。')
    if type(leading_count) is not int or not 0 <= leading_count <= len(sizes):
        raise ValueError('摘要图表数量超出当前图板。')
    if leading_rows is not None and (type(leading_rows) is not int or leading_rows < 1):
        raise ValueError('摘要行数必须是正整数。')
    if any(type(value) is not int or not 0 < value < len(sizes) for value in section_breaks):
        raise ValueError('图表分区位置无效。')
    gap = round(gap_mm * 36000)  # OOXML has exactly 36000 EMU per millimetre.
    hints = [(ceil(width * EMU_PER_POINT), ceil(height * EMU_PER_POINT)) for width, height in sizes]
    boundaries = sorted({0, len(sizes), *section_breaks, *([leading_count] if leading_count else [])})
    if len(boundaries) > 4:
        raise ValueError('图板最多分为摘要、人员和细分三个区域。')
    labels = dict(section_labels or {})
    if any(key not in boundaries[:-1] or not isinstance(value, str) or len(value) > 160 for key, value in labels.items()):
        raise ValueError('图板分区标题无效。')
    blocks = [(start, end, labels.get(start, '')) for start, end in zip(boundaries, boundaries[1:])]
    if personnel_start is not None and personnel_start not in boundaries[:-1]:
        raise ValueError('人员图表分区位置无效。')
    options = []
    for start, end, _ in blocks:
        if start == personnel_start:
            options.append(range(ceil((end - start) / PERSONNEL_CHARTS_PER_ROW), end - start + 1))
        elif start == 0 and leading_count:
            count = leading_rows if leading_rows is not None else ceil(leading_count / 3)
            options.append((min(count, end - start),))
        else:
            options.append(range(1, end - start + 1))
    title_height = ((ceil(max(1, len(title) * 20 / ((PRINT_HEIGHT_PT - 1) * 99 / 70 - 16))) * 24 + 8)
                    * EMU_PER_POINT if title else 0)
    heading_height = 22 * EMU_PER_POINT
    best = None
    for row_counts in product(*options):
        block_rows, rows = [], []
        for (start, end, label), count in zip(blocks, row_counts, strict=True):
            is_personnel = start == personnel_start
            if is_personnel:
                current = personnel_rows(hints[start:end], count)
            else:
                quotient, remainder = divmod(end - start, count)
                current, position = [], start
                for row_number in range(count):
                    members = quotient + (row_number < remainder)
                    current.append(hints[position:position + members])
                    position += members
            block_rows.append((label, current, is_personnel))
            rows.extend(current)
        fixed_height = ((title_height + gap if title else 0) +
                        sum(heading_height + gap for label, _, _ in block_rows if label) + gap * (len(rows) - 1))
        required_width = max(sum(width for width, _ in row) + gap * (len(row) - 1) for row in rows)
        required_height = sum(max(height for _, height in row) for row in rows) + fixed_height
        # 297:210 reduces to 99:70. Keep the board ratio exact even after EMU
        # rounding, and use approximately the normal A4 content area when small.
        unit = max(ceil(required_width / 99), ceil(required_height / 70),
                   ceil((PRINT_HEIGHT_PT - 1) * EMU_PER_POINT / 70),
                   ceil(round(minimum_width * EMU_PER_POINT) / 99))
        candidate = (unit, len(rows), tuple(row_counts), block_rows, fixed_height)
        if best is None or candidate[:3] < best[:3]:
            best = candidate
    unit, _, _, block_rows, fixed_height = best
    rows = [row for _, group_rows, _ in block_rows for row in group_rows]
    # Print_Area accepts cell boundaries rather than point coordinates. Expand
    # the whole board to the chosen last column (less half a point for its line),
    # instead of leaving a large unused strip beside an otherwise exact board.
    grid_width = 0
    for column in range(1, 16385):
        grid_width += (COLUMN_WIDTHS[column - 1] if column <= len(COLUMN_WIDTHS) else 8) * column_point_width
        snapped = int((grid_width - .5) * EMU_PER_POINT // 99)
        if snapped >= unit:
            unit = snapped
            last_column = get_column_letter(column)
            break
    else:
        raise ValueError('总表矩形超出 Excel 工作表宽度。')
    board_width, board_height = unit * 99, unit * 70
    minimum_heights = [max(height for _, height in row) for row in rows]
    extra_height, remainder = divmod(board_height - sum(minimum_heights) - fixed_height, len(rows))
    row_extras = [extra_height + (index < remainder) for index in range(len(rows))]
    position = 0
    for _, group_rows, is_personnel in block_rows:
        end = position + len(group_rows)
        if is_personnel and len(group_rows) > 1:
            budget = sum(row_extras[position:end])
            demands = [sum(width for width, _ in row) for row in group_rows]
            total = sum(demands)
            shares = [budget * width // total for width in demands]
            shares[demands.index(max(demands))] += budget - sum(shares)
            row_extras[position:end] = shares
        position = end
    positions, placements, text_boxes, top, row_index = [], [], [], 0, 0
    def text_box(text, height, kind, font):
        text_boxes.append({'text': text, 'kind': kind, 'left': 0, 'top': top / EMU_PER_POINT,
                           'width': board_width / EMU_PER_POINT, 'height': height / EMU_PER_POINT,
                           'font_size': font})
    if title:
        text_box(title, title_height, 'title', 20)
        top += title_height + gap
    for label, current, _ in block_rows:
        if label:
            text_box(label, heading_height, 'section', 12)
            top += heading_height + gap
        for row in current:
            minimum = minimum_heights[row_index]
            height = minimum + row_extras[row_index]
            available = board_width - gap * (len(row) - 1)
            needed = sum(width for width, _ in row)
            widths = [width + (available - needed) * width // needed for width, _ in row]
            widths[-1] += available - sum(widths)
            left = 0
            for width in widths:
                bounds = tuple(value / EMU_PER_POINT for value in (left, top, width, height))
                positions.append(bounds)
                placements.append((0, 0, bounds[2], bounds[3]))
                left += width + gap
            assert left - gap == board_width
            top += height + gap
            row_index += 1
    assert top - gap == board_height
    width, height = board_width / EMU_PER_POINT, board_height / EMU_PER_POINT
    # Excel's print-grid metrics are narrower/shorter than worksheet point
    # geometry. Cover the complete one-cell group before fitting one A4 page.
    print_width = 0
    for column in range(1, 16385):
        print_width += (COLUMN_WIDTHS[column - 1] if column <= len(COLUMN_WIDTHS) else 8) * column_point_width * .95
        if print_width >= width:
            last_column = get_column_letter(column)
            break
    # Custom-height drawing rows are 15 pt in Excel. The former 12.5 pt estimate
    # left extra printed rows and could create an empty continuation page.
    layout = ChartLayout(placements, ceil((height + 2) / WORKSHEET_ROW_PT), [], last_column, 100,
                         point_positions=tuple(positions), fit_one_page=True, point_column_width=column_point_width,
                         text_boxes=tuple(text_boxes))
    return list(range(len(sizes))), layout


def process_board(sizes, title, has_trend, column_point_width, minimum_width=0):
    # Use one row of full-width rate context below the reason plots.
    chart_sizes = [*sizes, (600, 155)] if has_trend else sizes
    _, board = summary_rectangle_placement(chart_sizes, title=title,
        column_point_width=column_point_width, section_breaks=(len(sizes),) if has_trend else (),
        personnel_start=0, minimum_width=minimum_width)
    return board


def board_width(board):
    return max(left + width for left, _, width, _ in board.point_positions)


def process_board_groups(sizes, title, has_trend, column_point_width):
    """Keep more compact groups together until their labels need another page."""
    groups = []
    start = 0
    while start < len(sizes):
        remaining = len(sizes) - start
        expected_pages = ceil(remaining / PROCESS_CHARTS_PER_PAGE)
        end = start + ceil(remaining / expected_pages)
        while end - start > 1:
            board = process_board(sizes[start:end], title, has_trend and start == 0, column_point_width)
            # At this width landscape A4 remains at roughly 80% scale. Preserve
            # the full 14 pt source name and value labels on every reason plot.
            if board_width(board) <= 960:
                break
            end -= 1
        groups.append((start, end))
        start = end
    return groups


def daily_sheet(parts, frame, prototype, index, rows, title, title_style, reason_groups, reason_order,
                *, custom_groups=None, group_ids=None, chart_options=None, rate_slots=(), name_map=None,
                sheet_label=DAILY_SHEET, single_board=False, column_point_width=REPORT_CELL_PT,
                always_show_legend=False, personnel_layout=False, chart_stem='reasonDaily', matrix_settings=None,
                short_reason_labels=False, rate_min_width=0):
    rate_slots = tuple(rate_slots)
    groups = report_groups(rows, reason_groups, reason_order, custom_groups=custom_groups)
    if group_ids is not None:
        wanted = set(group_ids)
        groups = [group for group in groups if group.identifier in wanted]
    captions = reason_labels(code for group in groups for code in group.codes) if short_reason_labels else {}
    tables = []
    used = set(RESERVED_SHEETS)
    for group in groups:
        configured = chart_options if chart_options is not None else ({} if custom_groups is not None else None)
        name = (name_map or {}).get(group.identifier) or sheet_name(group.label, used)
        options = chart_configuration(configured, group.identifier, name)
        owners = rank_members(group.records, group.codes, sort=options['sort'], series_values=group.series,
                              quantity_sum=group.quantity_sum)
        tables.append((name if configured is not None else group.label, group.codes, owners, options))
    matrix = None
    if matrix_settings:
        day, unit, formats = matrix_settings
        matrix_name, codes, owners, options = tables[0]
        matrix = process_personnel_matrix.PersonnelMatrix(
            matrix_name, day, unit, owners, tuple(captions.get(code, code) for code in codes), formats, COLUMN_WIDTHS)
        group = groups[0]
        records_by_reason = defaultdict(list)
        for record, reason in zip(group.records, group.series, strict=True):
            records_by_reason[reason].append(record)
        tables = []
        for reason in codes:
            matched = records_by_reason[reason]
            ranked = rank_members(matched, (reason,), sort=options['sort'],
                                  series_values=(reason,) * len(matched), quantity_sum=group.quantity_sum)
            page_size = 28
            num_parts = ceil(len(ranked) / page_size)
            display_label = captions.get(reason, reason)
            for number, start in enumerate(range(0, len(ranked), page_size), 1):
                caption = f'{display_label}（{number}/{num_parts}）' if num_parts > 1 else display_label
                tables.append((caption, (reason,), ranked[start:start + page_size], options))
        always_show_legend = False
    tables = [(label, tuple(captions.get(code, code) for code in codes), owners, options)
              for label, codes, owners, options in tables]
    sizes = [chart_metrics(owners, codes, overview=True, labels=options['labels'],
                           always_show_legend=always_show_legend,
                           clustered=personnel_layout and options['type'] == 'column',
                           process_print=bool(matrix))
             for _, codes, owners, options in tables]
    gap = CUSTOM_PAPER_GAP_PT if chart_options is not None or custom_groups is not None else PAPER_GAP_PT
    extra_chart_pages = []
    plot_heights = []
    if matrix:
        bound_title = f'{title} · 图表 {len(sizes)}/{len(sizes)}'
        groups_on_paper = process_board_groups(sizes, bound_title, bool(rate_slots), column_point_width)
        page_count = len(groups_on_paper)
        order, pages = [], []
        # Excel fits disconnected print areas using one scale for the sheet.
        # Share the width across chart pages to avoid a narrower last board.
        common_width = max(board_width(process_board(sizes[start:end], bound_title,
                                                      bool(rate_slots) and start == 0, column_point_width))
                           for start, end in groups_on_paper) if page_count > 1 else 0
        for page_number, (start, end) in enumerate(groups_on_paper, 1):
            page_title = f'{title} · 图表 {page_number}/{page_count}' if page_count > 1 else title
            show_rate = bool(rate_slots) and start == 0
            page = process_board(sizes[start:end], page_title, show_rate, column_point_width,
                                 max(common_width, rate_min_width))
            plot_heights.extend(height for _, _, _, height in page.placements[:end - start])
            order.extend(range(start, end))
            if show_rate:
                order.append(len(tables))
            pages.append(page)
        layout, *extra_chart_pages = pages
    else:
        sizes.extend((600, 215) for _ in rate_slots)
        if sizes and single_board:
            split = (len(tables),) if personnel_layout and tables and rate_slots else ()
            order, layout = summary_rectangle_placement(sizes, title=title, column_point_width=column_point_width,
                                                        section_breaks=split, minimum_width=rate_min_width,
                                                        personnel_start=0 if personnel_layout and tables else None)
        else:
            order, layout = total_overview_placement(sizes, header_height=DAILY_TITLE_HEIGHT,
                                                   full_width_count=len(rate_slots), paper_gap_pt=gap) if sizes else ([], None)
    if layout and len(layout.breaks) >= 1027:
        raise ValueError('每日装管失效人员超过 Excel 的分页上限，请缩小筛选范围。')
    charts = []
    if layout:
        first_count = layout.row_span + 5 + sum(page.row_span + 1 for page in extra_chart_pages)
        first_count += matrix.end if matrix else 0
        for number, (label, codes, owners, options) in enumerate(tables, 1):
            part = f'xl/charts/{chart_stem}{number}.xml'
            parts[part] = reason_chart(prototype, label, sheet_label, first_count - 1, first_count, owners, codes,
                                       chart_type=options['type'], labels=options['labels'],
                                       always_show_legend=always_show_legend, process_print=bool(matrix),
                                       process_height=plot_heights[number - 1] if matrix else 0)
            charts.append(part)
            first_count += len(owners) + 2
    for slot in rate_slots:
        parts[slot] = b''
        charts.append(slot)
    return write_sheet(parts, frame, index, sheet_label, (), [charts[index] for index in order],
                       layout=layout, title=title, title_style=title_style,
                       chart_tables=[(owners, codes) for _, codes, owners, _ in tables], matrix=matrix,
                       extra_chart_pages=extra_chart_pages)


def reference_pivot(archive):
    # Match the template's actual axes and Count(数量) aggregate, not just its file name.
    for path in archive.namelist():
        if not re.fullmatch(r'xl/pivotTables/[^/]+\.xml', path):
            continue
        table = read(archive, path)
        axes = [[item.get('x') for item in table.findall(f'{tag(X, axis)}/{tag(X, "field")}')]
                for axis in ('rowFields', 'colFields')]
        fields = table.findall(f'{tag(X, "dataFields")}/{tag(X, "dataField")}')
        if axes == [[str(OWNER)], [str(REASON)]] and len(fields) == 1 and (
                fields[0].get('fld'), fields[0].get('subtotal')) == (str(QUANTITY), 'count'):
            return path
    return None


def reference_chart_profiles(archive, template):
    profiles = {}
    for path in template.charts.values():
        try:
            name, _, series = chart_source(archive, path)
        except (TypeError, ValueError):
            continue
        label_path = '/'.join(tag(C, key) for key in ('tx', 'strRef', 'strCache', 'pt', 'v'))
        names_path = '/'.join(tag(C, key) for key in ('cat', 'strRef', 'strCache', 'pt', 'v'))
        codes = frozenset(display(item.findtext(label_path)) for item in series)
        if '' in codes or len(codes) != len(series):
            continue
        order = {item.text: i for i, item in enumerate(series[0].findall(names_path))}
        chart = clean(read(archive, path))
        title = ''.join(item.text or '' for item in chart.findall(f'{tag(C, "chart")}/{tag(C, "title")}//{tag(A, "t")}'))
        profiles[codes] = (name, title, order)
    return profiles


def adaptive_groups(parts, frame, prototype, rows, reason_groups, reason_order, rate_slots=(),
                    sheet_reasons=None, *, archive=None, pivot_prototype=None, profiles=None,
                    custom_groups=None, chart_options=None, name_map=None, extra_headers=(),
                    leading_rate_slots=(), leading_rows=2, rate_section_label='细分不良率',
                    personnel_layout=False, detail_styles, owner_total_heading=None, reserved_names=(),
                    compact_details=False, short_reason_labels=False):
    rate_slots = tuple(rate_slots)
    leading_rate_slots = tuple(leading_rate_slots)
    categories = report_groups(rows, reason_groups, reason_order, sheet_reasons, custom_groups)
    if sheet_reasons is not None and not categories:
        raise ValueError('当前筛选没有命中所选的分表原因，请修改日报配置或筛选条件。')
    captions = reason_labels(code for category in categories for code in category.codes) if short_reason_labels else {}
    used = {*RESERVED_SHEETS, *reserved_names}
    sheets, counts_by_sheet, overview, sizes = [], {}, [], []
    for index, group in enumerate(categories, 2):
        label, codes, records = group.label, group.codes, group.records
        name = sheet_name(label, used)
        if name_map is not None:
            name_map[group.identifier] = name
        template_name, template_title, template_order = (profiles or {}).get(frozenset(codes), ('', '', {}))
        configured = chart_options if chart_options is not None else ({} if custom_groups is not None else None)
        options = chart_configuration(configured, group.identifier, name)
        owners = rank_members(records, codes, template_order, sort=options['sort'],
                              series_values=group.series, quantity_sum=group.quantity_sum)
        title = name if configured is not None else (template_title if name == template_name and template_title else name)
        chart_codes = tuple(captions.get(code, code) for code in codes)
        width, height = chart_metrics(owners, chart_codes, labels=options['labels'])
        layout = category_placement(width, height, compact=personnel_layout)
        first_count = len(records) + layout.row_span + 7
        part = f'xl/charts/reasonSheet{index}Chart1.xml'
        parts[part] = reason_chart(prototype, title, name, first_count - 1, first_count, owners, chart_codes,
                                   chart_type=options['type'], labels=options['labels'],
                                   first_value_column=3 if owner_total_heading is not None else 2)
        counts_by_sheet[name] = len(records)
        pivot = None
        if pivot_prototype and any(display(record[REASON]) for record in records):
            owner_counts = Counter()
            reason_variants = defaultdict(dict)
            for record in records:
                owner_counts[owner_key(record)] += int(record[QUANTITY] not in (None, ''))
                reason_variants[display(record[REASON])][record[REASON]] = None
            if configured is not None:
                owner_ranks = {owner[0]: rank for rank, owner in enumerate(owners)}
                owner_order = sorted(owner_counts, key=lambda owner: owner_ranks[owner or '（空白）'])
            else:
                owner_order = sorted(owner_counts, key=lambda owner: (-owner_counts[owner], (owner or '').casefold()))
            raw_codes = tuple(value for variants in reason_variants.values() for value in variants)
            category = Category(name, '', '', {}, '',
                f'xl/pivotTables/reasonPivot{index}.xml', f'xl/pivotCache/reasonCache{index}.xml',
                f'xl/pivotCache/reasonRecords{index}.xml', 0, raw_codes, {})
            start = first_count + len(owners) + 2
            shown = write_pivot(parts, archive, index, category, records, owner_order, start,
                                prototype=pivot_prototype)
            pivot = category.pivot, start, owner_order, shown
        sheets.append(write_sheet(parts, frame, index, name, records, [part],
                                  chart_tables=[(owners, chart_codes)], layout=layout, pivot=pivot,
                                  extra_headers=extra_headers, detail_styles=detail_styles,
                                  owner_total_heading=owner_total_heading, compact_details=compact_details))
        overview_part = f'xl/charts/reasonOverview{len(overview) + 1}.xml'
        parts[overview_part] = parts[part]
        overview.append(overview_part)
        sizes.append(chart_metrics(owners, chart_codes, overview=True, labels=options['labels'],
                                   clustered=personnel_layout and options['type'] == 'column'))
    for slot in rate_slots:
        parts[slot] = b''
    total_charts = [*overview, *rate_slots]
    total_sizes = [*sizes, *((600, 215) for _ in rate_slots)]
    overview_layout = None
    if total_charts:
        gap = CUSTOM_PAPER_GAP_PT if chart_options is not None or custom_groups is not None else PAPER_GAP_PT
        if custom_groups is not None:
            if len(set(leading_rate_slots)) != len(leading_rate_slots) or set(leading_rate_slots) - set(rate_slots):
                raise ValueError('总表摘要图槽必须对应不重复的现有不良率图。')
            remaining_rates = [slot for slot in rate_slots if slot not in leading_rate_slots]
            total_charts = [*leading_rate_slots, *overview, *remaining_rates]
            total_sizes = [*((420, 215) for _ in leading_rate_slots), *sizes,
                           *((600, 215) for _ in remaining_rates)]
            boundaries, labels = [], {}
            if leading_rate_slots:
                labels[0] = '关键不良率'
            if overview:
                position = len(leading_rate_slots)
                if position:
                    boundaries.append(position)
                labels[position] = '责任人员不良分布'
            if remaining_rates:
                position = len(leading_rate_slots) + len(overview)
                if position:
                    boundaries.append(position)
                labels[position] = rate_section_label
            ordered, overview_layout = summary_rectangle_placement(
                total_sizes, column_point_width=summary_column_points(archive),
                leading_count=len(leading_rate_slots), leading_rows=leading_rows,
                section_breaks=boundaries, section_labels=labels,
                personnel_start=len(leading_rate_slots) if personnel_layout and overview else None)
        else:
            ordered, overview_layout = total_overview_placement(total_sizes, full_width_count=len(rate_slots),
                                                               paper_gap_pt=gap)
        total_charts = [total_charts[index] for index in ordered]
    if overview_layout and len(overview_layout.breaks) >= 1027:
        raise ValueError('总表超过 Excel 的分页上限，请缩小筛选范围。')
    sheets.insert(0, write_sheet(parts, frame, 1, '总表', rows, total_charts, layout=overview_layout,
                                 extra_headers=extra_headers, detail_styles=detail_styles,
                                 compact_details=compact_details))
    if overview and not pivot_prototype and custom_groups is None:
        order, dashboard_layout = total_overview_placement(sizes, paper_gap_pt=gap)
        dashboard = []
        for index, position in enumerate(order, 1):
            copy = f'xl/charts/reasonDashboard{index}.xml'
            parts[copy] = parts[overview[position]]
            dashboard.append(copy)
        sheets.insert(1, write_sheet(parts, frame, len(categories) + 2, '责任人图表', (), dashboard,
                                     layout=dashboard_layout))
    return sheets, counts_by_sheet, overview, 1 + len(overview_layout.breaks) if overview_layout else 0


def chart_resources(archive, template):
    prototype = clean(read(archive, next(iter(template.charts.values()))))
    drawing = clean(read(archive, template.drawing))
    rid = next(iter(template.charts))
    for candidate in drawing.iter(tag(D, 'graphicFrame')):
        link = candidate.find(f'.//{tag(C, "chart")}')
        if link is not None and link.get(tag(R, 'id')) == rid:
            return prototype, candidate
    raise ValueError('总表找不到柱形图形状。')


def build_daily_a4(archive, template, groups, title):
    prototype, frame = chart_resources(archive, template)
    styles = clean(read(archive, 'xl/styles.xml'))
    title_style = daily_heading_style(styles)
    parts = {'xl/styles.xml': xml(styles)}
    sheet = daily_sheet(parts, frame, prototype, 1, (), title, title_style, (), (),
                        custom_groups=groups, chart_options={'default': {'labels': 'vertical'}},
                        sheet_label=CUSTOM_DAILY_SHEET, single_board=True,
                        column_point_width=summary_column_points(archive), always_show_legend=True,
                        personnel_layout=True, short_reason_labels=True)
    return finish_workbook(archive, parts, [sheet], {}, ())[0]


def build(archive, template, rows, reason_order=(), *, reason_groups=(), daily_rows=None,
          daily_title='', daily_reason_groups=None, rate_slots=(), sheet_reasons=None,
          chart_options=None, custom_groups=None, daily_custom_groups=None, daily_group_ids=None,
          daily_rate_slots=(), extra_headers=(), leading_rate_slots=(), leading_rows=2,
          daily_process_groups=None, decision_summary=None, rate_section_label='细分不良率',
          personnel_layout=False, process_rates=None, process_report_day=None, process_report_unit=None,
          daily_comparison=None, owner_totals=False, process_sheet_groups=None, short_reason_labels=False,
          process_overview_slots=None):
    prototype, frame = chart_resources(archive, template)
    parts = {}
    styles = clean(read(archive, 'xl/styles.xml'))
    bordered = detail_border_formats(styles)
    detail_styles = bordered('2'), bordered()
    owner_total_heading = owner_table_heading_style(styles) if owner_totals else None
    pivot_prototype = reference_pivot(archive)
    compact_details = personnel_layout and custom_groups is not None and pivot_prototype is None
    wrapped_detail_styles = wrap_detail_styles(styles, detail_styles)
    category_names = {}
    reserved = set(RESERVED_SHEETS)
    period_label = (daily_comparison or {}).get('period_label', '')
    if period_label:
        reserved.add(period_label + '工序失效人员')
    for group in process_sheet_groups or daily_process_groups or ():
        sheet_name(f"工序-{group['process']}", reserved)
    if process_overview_slots:
        reserved.update(f'工序-{name}' for name in process_overview_slots)
    sheets, counts_by_sheet, overview, page_count = adaptive_groups(
        parts, frame, prototype, rows, reason_groups, reason_order, rate_slots, sheet_reasons,
        archive=archive, pivot_prototype=pivot_prototype, profiles=reference_chart_profiles(archive, template),
        custom_groups=custom_groups, chart_options=chart_options, name_map=category_names,
        extra_headers=extra_headers, leading_rate_slots=leading_rate_slots, leading_rows=leading_rows,
        rate_section_label=rate_section_label, personnel_layout=personnel_layout,
        detail_styles=wrapped_detail_styles if compact_details else detail_styles,
        owner_total_heading=owner_total_heading, reserved_names=reserved, compact_details=compact_details,
        short_reason_labels=short_reason_labels)
    if decision_summary is not None:
        sheets.append(write_decision_summary(parts, decision_summary, wrapped_detail_styles,
                                             short_reason_labels=short_reason_labels))
    if daily_rows is not None or daily_process_groups is not None:
        index = len(sheets) + 1
        title_style = daily_heading_style(styles)
        groups = reason_groups if daily_reason_groups is None else daily_reason_groups
        process_report = daily_process_groups is not None
        custom_mode = custom_groups is not None or daily_custom_groups is not None or process_report
        daily_name = CUSTOM_DAILY_SHEET if custom_mode else DAILY_SHEET
        if period_label:
            daily_name = period_label + '工序失效人员'
        daily = daily_sheet(parts, frame, prototype, index, daily_rows or (), daily_title or daily_name,
                            title_style, groups, reason_order,
                            custom_groups=daily_process_groups if process_report else daily_custom_groups,
                            group_ids=None if process_report else daily_group_ids,
                            chart_options={'default': {'labels': 'vertical'}} if process_report else chart_options,
                            rate_slots=daily_rate_slots, name_map=None if process_report else category_names,
                            sheet_label=daily_name, single_board=custom_mode,
                            column_point_width=summary_column_points(archive), always_show_legend=process_report,
                            personnel_layout=personnel_layout, short_reason_labels=short_reason_labels)
        sheets.insert(1 if pivot_prototype or custom_mode else min(2, len(sheets)), daily)
    parts['xl/styles.xml'] = xml(styles)
    if process_sheet_groups or process_rates:
        process_sheets = individual_process_sheets(parts, frame, prototype, len(sheets) + 1,
            title_style, process_sheet_groups or daily_process_groups, process_rates or {},
            process_report_day, process_report_unit,
            summary_column_points(archive), {name.casefold() for name, _, _ in sheets}, daily_comparison,
            short_reason_labels=short_reason_labels, overview_slots=process_overview_slots)
        sheets[2:2] = process_sheets
    if daily_comparison:
        sheets.insert(2, process_daily_print.write_all_staff(
            parts, daily_comparison, process_personnel_matrix.styles(parts)))
    return (*finish_workbook(archive, parts, sheets, counts_by_sheet, overview), page_count)


def individual_process_sheets(parts, frame, prototype, first_index, title_style, groups, rates,
                              day, unit, column_width, used_names, comparison, *, short_reason_labels=False, overview_slots=None):
    from . import process_sheet_merge, rate_report

    formats = {role: str(style) for role, style in
               rate_report.styles(parts, grouped=True, date_format=rate_report.COMPACT_DATE_FORMAT).items()}
    matrix_formats = process_personnel_matrix.styles(parts)
    span = comparison['spans'][0] if comparison and comparison.get('spans') else None
    matrix_settings = (span or day, unit, matrix_formats)
    sheets = []
    groups = list(groups or ())
    names = {group['process'] for group in groups}
    for process in (overview_slots or {}):
        if process not in names:
            groups.append({'id': process, 'name': process, 'process': process, 'records': [], 'series': []})
    for index, group in enumerate(groups, first_index):
        process = group['process']
        label = sheet_name(f'工序-{process}', used_names)
        title = (f'{span[0]} 至 {span[1]}' if span else f'{day.month}月{day.day}日') + f' {process}失效人员'
        rate = rates.get(process)
        rate_chart = f'xl/charts/processRate{index}.xml'
        entry = daily_sheet(parts, frame, prototype, index, (), title, title_style, (), (),
            custom_groups=[group], chart_options={'default': {'labels': 'vertical'}},
            rate_slots=[rate_chart] if rate is not None else (), name_map={group['id']: process}, sheet_label=label,
            single_board=True, column_point_width=column_width, always_show_legend=True,
            personnel_layout=True, chart_stem=f'reasonDailyProcess{index}Chart',
            matrix_settings=matrix_settings if group['records'] else None,
            # Allow for the value axis and a horizontal five-character date at each tick.
            rate_min_width=(62 + 29 * len(rate['days'])) if rate else 0,
            short_reason_labels=short_reason_labels)
        if rate is not None:
            rate_report.write_process_rate(parts, entry, process, rate, rate_chart, formats)
            if overview_slots and process in overview_slots:
                parts[overview_slots[process]] = parts[rate_chart]
        if comparison and process in comparison['processes']:
            brief = {}
            scope = comparison['processes'][process]
            _, part, area = process_daily_print.write_brief(
                brief, comparison, label, process, scope, entry[1], matrix_formats)
            entry = process_sheet_merge.add_comparison(parts, entry, brief[part], area, matrix_formats['total'])
        sheets.append(entry)
    return sheets


def write_decision_summary(parts, summary, detail_styles, *, short_reason_labels=False):
    """Add responsibility and raw-reason quantities with a separate record count."""
    part = 'xl/worksheets/reportReasonSummary.xml'
    sheet = ET.Element(tag(X, 'worksheet'))
    last = len(summary) + 1
    add(add(sheet, X, 'sheetPr'), X, 'pageSetUpPr', fitToPage='1')
    add(sheet, X, 'dimension', ref=f'A1:D{last}')
    view = add(add(sheet, X, 'sheetViews'), X, 'sheetView', workbookViewId=0, showGridLines='0')
    add(view, X, 'pane', ySplit=1, topLeftCell='A2', activePane='bottomLeft', state='frozen')
    add(view, X, 'selection', pane='bottomLeft', activeCell='A2', sqref='A2')
    if short_reason_labels:
        captions = reason_labels(row[1] for row in summary)
        summary = [(process, captions[reason], quantity, count) for process, reason, quantity, count in summary]
    widths = (
        process_daily_print.text_column((row[0] for row in summary), 15, 29),
        process_daily_print.text_column((row[1] for row in summary), 24, 47),
        13, 13,
    )
    cols = add(sheet, X, 'cols')
    for index, width in enumerate(widths, 1):
        add(cols, X, 'col', min=index, max=index, width=width, customWidth='1')
    data = add(sheet, X, 'sheetData')
    header_style, body_style = detail_styles
    write_row(data, 1, ('责任工序', '判定原因（不良原因）', '不良数量', '记录条数'), (header_style,) * 4, '22')
    for index, row in enumerate(summary, 2):
        height = max(process_daily_print.wrapped_height(value, width) for value, width in zip(row, widths))
        write_row(data, index, row, (body_style,) * 4, str(height))
    add(sheet, X, 'autoFilter', ref=f'A1:D{last}')
    return process_daily_print.finish_sheet(parts, sheet, part, '判定原因汇总', 4, last, (), fit_one=False)


def owner_table_heading_style(styles):
    formats = styles.find(tag(X, 'cellXfs'))
    heading = deepcopy(formats[2])
    alignment = heading.find(tag(X, 'alignment'))
    if alignment is None:
        alignment = add(heading, X, 'alignment')
    heading.set('applyAlignment', '1')
    alignment.attrib.update(wrapText='1', vertical='center')
    style = str(len(formats))
    formats.append(heading)
    formats.set('count', str(len(formats)))
    return style


def daily_heading_style(styles):
    fonts = styles.find(tag(X, 'fonts'))
    font = add(fonts, X, 'font')
    add(font, X, 'b')
    add(font, X, 'sz', val='20')
    add(font, X, 'name', val='等线')
    fonts.set('count', str(len(fonts)))
    formats = styles.find(tag(X, 'cellXfs'))
    heading = add(formats, X, 'xf', numFmtId='0', fontId=len(fonts) - 1, fillId='0', borderId='0',
                  xfId='0', applyFont='1', applyAlignment='1')
    add(heading, X, 'alignment', horizontal='center', vertical='center')
    formats.set('count', str(len(formats)))
    return str(len(formats) - 1)


def finish_workbook(archive, parts, sheets, counts_by_sheet, overview):
    workbook = ET.Element(tag(X, 'workbook'))
    add(add(workbook, X, 'bookViews'), X, 'workbookView', activeTab='0')
    workbook_sheets = add(workbook, X, 'sheets')
    rels = [(1, 'theme', 'theme/theme1.xml'), (2, 'styles', 'styles.xml')]
    for index, (name, part, _) in enumerate(sheets, 1):
        rid = f'rId{index + 2}'
        add(workbook_sheets, X, 'sheet', name=name, sheetId=index).set(tag(R, 'id'), rid)
        rels.append((rid, 'worksheet', rel_target('xl/workbook.xml', part)))
    print_areas = [(index, area) for index, (_, _, area) in enumerate(sheets) if area]
    if print_areas:
        defined = add(workbook, X, 'definedNames')
        for index, area in print_areas:
            add(defined, X, 'definedName', name='_xlnm.Print_Area', localSheetId=index).text = area
    caches = [path for path in parts if re.fullmatch(r'xl/pivotCache/reasonCache[0-9]+\.xml', path)]
    if caches:
        pivot_caches = add(workbook, X, 'pivotCaches')
        for path in caches:
            cache_id = path.removeprefix('xl/pivotCache/reasonCache').removesuffix('.xml')
            rid = f'rId{len(rels) + 1}'
            add(pivot_caches, X, 'pivotCache', cacheId=cache_id).set(tag(R, 'id'), rid)
            rels.append((rid, 'pivotCacheDefinition', rel_target('xl/workbook.xml', path)))
    parts['xl/workbook.xml'] = xml(workbook)
    parts['xl/_rels/workbook.xml.rels'] = relationships(rels)
    for part in ('xl/theme/theme1.xml', 'xl/styles.xml'):
        if part not in parts:
            parts[part] = archive.read(part)
    parts['_rels/.rels'] = relationships([(1, 'officeDocument', 'xl/workbook.xml')])
    types = read(archive, '[Content_Types].xml')
    for node in list(types):
        if node.tag.endswith('}Override') and node.get('PartName').lstrip('/') not in parts:
            types.remove(node)
    for paths, kind in (([item[1] for item in sheets], 'spreadsheetml.worksheet'),
                        ([path for path in parts if path.startswith('xl/charts/')], 'drawingml.chart'),
                        ([path for path in parts if path.startswith('xl/drawings/reasonSheet')], 'drawing'),
                        ([path for path in parts if path.startswith('xl/pivotTables/reasonPivot')], 'spreadsheetml.pivotTable'),
                        (caches, 'spreadsheetml.pivotCacheDefinition'),
                        ([path for path in parts if path.startswith('xl/pivotCache/reasonRecords')], 'spreadsheetml.pivotCacheRecords')):
        for path in paths:
            add(types, CONTENT_TYPES, 'Override', PartName='/' + path,
                ContentType=f'application/vnd.openxmlformats-officedocument.{kind}+xml')
    parts['[Content_Types].xml'] = xml(types)
    output = BytesIO()
    with ZipFile(output, 'w', ZIP_DEFLATED, compresslevel=4) as report:
        for part, content in parts.items():
            report.writestr(part, content)
    return output.getvalue(), counts_by_sheet, [item[0] for item in sheets], len(overview)

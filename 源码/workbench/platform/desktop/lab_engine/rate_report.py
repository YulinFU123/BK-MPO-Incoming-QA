"""Append native rate reports without rewriting existing XLSX charts.

Inputs are already scoped and calculated by the analysis engine.  This module
checks that valid rates agree with their numerator/denominator; it never fills
an unavailable rate with zero or silently substitutes a production total.
"""

from copy import deepcopy
from datetime import date
from io import BytesIO
import math
import re
from unicodedata import east_asian_width
from xml.etree import ElementTree as ET
from xml.sax.saxutils import quoteattr
from zipfile import ZIP_DEFLATED, ZipFile

from openpyxl.utils import column_index_from_string, get_column_letter

from . import original_report as native
from .daily_display import reason_labels

X, R, P, C, D, A = native.X, native.R, native.P, native.C, native.D, native.A
T = 'http://schemas.openxmlformats.org/package/2006/content-types'
MAX_POINTS = 3660
POINTS_PER_PAGE = 14
PAGE_ROWS = 40
SHEET_NAME = '不良率趋势'
TEMPLATE_SHEET = '不良率'
DAILY_PERSONNEL_SHEET = '每日装管失效人员'
TEMPLATE_DAYS_PER_PAGE = 10
TEMPLATE_DATE_FORMAT = 'yyyy-mm-dd'
COMPACT_DATE_FORMAT = 'm"月"d"日"'
GROUPED_SHORT_DATE_FORMAT = 'm/d'
TEMPLATE_PRINT_WIDTH = 780
TEMPLATE_PRINT_HEIGHT = 530
TEMPLATE_CHART_HEIGHT = 145
GROUPED_DATES_PER_BLOCK = 7
GROUPED_DATES_PER_CHART = 14
GROUPED_COMPACT_DATES = 3
GROUPED_ROW_HEIGHT = 13.5
GROUPED_GAP_HEIGHT = 4.5
GROUPED_GUTTER_WIDTH = 1
GROUPED_CHART_COLUMN_WIDTH = 8.43


def package_xml(node, namespace):
    # Use the canonical default namespace in OPC package metadata.
    prefix = '{' + namespace + '}'
    root = ET.Element(node.tag.removeprefix(prefix), {**node.attrib, 'xmlns': namespace})
    for child in node:
        ET.SubElement(root, child.tag.removeprefix(prefix), child.attrib)
    return native.xml(root)


def text(value, limit=2000):
    result = '' if value is None else str(value)
    if len(result) > limit:
        raise ValueError('不良率报表说明过长，请缩短标题或筛选说明。')
    return result


def number(value, field, nullable=True):
    if value is None and nullable:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise ValueError(f'不良率报表的{field}必须为有效的非负数。')
    return value


def normalized(report):
    if not isinstance(report, dict):
        raise ValueError('不良率报表配置无效。')
    raw = report.get('trend', report.get('points'))
    if not isinstance(raw, list) or not raw or len(raw) > MAX_POINTS:
        raise ValueError(f'不良率趋势需要 1 至 {MAX_POINTS} 个有效时间点。')
    points = []
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError('不良率趋势数据格式无效。')
        qty = number(item.get('quantity', item.get('numerator')), '不良数量')
        production = number(item.get('production', item.get('denominator')), '产量')
        rate = number(item.get('rate'), '不良率')
        reason = text(item.get('rateReason', item.get('reason', '')))
        # Missing coverage and the engine's rejection reason are authoritative.
        if rate is not None:
            if qty is None or not production or reason:
                raise ValueError('不良率与有效产量或统计状态不一致，请重新核对产量绑定。')
            if not math.isclose(rate, qty / production, rel_tol=1e-9, abs_tol=1e-12):
                raise ValueError('不良率与不良数量÷产量不一致，请重新分析后导出。')
        if rate is None and not reason:
            reason = ('缺少不良数据' if qty is None else
                      '没有匹配产量' if production is None else
                      '产量为零，不能计算不良率' if production == 0 else '当前口径不能计算不良率')
        label = text(item.get('label') or item.get('start') or item.get('date'), 120)
        if not label:
            raise ValueError('不良率趋势缺少时间标签。')
        start, end = text(item.get('start', label), 120), text(item.get('end', label), 120)
        points.append({'label': label, 'start': start, 'end': end, 'quantity': qty,
                       'production': production, 'rate': rate, 'reason': reason})
    good = [point for point in points if point['rate'] is not None]
    complete = len(good) == len(points)
    qty = sum(point['quantity'] or 0 for point in points)
    production = sum(point['production'] or 0 for point in points)
    overall = qty / production if complete and production > 0 else None
    return points, {'points': len(points), 'validPoints': len(good), 'overallRate': overall,
                    'quantity': qty, 'production': production, 'complete': complete}


def unique_part(parts, folder, stem, suffix='.xml'):
    index = 1
    while f'{folder}/{stem}{index}{suffix}' in parts:
        index += 1
    return f'{folder}/{stem}{index}{suffix}'


def styles(parts, *, template=False, date_format=TEMPLATE_DATE_FORMAT, grouped=False, rate_format='0.00%',
           wrap_text=False, number_format=3):
    """Append formats; every existing format and index stays unchanged."""
    original = parts['xl/styles.xml']
    root = ET.fromstring(original)
    fonts = root.find(native.tag(X, 'fonts'))
    fills = root.find(native.tag(X, 'fills'))
    xfs = root.find(native.tag(X, 'cellXfs'))
    if fonts is None or fills is None or xfs is None or not len(xfs):
        raise ValueError('原表缺少可用于不良率页的样式。')
    font_ids = {}
    definitions = ([('normal', 'Aptos', 11, False), ('group', 'Microsoft YaHei', 18, False)]
                   if grouped else [('normal', 'Microsoft YaHei', 10, False),
                                    ('title', 'Microsoft YaHei', 17, True),
                                    ('heading', 'Microsoft YaHei', 10, True)])
    for role, name, size, bold in definitions:
        font_ids[role] = len(fonts)
        node = native.add(fonts, X, 'font')
        native.add(node, X, 'sz', val=size)
        if bold:
            native.add(node, X, 'b')
        native.add(node, X, 'color', rgb='FF000000' if grouped else 'FF111111')
        native.add(node, X, 'name', val=name)
    fonts.set('count', str(len(fonts)))
    fill_id = len(fills)
    pattern = native.add(native.add(fills, X, 'fill'), X, 'patternFill', patternType='solid')
    native.add(pattern, X, 'fgColor', rgb='FF9BC2E6' if grouped else 'FFE9ECEF')
    native.add(pattern, X, 'bgColor', indexed='64')
    fills.set('count', str(len(fills)))
    style_definitions = [
        ('text', 'normal', 0, 0, 'left'), ('number', 'normal', number_format, 0, 'right'),
        ('rate', 'normal', 10, 0, 'right'), ('title', 'title', 0, 0, 'left'),
        ('heading', 'heading', 0, fill_id, 'left'), ('note', 'normal', 0, 0, 'left'),
    ]
    rate_format_id = 10
    if template or grouped:
        num_fmts = root.find(native.tag(X, 'numFmts'))
        if num_fmts is None:
            num_fmts = ET.Element(native.tag(X, 'numFmts'))
            root.insert(0, num_fmts)
        date_format_id = max((int(node.get('numFmtId')) for node in num_fmts), default=163) + 1
        native.add(num_fmts, X, 'numFmt', numFmtId=date_format_id, formatCode=date_format)
        if grouped and rate_format != '0.00%':
            rate_format_id = date_format_id + 1
            native.add(num_fmts, X, 'numFmt', numFmtId=rate_format_id, formatCode=rate_format)
        num_fmts.set('count', str(len(num_fmts)))
        if template and not grouped:
            input_fill_id = len(fills)
            input_fill = native.add(native.add(fills, X, 'fill'), X, 'patternFill', patternType='solid')
            native.add(input_fill, X, 'fgColor', rgb='FFF0F5FD')
            native.add(input_fill, X, 'bgColor', indexed='64')
            fills.set('count', str(len(fills)))
            style_definitions.extend([
                ('date', 'heading', date_format_id, fill_id, 'center'),
                ('input', 'normal', 3, input_fill_id, 'right'),
                ('key_rate', 'heading', 10, fill_id, 'right'),
                ('keywords', 'normal', 0, 0, 'left'),
            ])
    border_id = 0
    if grouped:
        borders = root.find(native.tag(X, 'borders'))
        if borders is None:
            raise ValueError('原表缺少可用于不良率页的边框定义。')
        border_id = len(borders)
        border = native.add(borders, X, 'border')
        for side in ('left', 'right', 'top', 'bottom'):
            native.add(native.add(border, X, side, style='thin'), X, 'color', rgb='FF000000')
        native.add(border, X, 'diagonal')
        borders.set('count', str(len(borders)))
        style_definitions = [
            ('heading', 'normal', 0, fill_id, 'left'),
            ('date', 'normal', date_format_id, fill_id, 'center'),
            ('text', 'normal', 0, 0, 'left'),
            ('number', 'normal', 0, 0, 'right'),
            ('key_rate', 'normal', rate_format_id, 0, 'right'),
            ('reason', 'normal', 0, 0, 'left'),
            ('keywords', 'normal', 0, 0, 'left'),
            ('group', 'group', 0, fill_id, 'center'),
            ('rate', 'normal', rate_format_id, 0, 'right'),
            ('note', 'normal', 0, 0, 'left'),
        ]
    result = {}
    for role, font, fmt, fill, align in style_definitions:
        result[role] = len(xfs)
        border = border_id if role not in {'note', 'rate'} else 0
        xf = native.add(xfs, X, 'xf', numFmtId=fmt, fontId=font_ids[font], fillId=fill,
                        borderId=border, xfId='0', applyFont='1', applyNumberFormat='1', applyAlignment='1')
        if grouped:
            xf.set('applyBorder', '1')
            xf.set('applyFill', '1')
        alignment = native.add(xf, X, 'alignment', horizontal=align, vertical='center',
                               wrapText='1' if role in {'keywords', 'group'} or (wrap_text and role == 'text') else '0')
        if role == 'reason':
            alignment.set('shrinkToFit', '1')
    xfs.set('count', str(len(xfs)))
    parts['xl/styles.xml'] = namespace_safe_styles(root, original)
    return result


def namespace_safe_styles(root, original):
    """Retain root bindings used by QName-valued compatibility attributes.

    ElementTree retains an mc:Ignorable value but discards declarations whose
    prefixes occur only in that value. Excel rejects the resulting stylesheet
    even though ordinary XML parsers and openpyxl can still load it.
    """
    bindings = {}
    for event, value in ET.iterparse(BytesIO(original), events=('start-ns', 'start')):
        if event == 'start':
            break
        prefix, namespace = value
        if prefix:
            bindings[prefix] = namespace
    serialized = native.xml(root).decode('utf-8')
    start = serialized.index('<', serialized.index('?>') + 2)
    end = serialized.index('>', start)
    present = set(re.findall(r'xmlns:([^\s=:]+)=', serialized[start:end]))
    restored = ''.join(' xmlns:' + prefix + '=' + quoteattr(namespace)
                       for prefix, namespace in bindings.items() if prefix not in present)
    return (serialized[:end] + restored + serialized[end:]).encode('utf-8')


def chart_text(parent, value, size=1100, bold=False, color=None, caption=''):
    rich = native.add(parent, C, 'rich')
    native.add(rich, A, 'bodyPr')
    native.add(rich, A, 'lstStyle')
    paragraph = native.add(rich, A, 'p')
    run = native.add(paragraph, A, 'r')
    properties = native.add(run, A, 'rPr', lang='zh-CN', sz=size, b='1' if bold else '0')
    if color:
        native.add(native.add(properties, A, 'solidFill'), A, 'srgbClr', val=color)
    native.add(run, A, 't').text = value
    if caption:
        paragraph = native.add(rich, A, 'p')
        native.add(paragraph, A, 'pPr', algn='ctr')
        run = native.add(paragraph, A, 'r')
        font = native.add(run, A, 'rPr', lang='zh-CN', sz=1350, b='0')
        native.add(native.add(font, A, 'solidFill'), A, 'srgbClr', val='404040')
        native.add(run, A, 't').text = caption


def axis_text(parent, size=900, color=None, *, horizontal=False):
    body = native.add(parent, C, 'txPr')
    native.add(body, A, 'bodyPr', **({'rot': '0', 'vert': 'horz', 'wrap': 'none'} if horizontal else {}))
    native.add(body, A, 'lstStyle')
    paragraph = native.add(body, A, 'p')
    properties = native.add(native.add(paragraph, A, 'pPr'), A, 'defRPr', sz=size)
    if color:
        native.add(native.add(properties, A, 'solidFill'), A, 'srgbClr', val=color)
    native.add(paragraph, A, 'endParaRPr', lang='zh-CN')


def grouped_percent(points):
    minimum = min((point['rate'] for point in points if point['rate']), default=1)
    if minimum >= .00005:
        return '0.00%', 2
    digits = min(10, max(3, math.ceil(-math.log10(minimum * 100))))
    return '[>=0.00005]0.00%;[>0]0.' + '0' * digits + '%;0.00%', digits


def chart_xml(points, sheet, first_row, title, axis_max=None, *, horizontal=None, date1904=False,
              date_format='mm/dd', stroke_color='111111', grouped=False,
              first_column=2, exact_dates=False, process_print=False, empty_caption='', title_size=None):
    time_axis = horizontal and not exact_dates
    root = ET.Element(native.tag(C, 'chartSpace'))
    native.add(root, C, 'date1904', val='1' if date1904 else '0')
    native.add(root, C, 'lang', val='zh-CN')
    if grouped:
        native.add(root, C, 'roundedCorners', val='0')
    chart = native.add(root, C, 'chart')
    heading = native.add(chart, C, 'title')
    label_color = '595959' if grouped else None
    chart_text(native.add(heading, C, 'tx'), title, title_size or (1600 if process_print else 1400 if grouped else 1200),
               process_print or not grouped, label_color, empty_caption)
    native.add(heading, C, 'overlay', val='0')
    native.add(chart, C, 'autoTitleDeleted', val='0')
    plot = native.add(chart, C, 'plotArea')
    native.add(plot, C, 'layout')
    line = native.add(plot, C, 'lineChart')
    native.add(line, C, 'grouping', val='standard')
    native.add(line, C, 'varyColors', val='0')
    series = native.add(line, C, 'ser')
    native.add(series, C, 'idx', val='0')
    native.add(series, C, 'order', val='0')
    native.add(native.add(series, C, 'tx'), C, 'v').text = '不良率'
    stroke = native.add(native.add(series, C, 'spPr'), A, 'ln', w='28575')
    native.add(native.add(stroke, A, 'solidFill'), A, 'srgbClr', val=stroke_color)
    marker = native.add(series, C, 'marker')
    native.add(marker, C, 'symbol', val='circle')
    native.add(marker, C, 'size', val='5')
    native.add(native.add(native.add(marker, C, 'spPr'), A, 'solidFill'), A, 'srgbClr', val=stroke_color)
    labels = native.add(series, C, 'dLbls')
    rate_format = grouped_percent(points)[0] if title_size else '0.00%'
    native.add(labels, C, 'numFmt', formatCode=rate_format, sourceLinked='0')
    axis_text(labels, 1400 if process_print else 900, label_color)
    native.add(labels, C, 'dLblPos', val='t')
    for key, val in [('showLegendKey', 0), ('showVal', 1), ('showCatName', 0), ('showSerName', 0)]:
        native.add(labels, C, key, val=val)
    escaped = sheet.replace("'", "''")
    if horizontal:
        date_row, plot_row = horizontal
        start_column = get_column_letter(first_column)
        end_column = get_column_letter(first_column + len(points) - 1)
        date_ref = f'${start_column}${date_row}:${end_column}${date_row}'
        rate_ref = f'${start_column}${plot_row}:${end_column}${plot_row}'
        cats = native.add(native.add(series, C, 'cat'), C, 'numRef' if time_axis else 'strRef')
        if time_axis:
            cache_kind, values = 'numCache', [excel_day(point['date'], date1904) for point in points]
        else:
            cache_kind = 'strCache'
            values = [grouped_date_label(point['date'], date_format) for point in points]
    else:
        last_row = first_row + len(points) - 1
        date_ref = f'$A${first_row}:$A${last_row}'
        rate_ref = f'$D${first_row}:$D${last_row}'
        cats = native.add(native.add(series, C, 'cat'), C, 'strRef')
        cache_kind, values = 'strCache', [point['label'] for point in points]
    native.add(cats, C, 'f').text = f"'{escaped}'!{date_ref}"
    cache = native.add(cats, C, cache_kind)
    if time_axis:
        native.add(cache, C, 'formatCode').text = date_format
    native.add(cache, C, 'ptCount', val=len(points))
    for index, value in enumerate(values):
        native.add(native.add(cache, C, 'pt', idx=index), C, 'v').text = str(value)
    vals = native.add(native.add(series, C, 'val'), C, 'numRef')
    native.add(vals, C, 'f').text = f"'{escaped}'!{rate_ref}"
    cache = native.add(vals, C, 'numCache')
    native.add(cache, C, 'formatCode').text = rate_format
    native.add(cache, C, 'ptCount', val=len(points))
    for index, point in enumerate(points):
        if point['rate'] is not None:
            native.add(native.add(cache, C, 'pt', idx=index), C, 'v').text = repr(point['rate'])
    native.add(series, C, 'smooth', val='0')
    native.add(line, C, 'axId', val='100')
    native.add(line, C, 'axId', val='200')
    cat_axis = native.add(plot, C, 'dateAx' if time_axis else 'catAx')
    native.add(cat_axis, C, 'axId', val='100')
    native.add(native.add(cat_axis, C, 'scaling'), C, 'orientation', val='minMax')
    native.add(cat_axis, C, 'delete', val='0')
    native.add(cat_axis, C, 'axPos', val='b')
    if horizontal:
        native.add(cat_axis, C, 'numFmt', formatCode=date_format, sourceLinked='0')
    if grouped:
        native.add(cat_axis, C, 'majorTickMark', val='none')
        native.add(cat_axis, C, 'minorTickMark', val='none')
    native.add(cat_axis, C, 'tickLblPos', val='nextTo')
    if grouped:
        baseline = native.add(native.add(cat_axis, C, 'spPr'), A, 'ln', w='9525')
        native.add(native.add(baseline, A, 'solidFill'), A, 'srgbClr', val='D9D9D9')
    date_font = (1000 if exact_dates else 1350) if process_print else 900
    axis_text(cat_axis, size=date_font, color=label_color, horizontal=True)
    native.add(cat_axis, C, 'crossAx', val='200')
    native.add(cat_axis, C, 'crosses', val='autoZero')
    native.add(cat_axis, C, 'auto', val='0')
    if not time_axis:
        native.add(cat_axis, C, 'lblAlgn', val='ctr')
    native.add(cat_axis, C, 'lblOffset', val='100')
    if time_axis:
        native.add(cat_axis, C, 'baseTimeUnit', val='days')
        native.add(cat_axis, C, 'majorUnit', val='1')
        native.add(cat_axis, C, 'majorTimeUnit', val='days')
    else:
        native.add(cat_axis, C, 'tickLblSkip', val='1')
        native.add(cat_axis, C, 'tickMarkSkip', val='1')
    val_axis = native.add(plot, C, 'valAx')
    native.add(val_axis, C, 'axId', val='200')
    scaling = native.add(val_axis, C, 'scaling')
    native.add(scaling, C, 'orientation', val='minMax')
    if axis_max is not None:
        native.add(scaling, C, 'max', val=axis_max)
    native.add(scaling, C, 'min', val='0')
    native.add(val_axis, C, 'delete', val='0')
    native.add(val_axis, C, 'axPos', val='l')
    if not empty_caption:
        gridline = native.add(native.add(native.add(val_axis, C, 'majorGridlines'), C, 'spPr'), A, 'ln', w='6350')
        native.add(native.add(gridline, A, 'solidFill'), A, 'srgbClr', val='D9D9D9' if grouped else 'CCCCCC')
        native.add(gridline, A, 'prstDash', val='solid' if grouped else 'sysDot')
    maximum = max((point['rate'] for point in points if point['rate'] is not None), default=0)
    axis_digits = (min(10, max(3, math.ceil(1 - math.log10(maximum * 100))))
                   if title_size and 0 < maximum <= .001 else 2)
    native.add(val_axis, C, 'numFmt', formatCode='0.' + '0' * axis_digits + '%', sourceLinked='0')
    if grouped:
        native.add(val_axis, C, 'majorTickMark', val='none')
        native.add(val_axis, C, 'minorTickMark', val='none')
    native.add(val_axis, C, 'tickLblPos', val='none' if empty_caption else 'nextTo')
    if grouped:
        native.add(native.add(native.add(val_axis, C, 'spPr'), A, 'ln'), A, 'noFill')
    axis_text(val_axis, size=1250 if process_print else 900, color=label_color)
    native.add(val_axis, C, 'crossAx', val='100')
    native.add(val_axis, C, 'crosses', val='autoZero')
    native.add(val_axis, C, 'crossBetween', val='between')
    if axis_max is not None:
        native.add(val_axis, C, 'majorUnit', val=axis_max / 4)
    native.add(chart, C, 'plotVisOnly', val='0' if horizontal else '1')
    native.add(chart, C, 'dispBlanksAs', val='gap')
    native.add(chart, C, 'showDLblsOverMax', val='0')
    face = native.add(root, C, 'spPr')
    if grouped:
        native.add(native.add(face, A, 'solidFill'), A, 'srgbClr', val='FFFFFF')
        edge = native.add(face, A, 'ln', w='9525')
        native.add(native.add(edge, A, 'solidFill'), A, 'srgbClr', val='D9D9D9')
    else:
        native.add(face, A, 'noFill')
    return native.xml(root)


def template_prototype(archive, sheet_parts):
    """Read the selected workbook's own native line-chart style, if present."""
    sheet = sheet_parts.get(TEMPLATE_SHEET) or sheet_parts.get(SHEET_NAME)
    if sheet is None:
        return None
    if native.rel_part(sheet) not in archive.namelist():
        return None
    drawing = next((part for kind, part in native.part_links(archive, sheet).values() if kind == 'drawing'), None)
    if drawing is None:
        return None
    for kind, part in native.part_links(archive, drawing).values():
        if kind != 'chart':
            continue
        root = native.read(archive, part)
        plot = root.find(f"{native.tag(C, 'chart')}/{native.tag(C, 'plotArea')}")
        if (plot is not None and plot.find(f"{native.tag(C, 'lineChart')}/{native.tag(C, 'ser')}") is not None
                and plot.find(native.tag(C, 'valAx')) is not None
                and any(plot.find(native.tag(C, axis)) is not None for axis in ('dateAx', 'catAx'))):
            return native.clean(root)
    return None



def template_visual(archive, sheet_parts):
    """Read the reference line's geometry without copying its business values."""
    part = sheet_parts.get(TEMPLATE_SHEET) or sheet_parts.get(SHEET_NAME)
    if part is None:
        return None
    sheet = native.read(archive, part)
    drawing = next((path for kind, path in native.part_links(archive, part).values() if kind == 'drawing'), None)
    if drawing is None:
        return None
    links = native.part_links(archive, drawing)
    rows = {int(row.get('r')): float(row.get('ht')) for row in sheet.findall(
        f"{native.tag(X, 'sheetData')}/{native.tag(X, 'row')}") if row.get('ht')}
    columns = {index: float(col.get('width')) for col in sheet.findall(
        f"{native.tag(X, 'cols')}/{native.tag(X, 'col')}")
        for index in range(int(col.get('min')), int(col.get('max')) + 1)}
    row_format = sheet.find(native.tag(X, 'sheetFormatPr'))
    default_height = float(row_format.get('defaultRowHeight', '15')) if row_format is not None else 15
    default_width = float(row_format.get('defaultColWidth', '8.43')) if row_format is not None else 8.43
    def point(marker):
        col = int(marker.findtext(native.tag(D, 'col')))
        row = int(marker.findtext(native.tag(D, 'row')))
        return (sum(columns.get(index, default_width) for index in range(1, col + 1)) * 6
                + int(marker.findtext(native.tag(D, 'colOff'))) / native.EMU_PER_POINT,
                sum(rows.get(index, default_height) for index in range(1, row + 1))
                + int(marker.findtext(native.tag(D, 'rowOff'))) / native.EMU_PER_POINT)
    for anchor in native.read(archive, drawing):
        link = anchor.find(f".//{native.tag(C, 'chart')}")
        if link is None:
            continue
        chart = native.read(archive, links[link.get(native.tag(R, 'id'))][1])
        if chart.find(f".//{native.tag(C, 'lineChart')}") is None:
            continue
        start = anchor.find(native.tag(D, 'from'))
        end = anchor.find(native.tag(D, 'to'))
        if start is None:
            continue
        left, top = point(start)
        if end is not None:
            right, bottom = point(end)
        else:
            extent = anchor.find(native.tag(D, 'ext'))
            right = left + int(extent.get('cx')) / native.EMU_PER_POINT
            bottom = top + int(extent.get('cy')) / native.EMU_PER_POINT
        data_rows = [int(row.get('r')) for row in sheet.findall(
            f"{native.tag(X, 'sheetData')}/{native.tag(X, 'row')}")
            if any(cell.find(native.tag(X, field)) is not None for cell in row for field in ('v', 'f', 'is'))]
        data_bottom = max(data_rows, default=0)
        table_height = sum(rows.get(index, default_height) for index in range(1, data_bottom + 1))
        if right > left and bottom > top:
            return {'left': left, 'width': right - left, 'height': bottom - top,
                    'gap': max(0, top - table_height), 'rowHeight': rows.get(1, default_height)}
    return None


def reference_drawing(sheet, charts, positions):
    """Use legal cell markers while keeping the reference chart's point geometry."""
    root = ET.fromstring(drawing_xml([(ident, bounds) for ident, _, bounds in charts]))
    rows = {int(row.get('r')): (0 if row.get('hidden') == '1' else float(row.get('ht', '15')))
            for row in sheet.findall(f"{native.tag(X, 'sheetData')}/{native.tag(X, 'row')}")}
    columns = {index: float(col.get('width')) * 6 for col in sheet.findall(
        f"{native.tag(X, 'cols')}/{native.tag(X, 'col')}")
        for index in range(int(col.get('min')), int(col.get('max')) + 1)}
    def marker(node, x, y):
        column, row = 0, 0
        while x >= columns.get(column + 1, 8.43 * 6):
            x -= columns.get(column + 1, 8.43 * 6)
            column += 1
        while y >= rows.get(row + 1, 15):
            y -= rows.get(row + 1, 15)
            row += 1
        for key, value in (('col', column), ('colOff', round(x * native.EMU_PER_POINT)),
                           ('row', row), ('rowOff', round(y * native.EMU_PER_POINT))):
            node.find(native.tag(D, key)).text = str(value)
    for anchor, (left, top, width, height) in zip(root, positions, strict=True):
        marker(anchor.find(native.tag(D, 'from')), left, top)
        marker(anchor.find(native.tag(D, 'to')), left + width, top + height)
    return native.xml(root)

def template_rate_overview_roles(report):
    """Role of each slot in the same order append_template_rate fills it."""
    if isinstance(report, dict) and report.get('layout') == 'groupedDaily':
        return ('summary',) * len(template_sections(report))
    return tuple(role
                 for section in template_sections(report)
                 for _ in range(math.ceil(len(section['points']) / TEMPLATE_DAYS_PER_PAGE))
                 for role in (('summary', 'detail') if section['chartLabels'] else ('summary',)))


def template_rate_chart_count(report):
    """Number of native chart slots needed to cover every requested date."""
    return len(template_rate_overview_roles(report))


def comparison_labels(section, selected=()):
    """One shared series plan for native slot counts and actual rendering.

    Explicitly applicable subgroup rules may include genuine zero/missing
    values. Generic scopes show only observed reasons and intentionally chosen
    daily curves, over the whole requested range rather than one date chunk.
    """
    if section.get('reasonScope') == 'quantities':
        return []
    if section.get('reasonScope') == 'applicable':
        return list(section['rules'])
    return [label for label in section['rules'] if any(
        point['counts'].get(label) for point in section['points']) or
        f"reason:{section['id']}:{label}" in selected]


def template_sections(report):
    if not isinstance(report, dict):
        raise ValueError('不良率报表数据无效。')
    raw = report.get('sections')
    if raw is None:
        points, rules = template_data(report)
        return [{'id': 'overall', 'label': '整体', 'points': points, 'rules': rules, 'chartLabels': []}]
    section_limit = 121 if report.get('periodSummary') or report.get('layout') == 'groupedDaily' else 13
    if not isinstance(raw, list) or not 1 <= len(raw) <= section_limit:
        raise ValueError(f'不良率最多支持整体及 {section_limit - 1} 个工序范围。')
    sections = []
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError('不良率范围数据无效。')
        identity, label = item.get('id'), item.get('label')
        if not isinstance(identity, str) or not identity or not isinstance(label, str) or not label.strip():
            raise ValueError('不良率范围编号或名称无效。')
        points, rules = template_data(item)
        section = {'id': identity, 'label': label, 'points': points, 'rules': rules,
                   'reasonScope': item.get('reasonScope')}
        selected = report.get('dailyRateIds', [])
        section['chartLabels'] = comparison_labels(section, selected if isinstance(selected, list) else ())
        sections.append(section)
    if len({section['id'] for section in sections}) != len(sections):
        raise ValueError('不良率范围编号重复。')
    return sections


def daily_rate_chart_keys(report):
    sections = template_sections(report)
    curves = {}
    for section in sections:
        curves[section['id']] = section
        for label in section['rules']:
            curves['reason:' + section['id'] + ':' + label] = section
    selected = report.get('dailyRateIds', [])
    if (not isinstance(selected, list) or any(not isinstance(key, str) for key in selected) or
            len(selected) != len(set(selected)) or any(key not in curves for key in selected)):
        raise ValueError('日报选择的不良率曲线已失效，请重新选择。')
    return [f'{key}::page:{page}' for key in selected
            for page in range(1, math.ceil(len(curves[key]['points']) / TEMPLATE_DAYS_PER_PAGE) + 1)]


def template_daily_rate_chart_count(report):
    return len(daily_rate_chart_keys(report))


def format_rate_dates(payload, title):
    """Keep the original line style and display one horizontal label per date."""
    root = ET.fromstring(payload)
    chart = root.find(native.tag(C, 'chart'))
    heading = chart.find(native.tag(C, 'title'))
    if heading is None:
        heading = ET.Element(native.tag(C, 'title'))
        chart.insert(0, heading)
    heading.clear()
    chart_text(native.add(heading, C, 'tx'), title, 1200, True)
    native.add(heading, C, 'overlay', val='0')
    plot = chart.find(native.tag(C, 'plotArea'))
    for kind in ('dateAx', 'catAx'):
        for axis in plot.findall(native.tag(C, kind)):
            number_format = axis.find(native.tag(C, 'numFmt'))
            if number_format is not None:
                number_format.set('formatCode', GROUPED_SHORT_DATE_FORMAT)
                number_format.set('sourceLinked', '0')
            text = axis.find(native.tag(C, 'txPr'))
            if text is not None:
                axis.remove(text)
            axis_text(axis, 900, horizontal=True)
            text = axis.find(native.tag(C, 'txPr'))
            crossing = axis.find(native.tag(C, 'crossAx'))
            if crossing is not None:
                axis.remove(text)
                axis.insert(list(axis).index(crossing), text)
            if kind == 'dateAx':
                for key, value in (('baseTimeUnit', 'days'), ('majorUnit', '1'), ('majorTimeUnit', 'days')):
                    previous = axis.find(native.tag(C, key))
                    if previous is not None:
                        axis.remove(previous)
                    node = ET.Element(native.tag(C, key), val=value)
                    # These three fields precede minor-unit settings/extLst.
                    later = next((item for item in axis if item.tag in {
                        native.tag(C, 'minorUnit'), native.tag(C, 'minorTimeUnit'), native.tag(C, 'extLst')}), None)
                    axis.insert(list(axis).index(later), node) if later is not None else axis.append(node)
            else:
                for key in ('tickLblSkip', 'tickMarkSkip'):
                    previous = axis.find(native.tag(C, key))
                    if previous is not None:
                        axis.remove(previous)
                    node = ET.Element(native.tag(C, key), val='1')
                    later = next((item for item in axis if item.tag in {
                        native.tag(C, 'noMultiLvlLbl'), native.tag(C, 'extLst')}), None)
                    axis.insert(list(axis).index(later), node) if later is not None else axis.append(node)
    for cache_format in root.findall(f'.//{native.tag(C, "cat")}/{native.tag(C, "numRef")}/'
                                    f'{native.tag(C, "numCache")}/{native.tag(C, "formatCode")}'):
        cache_format.text = GROUPED_SHORT_DATE_FORMAT
    return native.xml(root)


def reason_rate_xml(points, sheet_name, date_row, series_specs, title, *, prototype=None, date1904=False,
                    show_legend=False):
    """Native multi-series chart. Each series owns a formula-backed reason rate."""
    root = ET.fromstring(template_chart_xml(
        points, sheet_name, date_row, series_specs[0]['helper_row'], title,
        prototype=prototype, date1904=date1904))
    line = root.find(f"{native.tag(C, 'chart')}/{native.tag(C, 'plotArea')}/{native.tag(C, 'lineChart')}")
    model = line.find(native.tag(C, 'ser'))
    position = list(line).index(model)
    line.remove(model)
    prefix = "'" + sheet_name.replace("'", "''") + "'!"
    for index, spec in enumerate(series_specs):
        series = deepcopy(model)
        series.find(native.tag(C, 'idx')).set('val', str(index))
        series.find(native.tag(C, 'order')).set('val', str(index))
        for section, formula, values, numeric in (
            ('tx', f"{prefix}$A${spec['quantity_row']}", [spec['label']], False),
            ('val', f"{prefix}$B${spec['helper_row']}:${get_column_letter(len(points) + 1)}${spec['helper_row']}",
             spec['rates'], True),
        ):
            reference = series.find(native.tag(C, section))
            reference.clear()
            node = native.add(reference, C, 'numRef' if numeric else 'strRef')
            native.add(node, C, 'f').text = formula
            cache = native.add(node, C, 'numCache' if numeric else 'strCache')
            if numeric:
                native.add(cache, C, 'formatCode').text = '0.00%'
            native.add(cache, C, 'ptCount', val=len(values))
            for point_index, value in enumerate(values):
                if value is not None:
                    native.add(native.add(cache, C, 'pt', idx=point_index), C, 'v').text = str(value)
        shape = series.find(native.tag(C, 'spPr'))
        marker = series.find(f"{native.tag(C, 'marker')}/{native.tag(C, 'spPr')}")
        for element in (shape, marker):
            if element is None:
                continue
            for solid in element.findall(f'.//{native.tag(A, "solidFill")}'):
                solid.clear()
                native.add(solid, A, 'schemeClr', val='accent' + str(index % 6 + 1))
        line.insert(position + index, series)
    chart = root.find(native.tag(C, 'chart'))
    if len(series_specs) > 1 or show_legend:
        legend = chart.find(native.tag(C, 'legend'))
        if legend is None:
            legend = ET.Element(native.tag(C, 'legend'))
            chart.insert(list(chart).index(chart.find(native.tag(C, 'plotVisOnly'))), legend)
            native.add(legend, C, 'legendPos', val='b')
            native.add(legend, C, 'layout')
            native.add(legend, C, 'overlay', val='0')
            axis_text(legend, 800)
    return format_rate_dates(native.xml(root), title)


def template_chart_xml(points, sheet, date_row, plot_row, title, *, prototype=None, date1904=False):
    """Bind a native template's line style to the generated formula-backed table."""
    if prototype is None:
        return chart_xml(points, sheet, date_row, title, horizontal=(date_row, plot_row), date1904=date1904)
    root = native.clean(deepcopy(prototype))
    for name in ('externalData', 'userShapes', 'pivotSource'):
        for node in root.findall(native.tag(C, name)):
            root.remove(node)
    date_system = root.find(native.tag(C, 'date1904'))
    if date_system is not None:
        date_system.set('val', '1' if date1904 else '0')
    chart = root.find(native.tag(C, 'chart'))
    plot = chart.find(native.tag(C, 'plotArea'))
    line = plot.find(native.tag(C, 'lineChart'))
    for old in list(plot):
        if old.tag.endswith('Chart') and old is not line:
            plot.remove(old)
    series, *extra = line.findall(native.tag(C, 'ser'))
    for other in extra:
        line.remove(other)
    end_column = get_column_letter(len(points) + 1)
    prefix = "'" + sheet.replace("'", "''") + "'!"
    references = (
        ('tx', False, f'{prefix}$A${date_row + 3}', ['不良率'], None),
        ('cat', True, f'{prefix}$B${date_row}:${end_column}${date_row}',
         [excel_day(point['date'], date1904) for point in points], 'm"月"d"日"'),
        ('val', True, f'{prefix}$B${plot_row}:${end_column}${plot_row}',
         [point['rate'] for point in points], '0.00%'),
    )
    for section, numeric, formula, values, format_code in references:
        old = series.find(native.tag(C, section))
        if old is None:
            raise ValueError('原模板不良率折线缺少日期、数值或系列名称。')
        old.clear()
        reference = native.add(old, C, 'numRef' if numeric else 'strRef')
        native.add(reference, C, 'f').text = formula
        cache = native.add(reference, C, 'numCache' if numeric else 'strCache')
        if format_code:
            native.add(cache, C, 'formatCode').text = format_code
        native.add(cache, C, 'ptCount', val=len(values))
        for index, value in enumerate(values):
            if value is not None:
                native.add(native.add(cache, C, 'pt', idx=index), C, 'v').text = str(value)
    labels = series.find(native.tag(C, 'dLbls'))
    if labels is not None:
        number_format = labels.find(native.tag(C, 'numFmt'))
        if number_format is None:
            number_format = ET.Element(native.tag(C, 'numFmt'))
            labels.insert(0, number_format)
        number_format.set('formatCode', '0.00%')
        number_format.set('sourceLinked', '0')
        visible = labels.find(native.tag(C, 'showVal'))
        if visible is not None:
            visible.set('val', '1')
    # Saved fixed axes would clip a newly entered denominator's result.
    for scaling in plot.findall(f"{native.tag(C, 'valAx')}/{native.tag(C, 'scaling')}"):
        for old in list(scaling):
            if old.tag in {native.tag(C, 'min'), native.tag(C, 'max')}:
                scaling.remove(old)
    for axis in plot.findall(native.tag(C, 'valAx')):
        for name in ('majorUnit', 'minorUnit'):
            old = axis.find(native.tag(C, name))
            if old is not None:
                axis.remove(old)
    for body in plot.findall(f'.//{native.tag(A, "bodyPr")}'):
        # Some reference files carry out-of-range legacy rotations.
        if abs(int(body.get('rot', '0'))) > 5400000:
            body.set('rot', '0')
    for name, value in (('plotVisOnly', '0'), ('dispBlanksAs', 'gap')):
        node = chart.find(native.tag(C, name))
        if node is None:
            node = native.add(chart, C, name)
        node.set('val', value)
    return native.xml(root)


def drawing_xml(charts):
    root = ET.Element(native.tag(D, 'wsDr'))
    for index, (rid, (left, top, right, bottom)) in enumerate(charts, 1):
        anchor = native.add(root, D, 'twoCellAnchor', editAs='oneCell')
        for name, col, row in [('from', left, top), ('to', right, bottom)]:
            marker = native.add(anchor, D, name)
            for key, val in [('col', col), ('colOff', 0), ('row', row), ('rowOff', 0)]:
                native.add(marker, D, key).text = str(val)
        frame = native.add(anchor, D, 'graphicFrame', macro='')
        nv = native.add(frame, D, 'nvGraphicFramePr')
        native.add(nv, D, 'cNvPr', id=index + 1, name=f'不良率趋势 {index}')
        native.add(nv, D, 'cNvGraphicFramePr')
        transform = native.add(frame, D, 'xfrm')
        native.add(transform, A, 'off', x='0', y='0')
        native.add(transform, A, 'ext', cx='0', cy='0')
        graphic = native.add(native.add(frame, A, 'graphic'), A, 'graphicData', uri=C)
        native.add(graphic, C, 'chart', **{native.tag(R, 'id'): rid})
        native.add(anchor, D, 'clientData')
    return native.xml(root)


class RateWorkbook:
    def __init__(self, payload, base_name, *, after=None):
        with ZipFile(BytesIO(payload)) as archive:
            self.parts = {info.filename: archive.read(info.filename) for info in archive.infolist()}
        self.workbook = ET.fromstring(self.parts['xl/workbook.xml'])
        self.book_rels = ET.fromstring(self.parts['xl/_rels/workbook.xml.rels'])
        self.content_types = ET.fromstring(self.parts['[Content_Types].xml'])
        self.sheets = self.workbook.find(native.tag(X, 'sheets'))
        names = [node.get('name') for node in self.sheets]
        used = {name.casefold() for name in names}
        self.name, suffix = base_name, 2
        while self.name.casefold() in used:
            self.name = f'{base_name} ({suffix})'
            suffix += 1
        if after in names:
            self.index = names.index(after) + 1
        elif after in {DAILY_PERSONNEL_SHEET, '每日工序失效人员'}:
            alternate = DAILY_PERSONNEL_SHEET if after == '每日工序失效人员' else '每日工序失效人员'
            self.index = names.index(alternate) + 1 if alternate in names else (
                names.index('总表') + 1 if '总表' in names else 0)
        else:
            self.index = len(names)
        self.sheet_part = unique_part(self.parts, 'xl/worksheets', 'rateTrend')
        self.drawing_part = unique_part(self.parts, 'xl/drawings', 'rateTrend')

    def serialize(self, sheet, charts, print_area, *, recalculate=False, drawing_override=None):
        """Insert only the new sheet and its relationships, preserving chart and pivot parts."""
        part, drawing = self.sheet_part, self.drawing_part
        sheet_id = max((int(node.get('sheetId', 0)) for node in self.sheets), default=0) + 1
        rids = {node.get('Id') for node in self.book_rels}
        rid_index = 1
        while f'rIdRate{rid_index}' in rids:
            rid_index += 1
        rid = f'rIdRate{rid_index}'
        self.sheets.insert(self.index, ET.Element(native.tag(X, 'sheet'), {
            'name': self.name, 'sheetId': str(sheet_id), native.tag(R, 'id'): rid,
        }))
        native.add(self.book_rels, P, 'Relationship', Id=rid, Type=f'{R}/worksheet',
                   Target=native.rel_target('xl/workbook.xml', part))
        native.add(sheet, X, 'drawing', **{native.tag(R, 'id'): 'rId1'})
        self.parts[part] = native.xml(sheet)
        self.parts[native.rel_part(part)] = native.relationships([(1, 'drawing', native.rel_target(part, drawing))])
        self.parts[drawing] = (drawing_override if drawing_override is not None else
                               drawing_xml([(chart_id, bounds) for chart_id, _, bounds in charts]))
        self.parts[native.rel_part(drawing)] = native.relationships([
            (chart_id, 'chart', native.rel_target(drawing, chart_part)) for chart_id, chart_part, _ in charts
        ])
        defined = self.workbook.find(native.tag(X, 'definedNames'))
        if defined is None:
            defined = ET.Element(native.tag(X, 'definedNames'))
            self.workbook.insert(list(self.workbook).index(self.sheets) + 1, defined)
        for node in defined:
            local_index = node.get('localSheetId')
            if local_index is not None and int(local_index) >= self.index:
                node.set('localSheetId', str(int(local_index) + 1))
        for view in self.workbook.findall(f"{native.tag(X, 'bookViews')}/{native.tag(X, 'workbookView')}"):
            for attribute in ('activeTab', 'firstSheet'):
                old = view.get(attribute)
                if old is not None and int(old) >= self.index:
                    view.set(attribute, str(int(old) + 1))
        escaped = self.name.replace("'", "''")
        native.add(defined, X, 'definedName', name='_xlnm.Print_Area', localSheetId=self.index).text = (
            f"'{escaped}'!{print_area}")
        if recalculate:
            calc = self.workbook.find(native.tag(X, 'calcPr'))
            if calc is None:
                calc = ET.Element(native.tag(X, 'calcPr'), {'calcId': '0'})
                self.workbook.insert(list(self.workbook).index(defined) + 1, calc)
            calc.set('calcMode', 'auto')
            calc.set('fullCalcOnLoad', '1')
        for name, kind in [(part, 'spreadsheetml.worksheet'), (drawing, 'drawing'),
                           *[(name, 'drawingml.chart') for _, name, _ in charts]]:
            native.add(self.content_types, T, 'Override', PartName='/' + name,
                       ContentType=f'application/vnd.openxmlformats-officedocument.{kind}+xml')
        self.parts['xl/workbook.xml'] = native.xml(self.workbook)
        self.parts['xl/_rels/workbook.xml.rels'] = package_xml(self.book_rels, P)
        self.parts['[Content_Types].xml'] = package_xml(self.content_types, T)
        result = BytesIO()
        with ZipFile(result, 'w', ZIP_DEFLATED, compresslevel=4) as archive:
            for name, contents in self.parts.items():
                archive.writestr(name, contents)
        return result.getvalue()


def append_trend(payload, report):
    """Return (new XLSX bytes, summary) while preserving existing workbook parts."""
    points, summary = normalized(report)
    bundle = RateWorkbook(payload, SHEET_NAME)
    parts, name = bundle.parts, bundle.name
    formats = styles(parts)
    sheet = ET.Element(native.tag(X, 'worksheet'))
    native.add(native.add(sheet, X, 'sheetPr'), X, 'pageSetUpPr', fitToPage='1')
    native.add(native.add(sheet, X, 'sheetViews'), X, 'sheetView', workbookViewId='0', showGridLines='0')
    native.add(sheet, X, 'sheetFormatPr', defaultRowHeight='12.5')
    columns = native.add(sheet, X, 'cols')
    for index, width in enumerate([20, 16, 18, 16, 14, 14, 14, 14], 1):
        native.add(columns, X, 'col', min=index, max=index, width=width, customWidth='1')
    data = native.add(sheet, X, 'sheetData')
    merges = []
    chart_parts = []
    chunks = [points[start:start + POINTS_PER_PAGE] for start in range(0, len(points), POINTS_PER_PAGE)]
    max_rate = max((point['rate'] for point in points if point['rate'] is not None), default=0)
    magnitude = 10 ** math.floor(math.log10(max_rate)) if max_rate else 0.01
    axis_max = max(0.01, math.ceil(max_rate * 1.2 / magnitude) * magnitude)
    title = text(report.get('title') or '不良率趋势', 160)
    source_name = text(report.get('sourceName') or '当前不良来源', 200)
    production_name = text(report.get('productionName') or '已绑定产量来源', 200)
    scope = text(report.get('scope') or '使用本次已应用的筛选条件', 400)
    warnings = report.get('warnings', [])
    if not isinstance(warnings, list):
        warnings = [warnings]
    # Full warnings remain in cell text; note rows are deliberately short.
    warning = '；'.join(text(item, 500) for item in warnings[:8])
    for page, chunk in enumerate(chunks):
        offset = page * PAGE_ROWS
        def merged_row(relative, value, style, height=None):
            row = offset + relative
            native.write_row(data, row, [value], [str(style)], str(height) if height else None)
            merges.append(f'A{row}:H{row}')
        merged_row(1, title + (f' · {page + 1}/{len(chunks)}' if len(chunks) > 1 else ''), formats['title'], 23)
        merged_row(2, f"本页：{chunk[0]['start']} 至 {chunk[-1]['end']}　不良来源：{source_name}", formats['text'], 16)
        merged_row(3, f'产量绑定：{production_name}　匹配口径：日期＋工序＋班次', formats['text'], 15)
        overall = (f"完整区间不良率：{summary['overallRate']:.2%}（总不良数量 ÷ 总匹配产量）"
                   if summary['overallRate'] is not None else '完整区间不良率：不可计算；存在缺失或不适用的时间点')
        merged_row(4, overall, formats['heading'], 18)
        merged_row(5, scope, formats['note'], 14)
        header = offset + 23
        native.write_row(data, header, ['日期 / 周期', '不良数量', '匹配产量', '不良率', '统计状态'],
                         [str(formats['heading'])] * 8, '18')
        merges.append(f'E{header}:H{header}')
        for row_number, point in enumerate(chunk, header + 1):
            native.write_row(data, row_number, [point['label'], point['quantity'], point['production'], None,
                                               point['reason'] or '有效'],
                             [str(formats[key]) for key in ('text', 'number', 'number', 'rate', 'text')], '14')
            merges.append(f'E{row_number}:H{row_number}')
            if point['rate'] is not None:
                cell = data[-1].find(f"{native.tag(X, 'c')}[@r='D{row_number}']")
                native.add(cell, X, 'f').text = f'B{row_number}/C{row_number}'
                native.add(cell, X, 'v').text = repr(point['rate'])
        merged_row(39, '空白率值不按零处理；折线断开表示无法计算。每页最多 14 个时间点，便于黑白打印。', formats['note'], 15)
        if warning:
            merged_row(40, warning, formats['note'], 15)
        chart_part = unique_part(parts, 'xl/charts', 'rateTrend')
        parts[chart_part] = chart_xml(chunk, name, header + 1, title, axis_max)
        chart_parts.append((f'rId{page + 1}', chart_part, (0, offset + 5, 8, offset + 21)))
    merge_node = native.add(sheet, X, 'mergeCells', count=len(merges))
    for ref in merges:
        native.add(merge_node, X, 'mergeCell', ref=ref)
    native.add(sheet, X, 'printOptions', horizontalCentered='1')
    native.add(sheet, X, 'pageMargins', left='0.25', right='0.25', top='0.25', bottom='0.25', header='0.1', footer='0.1')
    native.add(sheet, X, 'pageSetup', paperSize='9', orientation='landscape', fitToWidth='1', fitToHeight='0', blackAndWhite='1')
    footer = native.add(sheet, X, 'headerFooter')
    native.add(footer, X, 'oddFooter').text = '&C第 &P 页 / 共 &N 页'
    if len(chunks) > 1:
        breaks = native.add(sheet, X, 'rowBreaks', count=len(chunks) - 1, manualBreakCount=len(chunks) - 1)
        for page in range(1, len(chunks)):
            native.add(breaks, X, 'brk', id=page * PAGE_ROWS, min='0', max='16383', man='1')
    result = bundle.serialize(sheet, chart_parts, f'$A$1:$H${len(chunks) * PAGE_ROWS}')
    return result, {**summary, 'sheet': name, 'pages': len(chunks)}


def excel_day(day, date1904):
    if date1904:
        return (day - date(1904, 1, 1)).days
    # Excel's 1900 date system includes a fictitious 1900-02-29.
    return (day - date(1899, 12, 31)).days + int(day >= date(1900, 3, 1))


def template_data(report):
    if not isinstance(report, dict):
        raise ValueError('不良率表配置无效。')
    raw_days, raw_rules = report.get('days'), report.get('rules', [])
    if not isinstance(raw_rules, (list, tuple)) or len(raw_rules) > 200:
        raise ValueError('不良率表最多支持 200 个不良项目。')
    rules = {}
    for rule in raw_rules:
        if not isinstance(rule, dict):
            raise ValueError('不良率表项目格式无效。')
        label, keywords = rule.get('label'), rule.get('keywords', [])
        if (not isinstance(label, str) or not label.strip() or len(label) > 160
                or not isinstance(keywords, (list, tuple)) or len(keywords) > 64
                or any(not isinstance(k, str) or not k.strip() or len(k) > 512 for k in keywords)):
            raise ValueError('不良率表项目与关键字格式无效。')
        if label not in rules:
            rules[label] = []
        if keywords:
            group = tuple(dict.fromkeys(keywords))
            if group not in rules[label]:
                rules[label].append(group)
    if not isinstance(raw_days, list) or not 1 <= len(raw_days) <= MAX_POINTS:
        raise ValueError(f'不良率表需要 1 至 {MAX_POINTS} 个业务日期。')
    points = []
    seen = set()
    for item in raw_days:
        if not isinstance(item, dict):
            raise ValueError('不良率表的单日数据格式无效。')
        value = item.get('date')
        try:
            day = date.fromisoformat(value)
        except (TypeError, ValueError) as exc:
            raise ValueError('不良率表需要 YYYY-MM-DD 格式的有效日期。') from exc
        if value != day.isoformat() or day < date(1900, 1, 1) or day in seen:
            raise ValueError('不良率表包含无效或重复的业务日期。')
        seen.add(day)
        quantity = number(item.get('quantity'), '不良数')
        production = number(item.get('production'), '产量')
        counts = item.get('rates', {})
        if not isinstance(counts, dict) or any(key not in rules for key in counts):
            raise ValueError('不良率表的不良项目与项目配置不一致。')
        counts = {label: number(count, '项目不良数量') for label, count in counts.items()}
        rate = quantity / production if production and quantity is not None and quantity <= production else None
        points.append({'date': day, 'quantity': quantity, 'production': production, 'rate': rate,
                       'counts': counts, 'reason': text(item.get('rateReason', ''), 500)})
    points.sort(key=lambda point: point['date'])
    return points, rules


def formula_cell(row, column, formula, cached, *, error=False):
    cell = row.find(f"{native.tag(X, 'c')}[@r='{column}{row.get('r')}']")
    native.add(cell, X, 'f').text = formula
    if cached is not None:
        native.add(cell, X, 'v').text = str(cached)
    elif error:
        cell.set('t', 'e')
        native.add(cell, X, 'v').text = '#N/A'
    else:
        cell.set('t', 'str')
        native.add(cell, X, 'v')


def template_formula(rate_ref, quantity_ref, production_ref):
    guard = (f'AND(ISNUMBER({quantity_ref}),ISNUMBER({production_ref}),'
             f'{quantity_ref}>=0,{production_ref}>0,{quantity_ref}<={production_ref})')
    return f'IF({guard},{quantity_ref}/{production_ref},"")', f'IF(ISNUMBER({rate_ref}),{rate_ref},NA())'


def write_process_rate(parts, sheet_entry, process, section, chart_part, formats):
    """Bind the individual study's native trend to date and rate cells on the same sheet."""
    points, _ = template_data(section)
    name, sheet_part, _ = sheet_entry
    sheet = ET.fromstring(parts[sheet_part])
    data = sheet.find(native.tag(X, 'sheetData'))
    heading = int(data[-1].get('r')) + 2
    native.write_row(data, heading,
        ('业务日', '不良数量', '匹配产量', '不良率', '计算状态'), (formats['heading'],) * 5, '22')
    plot_formulas = []
    for index, point in enumerate(points, heading + 1):
        native.write_row(data, index,
            (point['date'].isoformat(), point['quantity'], point['production'], None, point['reason'] or '已匹配'),
            tuple(formats[role] for role in ('text', 'number', 'number', 'key_rate', 'note')), '18')
        cell_formula, plot_formula = template_formula(f'D{index}', f'B{index}', f'C{index}')
        formula_cell(data[-1], 'D', cell_formula, point['rate'])
        plot_formulas.append(plot_formula)
    date_row = heading + len(points) + 1
    plot_row = date_row + 1
    dates = [point['date'] for point in points]
    exact_dates = use_date_labels(dates)
    date_format = GROUPED_SHORT_DATE_FORMAT
    labels = [grouped_date_label(day, date_format) if exact_dates else excel_day(day, False) for day in dates]
    native.write_row(data, date_row, (None, *labels),
                     (formats['text'], *([formats['text' if exact_dates else 'date']] * len(points))))
    data[-1].set('hidden', '1')
    native.write_row(data, plot_row, (None,) * (len(points) + 1), (formats['rate'],) * (len(points) + 1))
    data[-1].set('hidden', '1')
    for index, (point, formula) in enumerate(zip(points, plot_formulas, strict=True), 2):
        formula_cell(data[-1], get_column_letter(index), formula, point['rate'], error=True)
    dimension = sheet.find(native.tag(X, 'dimension'))
    last_column = re.match('[A-Z]+', dimension.get('ref').split(':')[-1]).group()
    last_column = get_column_letter(max(column_index_from_string(last_column), len(points) + 1))
    dimension.set('ref', f'A1:{last_column}{plot_row}')
    empty_caption = ''
    if all(point['rate'] is None for point in points):
        reasons = list(dict.fromkeys(point['reason'] for point in points if point['quantity'] is not None and point['reason']))
        if len(reasons) == 1 and len(reasons[0]) <= 28:
            empty_caption = '暂无有效不良率 · ' + reasons[0]
        else:
            empty_caption = '暂无有效不良率，请查看下方计算状态'
    parts[chart_part] = chart_xml(points, name, date_row, process + '不良率', horizontal=(date_row, plot_row),
        date_format=date_format, exact_dates=exact_dates, grouped=True,
        process_print=True, empty_caption=empty_caption)
    parts[sheet_part] = native.xml(sheet)


def rate_label_width(value):
    return sum(2 if east_asian_width(character) in {'F', 'W'} else 1.3 if character in 'MW' else 1
               for character in value)


def process_rate_label(label):
    if len(label) <= 4 and all(east_asian_width(character) == 'W' for character in label):
        return '\n'.join(label)
    return label


def use_date_labels(dates):
    return len(dates) > GROUPED_COMPACT_DATES or any(
        (right - left).days != 1 for left, right in zip(dates, dates[1:]))


def grouped_date_label(day, date_format):
    return (f'{day.month}/{day.day}' if date_format == GROUPED_SHORT_DATE_FORMAT
            else f'{day.month}月{day.day}日')


def grouped_column_points(width):
    # Aptos at the workbook's default font size, plus Excel's cell padding.
    return (width * 8 + 5) * .75


def grouped_chart_size(points, title, date_format):
    # Allow room for each horizontal date and its percentage value.
    _, percent_digits = grouped_percent(points)
    point_width = max(29, 4.9 * (percent_digits + 3))
    label_space = sum(max(point_width, 3.7 * rate_label_width(grouped_date_label(point['date'], date_format)) + 5)
                      for point in points)
    width = max(210, label_space + 62)
    columns = math.ceil(width / grouped_column_points(GROUPED_CHART_COLUMN_WIDTH))
    available = columns * grouped_column_points(GROUPED_CHART_COLUMN_WIDTH) - 32
    title_width = rate_label_width(title) * 6.5
    title_size = 1300 if title_width <= available else 1100
    title_lines = max(1, math.ceil(title_width * title_size / (1300 * available)))
    height = (108 if all(point['rate'] is None for point in points)
              else 132 if len(points) <= GROUPED_COMPACT_DATES
              else 147 if len(points) <= GROUPED_DATES_PER_BLOCK else 173)
    return columns, height + (title_lines - 1) * 13, title_size


def grouped_print_settings(widths, heights, bands):
    # At a fixed print scale Excel respects manual page breaks. Leave a
    # margin for printer metrics and keep each table and its chart together.
    sheet_width = sum(map(grouped_column_points, widths))
    page_positions = [0]
    for height in heights:
        page_positions.append(page_positions[-1] + height)
    largest_band = max(page_positions[bottom] - page_positions[top] for top, bottom in bands)
    scale = max(10, min(100, math.floor(100 * TEMPLATE_PRINT_WIDTH / sheet_width),
                        math.floor(100 * TEMPLATE_PRINT_HEIGHT / largest_band)))
    page_height = TEMPLATE_PRINT_HEIGHT * 100 / scale
    breaks = []
    for top, bottom in bands:
        page_top = breaks[-1] if breaks else 0
        if top > page_top and page_positions[bottom] - page_positions[page_top] > page_height:
            breaks.append(top)
    return scale, breaks


def size_overview_date_labels(payload, parts, slots, count):
    """Keep the daily labels legible when Excel scales a large grouped board onto A4."""
    if not slots or count <= GROUPED_COMPACT_DATES:
        return
    with ZipFile(BytesIO(payload)) as archive:
        sheet = native.template_sheet_parts(archive).get('总表')
        if not sheet or native.rel_part(sheet) not in archive.namelist():
            return
        drawing = next((path for kind, path in native.part_links(archive, sheet).values() if kind == 'drawing'), None)
        if not drawing:
            return
        group = native.read(archive, drawing).find('.//' + native.tag(D, 'grpSp'))
        if group is None:
            return
        links = native.part_links(archive, drawing)
    ext = group.find(f'{{{D}}}grpSpPr/{{{A}}}xfrm/{{{A}}}ext')
    board_width = int(ext.get('cx')) / native.EMU_PER_POINT
    for frame in group.findall(native.tag(D, 'graphicFrame')):
        ref = frame.find('.//' + native.tag(C, 'chart'))
        if ref is None:
            continue
        part = links[ref.get(native.tag(R, 'id'))][1]
        if part not in slots:
            continue
        chart = ET.fromstring(parts[part])
        font = chart.find(f'.//{{{C}}}catAx/{{{C}}}txPr//{{{A}}}defRPr')
        if font is None:
            continue
        box = frame.find(f'{{{D}}}xfrm/{{{A}}}ext')
        width, height = (int(box.get(axis)) / native.EMU_PER_POINT for axis in ('cx', 'cy'))
        # A horizontal M/D label can span five glyphs even at the end of a month.
        label_em = 3
        # A wider board leaves more room for dates but should not enlarge them
        # past the chart's 14 pt title or overwhelm its 9–14 pt data labels.
        target = min(7 * board_width / TEMPLATE_PRINT_WIDTH,
                     width * .8 / (count * label_em), height * .14)
        size = max(int(font.get('sz')), round(100 * target))
        font.set('sz', str(min(size, 1200)))
        parts[part] = native.xml(chart)


def append_grouped_rate(payload, report, overview_slots):
    """Print the daily matrix beside one trend for each reporting scope."""
    sections = template_sections(report)
    points = sections[0]['points']
    all_dates = [point['date'] for point in points]
    if sections[0]['id'] != 'overall' or any(
            [point['date'] for point in section['points']] != all_dates for section in sections[1:]):
        raise ValueError('总不良率和各工序必须使用相同的业务日期。')
    period_sheet = bool(report.get('byProcessSheet'))
    if period_sheet:
        # The total occupies the first four rows. Each subsequent matrix belongs to one
        # process, even when two processes have findings with the same original name.
        details = report.get('processReasonDetail', {})
        for section in sections[1:]:
            reasons = details.get(section['label'])
            if reasons is None:
                continue
            section['rules'] = sorted(reasons, key=lambda raw: (-sum(reasons[raw].values()), raw))
            for point in section['points']:
                day = point['date'].isoformat()
                point['counts'] = ({reason: reasons[reason].get(day, 0) for reason in section['rules']}
                                   if point['quantity'] is not None else {})
    captions = reason_labels(label for section in sections for label in section['rules'])
    segment_count = 1 if period_sheet else math.ceil(len(all_dates) / GROUPED_DATES_PER_CHART)
    if len(sections) * segment_count > 120:
        raise ValueError('不良率图表超过 120 张，请缩小日期或工序范围。')
    if overview_slots and (len(overview_slots) != len(sections) or len(set(overview_slots)) != len(sections)):
        raise ValueError('总表不良率图表与统计范围不一致。')
    bundle = RateWorkbook(payload, TEMPLATE_SHEET, after='每日工序失效人员')
    dashboard_slots = set(overview_slots)
    if any(slot not in bundle.parts for slot in overview_slots):
        raise ValueError('不良率图槽尚未创建。')
    date_system = bundle.workbook.find(native.tag(X, 'workbookPr'))
    date1904 = date_system is not None and date_system.get('date1904') in ('1', 'true')
    if date1904 and all_dates[0] < date(1904, 1, 1):
        raise ValueError('不良率日期早于模板所使用的 1904 日期系统。')
    dates = [excel_day(day, date1904) for day in all_dates]
    date_format = GROUPED_SHORT_DATE_FORMAT if len(dates) > GROUPED_COMPACT_DATES else COMPACT_DATE_FORMAT
    rate_format, percent_digits = grouped_percent(
        point for section in sections for point in section['points'])
    formats = {key: str(value) for key, value in styles(
        bundle.parts, grouped=True, date_format=date_format, rate_format=rate_format).items()}
    sheet = ET.Element(native.tag(X, 'worksheet'))
    print_properties = native.add(native.add(sheet, X, 'sheetPr'), X, 'pageSetUpPr')
    native.add(native.add(sheet, X, 'sheetViews'), X, 'sheetView',
               workbookViewId='0', showGridLines='0', zoomScale='90', zoomScaleNormal='90')
    native.add(sheet, X, 'sheetFormatPr', defaultRowHeight=str(GROUPED_ROW_HEIGHT))
    day_count = len(dates) if period_sheet else min(len(dates), GROUPED_DATES_PER_BLOCK)
    date_width = max(11 if date_format == COMPACT_DATE_FORMAT else 9, percent_digits + 5,
                     1 + max((len(format(value, '.15g'))
                               for section in sections for point in section['points']
                               for value in (point['quantity'], point['production'], *point['counts'].values())
                               if value is not None), default=0))
    widths = []
    cols = native.add(sheet, X, 'cols')
    for index, groups in enumerate((sections[:1], sections[1:]), 1):
        widest = max((rate_label_width(captions[label]) for group in groups for label in group['rules']), default=0)
        if period_sheet and index == 1:
            widest = max([rate_label_width('责任工序'), *(rate_label_width(section['label']) for section in sections[1:])])
        elif period_sheet:
            widest = max(widest, rate_label_width('项目 / 判定原因'))
        width = min(32 if period_sheet else 26, max(date_width if index == 2 else 8.43, widest + 2))
        widths.append(width)
        native.add(cols, X, 'col', min=index, max=index, width=width, customWidth='1')
    last_date_column = day_count + (2 if len(sections) > 1 or period_sheet else 1)
    if last_date_column >= 3:
        native.add(cols, X, 'col', min=3, max=last_date_column, width=date_width, customWidth='1')
    native.add(cols, X, 'col', min=last_date_column + 1, max=last_date_column + 1,
               width=GROUPED_GUTTER_WIDTH, customWidth='1')
    chart_left = last_date_column + 1
    data = native.add(sheet, X, 'sheetData')
    merges, scope_rows, chart_plan, charts, bands = [], [], [], [], []
    row_heights = {}
    row = 1

    def gap(number):
        native.add(data, X, 'row', r=number, ht=GROUPED_GAP_HEIGHT, customHeight='1')
        row_heights[number] = GROUPED_GAP_HEIGHT

    def write(number, label, values, style_label='text', style_value='number', height=GROUPED_ROW_HEIGHT, *, group=None):
        lead = [group] if group is not None else []
        leading_style = [formats['group']] if lead else []
        native.write_row(data, number, [*lead, label, *values],
                         [*leading_style, formats[style_label], *[formats[style_value]] * len(values)], str(height))
        row_heights[number] = height
        return data[-1]

    for scope_index, section in enumerate(sections):
        overall = section['id'] == 'overall'
        title = '总不良率' if overall else section['label'] + '不良率'
        first_date_col = 2 if overall and not period_sheet else 3
        label_width = widths[first_date_col - 2]
        group_continuation = None if first_date_col == 2 else ''
        references = []
        for start in range(0, len(dates), day_count):
            chunk = section['points'][start:start + day_count]
            size = len(chunk)
            band_begins = start % GROUPED_DATES_PER_CHART == 0
            if band_begins:
                first = row
            group = process_rate_label(section['label']) if not overall and band_begins else group_continuation
            if period_sheet and overall:
                group = '责任工序'
            date_header = write(row, '项目 / 判定原因' if period_sheet else '日期',
                                dates[start:start + size], 'heading', 'date', group=group)
            if period_sheet and overall:
                date_header[0].set('s', formats['heading'])
            write(row + 1, '产量', [point['production'] for point in chunk],
                  group='合计' if period_sheet and overall else group_continuation)
            reasons = [] if period_sheet and overall and len(sections) > 1 else list(section['rules'])
            quantities = [point['quantity'] for point in chunk]
            formula_positions = []
            for index, point in enumerate(chunk):
                counts = [point['counts'].get(reason) for reason in reasons]
                quantity = quantities[index]
                if (not overall and counts and quantity is not None and None not in counts
                        and math.isclose(sum(counts), quantity, rel_tol=1e-12, abs_tol=1e-12)):
                    formula_positions.append((index + first_date_col, quantity))
                    quantities[index] = None
            quantity_row = write(row + 2, '不良数', quantities, group=group_continuation)
            for index, quantity in formula_positions:
                column = get_column_letter(index)
                end = row + 3 + len(reasons)
                cell_range = f'{column}{row + 4}' if len(reasons) == 1 else f'{column}{row + 4}:{column}{end}'
                formula_cell(quantity_row, column, f'SUM({cell_range})', quantity)
            rate_row = write(row + 3, '不良率', [None] * size, style_value='key_rate', group=group_continuation)
            for index, point in enumerate(chunk, first_date_col):
                column = get_column_letter(index)
                rate_ref = f'{column}{row + 3}'
                normal, plot = template_formula(rate_ref, f'{column}{row + 2}', f'{column}{row + 1}')
                formula_cell(rate_row, column, normal, point['rate'])
                references.append(plot)
            row += 4
            for reason in reasons:
                label = captions[reason]
                lines = math.ceil(rate_label_width(label) / (label_width - 1))
                write(row, label, [point['counts'].get(reason) for point in chunk],
                      'reason' if lines == 1 else 'keywords',
                      height=lines * GROUPED_ROW_HEIGHT + (3 if lines > 1 else 0), group=group_continuation)
                row += 1
            end = start + size
            if end % GROUPED_DATES_PER_CHART and end < len(dates):
                gap(row)
                row += 1
                continue

            if period_sheet and overall:
                merges.append(f'A{first + 1}:A{row - 1}')
            elif not overall:
                merges.append(f'A{first}:A{row - 1}')
            if period_sheet and not overall:
                # The process tab owns this curve; keep its values here for comparison.
                bands.append((first - 1, row - 1))
                if scope_index + 1 < len(sections):
                    gap(row)
                    row += 1
                continue
            first_point = (start // GROUPED_DATES_PER_CHART) * GROUPED_DATES_PER_CHART
            trend = section['points'][first_point:end]
            segment = start // GROUPED_DATES_PER_CHART + 1
            chart_title = title if segment_count == 1 else f'{title}（{segment}/{segment_count}）'
            chart_columns, chart_height, title_size = grouped_chart_size(trend, chart_title, date_format)
            top = first - 1
            bottom = top
            actual_height = 0
            while actual_height < chart_height:
                bottom += 1
                actual_height += row_heights.get(bottom, GROUPED_ROW_HEIGHT)
            if period_sheet and len(dates) > GROUPED_DATES_PER_BLOCK:
                # Put the trend directly below a wide monthly table, within its date columns.
                chart_rows = bottom - top
                top, bottom = row, row + chart_rows
                bounds = (0, top, last_date_column, bottom)
            else:
                bounds = (chart_left, top, chart_left + chart_columns, bottom)
            chart_plan.append((scope_index, first_point, trend, chart_title, title_size, bounds))
            if not period_sheet:
                row = max(row, bottom + 1)
            bands.append((first - 1, row - 1))
            if end < len(dates) or scope_index + 1 < len(sections):
                gap(row)
                row += 1
        if not period_sheet or overall:
            scope_rows.append((title, section['points'], references))

    if period_sheet:
        index, first, trend, title, size, bounds = chart_plan[0]
        left, top, right, bottom = bounds
        if len(dates) > GROUPED_DATES_PER_BLOCK:
            # Place the total curve after all tabulated process/reason pairs.
            height = bottom - top
            top, bottom = row, row + height
            chart_plan[0] = (index, first, trend, title, size, (left, top, right, bottom))
            bands.append((top, bottom))
        row = max(row, bottom + 1)
    exact_dates = use_date_labels(all_dates)
    visible_last = row - 1
    date_row = visible_last + 1
    write(date_row, '趋势日期', dates, 'text', 'date').set('hidden', '1')
    if exact_dates:
        date_labels = [grouped_date_label(day, GROUPED_SHORT_DATE_FORMAT) for day in all_dates]
        write(date_row + 1, '趋势日期标签', date_labels, 'text', 'text').set('hidden', '1')
    first_plot_row = date_row + 1 + int(exact_dates)
    chart_date_row = date_row + int(exact_dates)
    for index, (title, trend, references) in enumerate(scope_rows):
        plot_row = first_plot_row + index
        helpers = write(plot_row, '趋势数据', [None] * len(dates), style_value='rate')
        helpers.set('hidden', '1')
        for column, (point, formula) in enumerate(zip(trend, references, strict=True), 2):
            formula_cell(helpers, get_column_letter(column), formula, point['rate'], error=True)
        if overview_slots:
            bundle.parts[overview_slots[index]] = chart_xml(
                trend, bundle.name, chart_date_row, title, horizontal=(chart_date_row, plot_row),
                date1904=date1904, date_format=GROUPED_SHORT_DATE_FORMAT, stroke_color='156082',
                exact_dates=exact_dates, grouped=True)

    for scope_index, first, trend, title, title_size, bounds in chart_plan:
        part = unique_part(bundle.parts, 'xl/charts', 'rateTrend')
        bundle.parts[part] = chart_xml(
            trend, bundle.name, chart_date_row, title, horizontal=(chart_date_row, first_plot_row + scope_index),
            date1904=date1904, date_format=GROUPED_SHORT_DATE_FORMAT, stroke_color='156082', grouped=True,
            first_column=first + 2, exact_dates=exact_dates, title_size=title_size)
        charts.append((f'rId{len(charts) + 1}', part, bounds))

    if merges:
        merge_node = native.add(sheet, X, 'mergeCells', count=len(merges))
        for ref in merges:
            native.add(merge_node, X, 'mergeCell', ref=ref)
    native.add(sheet, X, 'printOptions', horizontalCentered='1')
    native.add(sheet, X, 'pageMargins', left='0.25', right='0.25', top='0.3', bottom='0.3',
               header='0.1', footer='0.1')
    heights = [row_heights.get(number, GROUPED_ROW_HEIGHT) for number in range(1, visible_last + 1)]
    last_column = max(bounds[2] for _, _, bounds in charts)
    if last_column > chart_left:
        native.add(cols, X, 'col', min=chart_left + 1, max=last_column,
                   width=GROUPED_CHART_COLUMN_WIDTH, customWidth='1')
    print_widths = [*widths, *([date_width] * max(0, last_date_column - 2)), GROUPED_GUTTER_WIDTH,
                    *([GROUPED_CHART_COLUMN_WIDTH] * (last_column - chart_left))]
    scale, print_breaks = grouped_print_settings(print_widths, heights, bands)
    single_page = len(dates) <= GROUPED_DATES_PER_BLOCK and (
        min(scale, 100 * TEMPLATE_PRINT_HEIGHT / sum(heights)) >= 70)
    print_properties.set('fitToPage', '1' if single_page else '0')
    setup = {'paperSize': '9', 'orientation': 'landscape', 'blackAndWhite': '1'}
    if single_page:
        native.add(sheet, X, 'pageSetup', **setup, fitToWidth='1', fitToHeight='1')
    else:
        native.add(sheet, X, 'pageSetup', **setup, scale=scale)
        if print_breaks:
            breaks = native.add(sheet, X, 'rowBreaks', count=len(print_breaks), manualBreakCount=len(print_breaks))
            for row_index in print_breaks:
                native.add(breaks, X, 'brk', id=row_index, min='0', max='16383', man='1')
    end_letter = get_column_letter(last_column)
    size_overview_date_labels(payload, bundle.parts, dashboard_slots, len(dates))
    result = bundle.serialize(sheet, charts, f'$A$1:${end_letter}${visible_last}', recalculate=True)
    valid = sum(point['rate'] is not None for point in points)
    complete = valid == len(points)
    quantity = sum(point['quantity'] or 0 for point in points)
    production = sum(point['production'] or 0 for point in points)
    return result, {
        'sheet': bundle.name, 'sheetIndex': bundle.index, 'chartCount': len(charts),
        'points': len(points), 'validPoints': valid, 'complete': complete,
        'overallRate': quantity / production if complete else None,
        'quantity': quantity if any(point['quantity'] is not None for point in points) else None,
        'production': production if any(point['production'] is not None for point in points) else None,
    }


def append_template_rate(payload, report, *, prototype=None, overview_slots=(), reference_visual=None, daily_slots=()):
    """Insert the horizontal daily worksheet used by the reference workbook."""
    if isinstance(report, dict) and report.get('layout') == 'groupedDaily':
        return append_grouped_rate(payload, report, overview_slots)
    sections = template_sections(report)
    points, rules = sections[0]['points'], sections[0]['rules']
    expanded = bool(report.get('sections'))
    period_summary = report.get('periodSummary')
    chart_count = template_rate_chart_count(report)
    if expanded and chart_count > 120:
        raise ValueError('不良率图表超过 120 张，请减少工序或缩小日期范围。')
    daily_keys = daily_rate_chart_keys(report)
    if overview_slots and (len(overview_slots) > chart_count or
                           (not period_summary and len(overview_slots) != chart_count)):
        raise ValueError('总表不良率图槽数量与业务日期范围不一致。')
    if daily_slots and len(daily_slots) != len(daily_keys):
        raise ValueError('人员日报不良率图槽数量与所选曲线不一致。')
    slots = [*overview_slots, *daily_slots]
    if len(set(slots)) != len(slots):
        raise ValueError('不良率图槽不能重复。')
    bundle = RateWorkbook(payload, TEMPLATE_SHEET,
                          after='每日工序失效人员' if expanded else DAILY_PERSONNEL_SHEET)
    if any(not isinstance(slot, str) or not slot.startswith('xl/charts/') or
           not slot.endswith('.xml') or slot not in bundle.parts for slot in slots):
        raise ValueError('不良率图槽尚未创建。')
    date_system = bundle.workbook.find(native.tag(X, 'workbookPr'))
    date1904 = date_system is not None and date_system.get('date1904') in ('1', 'true')
    if date1904 and any(section['points'][0]['date'] < date(1904, 1, 1) for section in sections):
        raise ValueError('不良率日期早于模板所使用的 1904 日期系统。')
    if expanded:
        reference_visual = None
    formats = {key: str(value) for key, value in styles(
        bundle.parts, template=True,
        date_format=COMPACT_DATE_FORMAT if expanded else TEMPLATE_DATE_FORMAT).items()}
    sheet = ET.Element(native.tag(X, 'worksheet'))
    native.add(native.add(sheet, X, 'sheetPr'), X, 'pageSetUpPr', fitToPage='1')
    view = native.add(native.add(sheet, X, 'sheetViews'), X, 'sheetView', workbookViewId='0', showGridLines='0')
    native.add(view, X, 'pane', xSplit='1', topLeftCell='B1', activePane='topRight', state='frozen')
    native.add(sheet, X, 'sheetFormatPr', defaultRowHeight='15')
    cols = native.add(sheet, X, 'cols')
    label_width, day_width = 30, 13
    native.add(cols, X, 'col', min=1, max=1, width=label_width, customWidth='1')
    native.add(cols, X, 'col', min=2, max=TEMPLATE_DAYS_PER_PAGE + 1, width=day_width, customWidth='1')
    data = native.add(sheet, X, 'sheetData')
    merges, charts, page_breaks, positions = [], [], [], []
    chunks = []
    for section in sections:
        for start in range(0, len(section['points']), TEMPLATE_DAYS_PER_PAGE):
            chunks.append({**section, 'chunk': section['points'][start:start + TEMPLATE_DAYS_PER_PAGE],
                           'page': start // TEMPLATE_DAYS_PER_PAGE + 1,
                           'pages': math.ceil(len(section['points']) / TEMPLATE_DAYS_PER_PAGE)})
    overview_index = 0
    daily_parts = {}
    row = 1
    table_row_height = float(reference_visual['rowHeight']) if reference_visual else 17
    chart_height = float(reference_visual['height']) if reference_visual else TEMPLATE_CHART_HEIGHT
    # Readable chart and note widths even when only one date is selected.
    last_column = max(6, min(max(len(section['points']) for section in sections), TEMPLATE_DAYS_PER_PAGE) + 1)
    width = ((label_width * 8 + 5) + (last_column - 1) * (day_width * 8 + 5)) * .75
    reference_plot_width = max(reference_visual['width'], width) if reference_visual else width
    if reference_visual:
        plot_right = reference_visual['left'] + (reference_visual['width'] if len(points) == 1 else reference_plot_width)
        while width < plot_right:
            last_column += 1
            width += (day_width * 8 + 5) * .75
    end_column = get_column_letter(last_column)
    print_scale = min(1, TEMPLATE_PRINT_WIDTH / width)
    rows_per_page = math.floor(TEMPLATE_PRINT_HEIGHT / print_scale)

    def values_row(number, title, values, label_style, value_style, height='17'):
        if reference_visual:
            height = str(table_row_height)
        native.write_row(data, number, [title, *values],
                         [formats[label_style], *[formats[value_style]] * len(values)], height)

    def note_row(number, label, detail, style='note', height='17'):
        values_row(number, label, [detail], 'heading' if style == 'heading' else 'text', style, height)
        merges.append(f'B{number}:{end_column}{number}')

    def print_break():
        if row > 1 and (not page_breaks or page_breaks[-1] != row - 1):
            page_breaks.append(row - 1)

    summary_rows, period_refs = {}, {}
    if period_summary:
        note_row(row, '统计范围', report['scope'], 'heading', '31')
        row += 1
        note_row(row, '产量来源', report['productionName'], 'note', '23')
        row += 1
        native.write_row(data, row, ('筛选范围', '不良数量', '匹配产量', '不良率', '统计状态'),
                         (formats['heading'],) * 5, '20')
        row += 1
        for item in sections:
            if row > 4 and (row - 4) % 24 == 0:
                print_break()
            points_for_scope = item['points']
            complete = all(point['rate'] is not None for point in points_for_scope)
            qty = sum(point['quantity'] or 0 for point in points_for_scope)
            amount = sum(point['production'] or 0 for point in points_for_scope) if complete else None
            status = '已匹配' if complete else '部分日期或班次未匹配'
            native.write_row(data, row, (item['label'], None, None, None, status),
                             (formats['text'], formats['number'], formats['input'], formats['key_rate'],
                              formats['note']), '18')
            summary_rows[item['id']] = (data[-1], qty, amount)
            period_refs[item['id']] = ([], [])
            row += 1
        print_break()

    for block, block_data in enumerate(chunks, 1):
        chunk, rules, page = block_data['chunk'], block_data['rules'], block_data['page']
        if block > 1:
            print_break()
        date_row = row
        dates = [excel_day(point['date'], date1904) for point in chunk]
        values_row(row, block_data['label'] + '日期' if expanded else '日期', dates, 'heading', 'date', '20')
        values_row(row + 1, '产量', [point['production'] for point in chunk], 'text', 'input')
        values_row(row + 2, '不良数', [point['quantity'] for point in chunk], 'text', 'input')
        values_row(row + 3, '不良率', [None] * len(chunk), 'heading', 'key_rate', '20')
        rate_row = data[-1]
        if period_summary:
            last_date = get_column_letter(len(chunk) + 1)
            for refs, measure_row in zip(period_refs[block_data['id']], (row + 2, row + 1), strict=True):
                refs.append(f'B{measure_row}:{last_date}{measure_row}')
        block_height = 4 * table_row_height if reference_visual else 74
        section = row + 4
        reason_specs = []
        for label in rules:
            visible_count = (not expanded or block_data['id'] == 'overall' or any(
                point['counts'].get(label) for point in block_data['points']) or
                f"reason:{block_data['id']}:{label}" in report.get('dailyRateIds', []))
            if visible_count and block_height + table_row_height + 17 + chart_height > rows_per_page:
                row = section
                print_break()
                values_row(section, '日期', dates, 'heading', 'date', '20')
                section += 1
                block_height = 20
            values_row(section, label, [point['counts'].get(label) for point in chunk], 'text', 'number')
            if not visible_count:
                data[-1].set('hidden', '1')
            quantity_row = section
            section += 1
            block_height += table_row_height if visible_count else 0
            if expanded and block_data['reasonScope'] != 'quantities':
                values_row(section, label + '不良率', [None] * len(chunk), 'text', 'rate')
                formula_row = data[-1]
                formula_row.set('hidden', '1')
                rate_values = []
                for index, point in enumerate(chunk, 2):
                    col = get_column_letter(index)
                    qty, amount = point['counts'].get(label), point['production']
                    value = qty / amount if qty is not None and amount and qty <= amount else None
                    normal, _ = template_formula(f'{col}{section}', f'{col}{quantity_row}', f'{col}{date_row + 1}')
                    formula_cell(formula_row, col, normal, value)
                    rate_values.append(value)
                reason_specs.append({'label': label, 'quantity_row': quantity_row,
                                     'rate_row': section, 'rates': rate_values})
                section += 1
        if expanded:
            values_row(section, '统计状态', [point['reason'] or '已匹配' for point in chunk], 'text', 'note', '34')
            section += 1
        if not reference_visual:
            detail = ('不良数按筛选后的数量求和。缺失或无效产量保持空白。' if period_summary else
                      '不良数按原始数量非空计数。浅蓝色格可更正；产量有效时计算，空白率值不按零处理。'
                      if expanded else '浅蓝色单元格可填写或更正。产量大于零且不良数有效时计算不良率。')
            note_row(section, '填写说明', detail)
        helper_row = section if reference_visual else section + 1
        values_row(helper_row, '趋势辅助值', [None] * len(chunk), 'text', 'rate')
        helper = data[-1]
        helper.set('hidden', '1')
        for index, point in enumerate(chunk, 2):
            col = get_column_letter(index)
            normal, plot = template_formula(f'{col}{date_row + 3}', f'{col}{date_row + 2}', f'{col}{date_row + 1}')
            formula_cell(rate_row, col, normal, point['rate'])
            formula_cell(helper, col, plot, point['rate'], error=True)
        helper_bottom = helper_row
        for spec in reason_specs:
            helper_bottom += 1
            values_row(helper_bottom, spec['label'] + '趋势辅助值', [None] * len(chunk), 'text', 'rate')
            data[-1].set('hidden', '1')
            spec['helper_row'] = helper_bottom
            for index, value in enumerate(spec['rates'], 2):
                col = get_column_letter(index)
                formula = f"IF(ISNUMBER({col}{spec['rate_row']}),{col}{spec['rate_row']},NA())"
                formula_cell(data[-1], col, formula, value, error=True)
        current = chunks[block - 1]
        title = (current['label'] if expanded else '每日') + '不良率'
        if current['pages'] > 1:
            title += f"（{page}/{current['pages']}）"
        chart_part = unique_part(bundle.parts, 'xl/charts', 'rateTrend')
        bundle.parts[chart_part] = template_chart_xml(
            chunk, bundle.name, date_row, helper_row, title, prototype=prototype, date1904=date1904)
        if expanded:
            bundle.parts[chart_part] = format_rate_dates(bundle.parts[chart_part], title)
        if overview_index < len(overview_slots):
            # The total drawing owns these reserved independent chart parts.
            # Identical table bindings keep both native views editable together.
            bundle.parts[overview_slots[overview_index]] = bundle.parts[chart_part]
        overview_index += 1
        daily_parts[f"{current['id']}::page:{page}"] = bundle.parts[chart_part]
        bottom = helper_bottom + math.ceil(chart_height / 15)
        if reference_visual:
            visible = {int(node.get('r')): (0 if node.get('hidden') == '1' else float(node.get('ht', '15')))
                       for node in data}
            top = sum(visible.get(index, 15) for index in range(1, helper_row))
            top += reference_visual['gap']
            plot_width = reference_visual['width'] if len(chunk) == 1 else reference_plot_width
            positions.append((reference_visual['left'], top, plot_width, chart_height))
            reserved_rows = math.ceil((reference_visual['gap'] + chart_height + 15) / 15)
            bottom = helper_row + reserved_rows
            for blank in range(helper_row + 1, bottom + 1):
                native.add(data, X, 'row', r=blank, ht='15', customHeight='1')
        charts.append((f'rId{len(charts) + 1}', chart_part, (0, helper_bottom, last_column, bottom)))
        row = bottom + 1
        comparison_specs = [spec for spec in reason_specs if spec['label'] in current['chartLabels']]
        if comparison_specs:
            # Hidden formula rows make grid-row counts a poor proxy for Excel's
            # physical print height. Keep the comparison graphic on a fresh
            # page rather than allowing an automatic break through its frame.
            print_break()
            part = unique_part(bundle.parts, 'xl/charts', 'rateTrend')
            bundle.parts[part] = reason_rate_xml(
                chunk, bundle.name, date_row, comparison_specs, current['label'] + '分原因不良率',
                prototype=prototype, date1904=date1904, show_legend=True)
            if overview_index < len(overview_slots):
                bundle.parts[overview_slots[overview_index]] = bundle.parts[part]
            overview_index += 1
            reason_bottom = row + 16
            charts.append((f'rId{len(charts) + 1}', part, (0, row, last_column, reason_bottom)))
            row = reason_bottom + 1
            for spec in reason_specs:
                key = f"reason:{current['id']}:{spec['label']}::page:{page}"
                if key in daily_keys:
                    daily_parts[key] = reason_rate_xml(
                        chunk, bundle.name, date_row, [spec], current['label'] + '·' + spec['label'] + '不良率',
                        prototype=prototype, date1904=date1904)
        if reference_visual:
            note_row(row, '填写说明', '浅蓝色单元格可填写或更正。产量大于零且不良数有效时计算不良率。')
            row += 1

    if rules and not period_summary:
        rule_note = '同组关键词需同时命中，不同组满足任一即可。修改规则后，请从工作台重新导出。'
        note_width = max(20, int((last_column - 1) * day_width * .52))
        if block_height + 17 + chart_height + 40 > rows_per_page:
            print_break()
            block_height = 0
        else:
            block_height += 17 + chart_height
        note_row(row, '项目关键字', rule_note, 'heading', '31')
        block_height += 31
        row += 1
        for label, groups in rules.items():
            detail = ' ／ '.join(' ＋ '.join(group) for group in groups) if groups else '—'
            height = min(405, 17 * max(1, math.ceil(len(detail) / note_width)))
            if block_height + height > rows_per_page:
                print_break()
                note_row(row, '项目关键字', rule_note, 'heading', '31')
                block_height = 31
                row += 1
            note_row(row, label, detail, 'keywords', str(height))
            block_height += height
            row += 1
        row -= 1

    for item in sections:
        if not period_summary:
            break
        identity = item['id']
        summary_row, qty, amount = summary_rows[identity]
        for column, references, total in zip(('B', 'C'), period_refs[identity], (qty, amount), strict=True):
            joined = ','.join(references)
            # A missing defect day contributes no quantity to the visible subtotal;
            # the rate stays blank until every included date has both measures.
            count = (len(item['points']) if column == 'C' else 1)
            guard = '=' if column == 'C' else '>='
            formula_cell(summary_row, column, f'IF(COUNT({joined}){guard}{count},SUM({joined}),"")', total)
        summary_index = summary_row.get('r')
        normal, _ = template_formula(f'D{summary_index}', f'B{summary_index}', f'C{summary_index}')
        formula_cell(summary_row, 'D', normal, qty / amount if amount else None)

    merge_node = native.add(sheet, X, 'mergeCells', count=len(merges))
    for ref in merges:
        native.add(merge_node, X, 'mergeCell', ref=ref)
    native.add(sheet, X, 'printOptions', horizontalCentered='1')
    native.add(sheet, X, 'pageMargins', left='0.25', right='0.25', top='0.3', bottom='0.3',
               header='0.1', footer='0.1')
    native.add(sheet, X, 'pageSetup', paperSize='9', orientation='landscape', fitToWidth='1',
               fitToHeight='0', blackAndWhite='1')
    if page_breaks:
        if len(page_breaks) > 1026:
            raise ValueError('不良率表超过 Excel 打印分页上限，请缩小日期范围。')
        breaks = native.add(sheet, X, 'rowBreaks', count=len(page_breaks), manualBreakCount=len(page_breaks))
        for ident in page_breaks:
            native.add(breaks, X, 'brk', id=ident, min='0', max='16383', man='1')
    drawing_override = reference_drawing(sheet, charts, positions) if reference_visual else None
    for slot, key in zip(daily_slots, daily_keys, strict=bool(daily_slots)):
        bundle.parts[slot] = daily_parts[key]
    payload = bundle.serialize(sheet, charts, f'$A$1:${end_column}${row}', recalculate=True,
                               drawing_override=drawing_override)
    good = sum(point['rate'] is not None for point in points)
    complete = good == len(points)
    quantity = sum(point['quantity'] or 0 for point in points)
    production = sum(point['production'] or 0 for point in points)
    return payload, {
        'sheet': bundle.name, 'sheetIndex': bundle.index, 'pages': len(page_breaks) + 1,
        'points': len(points), 'validPoints': good, 'complete': complete,
        'overallRate': quantity / production if complete else None,
        'quantity': quantity if any(point['quantity'] is not None for point in points) else None,
        'production': production if any(point['production'] is not None for point in points) else None,
    }

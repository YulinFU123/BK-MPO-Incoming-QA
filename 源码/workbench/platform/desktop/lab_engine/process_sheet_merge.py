"""Place the printable comparison inside its process worksheet."""

from xml.etree import ElementTree as ET

from openpyxl.utils.cell import column_index_from_string, coordinate_from_string, get_column_letter, range_boundaries

from .original_report import X, add, tag, xml


def shifted_cell(reference, columns, rows):
    column, row = coordinate_from_string(reference)
    return get_column_letter(column_index_from_string(column) + columns) + str(row + rows)


def fit_rows(source_rows, existing_rows, own_rows):
    """Fit comparison text to the left sheet’s immutable row heights."""
    fitted = {}
    first = 1
    height = 0
    for row in source_rows:
        required = float(row.get('ht', '14'))
        last, available = first, 0
        while last <= own_rows:
            existing = existing_rows.get(last)
            if existing is not None and existing.get('hidden') == '1':
                first, available = last + 1, 0
            else:
                available += float(existing.get('ht', '15')) if existing is not None else 15
                if available + 2 >= required:
                    break
            last += 1
        if last > own_rows:
            first, available = last, required
        fitted[int(row.get('r'))] = (first, last)
        height += available
        first = last + 1
    return fitted, height


def comparison_page_height(sheet, process_ranges, compare_columns):
    # A4 landscape in points. Excel fits the sheet to the widest print area.
    # A lower-bound 7-pixel digit width conservatively estimates the shrink.
    margins = sheet.find(tag(X, 'pageMargins'))
    page_width = 841.92 - 72 * sum(float(margins.get(edge)) for edge in ('left', 'right'))
    page_height = 595.32 - 72 * sum(float(margins.get(edge)) for edge in ('top', 'bottom'))
    column_widths = {
        index: float(column.get('width'))
        for column in sheet.find(tag(X, 'cols'))
        for index in range(int(column.get('min')), int(column.get('max')) + 1)
    }
    spans = [(first, last) for first, _, last, _ in map(range_boundaries, process_ranges)]
    widest = max(sum(column_widths.get(index, 8.) for index in range(first, last + 1))
                 for first, last in (*spans, compare_columns))
    return (page_height - 18) * max(1., widest * 5.25 / page_width)


def comparison_page_rows(data, positions, limit):
    """Split only between complete logical rows, including their merged cells."""
    heights = {int(row.get('r')): 0. if row.get('hidden') == '1' else float(row.get('ht', '15')) for row in data}
    groups = iter(positions.values())
    first, end = next(groups)
    occupied = sum(heights.get(number, 15.) for number in range(first, end + 1))
    for start, last in groups:
        additional = sum(heights.get(number, 15.) for number in range(end + 1, last + 1))
        if occupied + additional > limit:
            yield first, end
            first = start
            occupied = sum(heights.get(number, 15.) for number in range(start, last + 1))
        else:
            occupied += additional
        end = last
    yield first, end


def add_comparison(parts, entry, brief_xml, brief_area, navigation_style):
    """Place the comparison beside the main sheet and keep both print areas."""
    name, part, process_area = entry
    sheet = ET.fromstring(parts[part])
    brief = ET.fromstring(brief_xml)
    dimension = sheet.find(tag(X, 'dimension'))
    _, _, own_columns, own_rows = range_boundaries(dimension.get('ref'))
    _, _, brief_columns, brief_rows = range_boundaries(brief_area.rsplit('!', 1)[1])
    quoted = "'" + name.replace("'", "''") + "'!"
    ranges = process_area.removeprefix(quoted).split(',' + quoted)
    right_edge = max(14, *(range_boundaries(area)[2] for area in ranges))
    columns = right_edge + 1
    data = sheet.find(tag(X, 'sheetData'))
    existing_rows = {int(row.get('r')): row for row in data}
    brief_data = brief.find(tag(X, 'sheetData'))
    positions, brief_height = fit_rows(brief_data, existing_rows, own_rows)
    final_row = positions[brief_rows][1]
    start = get_column_letter(columns + 1)
    end = get_column_letter(columns + brief_columns)
    dimension.set('ref', f'A1:{get_column_letter(max(own_columns, columns + brief_columns))}'
                          f'{max(own_rows, final_row)}')

    sheet_columns = sheet.find(tag(X, 'cols'))
    for column in list(sheet_columns):
        if int(column.get('min')) > columns:
            sheet_columns.remove(column)
    for column in brief.find(tag(X, 'cols')):
        for edge in ('min', 'max'):
            column.set(edge, str(int(column.get(edge)) + columns))
        sheet_columns.append(column)

    shortcut = add(data[0], X, 'c', r='L1', s=navigation_style, t='inlineStr')
    add(add(shortcut, X, 'is'), X, 't').text = '点这里看今昨对照'
    merges = sheet.find(tag(X, 'mergeCells'))
    add(merges, X, 'mergeCell', ref='L1:N1')
    brief_merges = {}
    merged_blanks = set()
    for merged in brief.find(tag(X, 'mergeCells')):
        reference = merged.get('ref')
        first, last = reference.split(':')
        brief_merges[first] = last
        first_column, first_row, last_column, last_row = range_boundaries(reference)
        merged_blanks.update(f'{get_column_letter(column)}{number}'
                             for number in range(first_row, last_row + 1)
                             for column in range(first_column, last_column + 1))
    merged_blanks.difference_update(brief_merges)

    styled_merges = []
    for row in brief_data:
        number = int(row.get('r'))
        first, last = positions[number]
        target = existing_rows.get(first)
        if target is None:
            target = add(data, X, 'row', r=first)
            existing_rows[first] = target
            if first > own_rows:
                target.attrib.update(ht=row.get('ht', '14'), customHeight='1')
        for cell in row:
            ref = cell.get('r')
            if ref in merged_blanks:
                # The merged anchor supplies the style for the complete fitted range.
                continue
            new_ref = shifted_cell(ref, columns, first - number)
            cell.set('r', new_ref)
            target.append(cell)
            last_ref = shifted_cell(brief_merges.get(ref, ref), columns, last - number)
            if last_ref != new_ref:
                reference = f'{new_ref}:{last_ref}'
                add(merges, X, 'mergeCell', ref=reference)
                styled_merges.append((reference, new_ref, cell.get('s')))

    # Excel reads border edges from the full merged range, including the
    # lower and right cells. Retain the source fill without repeating values.
    styled_rows = {}
    for reference, anchor, style in styled_merges:
        start_col, start_row, end_col, end_row = range_boundaries(reference)
        for number in range(start_row, end_row + 1):
            target = existing_rows.get(number)
            if target is None:
                target = add(data, X, 'row', r=number)
                existing_rows[number] = target
            if number not in styled_rows:
                styled_rows[number] = {cell.get('r') for cell in target}
            used = styled_rows[number]
            for column in range(start_col, end_col + 1):
                ref = get_column_letter(column) + str(number)
                if ref != anchor and ref not in used:
                    add(target, X, 'c', r=ref, s=style)
                    used.add(ref)
    for number in styled_rows:
        target = existing_rows[number]
        target[:] = sorted(target, key=lambda cell: column_index_from_string(coordinate_from_string(cell.get('r'))[0]))

    data[:] = sorted(data, key=lambda row: int(row.get('r')))
    merges.set('count', str(len(merges)))

    links = ET.Element(tag(X, 'hyperlinks'))
    sheet.insert(list(sheet).index(sheet.find(tag(X, 'printOptions'))), links)
    first_row = positions[1][0]
    brief_title = f'{start}{first_row}'
    add(links, X, 'hyperlink', ref='L1', location=quoted + brief_title, tooltip='跳到本工序今昨对照')
    add(links, X, 'hyperlink', ref=brief_title, location=quoted + 'A1', tooltip='点标题回工序明细')

    page_height = comparison_page_height(sheet, ranges, (columns + 1, columns + brief_columns))
    pages = list(comparison_page_rows(data, positions, page_height))
    if len(pages) > 1 or brief_height > 550 or brief.find(tag(X, 'pageSetup')).get('fitToHeight') == '0':
        sheet.find(tag(X, 'pageSetup')).set('fitToHeight', '0')
    parts[part] = xml(sheet)
    areas = (f'{quoted}${start}${first}:${end}${last}' for first, last in pages)
    print_area = ','.join((*areas, process_area))
    return name, part, print_area

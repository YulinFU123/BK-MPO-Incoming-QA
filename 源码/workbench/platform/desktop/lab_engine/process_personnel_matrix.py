"""Printable cause-by-person matrices for process worksheets."""

from dataclasses import dataclass
from datetime import timedelta
from math import ceil
from unicodedata import east_asian_width
from xml.etree import ElementTree as ET

from openpyxl.utils import get_column_letter

from .original_report import X, add, detail_border_formats, tag, write_row, xml


PEOPLE_PER_PAGE = 8
REASON_HEIGHT_BUDGET = 390
MATRIX_PRINT_HEIGHT = 550
MATRIX_GAP = 6


def font_width(text):
    return sum(1 if east_asian_width(character) in {'F', 'W'} else .55 for character in text)


def cell_height(text, width, *, line_height=14, padding=3):
    lines = sum(max(1, ceil(font_width(line) / width)) for line in str(text).split('\n'))
    return min(409, line_height * lines + padding)


@dataclass(frozen=True)
class MatrixPage:
    people: tuple
    reasons: tuple
    first: int
    person_group: int
    reason_group: int

    @property
    def header_rows(self):
        return 3 if self.first == 1 else 1

    @property
    def last(self):
        return self.first + self.header_rows + 1 + len(self.reasons)

    @property
    def end_column(self):
        return get_column_letter(len(self.people) + 3)


class PersonnelMatrix:
    def __init__(self, title, day, unit, owners, reasons, formats, column_widths):
        self.title = f'{title}工序人员不良明细'
        self.day = day
        self.unit = unit
        self.reasons = reasons
        self.formats = formats
        self.column_widths = column_widths
        self.total = sum(sum(counts) for _, *counts in owners)
        self.people_groups = ceil(len(owners) / PEOPLE_PER_PAGE)
        sections = []
        current, height = [], 0
        for index, reason in enumerate(reasons):
            row_height = cell_height(reason, 12) - 1
            if current and height + row_height > REASON_HEIGHT_BUDGET:
                sections.append(tuple(current))
                current, height = [], 0
            current.append((index, reason, row_height))
            height += row_height
        sections.append(tuple(current))
        self.reason_groups = len(sections)
        self.pages = []
        first = 1
        for start in range(0, len(owners), PEOPLE_PER_PAGE):
            people = tuple(owners[start:start + PEOPLE_PER_PAGE])
            for group, section in enumerate(sections, 1):
                page = MatrixPage(people, section, first, start // PEOPLE_PER_PAGE + 1, group)
                self.pages.append(page)
                first = page.last + 2
        self.end = self.pages[-1].last

    def write(self, data):
        fmt = self.formats
        merges, areas = [], []
        print_first, print_last, print_end, print_height = 1, 0, 0, 0
        if isinstance(self.day, tuple):
            from datetime import date
            start, end = self.day
            next_day = date.fromisoformat(end) + timedelta(days=1)
            scope = f'业务日期 {start} 至 {end}    判定时间 {start} 07:00 至 {next_day} 07:00 前'
        else:
            next_day = self.day + timedelta(days=1)
            scope = f'业务日 {self.day}    统计区间 {self.day} 07:00 至 {next_day} 07:00 前'
        summary = f'单位 {self.unit}    工序总计 {self.total:g}'
        multiple_pages = len(self.pages) > 1
        for page in self.pages:
            end = page.end_column
            start = page.first
            group_label = f'人员组 {page.person_group}/{self.people_groups}'
            if self.reason_groups > 1:
                group_label += f'    原因组 {page.reason_group}/{self.reason_groups}'
            if start == 1:
                first_summary = summary
                if multiple_pages:
                    first_summary += f'    {group_label}    原因合计为本组人员合计'
                headers = ((self.title, 'title', 27), (scope, 'metadata', 18), (first_summary, 'metadata', 18))
            else:
                headers = ((group_label, 'metadata', 16),)
                add(data, X, 'row', r=start - 1, ht=MATRIX_GAP, customHeight='1')
            available_width = sum(self.column_widths[:len(page.people) + 3]) - 3
            headers = tuple(
                (label, role, max(height, cell_height(label, available_width * (.30 if role == 'title' else .50),
                                                    line_height=23 if role == 'title' else 14, padding=2)))
                for label, role, height in headers
            )
            for offset, (label, role, height) in enumerate(headers):
                row = start + offset
                write_row(data, row, (label,), (fmt[role],), str(height))
                merges.append(f'A{row}:{end}{row}')
            owners = [person[0] for person in page.people]
            totals = [sum(person[1:]) for person in page.people]
            row = start + page.header_rows
            write_row(data, row, ('个人不良总数', None, *totals, sum(totals)),
                      (fmt['total'],) * (len(totals) + 3), '20')
            merges.append(f'A{row}:B{row}')
            row += 1
            labels = ('判定原因 / 责任人', None, *owners, '原因合计')
            owner_height = max(cell_height(owner, (width - 1) * .5, padding=2)
                               for owner, width in zip(owners, self.column_widths[2:]))
            write_row(data, row, labels, (fmt['heading'],) * len(labels), str(owner_height))
            merges.append(f'A{row}:B{row}')
            for index, reason, height in page.reasons:
                row += 1
                quantities = [person[index + 1] for person in page.people]
                write_row(data, row, (reason, None, *quantities, sum(quantities)),
                          (fmt['reason'], fmt['reason'], *([fmt['quantity']] * len(quantities)), fmt['reasonTotal']),
                          str(height))
                merges.append(f'A{row}:B{row}')
            section_height = sum(height for _, _, height in headers) + 20 + owner_height + sum(
                height for _, _, height in page.reasons)
            gap = MATRIX_GAP if print_height else 0
            if print_height and print_height + gap + section_height > MATRIX_PRINT_HEIGHT:
                areas.append(f'$A${print_first}:${get_column_letter(print_end)}${print_last}')
                print_first, print_end, print_height, gap = start, 0, 0, 0
            print_last = page.last
            print_end = max(print_end, len(page.people) + 3)
            print_height += gap + section_height
        areas.append(f'$A${print_first}:${get_column_letter(print_end)}${print_last}')
        return merges, areas


def styles(parts):
    """Add black-and-white print styles without changing other workbook format indexes."""
    root = ET.fromstring(parts['xl/styles.xml'])
    fonts = root.find(tag(X, 'fonts'))
    fills = root.find(tag(X, 'fills'))
    formats = root.find(tag(X, 'cellXfs'))
    bordered = detail_border_formats(root)
    specs = {
        'title': (18, 'FF222222', None, True, 'left', True, False),
        'metadata': (10, 'FF484848', None, False, 'left', True, False),
        'highlight': (11, 'FF222222', 'FFDCE0E3', True, 'left', True, False),
        'total': (11, 'FF222222', 'FFDCE0E3', True, 'center', True, True),
        'heading': (10, 'FFFFFFFF', 'FF333333', True, 'center', True, True),
        'reason': (10, 'FF222222', None, False, 'left', True, True),
        'quantity': (10, 'FF222222', None, False, 'center', False, True),
        'reasonTotal': (10, 'FF222222', 'FFECEDEF', True, 'center', False, True),
    }
    result = {}
    for key, (size, color, shade, bold, align, wrap, grid) in specs.items():
        font_id = len(fonts)
        font = add(fonts, X, 'font')
        if bold:
            add(font, X, 'b')
        add(font, X, 'sz', val=size)
        add(font, X, 'color', rgb=color)
        add(font, X, 'name', val='Microsoft YaHei')
        fill_id = 0
        if shade:
            fill_id = len(fills)
            fill = add(add(fills, X, 'fill'), X, 'patternFill', patternType='solid')
            add(fill, X, 'fgColor', rgb=shade)
            add(fill, X, 'bgColor', indexed=64)
        result[key] = str(len(formats))
        xf = add(formats, X, 'xf', numFmtId=0, fontId=font_id, fillId=fill_id, borderId=0, xfId=0,
                 applyFont=1, applyFill=1, applyAlignment=1)
        add(xf, X, 'alignment', horizontal=align, vertical='center',
            wrapText=int(wrap), indent='0', shrinkToFit='0')
        if grid:
            result[key] = bordered(result[key])
    for parent in (fonts, fills, formats):
        parent.set('count', str(len(parent)))
    parts['xl/styles.xml'] = xml(root)
    return result

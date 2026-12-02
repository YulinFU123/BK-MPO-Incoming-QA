"""Create the program's native Excel daily-report layout without an input file."""

from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

from . import original_report as native


def workbook():
    from openpyxl import Workbook
    from openpyxl.chart import BarChart, Reference
    from openpyxl.chart.data_source import AxDataSource, StrData, StrRef, StrVal
    from openpyxl.chart.label import DataLabelList
    from openpyxl.styles import Font, PatternFill

    book = Workbook()
    try:
        sheet = book.active
        sheet.title = '总表'
        sheet.append(native.HEADERS)
        sheet.append(('示例', 0))
        # Native report sheets reuse the seed's style 2 for table headers.
        sheet['A1'].font = Font(bold=True)
        for cell in sheet[1][1:]:
            cell.font = Font(bold=True, color='FFFFFF')
            cell.fill = PatternFill('solid', fgColor='173656')
        chart = BarChart()
        chart.type = 'col'
        chart.title = '不良数量'
        chart.varyColors = False
        # Excel defaults for optional flags can differ from openpyxl's view.
        # Make both axes and only the numeric bar labels explicit.
        chart.x_axis.delete = False
        chart.x_axis.crosses = 'autoZero'
        chart.x_axis.auto = True
        chart.x_axis.lblAlgn = 'ctr'
        chart.x_axis.tickLblPos = 'low'
        chart.y_axis.delete = False
        chart.y_axis.crosses = 'autoZero'
        chart.y_axis.crossBetween = 'between'
        chart.y_axis.tickLblPos = 'nextTo'
        chart.dataLabels = DataLabelList(dLblPos='outEnd', showVal=True, showLegendKey=False,
                                         showCatName=False, showSerName=False, showPercent=False,
                                         showBubbleSize=False, showLeaderLines=False)
        chart.add_data(Reference(sheet, min_col=2, min_row=1, max_row=2), titles_from_data=True)
        chart.series[0].cat = AxDataSource(strRef=StrRef(
            f="'总表'!$A$2", strCache=StrData(ptCount=1, pt=[StrVal(idx=0, v='示例')])))
        sheet.add_chart(chart, 'A5')
        with BytesIO() as stream:
            book.save(stream)
            stream.seek(0)
            return layout_with_transform(stream)
    finally:
        book.close()


def layout_with_transform(stream):
    # The report uses a group transform for its A4 canvas. Openpyxl's chart
    # seed omits the empty child coordinates that the group format updates.
    output = BytesIO()
    with ZipFile(stream) as seed, ZipFile(output, 'w', ZIP_DEFLATED) as layout:
        chart_drawing = 'xl/drawings/drawing1.xml'
        drawing = native.read(seed, chart_drawing)
        transform = drawing.find(f'.//{native.tag(native.D, "graphicFrame")}/{native.tag(native.D, "xfrm")}')
        if transform.find(native.tag(native.A, 'off')) is None:
            native.add(transform, native.A, 'off', x=0, y=0)
        if transform.find(native.tag(native.A, 'ext')) is None:
            native.add(transform, native.A, 'ext', cx=0, cy=0)
        for name in seed.namelist():
            layout.writestr(name, native.xml(drawing) if name == chart_drawing else seed.read(name))
    output.seek(0)
    return output

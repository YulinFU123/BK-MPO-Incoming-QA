"""Daily brief comparisons keep exact days, causes and employee identities."""

from datetime import date
from pathlib import Path
import sys
import unittest
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import process_daily_comparison, process_daily_print


TODAY, YESTERDAY, EARLIER = '2026-11-15', '2026-11-14', '2026-11-13'
FIELDS = {'employee': 'owner', 'process': 'process', 'reason': 'reason'}
FORMATS = {name: str(index) for index, name in enumerate(
    ('title', 'metadata', 'heading', 'highlight', 'total', 'reasonTotal', 'quantity', 'reason'))}


def row(day, owner, process, quantity=1, reason='CN_LCD-装管反', **extra):
    return {'date': day, 'quantity': quantity,
            'values': {'owner': owner, 'process': process, 'reason': reason, **extra}}


def run(rows, observed_days=(), complete=False, source=None):
    return process_daily_comparison.build(rows, FIELDS, source or {}, date.fromisoformat(TODAY),
        ['装管', '剪线'], lambda process: process.split('-')[-1], observed_days, confirmed_complete=complete)


def printed(report):
    report['unit'] = '次'
    parts = {}
    _, staff_part, _ = process_daily_print.write_all_staff(parts, report, FORMATS)
    process_daily_print.write_brief(parts, report, '工序-装管', '装管', report['processes']['装管'], 'process.xml',
                                   FORMATS)
    return tuple(ET.fromstring(parts[part]) for part in (staff_part, 'process.xml'))


def value(sheet, ref):
    cell = sheet.find(f'.//{{*}}c[@r="{ref}"]')
    return ''.join(cell.itertext()) if cell is not None else ''


class ProcessDailyComparison(unittest.TestCase):
    def test_same_id_across_days_and_processes_and_competition_ranks(self):
        brief = run([
            row(YESTERDAY, '曾用名/007', 'CN-装管', 4, 'CN_MMC-插芯断纤'),
            row(TODAY, '员工甲/007', 'CN-装管', 2),
            row(TODAY, '员工甲/007', 'CN-剪线', 1, '穿错'),
            row(TODAY, '员工乙/002', 'CN-装管', 3),
            row(TODAY, '员工丙/KY3', 'CN-剪线', 2, '穿错'),
            row(YESTERDAY, '员工丁/004', 'CN-剪线', 1, '穿错'),
            row(TODAY, '其他/005', 'CN-包装', 40),
        ])
        self.assertEqual((brief['overall']['today_total'], brief['overall']['previous_total']), (8, 5))
        self.assertEqual(brief['processes']['装管']['today_total'], 5)
        people = brief['overall']['employees']
        self.assertEqual([entry['rank'] for entry in people], [1, 1, 3, None])
        first = next(entry for entry in people if entry['employee_id'] == '007')
        self.assertEqual((first['name'], first['today'], first['previous'], first['delta']), ('员工甲', 3, 4, -1))
        self.assertEqual(first['processes'], ['剪线', '装管'])
        self.assertEqual(first['today_reasons'], {'CN_LCD-装管反': 2, '穿错': 1})
        self.assertEqual(first['previous_reasons'], {'CN_MMC-插芯断纤': 4})
        self.assertTrue(people[-1]['seen_previous'])
        self.assertFalse(people[-1]['seen_today'])
        self.assertIsNone(people[-1]['today'])

    def test_exact_previous_day_missing_and_only_confirmed_coverages_become_zero(self):
        rows = [row(EARLIER, '员工甲/007', '装管', 11), row(TODAY, '员工甲/007', '装管', 3)]
        missing = run(rows, [TODAY, EARLIER], complete=True)
        self.assertEqual(missing['previous_day'], YESTERDAY)
        self.assertEqual(missing['complete_days'], [TODAY])
        self.assertIsNone(missing['overall']['previous_total'])
        self.assertIsNone(missing['overall']['employees'][0]['delta'])
        partial = run(rows, [TODAY, YESTERDAY])
        self.assertIsNone(partial['overall']['previous_total'])
        complete = run(rows, [TODAY, YESTERDAY], complete=True)
        self.assertEqual(complete['overall']['previous_total'], 0)
        self.assertEqual(complete['overall']['employees'][0]['delta'], 3)

    def test_reason_deltas_keep_offsets_unknowns_and_unchanged(self):
        rows = [
            row(TODAY, '员工甲/001', '装管', 2, '纤缩'),
            row(YESTERDAY, '员工甲/001', '装管', 2, '内断'),
            row(TODAY, '员工乙/002', '装管', 1, '装管反'),
            row(YESTERDAY, '员工乙/002', '装管', 1, '装管反'),
            row(YESTERDAY, '员工丙/003', '装管', 1, '无纤'),
        ]
        report = run(rows, [TODAY, YESTERDAY])
        scope = report['processes']['装管']
        first, unchanged, unknown = scope['employees']
        self.assertEqual((first['delta'], first['reason_deltas']), (0, {'纤缩': 2, '内断': -2}))
        self.assertEqual(unchanged['reason_deltas'], {})
        self.assertIsNone(unknown['reason_deltas'])

        full = run(rows, [TODAY, YESTERDAY], complete=True)
        self.assertEqual(full['processes']['装管']['employees'][-1]['reason_deltas'], {'无纤': -1})
        self.assertEqual(full['processes']['装管']['reason_deltas'], {'纤缩': 2, '内断': -2, '无纤': -1})

        staff, brief = printed(report)
        self.assertEqual(value(staff, 'H5'), '判定原因增减')
        self.assertEqual(staff.find('.//{*}c[@r="G7"]/{*}v').text, '0')
        self.assertEqual(value(staff, 'H7'), '纤缩 +2、内断 −2')
        self.assertEqual(value(brief, 'F5'), '判定原因增减')
        self.assertEqual(value(brief, 'J7'), '员工丙/003')
        self.assertEqual(value(brief, 'K7'), '1')
        self.assertEqual(value(brief, 'L7'), '—')
        for sheet in (staff, brief):
            self.assertIn('— 表示无可确认数值', value(sheet, 'A2'))
            self.assertEqual(value(sheet, 'A4'), '本日不良原因（数量从高到低）  #1 纤缩 ×2 ｜ #2 装管反 ×1')

        for sheet in printed(full):
            self.assertEqual(value(sheet, 'A4'), '本日不良原因（数量从高到低）  #1 纤缩 ×2［增量第一］ ｜ #2 装管反 ×1')

    def test_ranked_reasons_keep_tied_increases_and_counts_without_assigned_reasons(self):
        rows = [
            row(YESTERDAY, '员工甲/001', '装管', 2, 'CN_MPO_装管反'),
            row(TODAY, '员工甲/001', '装管', 6, 'CN_MPO_装管反'),
            row(YESTERDAY, '员工乙/002', '装管', 3, 'CN_LC_内断'),
            row(TODAY, '员工乙/002', '装管', 7, 'CN_LC_内断'),
            row(TODAY, '', '装管', 10, ''),
        ]
        staff, brief = printed(run(rows, [TODAY, YESTERDAY], complete=True))
        for sheet in (staff, brief):
            self.assertEqual(value(sheet, 'A4'),
                             '本日不良原因（数量从高到低）  #1 （判定原因为空） ×10'
                             ' ｜ #2 LC_内断 ×7［增量第一］ ｜ #3 MPO_装管反 ×6［增量第一］')
        for sheet, column, first in ((staff, 'G', 7), (brief, 'E', 6)):
            styles = [sheet.find(f'.//{{*}}c[@r="{column}{row}"]').get('s') for row in range(first, first + 3)]
            self.assertEqual(styles, [FORMATS['reasonTotal'], FORMATS['reasonTotal'], FORMATS['quantity']])

    def test_long_reason_ranking_contains_every_value_and_does_not_freeze_a_tall_header(self):
        names = [f'原因{index:03d}' + '长判定内容' * 13 for index in range(72)]
        report = run([row(TODAY, f'员工{index}', '装管', len(names) - index, name)
                      for index, name in enumerate(names)], [TODAY])
        staff, brief = printed(report)
        for sheet in (staff, brief):
            ranking = [value(sheet, f'A{row}') for row in range(4, 24)
                       if value(sheet, f'A{row}').startswith(process_daily_print.RANK_TITLE)]
            self.assertGreater(len(ranking), 1)
            body = ''.join(text.split('  ', 1)[1] for text in ranking)
            expected = ' ｜ '.join(f'#{index} {name} ×{len(names) + 1 - index}'
                                  for index, name in enumerate(names, 1))
            self.assertEqual(body, expected)
            self.assertTrue(all(float(row.get('ht')) <= 409 for row in sheet.findall('.//{*}row')))
        self.assertEqual(staff.find('.//{*}pane').get('topLeftCell'), 'E4')

    def test_staff_rows_fit_short_ids_to_one_line_and_keep_room_for_long_reasons(self):
        long_reason = '较长的判定原因' * 8
        wide_id = 'W' * 13
        report = run([
            row(TODAY, 'op0825_KY2912', '装管', 4, '物料少穿/多穿'),
            row(TODAY, '梁伟/KY2965', '装管', 3, '物料少穿/多穿'),
            row(TODAY, '王五/007', '装管', 2, long_reason),
            row(TODAY, wide_id, '装管', 1, '物料少穿/多穿'),
        ], [TODAY, YESTERDAY], complete=True)
        staff, _ = printed(report)
        heights = [float(staff.find(f'.//{{*}}row[@r="{row}"]').get('ht')) for row in (7, 8, 9, 10)]
        self.assertEqual(heights[:2], [16, 16])
        self.assertGreater(heights[2], heights[1])
        self.assertGreater(heights[3], heights[1])
        self.assertEqual(value(staff, 'I9'), long_reason + ' ×2')
        self.assertEqual(value(staff, 'C10'), wide_id)

    def test_responsibility_id_never_merges_a_name_only_entry(self):
        brief = run([
            row(TODAY, '同名', '装管', 4, eid='007', reporter='999'),
            row(YESTERDAY, '改名', '装管', 2, eid='007', reporter='999'),
            row(YESTERDAY, '同名', '装管', 3, reporter='999'),
            row(TODAY, '', '装管', 1, reporter='999'),
        ], source={'columns': [
            {'label': '责任人工号', 'id': 'eid'}, {'label': '报告人工号', 'id': 'reporter'},
        ]})
        people = brief['overall']['employees']
        assigned = [item for item in people if not item['unassigned']]
        self.assertEqual([(item['employee_id'], item['today'], item['previous']) for item in assigned],
                         [('007', 4, 2), ('', None, 3)])
        self.assertEqual(brief['overall']['today_people'], 1)
        self.assertEqual(brief['overall']['today_total'], 5)
        self.assertTrue(people[-1]['unassigned'])


if __name__ == '__main__':
    unittest.main()

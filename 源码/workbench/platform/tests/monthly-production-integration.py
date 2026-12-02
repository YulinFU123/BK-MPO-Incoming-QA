"""Exact monthly actual-output binding, preserving raw workbooks and real zero."""

from datetime import datetime
import hashlib
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile

from openpyxl import Workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop'))
from lab_engine import production_binding, production_paste, service, store, tabular

X = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
HEADERS = ['日期', '日期', '在制工序', '在制工序', '目标', '班次', '当日产能 （有公式）',
           '差异', '不良数量（头）', '良品数量（头）', '目标良率%', '良率%', '不良品原因', '不达标原因']


class MonthlyProductionTests(unittest.TestCase):
    def test_paste_markdown_compaction_and_displayed_zero_or_missing(self):
        text = """| 日期 | 在制工序 | 目标 | 班次 | 当日产能 （有公式） | 差异 | 不良数量（头） | 良品数量（头） |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| 2026/11/12 | 剪线 | 28000 | 白班 | 17809 | 7399 | 5 | 17804 |
| 晚班 | 17590 | 0 | 17590 | | | | |
| 打3D | 28000 | 白班 | 17196 | 9985 | 339 | 16857 | |
| 晚班 | 20789 | 511 | 20278 | | | | |
| 2026/11/13 | 剪线 | 28000 | 白班 | 0 | | 0 | 0 |
| 晚班 | 0 | | | | | | |"""
        rows = production_paste.parse(text)
        self.assertEqual([r[3] for r in rows], [17809, 17590, 17196, 20789, 0, None])
        self.assertEqual([r[1] for r in rows], ['剪线', '剪线', '打3D', '打3D', '剪线', '剪线'])
        with self.assertRaisesRegex(ValueError, '缺少工序'):
            production_paste.parse('日期\t在制工序\t班次\t产量\n2026/11/12\t剪线\t白班\t2\n2026/11/13\t\t晚班\t1')
        with self.assertRaisesRegex(ValueError, '重复'):
            production_paste.parse(text + '\n| 2026/11/12 | 剪线 | 28000 | 白班 | 2 |  |  | |')
        with self.assertRaisesRegex(ValueError, '表头'):
            production_paste.parse('日期\t工序\t班次\t目标\n2026/11/12\t剪线\t晚班\t28000')
        duplicate_head = '日期\t日期\t在制工序\t在制工序\t班次\t当日产能\n'
        aligned = duplicate_head + '2026/11/12\t2026/11/12\t打3D\t打3D\t白班\t15\n\t2026/11/12\t\t打3D\t晚班\t12'
        self.assertEqual([r[3] for r in production_paste.parse(aligned)], [15, 12])
        with self.assertRaisesRegex(ValueError, '多个候选'):
            production_paste.parse(aligned.replace('打3D\t打3D', '装管\t打3D'))
        with self.assertRaisesRegex(ValueError, '显示的计算结果'):
            production_paste.parse(aligned.replace('晚班\t12', '晚班\t=B8'))

    def test_pasted_source_confirm_repeat_update_revert_and_accumulate(self):
        db = store.connect(self.root / 'db')
        self.addCleanup(db.close)
        request = {'sourceId': 'p', 'config': {'sources': []}}
        header = '日期\t在制工序\t班次\t实际产量\n'
        first = header + '2026/11/12\t装管\t白班\t200\n\t\t晚班\t300'
        def preview(text):
            return service.handle(db, {**request, 'action': 'previewProductionPaste', 'pasteText': text})
        def submit(text, rev):
            return service.handle(db, {**request, 'action': 'importProductionPaste', 'pasteText': text, 'revision': rev})
        original = preview(first)
        self.assertEqual(store.revision(db), 0)
        source = {'id': 'p', 'kind': 'production', 'folder': '', 'sheet': '粘贴产量', 'headerRow': 1,
                  'confirmed': True, 'updateMode': 'append', 'dateFromFilename': False,
                  'uniqueColumns': [], 'productionBinding': {'missingQuantity': 'pending'},
                  **{k: original[k] for k in ('mapping', 'schema', 'columns')}}
        request['config']['sources'] = [source]
        self.assertEqual(submit(first, original['revision'])['importedRows'], 2)
        self.assertEqual(submit(first, preview(first)['revision'])['duplicateFiles'], 1)
        second = header + '2026/11/13\t装管\t白班\t0\n\t\t晚班\t'
        self.assertEqual(submit(second, preview(second)['revision'])['importedRows'], 2)
        modified = header + '2026/11/12\t装管\t白班\t250'
        change = preview(modified)
        self.assertEqual(change['changed'], 1)
        self.assertEqual(submit(modified, change['revision'])['importedRows'], 1)
        with self.assertRaisesRegex(ValueError, '重新预览'):
            submit(first, change['revision'])
        self.assertEqual(preview(first)['changed'], 1)
        self.assertEqual(submit(first, preview(first)['revision'])['importedRows'], 2)
        review = lambda day: service.handle(db, {**request, 'action': 'productionByDay', 'productionDay': day})['rows'][0]
        self.assertEqual(review('2026-11-12')['total'], 500)
        self.assertEqual((review('2026-11-13')['day'], review('2026-11-13')['total']), (0, None))

    def test_daily_review_keeps_real_zero_and_marks_incomplete_or_ambiguous_shifts(self):
        def row(process, shift, quantity, missing=False):
            return dict(process=process, shift=shift, quantity=quantity, productionMissing=missing)

        records = [row('剪线', '白班', 0), row('剪线', '夜班', 3),
                   row('并带', '白班', 0, True), row('并带', '晚班', 20),
                   row('装管', '白班', 4), row('装管', '白班', 4), row('装管', '晚班', 5),
                   row('分纤', '早', 6), row('封装', '白班', 12)]
        by_process = {r['process']: r for r in production_binding.shift_totals(records)}
        self.assertEqual(by_process['剪线'], dict(process='剪线', day=0, night=3, total=3, note=''))
        self.assertIsNone(by_process['并带']['day'])
        for name in ('并带', '装管', '分纤', '封装'):
            self.assertIsNone(by_process[name]['total'])
        self.assertIn('白班有多行产量', by_process['装管']['note'])
        self.assertIn('早', by_process['分纤']['note'])

    def setUp(self):
        self.temp = TemporaryDirectory(dir=os.environ.get('PLATFORM_TEST_ROOT'))
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def workbook(self, name='11月生产跟踪表'):
        path = self.root / 'monthly.xlsx'
        book = Workbook()
        sheet = book.active
        sheet.title = name
        sheet.append(HEADERS)
        for row in range(2, 8):
            sheet.append([None, datetime(2026, 11, 10 + (row - 2) // 2), None, '剪线', 100,
                          '白班' if row % 2 == 0 else '晚班', f'=I{row}+J{row}', None, None, None])
        sheet['I3'], sheet['J3'] = 0, 0
        sheet['G4'] = 0
        sheet['G5'] = ' '
        sheet['I6'], sheet['J6'] = 2, 8
        sheet['I7'], sheet['J7'] = 1, 9
        book.save(path)
        book.close()
        with ZipFile(path) as source:
            parts = {item.filename: source.read(item.filename) for item in source.infolist()}
        root = ET.fromstring(parts['xl/worksheets/sheet1.xml'])
        for address, value in (('G2', 0), ('G3', 0), ('G6', 10)):
            cell = root.find(f'.//{{{X}}}c[@r="{address}"]')
            node = cell.find(f'{{{X}}}v')
            if node is None:
                node = ET.SubElement(cell, f'{{{X}}}v')
            node.text = str(value)
        parts['xl/worksheets/sheet1.xml'] = ET.tostring(root)
        with ZipFile(path, 'w', ZIP_DEFLATED) as target:
            for name, content in parts.items():
                target.writestr(name, content)
        return path, sheet.title

    def spec(self, path, sheet):
        source = {'id': 'monthly', 'name': 'monthly', 'kind': 'production', 'sheet': sheet, 'headerRow': 1,
                  'folder': str(path.parent), 'dateFormat': 'ymd', 'cutoff': 0, 'uniqueColumns': [],
                  'dateFromFilename': False, 'updateMode': 'replace_dates', 'confirmed': True}
        info = tabular.inspect(path, source)
        source.update(columns=info['columns'], mapping=info['mapping'], schema=info['schema'])
        return source, info

    def test_hint_exposes_exact_columns_and_formula_zero_warning_without_guessing_targets(self):
        path, title = self.workbook()
        source, info = self.spec(path, title)
        hint = info['productionHints']['monthlyTracking']
        by_id = {column['id']: column['index'] for column in info['columns']}
        self.assertEqual([by_id[hint[role + 'Column']] for role in ('date', 'process', 'shift', 'quantity')],
                         [1, 3, 5, 6])
        self.assertEqual((hint['formulaBlankRows'], hint['formulaCacheMissingRows'], hint['emptyQuantityRows']), (1, 1, 2))
        self.assertIn('I/J', info['productionHints']['formulaNote'])
        self.assertTrue(production_binding.monthly_target(source))

    def test_formula_zero_is_pending_but_literal_zero_and_explicit_zero_inputs_survive(self):
        path, title = self.workbook()
        source, _ = self.spec(path, title)
        before = hashlib.sha256(path.read_bytes()).hexdigest()
        source['productionBinding'] = {'layout': 'rows', 'missingQuantity': 'pending'}
        rows, info, _ = tabular.read_records(path, source)
        self.assertEqual([row['row'] for row in rows if row.get('productionMissing')], [2, 5, 7])
        self.assertEqual([row['quantity'] for row in rows if not row.get('productionMissing')], [0, 0, 10])
        self.assertEqual(info['productionImport']['unenteredFormulaRows'], 1)
        self.assertEqual(info['productionImport']['uncachedFormulaRows'], 1)
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), before)

    def test_reject_mode_does_not_silently_convert_unentered_formula_to_zero(self):
        path, title = self.workbook()
        source, _ = self.spec(path, title)
        with self.assertRaisesRegex(ValueError, '均未填写'):
            tabular.read_records(path, source)

    def test_automatic_header_selection_cannot_bypass_formula_zero_protection(self):
        path, title = self.workbook()
        source, _ = self.spec(path, title)
        source['headerRow'] = 0
        source['productionBinding'] = {'layout': 'rows', 'missingQuantity': 'pending'}
        self.assertTrue(production_binding.monthly_target(source))
        rows, _, _ = tabular.read_records(path, source)
        self.assertTrue(rows[0]['productionMissing'])

    def test_other_layout_is_unchanged_and_explicit_missing_sheet_never_falls_back(self):
        path, title = self.workbook('普通明细')
        source, info = self.spec(path, title)
        self.assertNotIn('monthlyTracking', info['productionHints'])
        source['productionBinding'] = {'layout': 'rows', 'missingQuantity': 'pending'}
        rows, _, _ = tabular.read_records(path, source)
        self.assertFalse(rows[0].get('productionMissing'))
        self.assertEqual(rows[0]['quantity'], 0)
        with self.assertRaisesRegex(ValueError, '未找到配置的工作表'):
            tabular.inspect(path, {**source, 'sheet': '不存在的工作表'})

    def test_compact_next_month_sheet_uses_actual_headers_and_bounded_vertical_merges(self):
        path = self.root / '新月份.xlsx'
        book = Workbook()
        book.active.title = '汇总'
        sheet = book.create_sheet('12月生产跟踪表')
        sheet.append(['十二月产量'])
        sheet.append(['日期', '在制工序', '目标', '班次', '当日产能 （有公式）', '差异',
                      '不良数量（头）', '良品数量（头）', '目标良率%', '良率%'])
        for process, shift, qty in [('剪线', '白班', 17809), (None, '晚班', 17590),
                                    ('打3D', '白班', 17196), (None, '晚班', 20789)]:
            sheet.append([datetime(2026, 12, 1) if sheet.max_row == 2 else None, process, 28000,
                          shift, qty, 999, 1, qty - 1])
        for area in ('A3:A6', 'B3:B4', 'B5:B6'):
            sheet.merge_cells(area)
        # The next night row lies outside both merges and may not inherit either key.
        sheet.append([None, None, None, '晚班', 5, 0, 0, 5])
        book.save(path)
        book.close()
        source = {'kind': 'production', 'sheet': '12月生产跟踪表', 'headerRow': 0, 'dateFormat': 'ymd'}
        info = tabular.inspect(path, source)
        source.update(mapping=info['mapping'], schema=info['schema'])
        self.assertEqual(info['headerRow'], 2)
        hint = info['productionHints']['monthlyTracking']
        self.assertEqual(hint['quantityColumn'], info['columns'][4]['id'])
        with self.assertRaisesRegex(ValueError, '第7行'):
            tabular.read_records(path, source)
        sheet.delete_rows(7)
        book.save(path)
        rows, imported, days = tabular.read_records(path, source)
        self.assertEqual(days, ['2026-12-01'])
        self.assertEqual([(r['process'], r['shift'], r['quantity']) for r in rows],
                         [('剪线', '白班', 17809), ('剪线', '晚班', 17590),
                          ('打3D', '白班', 17196), ('打3D', '晚班', 20789)])
        self.assertEqual(imported['productionImport']['mergedCells'], 5)

    def test_targeted_policy_hash_prevents_old_zero_cache_from_looking_current(self):
        path, title = self.workbook()
        source, _ = self.spec(path, title)
        current = store.mapping_hash(source)
        with patch.object(production_binding, 'monthly_target', return_value=False):
            old = store.mapping_hash(source)
        self.assertNotEqual(current, old)
        source['productionBinding'] = {'layout': 'rows', 'missingQuantity': 'pending'}
        db = store.connect(self.root / 'db')
        self.addCleanup(db.close)
        self.assertEqual(store.import_files(db, source)['errors'], 0)
        self.assertEqual(sum(bool(row.get('productionMissing')) for row in store.load_rows(db, source)), 3)

    def shared_workbook(self, path, white_quantity, night_quantity):
        workbook = Workbook()
        workbook.active.title = '上个月'
        target = workbook.create_sheet('绑定的生产跟踪表')
        for sheet, quantities in [(workbook.active, (999, 999)), (target, (white_quantity, night_quantity))]:
            sheet.append(['日期', '在制工序', '班次', '产量'])
            for shift, quantity in zip(('白班', '晚班'), quantities):
                sheet.append([datetime(2026, 11, 10), '装管', shift, quantity])
        workbook.save(path)
        workbook.close()
        return target.title

    def test_single_file_lists_tabs_without_sheet_xml_and_reads_only_chosen_tab(self):
        path = self.root / '多表共享产量.xlsx'
        workbook = Workbook()
        workbook.active.title = '宽表'
        workbook.active.cell(row=1, column=129, value='第129列')
        for number in range(2, 21):
            workbook.create_sheet(f'其他表{number}')
        title = '指定产量'
        sheet = workbook.create_sheet(title)
        sheet.append(['日期', '在制工序', '班次', '实际产量'])
        sheet.append([datetime(2026, 11, 10), '装管', '白班', 70])
        workbook.save(path)
        workbook.close()
        original = path.read_bytes()
        source = {'id': 'one-file', 'name': '共享产量', 'kind': 'production', 'sheet': '',
                  'filePath': str(path), 'folder': '', 'headerRow': 0, 'mapping': {},
                  'columns': [], 'schema': '', 'confirmed': False}
        db = store.connect(self.root / 'db')
        self.addCleanup(db.close)
        request = {'config': {'sources': [source]}, 'sourceId': source['id']}
        open_entry = ZipFile.open
        permitted = set()
        opened = []

        def tracked_entry(archive, name, *args, **kwargs):
            entry = getattr(name, 'filename', name)
            if entry.startswith('xl/worksheets/sheet') and entry.endswith('.xml'):
                self.assertIn(entry, permitted)
                opened.append(entry)
            return open_entry(archive, name, *args, **kwargs)

        with patch.object(ZipFile, 'open', tracked_entry):
            directory = service.handle(db, {**request, 'action': 'inspect'})
            self.assertEqual(directory, {
                'name': path.name, 'sheets': ['宽表', *[f'其他表{number}' for number in range(2, 21)], title],
                'sheet': '', 'headerRow': 0, 'columns': [], 'mapping': {}, 'schema': '', 'needsWorksheet': True,
            })
            self.assertEqual(opened, [])
            permitted.add('xl/worksheets/sheet21.xml')
            source['sheet'] = title
            prepared = service.handle(db, {**request, 'action': 'inspect'})
            self.assertEqual((prepared['sheet'], prepared['rowCount']), (title, 1))
            source.update(confirmed=True, headerRow=prepared['headerRow'], mapping=prepared['mapping'],
                          columns=prepared['columns'], schema=prepared['schema'], dateFormat='ymd',
                          cutoff=0, uniqueColumns=[], dateFromFilename=False, updateMode='replace_dates')
            result = service.handle(db, {**request, 'action': 'import'})
            self.assertEqual((result['errors'], result['importedRows']), (0, 1))
            self.assertEqual({row['quantity'] for row in store.load_rows(db, source)}, {70})
            self.assertEqual(set(opened), permitted)
        self.assertEqual(path.read_bytes(), original)
        source['sheet'] = '宽表'
        with self.assertRaisesRegex(ValueError, '最多128列'):
            service.handle(db, {**request, 'action': 'inspect'})
        source['sheet'] = '已改名'
        with self.assertRaisesRegex(ValueError, '未找到配置的工作表'):
            service.handle(db, {**request, 'action': 'inspect'})

    def test_bound_file_ignores_siblings_and_refreshes_selected_sheet(self):
        path = self.root / '共享产量.xlsx'
        sheet = self.shared_workbook(path, 70, 30)
        sibling = self.root / '其他产量.xlsx'
        self.shared_workbook(sibling, 500, 600)
        source, _ = self.spec(path, sheet)
        source.update(filePath=str(path), folder='')
        db = store.connect(self.root / 'db')
        self.addCleanup(db.close)
        request = {'config': {'sources': [source]}, 'sourceId': source['id']}

        with patch.object(Path, 'iterdir', side_effect=AssertionError('must not enumerate siblings')):
            listing = service.handle(db, {**request, 'action': 'scan'})
            self.assertEqual([item['name'] for item in listing['files']], [path.name])
            info = service.handle(db, {**request, 'action': 'inspect'})
            self.assertEqual(info['sheet'], sheet)
            with self.assertRaisesRegex(ValueError, '已绑定的产量文件'):
                service.handle(db, {**request, 'action': 'inspect', 'name': sibling.name})
            with self.assertRaisesRegex(ValueError, '已绑定的产量文件'):
                service.handle(db, {**request, 'action': 'import', 'names': [sibling.name]})
            self.assertEqual(service.handle(db, {**request, 'action': 'import'})['importedRows'], 2)
        self.assertEqual({row['quantity'] for row in store.load_rows(db, source)}, {70, 30})
        first_revision = store.revision(db)
        self.assertEqual(service.handle(db, {**request, 'action': 'import'})['duplicateFiles'], 1)
        self.assertEqual(store.revision(db), first_revision)

        original_bytes = path.read_bytes()
        self.shared_workbook(path, 90, 40)
        self.assertEqual(service.handle(db, {**request, 'action': 'import'})['importedRows'], 2)
        self.assertEqual({row['quantity'] for row in store.load_rows(db, source)}, {90, 40})
        self.assertEqual(store.revision(db), first_revision + 1)

        path.write_bytes(original_bytes)
        self.assertEqual(service.handle(db, {**request, 'action': 'import'})['importedRows'], 2)
        self.assertEqual({row['quantity'] for row in store.load_rows(db, source)}, {70, 30})
        self.assertEqual(store.revision(db), first_revision + 2)
        self.assertEqual(service.handle(db, {**request, 'action': 'import'})['duplicateFiles'], 1)

        oldest = store.import_history(db, source)['batches'][-1]
        latest = store.import_history(db, source)['batches'][0]
        self.assertNotEqual(oldest['batchId'], latest['batchId'])
        store.set_import_batch(db, source, latest['batchId'], False, store.revision(db))
        withdrawn = service.handle(db, {**request, 'action': 'import'})
        self.assertEqual(withdrawn['files'][0]['status'], '已撤销批次')
        self.assertEqual({row['quantity'] for row in store.load_rows(db, source)}, {90, 40})

    @unittest.skipUnless(os.name == 'nt', 'Windows file sharing semantics')
    def test_exclusively_locked_shared_file_can_be_retried(self):
        import ctypes
        from ctypes import wintypes

        path = self.root / '共享产量.xlsx'
        sheet = self.shared_workbook(path, 70, 30)
        source, _ = self.spec(path, sheet)
        source.update(filePath=str(path), folder='')
        db = store.connect(self.root / 'db')
        self.addCleanup(db.close)
        request = {'config': {'sources': [source]}, 'sourceId': source['id']}
        self.assertEqual(store.import_files(db, source)['importedRows'], 2)
        revision = store.revision(db)
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        create = kernel.CreateFileW
        create.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                           wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
        create.restype = wintypes.HANDLE
        kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
        handle = create(str(path), 0x80000000, 0, None, 3, 0x80, None)
        self.assertNotEqual(handle, ctypes.c_void_p(-1).value)
        try:
            with self.assertRaisesRegex(ValueError, '关闭后重试'):
                service.handle(db, {**request, 'action': 'inspect'})
            blocked = store.import_files(db, source)
            self.assertEqual((blocked['importedRows'], blocked['errors']), (0, 1))
            self.assertIn('关闭后重试', blocked['files'][0]['error'])
            self.assertEqual(store.revision(db), revision)
            self.assertEqual({row['quantity'] for row in store.load_rows(db, source)}, {70, 30})
        finally:
            kernel.CloseHandle(handle)
        self.assertEqual(store.import_files(db, source)['duplicateFiles'], 1)

    def test_locked_malformed_and_missing_shared_files_preserve_last_import(self):
        path = self.root / '共享产量.xlsx'
        sheet = self.shared_workbook(path, 70, 30)
        source, _ = self.spec(path, sheet)
        source.update(filePath=str(path), folder='')
        db = store.connect(self.root / 'db')
        self.addCleanup(db.close)
        store.import_files(db, source)
        revision = store.revision(db)

        with patch.object(Path, 'open', side_effect=PermissionError('test file lock')):
            locked = store.import_files(db, source)
        self.assertEqual(locked['errors'], 1)
        self.assertIn('同步', locked['files'][0]['error'])
        self.assertEqual(store.revision(db), revision)

        path.write_bytes(b'incomplete content')
        self.assertEqual(store.import_files(db, source)['errors'], 1)
        self.assertEqual(store.revision(db), revision)

        path.unlink()
        with self.assertRaisesRegex(ValueError, '找不到'):
            store.scan(db, source)
        missing = store.import_files(db, source)
        self.assertEqual(missing['errors'], 1)
        self.assertIn(path.name, missing['files'][0]['error'])
        self.assertEqual(store.revision(db), revision)
        self.assertEqual({row['quantity'] for row in store.load_rows(db, source)}, {70, 30})

    def test_file_source_rejects_web_links_and_non_production_sources(self):
        for path in ('https://example.invalid/shared.xlsx', '共享产量.xlsx', str(self.root / '产量.csv')):
            with self.subTest(path=path), self.assertRaises(ValueError):
                store.production_file({'kind': 'production', 'filePath': path})
        with self.assertRaisesRegex(ValueError, '仅用于产量'):
            store.production_file({'kind': 'defects', 'filePath': str(self.root / '不良.xlsx')})

    @unittest.skipUnless(os.environ.get('BK_MONTHLY_PRODUCTION_TEMPLATE'), 'User monthly workbook required')
    def test_attached_monthly_workbook_maps_without_mutation_and_fake_zeros_are_pending(self):
        path = Path(os.environ['BK_MONTHLY_PRODUCTION_TEMPLATE'])
        before = hashlib.sha256(path.read_bytes()).hexdigest()
        source, info = self.spec(path, '11月生产跟踪表')
        source.update(filePath=str(path), folder='')
        hint = info['productionHints']['monthlyTracking']
        self.assertEqual(hint['formulaBlankRows'], 84)
        source['productionBinding'] = {'layout': 'rows', 'missingQuantity': 'pending'}
        mapped_ids = set(source['mapping'].values())
        # Match renderer persistence, omitting previews, indices and unselected columns.
        source['columns'] = [{key: column[key] for key in ('id', 'label', 'type')}
                             for column in source['columns'] if column['id'] in mapped_ids]
        self.assertTrue(production_binding.monthly_target(source))
        rows, detail, days = tabular.read_records(path, source)
        november_12 = {r['process']: {} for r in rows if r['date'] == '2026-11-12'}
        for row in rows:
            if row['date'] == '2026-11-12':
                self.assertFalse(row.get('productionMissing'))
                november_12[row['process']][row['shift']] = row['quantity']
        actual = {proc: (shifts['白班'], shifts['晚班']) for proc, shifts in november_12.items()}
        self.assertEqual(actual, {
            '卡皮': (21939, 18661), '分纤': (18818, 18962), '封装': (18693, 19722),
            '热缩': (21084, 18911), '剪线': (17809, 17590), '并带': (15093, 10163),
            '剥线': (24010, 24284), '装管': (16119, 21545), '研磨': (16285, 22512),
            '打3D': (17196, 20789), '检测': (18771, 20314), '组装': (15023, 18068),
            '贴标签': (14566, 15543), '极性': (15903, 19712), '测量线长': (15683, 15116),
            '测试': (14513, 18548), '大视野': (14707, 18232), '换帽子': (14593, 16194),
            '调出': (14336, 13795)})
        self.assertEqual(len(rows), 456)
        self.assertEqual(len({(row['date'], row['process'], row['shift']) for row in rows}), 456)
        self.assertEqual(sum(bool(row.get('productionMissing')) for row in rows), 85)
        self.assertEqual(detail['productionImport']['skippedHeaderRows'], 11)
        self.assertNotIn('2026-11-07', days)
        self.assertNotIn('2026-11-17', days)
        for day in ('2026-11-10', '2026-11-11'):
            selected = [row for row in rows if row['date'] == day and row['process'] in {'剪线', '并带', '装管'}]
            self.assertEqual(len(selected), 6)
            self.assertFalse(any(row.get('productionMissing') for row in selected))
        db = store.connect(self.root / 'db')
        self.addCleanup(db.close)
        self.assertEqual([item['name'] for item in store.scan(db, source)['files']], [path.name])
        imported = store.import_files(db, source)
        self.assertEqual((imported['errors'], imported['importedRows']), (0, 456), imported['files'])
        self.assertEqual(sum(bool(row.get('productionMissing')) for row in store.load_rows(db, source)), 85)
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), before)


if __name__ == '__main__':
    unittest.main()

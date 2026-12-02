"""Small action dispatcher. Source definitions come from workspace-bound host config."""
from . import analysis, judgment_calendar, manual_production, station, store, tabular

LABELS={'employee':'人员','reporter':'报检人','process':'工序','shift':'班次','defect':'不良项','floor':'楼层','product':'产品','date':'日期','week':'周','month':'月',**station.LABELS}
def short_range(span):
    a,b=span['start'],span['end']
    short=lambda text:f'{int(text[5:7])}月{int(text[8:10])}日'
    return short(a) if a==b else short(a)+'至'+short(b) if a[:4]==b[:4] else a+'至'+b

def check_daily_export_rows(source, export_rows, template_map):
    # The native template omits rows without a mapped container/SN. Reject a
    # mixed population before both preview and export rather than displaying a
    # rate whose numerator includes rows absent from the accompanying table.
    from . import original_report
    _, skipped = original_report.build_rows(source, export_rows, template_map)
    if skipped:
        raise ValueError(
            f'当前筛选有 {skipped} 条容器号/SN为空，目标模板会跳过这些记录；'
            '为保持总表与不良率数量一致，未生成不良率。'
            '请补齐模板对应的容器号/SN后重新导入；'
            '也可取消附加不良率，仅导出原数量表。'
        )


def daily_export_dataset(db, source, template_map):
    dataset = judgment_calendar.optional_dataset(db, source, template_map)
    # Older daily workbooks sometimes contain only date-only data. Retain their
    # mapped-date export path; never fill a gap in a populated judgment calendar.
    return dataset if dataset and dataset[1] else None


def daily_rate_report(db, source, sources, query, settings, template_map=None, *, dataset=None):
    """Use the exact exported population; never substitute another denominator."""
    if not settings.get('includeRate', False):
        return None
    mode = settings.get('productionMode', 'bound')
    typed_rows = None
    if mode == 'manual':
        production = manual_production.SOURCE
        typed_rows = manual_production.rows(settings.get('manualProduction', []))
    elif mode == 'bound':
        production = sources.get(settings.get('productionId'))
        if not production or production.get('kind') != 'production' or not production.get('confirmed'):
            raise ValueError('请在每日导表配置中绑定已确认的产量来源，或取消附加不良率表。')
    else:
        raise ValueError('日报产量方式无效。')
    period = settings.get('period', 'day')
    if period not in ('day', 'week', 'month'):
        raise ValueError('不良率趋势的统计周期无效。')
    _, _, _, export_rows = analysis.core(db, source, query, dataset=dataset)
    check_daily_export_rows(source, export_rows, template_map)
    rate_basis = settings.get('rateBasis', 'same-scope')
    result = analysis.analyze(db, source, production, query, period, rate_basis=rate_basis, manual_rows=typed_rows,
                              dataset=dataset)
    if result.get('empty'):
        raise ValueError('当前范围没有已导入的不良数据，请先查询后导出。')
    rate = result['rate']
    scope = ('所选不良件数 ÷ 对应工序班次总产量；日期＋工序＋班次匹配'
             if rate_basis == 'selected-defects' else '当前导出筛选；产量按日期＋工序＋班次匹配')
    if typed_rows is not None:
        scope = f'仅使用本日报手填产量。{scope}'
    for point in result['trend']:
        if point.get('partial'):
            point['rate'] = None
            point['rateReason'] = '；'.join(filter(None, [point.get('rateReason'), '统计周期未覆盖全部日期']))
    return {
        'title': settings.get('rateTitle', '每日不良率趋势'),
        'period': period,
        'range': result['range'],
        'sourceName': source['name'],
        'productionName': production['name'],
        'scope': scope,
        'trend': result['trend'],
        'summary': {'quantity': result['quantity'], 'production': result['production'],
                    'rate': rate['value'], 'rateReason': rate['reason']},
        'warnings': result['warnings'],
    }
def handle(db,body):
    action=body.get('action'); config=body.get('config',{})
    policies=body.get('calendar',{}).get('sources',{})
    sources={s['id']:{**s,**({'calendar':policies[s['id']]} if s['id'] in policies else {})} for s in config.get('sources',[])}
    if action in ('previewProductionPaste', 'importProductionPaste'):
        from . import production_paste
        rows = production_paste.parse(body.get('pasteText'))
        source = sources.get(body.get('sourceId'))
        if action == 'previewProductionPaste':
            result = production_paste.preview(rows)
            dates = [r[0] for r in rows]
            existing = {(r['date'], r['process'], r['shift']): None if r.get('productionMissing') else r['quantity']
                        for r in store.load_rows(db, source, min(dates), max(dates))} if source and store.is_pasted_production(source) else {}
            result['changed'] = sum((d, p, s) in existing and existing[d, p, s] != q for d, p, s, q in rows)
            result['revision'] = store.revision(db)
            return result
        if not source or body.get('revision') != store.revision(db):
            raise ValueError('来源或产量数据已变化，请重新预览后导入。')
        return production_paste.import_rows(db, source, rows, body['revision'])
    if action=='home':
        from .home import project
        return project(db,{**config,'sources':list(sources.values())},body)
    if action=='rollbackRestore':
        if store.revision(db)!=body['revision']: raise ValueError('分析库已变化，未回退恢复。')
        with db:
            db.execute('DELETE FROM records');db.execute('DELETE FROM files');db.execute('DELETE FROM sources');db.execute("UPDATE meta SET value=0 WHERE key='revision'")
        return {'rolledBack':True}
    if action=='status':
        return {'revision':store.revision(db),'sources':{key:store.catalog(db,s) for key,s in sources.items()}}
    if action=='reportData':
        charts=[]
        for index,definition in enumerate(config['report']['charts'], 1):
            if definition.get('scopePending'):
                raise ValueError(f'第{index}张图的页面与专属条件超过20条，请减少条件或移除该图表。')
            source=sources[definition['sourceId']]; production=sources.get(definition.get('productionId'))
            query={**definition['query'],'dimension':definition['dimension'],'chartType':definition['type'],'metric':definition['metric']}
            if definition.get('defect'): query['filters']=[*query['filters'],{'field':'defect','op':'equals','values':[definition['defect']],'caseSensitive':True}]
            aggregation={'date':'day','week':'week','month':'month'}.get(definition['dimension'],definition['period'])
            dates = judgment_calendar.optional_dataset(db, source, judgment_calendar.saved_map(config, source))
            result=analysis.analyze(db,source,production,query,aggregation,dataset=dates)
            if result.get('empty'): raise ValueError(f'图表“{source["name"]}”没有已导入数据，请先导入。')
            series = result['trend'] if definition['dimension'] in ['date','week','month'] else result['points']
            points = [{'label':p['label'],'value':p[definition['metric']]} for p in series]
            if points and all(p['value'] is None for p in points):
                if definition['metric'] == 'rate':
                    reason = next((p.get('rateReason') for p in series if p.get('rateReason')), '当前条件没有可计算的比率')
                    raise ValueError(f'第{index}张图无法计算不良率：{reason}。可在本图“图表指标”选择不良数量或记录条数。')
                raise ValueError(f'第{index}张图的日期范围没有已导入数据，请核对图表范围。')
            processes=result['processes']
            grouping=result.get('grouping',{'kind':'process','label':'工序'})
            context={'日期':short_range(result['range']),'工序':processes[0] if len(processes)==1 else '多'+grouping['label'],'不良项':definition.get('defect') or (result['defects'][0]['label'] if len(result['defects'])==1 else '多不良项'),'维度':grouping['label'] if definition['dimension']=='process' else LABELS.get(definition['dimension'],next((c['label'] for c in source['columns'] if c['id']==definition['dimension']),'分类')),'周期':{'day':'每日','week':'每周','month':'每月'}[definition['period']]}
            def title(template):
                for key,value in context.items(): template=template.replace('{'+key+'}',value)
                return template
            charts.append({'id':definition['id'],'title':title(definition['title'] or '{日期}{不良项}{维度}'),'type':definition['type'],'metric':definition['metric'],'data':points,'context':context,'range':result['range'],'sourceName':source['name'],'grouping':grouping,'query':query,'warnings':result['warnings']})
        context=dict(charts[0]['context']) if charts else {}
        if charts:
            context['日期']=short_range({'start':min(c['range']['start'] for c in charts),'end':max(c['range']['end'] for c in charts)})
            group_labels={c.get('grouping',{}).get('label','工序') for c in charts}
            group_name=next(iter(group_labels)) if len(group_labels)==1 else '分类'
            for key,fallback in [('工序','多'+group_name),('不良项','多不良项'),('维度','多维度'),('周期','综合')]:
                if len({c['context'][key] for c in charts})>1: context[key]=fallback
        title=config['report']['title']
        for key,value in context.items(): title=title.replace('{'+key+'}',value)
        return {'revision':store.revision(db),'signature':store.report_signature(config,body.get('calendar')),'title':title,'charts':charts}
    if action in ['export','backup','restore','inspectBackup']:
        from . import exports
        return getattr(exports,action)(db,body)
    if action == 'inspectOriginalTemplate':
        from . import original_report
        return original_report.inspect_template(body['template'])
    if action == 'templateHeaders':
        from . import original_report
        return {'headers': original_report.template_headers()}
    source=sources.get(body.get('sourceId'))
    if source is None: raise ValueError('请选择有效数据源。')
    if action == 'productionProcesses':
        from .combined_daily_report import TOTAL_PRODUCTION_LABELS, norm
        if source.get('kind') != 'production' or not source.get('confirmed'):
            raise ValueError('请先确认并导入产量来源。')
        values = {tabular.display(row.get('process')) for row in store.load_rows(db, source)}
        return {'values': sorted(name for name in values if name and len(name) <= 512
                                 and not any(c in name for c in '\r\n\t') and norm(name) not in TOTAL_PRODUCTION_LABELS)}
    if action == 'productionByDay':
        from . import production_binding
        if source.get('kind') != 'production' or not source.get('confirmed'):
            raise ValueError('请先确认并导入产量来源。')
        day = body.get('productionDay')
        dates = store.catalog(db, source)['dates']
        if day is None:
            return {'dates': dates}
        if day not in dates:
            raise ValueError('所选日期没有已导入的产量。')
        return {'rows': production_binding.shift_totals(store.load_rows(db, source, day, day))}
    if action == 'importHistory':
        return store.import_history(db, source, body.get('offset', 0))
    if action == 'setImportBatch':
        return store.set_import_batch(db, source, body.get('batchId'), body.get('enabled'), body.get('revision'))
    if action=='scan': return store.scan(db,source)
    if action=='inspect':
        name=body.get('name')
        if not name and 'filePath' in source:
            name = store.production_file(source).name
        elif not name:
            files=store.scan(db,source)['files']
            if not files: raise ValueError('目录没有可读XLSX/CSV文件。')
            name=max(files,key=lambda x:x['modified'])['name']
        try:
            return {**tabular.inspect(store.file_path(source,name),source),'name':name}
        except PermissionError as error:
            raise ValueError(store.file_access_message(name, error, production='filePath' in source)) from error
        except OSError as error:
            if 'filePath' in source:
                raise ValueError(store.production_read_error(name, error)) from error
            raise
    if action=='import':
        return store.import_files(db,source,body.get('names'))
    query=body.get('query',{})
    settings = config.get('dailyReports', {}).get(source['id'], {})
    rate_query = query
    if body.get('weekToDate'):
        if (body['weekToDate'] is not True or query.get('range') != 'custom' or
                not query.get('end') or query.get('start') != query['end']):
            raise ValueError('按本周计算不良率时，请选择一个业务日。')
        rate_query = {**query, 'start': analysis.bucket(query['end'], 'week')}
        if action in ('dailyProductionCohorts', 'previewDailyRate'):
            query = rate_query
    batch_daily = action in ('previewDailyReports', 'exportDailyReports', 'backgroundDailyPlan', 'backgroundDailyWorkbook')
    if batch_daily:
        settings = {**settings, 'fiveProcessPreset': True}
    if settings.get('fiveProcessPreset'):
        from .daily_report_builder import with_five_process_preset
        settings = with_five_process_preset(settings, source)
    template_map = body.get('templateMap')
    calendar_map = template_map if template_map is not None else judgment_calendar.saved_map(config, source)
    if action in ('analyze', 'facets', 'employeeTrend', 'employeeDetails', 'historyComparison',
                  'exportHistoryComparison', 'exportQuickReport', 'exportWeeklyQualityReport', 'exportOriginalReport'):
        source = analysis.with_report_scope(source, query, config, calendar_map)
    if action == 'resolveDailyReportDate':
        from .daily_report_builder import resolve_report_date
        return resolve_report_date(db, source, config, settings, body, calendar_map)
    if action == 'dailyA4Options':
        from . import daily_process_a4
        return daily_process_a4.options(db, source, config, body, calendar_map)
    if action == 'combinedDailyProcesses':
        from . import combined_daily_report
        return combined_daily_report.process_choices(db, source, settings, body, calendar_map)
    if action == 'exportOriginalReport' and 'combinedDaily' in body:
        from . import combined_daily_report
        return combined_daily_report.export(db, source, sources, settings, body, calendar_map)
    if action == 'exportOriginalReport' and 'dailyA4' in body:
        from . import daily_process_a4
        return daily_process_a4.export(db, source, config, body, calendar_map, sources=sources)
    builtin_daily = (settings.get('chartLayout') == 'reason-columns' or settings.get('reportBuilder'))
    grouped_usual = settings.get('fiveProcessPreset') and settings.get('includeRate') and not body.get('template')
    if builtin_daily and (batch_daily or action == 'previewDailyRate' or (action == 'dailyProductionCohorts' and grouped_usual) or
                          (action == 'exportOriginalReport' and not body.get('template'))):
        from . import original_report, responsibility_fields
        resolved = original_report.resolve_columns(source, calendar_map)
        responsible = responsibility_fields.resolve(source, config, calendar_map)
        resolved.update({label: responsible[key] or resolved[label]
                         for key, label in responsibility_fields.HEADINGS.items()})
        resolved['判定时间'] = judgment_calendar.column(source, calendar_map)
        resolved['数量'] = resolved['数量'] or source['mapping'].get('quantity', '')
        resolved['容器号'] = resolved['容器号'] or source['mapping'].get('serial', '')
        if not resolved['判定时间'] or not resolved['判定原因']:
            raise ValueError('请在每日导表配置中核对判定时间与判定原因的表头。')
        template_map = resolved
    if settings.get('reasonColumn') and (batch_daily or action in (
            'dailyProductionCohorts', 'previewDailyRate', 'exportOriginalReport', 'analyze', 'facets')):
        from . import original_report
        if settings['reasonColumn'] not in {column['id'] for column in source['columns']}:
            raise ValueError('原判定原因列已改变，请在每日导表配置中重新绑定。')
        resolved = original_report.resolve_columns(source, template_map)
        resolved['判定原因'] = settings['reasonColumn']
        # A manual reason choice cannot make unrelated, missing template mappings valid.
        if isinstance(template_map, dict) or all(resolved.values()):
            template_map = resolved
    if batch_daily:
        from . import daily_report_batch
        if action == 'backgroundDailyPlan':
            return daily_report_batch.background_plan(db, source, sources, query, settings, template_map, body)
        return daily_report_batch.run(db, source, sources, query, settings, template_map, body)
    if action == 'dailyProductionCohorts':
        if source.get('kind') != 'defects':
            raise ValueError('请选择日报的不良明细来源。')
        if store.revision(db) != body['revision']:
            raise ValueError('分析数据已更新，请重新查询后填写实际产量。')
        basis = settings.get('rateBasis', 'same-scope')
        dates = daily_export_dataset(db, source, calendar_map)
        _, span, base, records = analysis.core(db, source, query, dataset=dates)
        if grouped_usual and span:
            from . import daily_template_report
            rate_query, rate_span, rate_base = daily_template_report.usual_rate_scope(
                db, source, query, span, base, dates, extend_week=body.get('period', 'day') == 'day')
            return daily_template_report.grouped_usual_production_suggestions(
                db, source, rate_query, settings, rate_span, rate_base, template_map)
        check_daily_export_rows(source, records, template_map)
        scope = analysis.production_scope(base, source, query, basis)
        return manual_production.suggestions(scope, records)
    if action == 'previewDailyRate':
        if store.revision(db) != body['revision']:
            raise ValueError('分析数据已更新，请重新查询后核对不良率。')
        dates = daily_export_dataset(db, source, calendar_map)
        if settings.get('chartLayout') == 'reason-columns':
            from . import daily_template_report
            _, span, base, _ = analysis.core(db, source, query, dataset=dates)
            if span is None:
                raise ValueError('当前范围没有可核对的判定日期，请先导入并查询。')
            args = (db, source, sources, query, settings, span, base, template_map)
            if grouped_usual:
                _, _, _, report = daily_template_report.prepare_grouped_usual(
                    *args, dataset=dates, date_projected=dates is not None, extend_week=body.get('period', 'day') == 'day')
            else:
                _, _, _, report = daily_template_report.prepare(*args, ())
            def rates(days):
                result = []
                for day in days:
                    quantity, production = day['quantity'], day['production']
                    rate = quantity / production if production and quantity is not None and quantity <= production else None
                    result.append({'label': day['date'], 'quantity': quantity, 'production': production,
                                   'rate': rate, 'rateReason': day.get('rateReason', ''),
                                   **({key: day[key] for key in ('dayCapacity', 'nightCapacity') if key in day})})
                return result
            return {
                'title': '每日不良率',
                'scope': (report['scope'] if grouped_usual else
                          '判定时间 07:00 至次日 07:00；常用工序按规则匹配白、晚班实际产能'
                          if settings.get('fiveProcessPreset') else
                          '按判定时间 07:00 至次日 07:00 归日；不良数按数量列非空记录计数'),
                'trend': rates(report['days']), 'rules': report['rules'],
                **({'sections': [{'id': section['id'], 'label': section['label'], 'trend': rates(section['days'])}
                                for section in report['sections']]} if 'sections' in report else {}),
            }
        rate_settings = {**settings, 'period': 'day'} if body.get('weekToDate') else settings
        report = daily_rate_report(db, source, sources, query, rate_settings, template_map, dataset=dates)
        if report is None:
            raise ValueError('请先勾选附加不良率数据表和折线图。')
        return report
    if action == 'exportQuickReport':
        from . import quick_report
        dates = judgment_calendar.optional_dataset(db, source, calendar_map)
        return quick_report.export(db, source, body, dataset=dates)
    if action == 'exportWeeklyQualityReport':
        from . import weekly_quality_report
        return weekly_quality_report.export(db, source, body, calendar_map)
    if action == 'exportOriginalReport':
        from . import original_report
        if store.revision(db) != body['revision']:
            raise ValueError('分析数据已更新，请重新查询后再导出。')
        dates = daily_export_dataset(db, source, calendar_map)
        _, span, base, rows = analysis.core(db, source, query, dataset=dates)
        if not span:
            raise ValueError('当前来源没有可用于导出的业务日期。请先导入数据。')
        analysis.sort_details(rows, source, query)
        layout = settings.get('chartLayout', 'original')
        from . import workbench_chart_sheet
        panels = workbench_chart_sheet.prepare(db, source, sources, body, span, template_map, dataset=dates)
        if layout == 'reason-columns' and span:
            from . import daily_template_report
            return daily_template_report.export_native(
                db, source, sources, query, settings, span, base, rows, template_map,
                template=body.get('template'), output=body['output'], dataset=dates, rate_query=rate_query,
                date_projected=bool(grouped_usual and dates is not None),
                workbench_charts=panels, period=body.get('period', 'day'))
        rate_settings = {**settings, 'period': 'day'} if body.get('weekToDate') else settings
        rate_report = daily_rate_report(db, source, sources, rate_query, rate_settings, template_map, dataset=dates)
        return original_report.export(body['template'], body['output'], source, rows,
                                      template_map, rate_report=rate_report, chart_layout=layout, reason_groups=(),
                                      workbench_charts=panels)
    if action == 'facets':
        if body.get('judgmentDay'):
            if store.revision(db) != body['revision']:
                raise ValueError('分析数据已更新，请重新查询后编辑报表方案。')
            from . import daily_report_builder
            return daily_report_builder.facet_values(db, source, query, template_map, body['field'],
                                                     body.get('search', ''), body.get('offset', 0))
        dates = judgment_calendar.optional_dataset(db, source, calendar_map)
        return analysis.facets(db, source, query, body['field'], body.get('search', ''),
                               body.get('offset', 0), body.get('matchOp'), body.get('caseSensitive', False),
                               dataset=dates)
    if action in ('employeeTrend', 'employeeDetails'):
        from . import employee_analysis
        return employee_analysis.response(db, source, body, calendar_map)
    if action == 'historyComparison':
        from . import history_comparison
        return history_comparison.response(db, source, body, calendar_map)
    if action == 'exportHistoryComparison':
        from . import history_comparison_report
        return history_comparison_report.export(db, source, body, calendar_map)
    if action=='analyze':
        from . import original_report, responsibility_fields
        if 'chartGroup' in body and not isinstance(body['chartGroup'], str):
            raise ValueError('明细分类无效，请重新查询图表。')
        dates = judgment_calendar.optional_dataset(db, source, calendar_map)
        result = analysis.analyze(db, source, sources.get(body.get('productionId')), query,
                                  body.get('period','day'), body.get('page',1), dataset=dates,
                                  responsibility=responsibility_fields.resolve(source, config, calendar_map),
                                  include_panel_trend=True, chart_group=body.get('chartGroup'),
                                  fallback_latest_day=body.get('fallbackLatestDay') is True)
        if query.get('useUsualRules') and 'query' in result:
            result['query'] = {key: value for key, value in result['query'].items() if key != 'useUsualRules'}
        return {**result, 'canExportOriginalReport': original_report.supports_template(source, template_map)}
    raise ValueError('不支持的分析操作。')

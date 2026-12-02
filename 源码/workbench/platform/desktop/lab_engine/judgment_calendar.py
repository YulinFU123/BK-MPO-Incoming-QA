"""Project saved defect rows onto the 07:00 judgment business calendar."""
from datetime import datetime, timedelta
from . import store, tabular


DATE_LABEL = '判定时间 07:00 至次日 07:00 前'
JUDGMENT_HEADERS = {'判定时间', '判定日期时间', 'judgmentdatetime', 'judgementdatetime',
                    'judgmenttime', 'judgementtime', 'judgmentdate', 'judgementdate',
                    'decisiontimestamp', 'decisiondatetime', 'decisiontime'}
REPORT_HEADERS = {'报告时间', '报告日期', 'reporttime', 'reportdate', 'reportdatetime',
                  'reportedat', 'createdon', 'nccreationdate', 'creationdate'}

def calendar_yesterday(now=None):
    """Return the previous local calendar date for the default BI periods."""
    local_now = now if now is not None else datetime.now()
    return (local_now.date() - timedelta(days=1)).isoformat()


def last_completed_day(now=None):
    """Use the local 07:00 boundary before looking back one business day."""
    local_now = now if now is not None else datetime.now()
    return calendar_yesterday(local_now - timedelta(hours=7))


def column(source, template_map=None):
    if source.get('kind') != 'defects':
        return ''
    columns = source.get('columns', ())
    explicit = (template_map or {}).get('判定时间')
    if explicit and any(item['id'] == explicit and tabular.norm(item['label']) not in REPORT_HEADERS
                        for item in columns):
        return explicit
    matches = [item['id'] for item in columns if tabular.norm(item['label']) in JUDGMENT_HEADERS]
    if len(matches) == 1:
        return matches[0]
    if len(matches) > 1 and source['mapping'].get('date') in matches:
        return source['mapping']['date']
    return ''


def saved_map(config, source):
    return next((entry['columns'] for entry in config.get('templateMaps', ())
                 if entry['id'] == config.get('activeTemplateMap') and entry['sourceId'] == source['id']), None)


def dataset(db, source, field):
    from .daily_template_report import decision_day

    imported = store.load_rows(db, source)
    rows = []
    for row in imported:
        day = decision_day(row, field, source.get('dateFormat', 'auto'))
        if day:
            rows.append({**row, 'date': day})
    dates = sorted({row['date'] for row in rows})
    catalog = {'dates': dates, 'start': dates[0] if dates else None, 'end': dates[-1] if dates else None}
    return catalog, rows, len(imported) - len(rows)


def optional_dataset(db, source, template_map=None):
    field = column(source, template_map)
    return dataset(db, source, field) if field else None

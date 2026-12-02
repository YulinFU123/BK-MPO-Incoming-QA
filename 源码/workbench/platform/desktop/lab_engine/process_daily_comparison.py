"""Aggregate the same report scope for two exact judgment business days."""

from collections import Counter, defaultdict
from datetime import timedelta
import re
from unicodedata import normalize

from . import responsibility_fields, tabular


ID_HEADERS = {'责任人工号', '责任员工工号', '责任人工号编号', '责任人员编号', '责任人编号',
              '责任员工编号', 'responsibleemployeeid', 'employeeinchargeid'}
INLINE_ID = re.compile(r'(?=.*[0-9])[A-Za-z0-9-]+\Z')
UNKNOWN = ('unassigned', '')


def identifier_column(fields, source):
    """Use only an explicit responsibility ID column or an unambiguous header."""
    explicit = fields.get('employee_id')
    if explicit:
        return explicit
    matches = [column['id'] for column in source.get('columns', ())
               if tabular.norm(column['label']) in ID_HEADERS]
    return matches[0] if len(matches) == 1 else ''


def person(row, employee_field, id_field):
    label = responsibility_fields.value(row, employee_field).strip()
    employee_id = responsibility_fields.value(row, id_field).strip() if id_field else ''
    possible_name, separator, possible_id = label.replace('／', '/').rpartition('/')
    if separator and possible_name.strip() and INLINE_ID.fullmatch(normalize('NFKC', possible_id.strip())):
        label = possible_name.strip()
        employee_id = employee_id or possible_id.strip()
    if employee_id:
        return ('id', normalize('NFKC', employee_id).casefold()), label, employee_id
    if label:
        return ('name', label), label, ''
    return UNKNOWN, '（责任人为空）', ''


def delta(today, previous):
    return today - previous if today is not None and previous is not None else None


def recorded(counter, key, complete):
    return counter.get(key, 0 if complete else None)


def summarize(records, dates, complete_days):
    today, previous = dates
    all_causes = {day: Counter() for day in dates}
    employees = {day: {} for day in dates}
    for day, process, identity, reason, quantity in records:
        key, name, employee_id = identity
        entry = employees[day].setdefault(key, {'name': name, 'employee_id': employee_id,
                                                'total': 0, 'causes': Counter(), 'processes': set()})
        if not entry['name']:
            entry['name'] = name
        entry['total'] += quantity
        entry['causes'][reason] += quantity
        entry['processes'].add(process)
        all_causes[day][reason] += quantity

    now_people, before_people = employees[today], employees[previous]
    now_complete, before_complete = today in complete_days, previous in complete_days
    listed = []
    for key in now_people.keys() | before_people.keys():
        now, before = now_people.get(key), before_people.get(key)
        count = now['total'] if now is not None else 0 if now_complete else None
        prior = before['total'] if before is not None else 0 if before_complete else None
        name = (now or {}).get('name') or (before or {}).get('name') or '（未记录姓名）'
        today_reasons = dict(now['causes']) if now is not None else {}
        previous_reasons = dict(before['causes']) if before is not None else {}
        change = delta(count, prior)
        reason_deltas = None
        if change is not None:
            reason_deltas = {}
            for reason in today_reasons.keys() | previous_reasons.keys():
                difference = today_reasons.get(reason, 0) - previous_reasons.get(reason, 0)
                if difference:
                    reason_deltas[reason] = difference
        listed.append({
            'name': name,
            'employee_id': (now or before)['employee_id'],
            'rank': None,
            'today': count,
            'previous': prior,
            'delta': change,
            'seen_today': now is not None,
            'seen_previous': before is not None,
            'today_reasons': today_reasons,
            'previous_reasons': previous_reasons,
            'reason_deltas': reason_deltas,
            'processes': sorted((now or {}).get('processes', set()) | (before or {}).get('processes', set())),
            'unassigned': key == UNKNOWN,
        })
    listed.sort(key=lambda item: (
        item['unassigned'], not item['seen_today'],
        -(item['today'] or 0) if item['seen_today'] else -(item['previous'] or 0),
        item['name'], item['employee_id'],
    ))
    rank = 0
    last_quantity = None
    for position, item in enumerate(listed, 1):
        if item['unassigned'] or not item['seen_today']:
            break
        if item['today'] != last_quantity:
            rank, last_quantity = position, item['today']
        item['rank'] = rank

    now_causes, before_causes = all_causes[today], all_causes[previous]
    causes = []
    for reason in sorted(now_causes.keys() | before_causes.keys(),
                         key=lambda name: (name not in now_causes, -now_causes.get(name, 0),
                                           -before_causes.get(name, 0), name)):
        count = recorded(now_causes, reason, now_complete)
        prior = recorded(before_causes, reason, before_complete)
        causes.append({'reason': reason, 'today': count, 'previous': prior,
                       'delta': delta(count, prior), 'seen_today': reason in now_causes,
                       'seen_previous': reason in before_causes})
    now_total = sum(now_causes.values()) if now_causes or now_complete else None
    before_total = sum(before_causes.values()) if before_causes or before_complete else None
    total_change = delta(now_total, before_total)
    reason_deltas = ({item['reason']: item['delta'] for item in causes if item['delta']}
                     if total_change is not None and all(item['delta'] is not None for item in causes) else None)
    return {
        'today_total': now_total,
        'previous_total': before_total,
        'delta': total_change,
        'reason_deltas': reason_deltas,
        'today_people': len(now_people) - int(UNKNOWN in now_people),
        'previous_people': len(before_people) - int(UNKNOWN in before_people),
        'employees': listed,
        'reasons': causes,
    }


def build(rows, fields, source, day, selected_processes, group_process, observed_days=(), *,
          confirmed_complete=False, spans=None):
    """Build process summaries and a cross-process union without rescoping rows."""
    today, previous = day.isoformat(), (day - timedelta(days=1)).isoformat()
    if spans:
        today, previous = (end for _, end in spans)
    dates = (today, previous)
    observed = set(observed_days).intersection(dates)
    complete = observed if confirmed_complete else set()
    buckets = {key: key for key in dates}
    if spans:
        from datetime import date
        covered = set(observed_days)
        complete = set()
        for start, end in spans:
            first, last = map(date.fromisoformat, (start, end))
            days = {(first + timedelta(days=n)).isoformat() for n in range((last-first).days + 1)}
            buckets.update(dict.fromkeys(days, end))
            if confirmed_complete and days <= covered:
                complete.add(end)
    selected = dict.fromkeys(selected_processes)
    by_process = defaultdict(list)
    overall = []
    id_field = identifier_column(fields, source)
    for row in rows:
        if row['date'] not in buckets:
            continue
        label = group_process(responsibility_fields.value(row, fields['process']))
        if label not in selected:
            continue
        reason = responsibility_fields.value(row, fields['reason']) or '（判定原因为空）'
        item = (buckets[row['date']], label, person(row, fields['employee'], id_field), reason, row['quantity'])
        by_process[label].append(item)
        overall.append(item)
    def summary(items):
        result = summarize(items, dates, complete)
        if spans and len(complete) < 2:
            result.update(delta=None, reason_deltas=None)
            for entry in result['employees']:
                entry.update(delta=None, reason_deltas=None)
            for entry in result['reasons']:
                entry['delta'] = None
        return result
    return {
        'day': today,
        'previous_day': previous,
        'observed_days': [value for value in dates if value in observed],
        'complete_days': [value for value in dates if value in complete],
        'processes': {label: summary(by_process[label]) for label in selected},
        'overall': summary(overall),
        **({'spans': spans} if spans else {}),
    }

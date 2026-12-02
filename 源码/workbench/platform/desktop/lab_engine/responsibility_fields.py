"""Resolve the original business columns for responsibility-based analysis."""
from . import judgment_calendar, tabular


HEADINGS = {'employee': '责任人', 'process': '责任工序', 'reason': '判定原因'}
ALIASES = {
    'employee': {'责任人', '责任员工', '责任人员', 'employeeincharge', 'responsibleemployee'},
    'process': {'责任工序', '责任制程', 'workflowstepincharge', 'processincharge',
                'processstepincharge', 'operationincharge', 'responsibleprocess'},
    'reason': {'判定原因', 'judgmentreason', 'judgementreason', 'decisionreason'},
}
NOT_RESPONSIBILITY_PROCESS = {
    '产品类型', '产品平台', '产品系列', '产品类别', '产品', '产线',
    'product', 'producttype', 'productfamily', 'productline', 'productplatform',
    '报告工序', '报告制程', '报检工序', 'reportprocess', 'reportprocesstype',
    'reportworkflowstep', 'reportedprocess', 'processtypeincharge',
}
NOT_RESPONSIBLE_EMPLOYEE = {
    '报告人', '报告员', '报检人', '报检员', '检验员',
    'reportedby', 'reporter', 'reportfullname', 'inspector',
}


def resolve(source, config=None, template_map=None):
    """Use explicit responsibility bindings, then unambiguous original headers."""
    fields = dict.fromkeys(HEADINGS, '')
    if source.get('kind') != 'defects':
        return fields
    config = config or {}
    binding = template_map if template_map is not None else judgment_calendar.saved_map(config, source)
    binding = binding or {}
    settings = config.get('dailyReports', {}).get(source['id'], {})
    builder = settings.get('reportBuilder') or {}
    columns = {column['id']: tabular.norm(column['label']) for column in source.get('columns', ())}

    def choose(role, *candidates, excluded=()):
        for candidate in (*candidates, binding.get(HEADINGS[role])):
            if candidate in columns and columns[candidate] not in excluded:
                return candidate
        exact = [field for field, name in columns.items() if name == HEADINGS[role]]
        matches = exact or [field for field, name in columns.items() if name in ALIASES[role]]
        return matches[0] if len(matches) == 1 else ''

    fields['employee'] = choose('employee', excluded=NOT_RESPONSIBLE_EMPLOYEE)
    fields['process'] = choose('process', builder.get('processField'), excluded=NOT_RESPONSIBILITY_PROCESS)
    fields['reason'] = choose('reason', settings.get('reasonColumn'))
    bound = tuple(fields.values())
    conflicts = {field for field in bound if field and bound.count(field) > 1}
    return {role: field if field not in conflicts else '' for role, field in fields.items()}


def value(row, field):
    return tabular.display(row['values'].get(field))

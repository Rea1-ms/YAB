"""Generate WebUI contracts from backend declarations without loading the application."""

import argparse
import ast
import json
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'webapp/src/shared/api/generated.ts'


def declarations(path):
    # Importing the config or server modules can run startup code on the developer's machine.
    tree = ast.parse(path.read_text(encoding='utf-8'), filename=str(path))
    result = {}
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name):
                    result[target.id] = node.value
        elif isinstance(node, ast.FunctionDef):
            result[node.name] = node
    return result


def value_type(value):
    if isinstance(value, list):
        members = sorted({value_type(item) for item in value})
        if not members or 'unknown' in members:
            return 'unknown[]'
        if len(members) == 1:
            return members[0] + '[]'
        return '(' + ' | '.join(members) + ')[]'
    return {bool: 'boolean', int: 'number', float: 'number', str: 'string',
            dict: 'Record<string, unknown>', type(None): 'unknown'}[type(value)]


def union(prefix, values):
    items = [repr(item) for item in sorted(values)]
    if not items:
        raise ValueError(f'No values found for {prefix}')
    line = prefix + ' ' + ' | '.join(items) + ';'
    if len(line) <= 100:
        return line
    indent = '    ' if prefix.startswith('  ') else '  '
    return prefix + ''.join(f'\n{indent}| {item}' for item in items) + ';'


def runtime_fields(name, fields):
    return [f'export const {name} = {{',
            *(f'  {key}: {kind!r},' for key, kind in fields.items()), '} as const;']


def config_fields(config, panels):
    # These fields are saved by the worker as numbers or by text/select controls as strings.
    numeric = {'alreadyCreateTime', 'last_refresh_config_time', 'adbPort'}
    for call in ast.walk(panels):
        if isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id == '_field':
            key, _, kind = call.args[:3]
            if isinstance(key, ast.Constant) and ast.literal_eval(kind) in ('text', 'number', 'select'):
                if type(config.get(key.value)) in (int, float) or ast.literal_eval(kind) == 'number':
                    numeric.add(key.value)
    # The lesson editor must be able to repair malformed rows retained by prepare_config.
    review = {'lesson_times', 'lesson_each_region_object_priority', 'lesson_region_catalog'}
    result = {}
    for key, value in config.items():
        if key in review:
            result[key] = 'unknown'
        elif key in ('CommonShopList', 'TacticalChallengeShopList'):
            result[key] = '(boolean | number)[]'
        elif key in numeric and type(value) in (str, int, float):
            result[key] = 'string | number'
        else:
            result[key] = value_type(value)
    return result


def event_types(events):
    # Array element constraints come from validate_event_settings in core/config/config_io.py.
    arrays = {'daily_reset': 'Hms[]', 'disabled_time_range': 'DisabledRange[]',
              'pre_task': 'string[]', 'post_task': 'string[]'}
    names = {event['func_name'] for event in events}
    if len(names) != len(events):
        raise ValueError('Duplicate func_name in EVENT_DEFAULT_CONFIG')
    lines = [union('export type EventName =', names), '',
             'export type Hms = [number, number, number];',
             'export type DisabledRange = [Hms, Hms];', '', 'export interface EventItem {']

    def fields(event):
        result = {}
        for key, value in event.items():
            if key in arrays and not isinstance(value, list):
                raise ValueError(f'Expected a list for {key}')
            result[key] = arrays[key] if key in arrays else value_type(value)
        return result

    schema = fields(events[0])
    for event in events[1:]:
        if fields(event) != schema:
            raise ValueError(f'Inconsistent event fields in {event["func_name"]}')
    schema['func_name'] = 'EventName'
    lines.extend(f'  {key}: {field_type};' for key, field_type in schema.items())
    lines.extend(['  _revision?: string;', '}', '', *runtime_fields('eventFields', schema)])
    return lines


def panel_types(panels):
    pages = set()
    kinds = set()
    coercions = set()
    for panel in panels.elts:
        page = next(v for k, v in zip(panel.keys, panel.values) if ast.literal_eval(k) == 'page')
        pages.add(ast.literal_eval(page))
        for call in ast.walk(panel):
            if isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id == '_field':
                kinds.add(ast.literal_eval(call.args[2]))
                for arg in call.keywords:
                    if arg.arg == 'coerce':
                        coercions.add(ast.literal_eval(arg.value))
    return [union('export type PanelPage =', pages), '', union('export type PanelCoercion =', coercions), '',
            union('export type CurrentPanelFieldType =', kinds)]


def rpc_types(registration):
    methods = defaultdict(set)
    for statement in registration.body:
        if not isinstance(statement, ast.Expr) or not isinstance(statement.value, ast.Call):
            continue
        call = statement.value
        if ast.unparse(call.func) in ('hub.register_rpc', 'register_write'):
            topic, method = map(ast.literal_eval, call.args[:2])
            methods[topic].add(method)
    if not methods:
        raise ValueError('No RPC registrations found')
    return ['export interface RpcMethods {',
            *(union(f'  {topic}:', methods[topic]) for topic in sorted(methods)), '}']


def generate(root=ROOT):
    defaults = declarations(root / 'core/config/default_config.py')
    config = json.loads(ast.literal_eval(defaults['DEFAULT_CONFIG']))
    events = json.loads(ast.literal_eval(defaults['EVENT_DEFAULT_CONFIG']))
    panels = declarations(root / 'server/panels.py')['PANELS']
    fields = config_fields(config, panels)
    lines = [
        '// Generated by python -B develop_tools/generate_webapp_types.py', '',
        'export interface ConfigValues {',
        *(f'  {key}: {kind};' for key, kind in fields.items()), '}', '',
        *runtime_fields('configFields', fields), '',
        *event_types(events), '',
        *panel_types(panels), '',
        *rpc_types(declarations(root / 'server/app.py')['register_topics']), '',
    ]
    return '\n'.join(lines)


def main(argv=None, output=OUTPUT):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='fail on missing or stale output without writing')
    args = parser.parse_args(argv)
    content = generate()
    if output.exists() and output.read_text(encoding='utf-8') == content:
        return 0
    if args.check:
        print(f'{output} is out of date. Run python -B develop_tools/generate_webapp_types.py', file=sys.stderr)
        return 1
    output.write_bytes(content.encode('utf-8'))
    return 0


if __name__ == '__main__':
    sys.exit(main())

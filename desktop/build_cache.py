"""Prepare shared, immutable desktop build inputs."""

import argparse
import hashlib
import json
import os
import platform
import sys
from pathlib import Path

from desktop import bundle
from desktop.cache_store import cached_output, manage_builds, shared_cache
from server.frontend import ensure_frontend, frontend_inputs


def fingerprint(files, options=()):
    data = json.dumps([dict(files), options], sort_keys=True).encode()
    return hashlib.sha256(data).hexdigest()


def input_files(source, relative, ignore):
    if ignore is None:
        yield relative.as_posix(), bundle.sha256(source)
        return
    for directory, subdirs, filenames in os.walk(source, followlinks=True):
        ignored = ignore(directory, subdirs + filenames)
        subdirs[:] = sorted(name for name in subdirs if name not in ignored)
        parent = Path(directory)
        for name in filenames:
            if name not in ignored:
                file = parent / name
                yield (relative / file.relative_to(source)).as_posix(), bundle.sha256(file)


def prepare_frontend(cache, node_version, owner_pid=None):
    webapp = bundle.ROOT / 'webapp'

    def signature():
        inputs = frontend_inputs(webapp)
        inputs += [webapp / name for name in ('.env', '.env.local', '.env.production', '.env.production.local')]
        files = [(file.relative_to(webapp).as_posix(), bundle.sha256(file)) for file in inputs if file.is_file()]
        environment = {name: value for name, value in os.environ.items()
                       if name == 'NODE_ENV' or name.startswith('VITE_')}
        return fingerprint(files, [node_version, sys.platform, platform.machine(), environment, bundle.sha256(Path(__file__)),
                                   bundle.sha256(bundle.ROOT / 'server/frontend.py')])

    return cached_output(cache / 'build/frontend', signature, 'index.html',
                         lambda output: ensure_frontend(bundle.ROOT, force=True, destination=output), owner_pid=owner_pid)


def prepare_application(cache, frontend, owner_pid=None):
    metadata = bundle.ROOT / 'desktop/package.json'

    def signature():
        files = []
        for source, relative, ignore in bundle.application_sources(frontend):
            files.extend(input_files(source, relative, ignore))
        return fingerprint(files, [sys.platform, platform.machine(), bundle.sha256(metadata), bundle.sha256(Path(bundle.__file__)),
                                   bundle.sha256(Path(__file__))])

    def build(output):
        version = json.loads(metadata.read_text(encoding='utf-8'))['version']
        bundle.copy_application(output, version, frontend)

    return cached_output(cache / 'build/application', signature, 'distribution.json', build, owner_pid=owner_pid)


def prepare_backend(cache, application, uv, mode, system_uv, owner_pid=None):
    def signature():
        files = []
        for name in ('desktop/python-version', 'desktop/bundle.py', 'desktop/build_cache.py'):
            files.append((name, bundle.sha256(bundle.ROOT / name)))
        return fingerprint(files, [application.parent.name, sys.platform, platform.machine(), sys.version_info[:3],
                                   mode, system_uv, bundle.sha256(uv)])

    return cached_output(cache / 'build/backend', signature, 'bundle.json',
                         lambda output: bundle.build_bundle(output, cache, uv, mode, system_uv, application),
                         owner_pid=owner_pid)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('input', choices=('frontend', 'backend'))
    parser.add_argument('--owner-pid', type=int)
    parser.add_argument('--node-version', required=True)
    parser.add_argument('--uv', type=Path)
    parser.add_argument('--mode', choices=('offline', 'online'), default='offline')
    parser.add_argument('--system-uv', action='store_true')
    args = parser.parse_args()
    if args.input == 'backend' and args.uv is None:
        parser.error('--uv is required for backend builds')
    if args.system_uv and args.mode != 'online':
        parser.error('--system-uv is only supported for online builds')
    cache = shared_cache(bundle.ROOT)
    frontend = prepare_frontend(cache, args.node_version, args.owner_pid)
    output = str(frontend)
    if args.input == 'backend':
        application = prepare_application(cache, frontend, args.owner_pid)
        backend = prepare_backend(cache, application, args.uv.resolve(), args.mode, args.system_uv, args.owner_pid)
        output = {'backend': str(backend), 'application': str(application)}
    manage_builds(cache, 'prune')
    print(f'YAB_BUILD_INPUT {json.dumps(output)}')


if __name__ == '__main__':
    main()

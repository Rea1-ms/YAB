"""Isolated backend for the notification form regression; no external delivery."""

import json
import os
import socket
import sys
from pathlib import Path
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import uvicorn
from starlette.routing import Mount

from core.config.default_config import DEFAULT_CONFIG
from server.app import SPAStaticFiles, create_app


def main():
    scratch = Path(sys.argv[1]).resolve()
    os.chdir(scratch)
    for name in ('YAB_CONFIG_DIR', 'YAB_DATA_DIR', 'YAB_LOG_ROOT', 'BAAS_WEBUI_TOKEN', 'YAB_DESKTOP_UPDATE_TOKEN'):
        os.environ.pop(name, None)
    path = scratch / 'config/account/config.json'
    path.parent.mkdir(parents=True)
    data = json.loads(DEFAULT_CONFIG)
    del data['push_onepush']
    data.update(name='通知验证', push_telegram_bot_token='offline-ui-token',
                push_telegram_chat_id='-123', push_telegram_proxy='http://127.0.0.1:1080')
    path.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
    second = scratch / 'config/default_config/config.json'
    second.parent.mkdir()
    second.write_text(DEFAULT_CONFIG, encoding='utf-8')
    calls = []
    os.environ['YAB_DESKTOP_UPDATE_TOKEN'] = 'fixture-only'

    def deliver(method, _url, **_kwargs):
        calls.append({'method': method})
        (scratch / 'deliveries.json').write_text(json.dumps(calls), encoding='utf-8')
        response = Mock(status_code=200)
        response.json.return_value = {'code': 0, 'ok': True}
        return response

    def native_delivery(**kwargs):
        calls.append({'method': 'system', 'title': kwargs['title'], 'body': kwargs['body'],
                      'app_id': kwargs['app_id']})
        (scratch / 'deliveries.json').write_text(json.dumps(calls), encoding='utf-8')

    with socket.socket() as listener, \
            patch('requests.Session.request', side_effect=deliver), \
            patch('core.notification.winreg', None), \
            patch('core.notification._notify', side_effect=native_delivery):
        listener.bind(('127.0.0.1', 0))
        listener.listen()
        port = listener.getsockname()[1]
        app = create_app(serve_webapp=False, access_token='', listener={'host': '127.0.0.1', 'port': port})
        from starlette.routing import Route
        from starlette.responses import JSONResponse
        from server.diagnostics import Journal
        from server.service import BaasService

        system = Journal()
        system.event(3, 'system-example password=ISOLATED_MARK')
        system.event(2, 'Authorization: Bearer')
        system.event(2, 'MOCK-SYSTEM')
        with patch('server.diagnostics.time.time', return_value=2000):
            system.event(2, 'system-before')

        def seed(service, *args):
            # Exercise real scheduler ownership and stopping without loading a device.
            import threading
            class FakeTask:
                def __init__(self):
                    self.done = threading.Event()

                def init_all_data(self):
                    return True

                def send(self, command):
                    if command == 'stop':
                        self.done.set()
                    else:
                        self.done.wait(90)
                        exit_gate.wait(90)

            service.ocr_ready = True
            launches = []
            peak = 0
            exit_gate = threading.Event()
            exit_gate.set()

            def create(profile):
                nonlocal peak
                state = service.get_state(profile)
                launches.append({'dir': profile, 'mode': state['mode'], 'run_id': state['run_id']})
                peak = max(peak, sum(s['running'] for s in service.states.values()))
                return FakeTask()

            service._create_thread = create
            service.hub.log('account', 1, 'needle ignored')
            service.hub.log('account', 2, 'NEEDLE first password=ISOLATED_MARK')
            service.hub.log('account', 2, 'other')
            service.hub.log('default_config', 2, 'another profile')

            async def append(request):
                service.hub.log('account', 2, 'needle second')
                return JSONResponse({})

            async def boundaries(request):
                phase = request.path_params['phase']
                if phase == 'before':
                    with patch('server.hub.time.time', return_value=2000):
                        service.hub.log('account', 2, 'before-clear')
                elif phase == 'after':
                    with patch('server.hub.time.time', return_value=2000):
                        service.hub.log('account', 2, 'A-same')
                        system.event(1, 'system-same')
                    with patch('server.hub.time.time', return_value=1000):
                        for text in ['B-rollback', 'repeat', 'repeat', 'Authorization: Bearer',
                                     'MOCK-SPLIT', 'pass\nword=MOCK-INLINE', 'json telegram final']:
                            service.hub.log('account', 2, text)
                        system.event(1, 'system-rollback')
                return JSONResponse({})

            app.routes.insert(0, Route('/boundary/{phase}', boundaries))
            app.routes.insert(0, Route('/fixture', append))
            async def snapshot(request):
                return JSONResponse(service.get_state('account'))

            app.routes.insert(0, Route('/fixture-state', snapshot))

            async def trace(request):
                with service._control_lock:
                    states = {d: service.get_state(d) for d in ('account', 'default_config')}
                    alive = {d: worker.is_alive() for d, worker in service.workers.items()}
                    return JSONResponse({'starts': launches, 'peak': peak, 'states': states, 'alive': alive})

            app.routes.insert(0, Route('/fixture-trace', trace))

            async def hold_exit(request):
                if request.path_params['mode'] == 'hold':
                    exit_gate.clear()
                else:
                    exit_gate.set()
                return JSONResponse({})

            async def fragments(request):
                from core.redact import remember_private
                secret = 'ZXcvY78A'
                remember_private({'push_onepush': [{'provider': 'telegram', 'params': {'token': secret}}]})
                rows = ['密', '码:FAKE-CN', 'token: |', '', 'FAKE-BLOCK', 'Authorization: Bearer ZXcv', 'Y78A']
                for i in range(1, len(secret)):
                    rows.extend(['raw ' + secret[:i] + '\n' + secret[i:], 'raw ' + secret[:i], secret[i:]])
                    for left, right in [('edge [', ']'), ('edge /', '/'), ('prefix', 'suffix')]:
                        rows.extend([left + secret[:i], secret[i:] + right])
                rows.extend(['edge [ZX', 'cv', 'Y7', '8A]', 'Authorization: Bearer HEAD9', 'TAIL7', '', 'END8'])
                combined = 'Lm6pqR7Q'
                remember_private({'push_onepush': [{'params': {'token': word}} for word in
                                                   (combined, 'Qx9CbaEG', 'R7QBx93', 'fix-demo-9')]})
                rows.extend(['完整 ' + combined, '重叠 ' + combined + 'Bx93', 'suffix',
                             '-demo-9 词尾 password=x'])
                for i in range(1, len(combined)):
                    rows.extend([combined[:i], combined[i:] + ' 后缀 password=x'])
                for row in rows + ['healthy telegram json']:
                    service.hub.log('account', 3, row)
                    system.event(3, row)
                return JSONResponse({})

            app.routes.insert(0, Route('/fixture-exit/{mode}', hold_exit))
            app.routes.insert(0, Route('/fixture-fragments', fragments))

        with patch.object(BaasService, 'init_ocr', seed):
            app.routes.append(Mount('/', SPAStaticFiles(directory=os.environ['YAB_PUSH_TEST_FRONTEND'], html=True)))
            print(f'PUSH_UI_URL=http://127.0.0.1:{port}', flush=True)
            uvicorn.Server(uvicorn.Config(app, log_level='error')).run(sockets=[listener])


if __name__ == '__main__':
    main()

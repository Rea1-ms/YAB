import asyncio
import hmac
import json
import os
import re

from starlette.applications import Starlette
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware import Middleware
from starlette.responses import JSONResponse
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.staticfiles import StaticFiles
from starlette.websockets import WebSocket, WebSocketDisconnect

from server.hub import Hub
from server.security import WebAccess
from server.service import BaasService, get_version, scan_configs

THEN_OPTIONS = ['无动作', '退出 Baas', '退出 模拟器', '退出 Baas 和 模拟器', '关闭游戏', '关机']
SERVER_OPTIONS = ['官服', 'B服', '国际服', '国际服青少年', '韩国ONE', '日服', '日服PC端', 'Steam国际服']
MULTI_EMULATOR_NAMES = {
    'mumu': 'MuMu模拟器',
    'mumu_global': 'MuMu模拟器全球版',
    'bluestacks_nxt_cn': '蓝叠模拟器',
    'bluestacks_nxt': '蓝叠国际版',
}


def build_meta(service: BaasService):
    from core.push_config import provider_catalog
    from core.config import default_config
    from core.config.config_set import ConfigSet
    if ConfigSet.static_config is None:
        ConfigSet._init_static_config()
    static_config = ConfigSet.static_config
    return {
        'version': get_version(),
        'ocr_ready': service.ocr_ready,
        'ocr_error': service.ocr_error,
        'screenshot_methods': static_config.screenshot_methods,
        'control_methods': static_config.control_methods,
        'then_options': THEN_OPTIONS,
        'servers': SERVER_OPTIONS,
        'multi_emulator_names': MULTI_EMULATOR_NAMES,
        'event_names': {
            e['func_name']: e['event_name']
            for e in json.loads(default_config.EVENT_DEFAULT_CONFIG)
        },
        'push_providers': provider_catalog(),
    }


class WebsocketServer:
    def __init__(self, hub: Hub):
        self.hub = hub

    async def endpoint(self, websocket: WebSocket):
        await websocket.accept()
        self.hub.connect(websocket)
        try:
            await self.hub.subscribe(websocket, 'Meta')
            await self.hub.subscribe(websocket, 'ConfigScan')
            while True:
                msg = await websocket.receive_json()
                await self.hub.handle(websocket, msg)
        except WebSocketDisconnect:
            pass
        except Exception as error:
            if self.hub.journal:
                self.hub.journal.failure(error)
        finally:
            self.hub.disconnect(websocket)


def bootstrap_configs(service: BaasService):
    """Migrate each profile independently so an incompatible file leaves other profiles usable."""
    from core.config.config_init import check_config
    dirs = [item['dir'] for item in scan_configs()]
    if not dirs:
        dirs = ['default_config']
    check_config(dirs, on_error=service.report_config_error)
    return dirs


def derive_ocr_needed():
    servers = set()
    from core.config.config_set import ConfigSet
    for item in scan_configs():
        try:
            servers.add(ConfigSet(item['dir']).config.server)
        except Exception:
            continue
    ocr_needed = ['en-us']
    if servers & {'官服', 'B服'}:
        ocr_needed.append('zh-cn')
    if '日服' in servers:
        ocr_needed.append('ja-jp')
    return ocr_needed


def register_topics(hub: Hub, service: BaasService):
    def register_write(topic, function, handler):
        hub.register_rpc(topic, function, service.guard_write(handler))

    hub.register_provider('Meta', lambda _config: build_meta(service))
    hub.register_provider('ConfigScan', lambda _config: service.provide_config_scan())
    hub.register_provider('State', service.get_state)
    hub.register_provider('ConfigArg', service.provide_config_arg)
    hub.register_provider('EventConfig', service.provide_event_config)
    hub.register_provider('Panels', service.provide_panels)

    hub.register_rpc('State', 'start', lambda config, params: service.control(config, 'start', params))
    hub.register_rpc('State', 'stop', lambda config, params: service.control(config, 'stop', params))
    hub.register_rpc('State', 'run_task', lambda config, params: service.run_task(config, params['task']))

    register_write('ConfigScan', 'add', lambda _config, params: service.config_add(params['name']))
    register_write('ConfigScan', 'delete', lambda _config, params: service.config_delete(params['name']))
    register_write('ConfigScan', 'rename',
                     lambda _config, params: service.config_rename(params['config'], params['name'], params.get('revision')))

    register_write('Panels', 'mark_coupon', service.mark_coupon)
    register_write('ConfigArg', 'set', service.config_set)
    register_write('ConfigArg', 'set_fields', service.config_set_fields)
    register_write('ConfigArg', 'set_sweep', service.set_sweep)
    register_write('ConfigArg', 'push_test', service.push_test)
    hub.register_rpc('Assets', 'get', lambda config, _params: service.provide_assets(config))

    register_write('EventConfig', 'set_event', service.event_set)
    register_write('EventConfig', 'enable_all', service.event_enable_all)
    register_write('EventConfig', 'refresh_all', service.event_refresh_all)

    hub.register_rpc('Meta', 'autosearch_adb', lambda _config, _params: _autosearch_adb())
    hub.register_rpc('Meta', 'connect_adb', lambda _config, params: _connect_adb(params))
    hub.register_rpc('Meta', 'update_get', lambda _config, params: service.update_get(params))
    register_write('Meta', 'update_save', lambda _config, params: service.update_save(params))
    hub.register_rpc('Meta', 'sha_test', lambda _config, params: service.sha_test(params))
    hub.register_rpc('Meta', 'help_list', lambda _config, params: service.help_list(params))
    hub.register_rpc('Meta', 'help_content', lambda _config, params: service.help_content(params))
    hub.register_rpc('Meta', 'webui_get', lambda _config, _params: service.webui_get())
    register_write('Meta', 'webui_save', lambda _config, params: service.webui_save(params))


def _autosearch_adb():
    from core.device.adb_devices import connected_devices
    return connected_devices()


def _connect_adb(params):
    from core.device.adb_devices import connect_device
    return connect_device(params.get('host', ''), params.get('port', ''))


class SPAStaticFiles(StaticFiles):
    """Serve the built SPA: extensionless 404 paths fall back to index.html,
    everything is served with no-cache to avoid stale bundles."""

    async def get_response(self, path: str, scope):
        try:
            response = await super().get_response(path, scope)
        except StarletteHTTPException as e:
            # newer starlette raises instead of returning a 404 response
            if e.status_code != 404 or '.' in path:
                raise
            response = await super().get_response('index.html', scope)
        if response.status_code == 404 and '.' not in path:
            response = await super().get_response('index.html', scope)
        response.headers['Cache-Control'] = 'no-cache'
        return response


def create_app(serve_webapp=True, access_token=None, listener=None) -> Starlette:
    hub = Hub()
    from server.diagnostics import Journal
    hub.journal = Journal()
    service = BaasService(hub)
    hub.run_id = lambda config: service.states.get(config, {}).get('run_id')
    service.listener = listener
    register_topics(hub, service)
    ws_server = WebsocketServer(hub)

    async def diagnostics(request):
        if request.scope.get('query_string'):
            return JSONResponse([], status_code=400)
        return JSONResponse(await asyncio.to_thread(hub.journal.tail), headers={'Cache-Control': 'no-store'})

    from core.coupons import catalog
    from server.game_calendar import GameCalendar
    calendar = GameCalendar()

    async def game_coupons(_request):
        return JSONResponse(await asyncio.to_thread(catalog.refresh), headers={'Cache-Control': 'no-store'})

    async def game_calendar(request):
        region = request.path_params['region']
        if region not in calendar.sources:
            return JSONResponse({}, status_code=404)
        return JSONResponse(await calendar.get(region), headers={'Cache-Control': 'no-store'})

    async def health(_request):
        return JSONResponse({'status': 'ok', 'version': get_version(),
                             'ocr_ready': service.ocr_ready, 'ocr_error': service.ocr_error})

    desktop_token = os.environ.get('YAB_DESKTOP_UPDATE_TOKEN', '')

    async def desktop_shortcuts(request):
        supplied = request.headers.get('x-yab-desktop-token', '')
        if not desktop_token or not hmac.compare_digest(supplied.encode(), desktop_token.encode()):
            return JSONResponse({}, status_code=403)
        try:
            body = bytearray()
            async for chunk in request.stream():
                body.extend(chunk)
                if len(body) > 4096:
                    return JSONResponse({}, status_code=413)
            params = json.loads(body)
            if params == {'action': 'list'}:
                return JSONResponse(await asyncio.to_thread(service.shortcut_profiles))
            if not isinstance(params, dict) or not isinstance(params.get('dir'), str):
                return JSONResponse({}, status_code=400)
            directory, sequence = params['dir'], params.get('sequence')
            if 'sequence' in params and (type(sequence) is not int or not 0 < sequence < 2**53):
                return JSONResponse({}, status_code=400)
            if set(params) == {'action', 'dir', 'sequence'} and params['action'] == 'settle':
                await asyncio.to_thread(service.settle_shortcut, directory, sequence)
                return JSONResponse({'settled': sequence})
            if params.get('action') == 'toggle' and set(params) in (
                    {'action', 'dir', 'id'}, {'action', 'dir', 'id', 'sequence'},
                    {'action', 'dir', 'id', 'sequence', 'key'}):
                key = params.get('key')
                if 'key' in params and (not isinstance(key, str) or not re.fullmatch(
                        r'(?:Ctrl\+(?:Alt\+)?|Alt\+)(?:Shift\+)?(?:[A-Z0-9]|F[1-9]|F1[0-2])', key)):
                    return JSONResponse({}, status_code=400)
                accepted = await asyncio.to_thread(service.toggle_shortcut, directory, params['id'], sequence, key)
                return JSONResponse({'stopping': True} if accepted is False else {})
        except (ValueError, RuntimeError, OSError, RecursionError):
            return JSONResponse({}, status_code=409)
        return JSONResponse({}, status_code=400)

    async def desktop_update(request):
        supplied = request.headers.get('x-yab-desktop-token', '')
        if not desktop_token or not hmac.compare_digest(supplied.encode(), desktop_token.encode()):
            return JSONResponse({'error': '桌面更新请求未授权'}, status_code=403)
        try:
            params = await request.json()
            if not isinstance(params, dict) or params.get('action') not in ('prepare', 'cancel', 'status'):
                raise ValueError('更新操作不合法')
            result = await asyncio.to_thread(service.desktop_update, params['action'])
            if params['action'] == 'prepare':
                await service.plugins.stop_all()
                result = await asyncio.to_thread(service.desktop_update, 'status')
            return JSONResponse(result)
        except ValueError as error:
            return JSONResponse({'error': str(error)}, status_code=400)

    from server.plugins.api import plugin_endpoint
    routes = [
        Route('/api/plugins/{command}', plugin_endpoint(service), methods=['POST']),
        WebSocketRoute('/api/ws', ws_server.endpoint),
        Route('/api/diagnostics', diagnostics),
        Route('/api/game-calendar/{region}', game_calendar),
        Route('/api/game-coupons', game_coupons),
        Route('/api/health', health),
        Route('/api/desktop-shortcuts', desktop_shortcuts, methods=['POST']),
        Route('/api/desktop-update', desktop_update, methods=['POST']),
    ]

    dist = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'webapp', 'dist')
    if serve_webapp:
        if not os.path.isfile(os.path.join(dist, 'index.html')):
            raise RuntimeError('缺少网页资源，请通过 python -m server 启动；仅开发后端时使用 --api-only')
        routes.append(Mount('/', SPAStaticFiles(directory=dist, html=True), name='webapp'))

    async def lifespan(_app):
        loop = asyncio.get_running_loop()
        hub.set_loop(loop)
        previous = loop.get_exception_handler()

        def failed(_, context):
            error = context.get('exception')
            if error:
                hub.journal.failure(error)
            else:
                hub.journal.event(3, 'Async task failed')

        loop.set_exception_handler(failed)
        hub.journal.event(1, 'YAB 服务启动')
        try:
            bootstrap_configs(service)
            service.hub.push_full('ConfigScan')
            service.init_ocr(derive_ocr_needed())
            yield
        except Exception as error:
            hub.journal.failure(error)
            raise
        finally:
            loop.set_exception_handler(previous)
            hub.journal.event(1, 'YAB 服务关闭')
            await service.plugins.stop_all()

    token = os.environ.get('BAAS_WEBUI_TOKEN', '') if access_token is None else access_token
    async def internal_error(request, error):
        hub.journal.failure(error)
        return JSONResponse({'error': '服务内部错误'}, status_code=500)

    return Starlette(routes=routes, lifespan=lifespan, exception_handlers={500: internal_error},
                     middleware=[Middleware(WebAccess, token=token)])

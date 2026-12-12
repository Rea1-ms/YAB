"""Profile-scoped plugin operations behind the normal WebAccess middleware."""

import json

from starlette.responses import JSONResponse

from .errors import PluginError
from .manager import MAX_ARCHIVE


def plugin_endpoint(service):
    manager = service.plugins

    async def endpoint(request):
        command = request.path_params['command']
        # A browser on another origin cannot send this header without CORS permission.
        if request.headers.get('x-yab-plugin') != '1':
            return JSONResponse({'error': '插件请求来源无效'}, status_code=403)
        upload = command == 'install'
        content_type = 'application/zip' if upload else 'application/json'
        if request.headers.get('content-type', '').split(';')[0] != content_type:
            return JSONResponse({'error': '插件请求格式错误'}, status_code=415)
        limit = MAX_ARCHIVE if upload else 262144
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > limit:
                return JSONResponse({'error': '请求过大'}, status_code=413)
            body.extend(chunk)
        try:
            if service._desktop_update_pending and command not in ('catalog', 'settings', 'jobs', 'job', 'cancel'):
                raise PluginError('UPDATE_PENDING', '正在准备桌面更新')
            if upload:
                result = await manager.install(bytes(body))
            else:
                data = json.loads(body)
                if not isinstance(data, dict):
                    raise ValueError('需要对象参数')
                profile = data.get('config_id')
                plugin = data.get('plugin_id')
                if command == 'uninstall':
                    result = await manager.uninstall(plugin)
                elif command == 'catalog':
                    result = await manager.catalog(profile)
                else:
                    service._usable_profile(profile)
                    if command == 'settings':
                        result = await manager.settings(profile, plugin)
                    elif command == 'save':
                        result = await manager.update_settings(profile, data)
                    elif command == 'enable':
                        result = await manager.set_enabled(profile, data)
                    elif command == 'run':
                        result = await manager.run(profile, data)
                    elif command == 'job':
                        result = await manager.get_job(profile, data.get('job_id'))
                    elif command == 'jobs':
                        result = await manager.recent_jobs(profile)
                    elif command == 'cancel':
                        result = await manager.cancel(profile, data.get('job_id'))
                    else:
                        return JSONResponse({'error': '未知插件操作'}, status_code=404)
            return JSONResponse(result, headers={'Cache-Control': 'no-store'})
        except PluginError as exc:
            return JSONResponse({'error': str(exc), 'code': exc.code},
                                status_code=409 if exc.code in ('PLUGIN_BUSY', 'REVISION_CONFLICT', 'DEVICE_BUSY') else 400)
        except (ValueError, UnicodeError, RecursionError):
            return JSONResponse({'error': '配置或插件参数无效'}, status_code=400)
    return endpoint

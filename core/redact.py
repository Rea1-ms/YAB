"""Sanitize before buffering, forwarding or formatting a diagnostic."""
import os
import re
import threading

_PRIVATE = re.compile(
    r'(?i)(?:password|passwd|pwd|passphrase|secret|token|cookie|authorization|bearer|basic\s+|'
    r'api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|webhook|sctkey|credential|sessionid|'
    r'push_\w+|proxy|chat_id|密码|令牌|密钥|凭据|口令|'
    r'\b(?:key|auth|config|headers|params|配置)\b["\x27]?\s*[:=]|'
    r'(?:https?|socks5?|wss?|ftp)://|eyJ[\w-]+\.[\w-]+\.|(?:gh[pousr]_|sk-)[\w-]{8})'
)
_CONTROL = re.compile(r'\x1b\[[0-9;]*[a-zA-Z]|[\x00-\x08\x0b-\x1f\u200b-\u200f\ufeff]')


_values = set()
_lock = threading.Lock()


def remember_private(data):
    """Cover bare values reported by transport errors without retaining whole profiles."""
    def strings(value):
        if isinstance(value, dict):
            for name, child in value.items():
                if name != 'provider':
                    yield from strings(child)
        elif isinstance(value, list):
            for child in value:
                yield from strings(child)
        elif isinstance(value, str) and len(value) >= 4:
            yield value

    with _lock:
        for key, value in data.items():
            if _PRIVATE.search(key):
                _values.update(strings(value))


def redact(value):
    try:
        text = _CONTROL.sub('', str(value))
    except Exception:
        return '[***]'
    for name in ('BAAS_WEBUI_TOKEN', 'YAB_DESKTOP_UPDATE_TOKEN'):
        secret = os.environ.get(name)
        if secret:
            text = text.replace(secret, '[***]')
    with _lock:
        for secret in sorted(_values, key=len, reverse=True):
            text = text.replace(secret, '[***]')
    hit = _PRIVATE.search(text)
    if hit:
        text = text[:hit.start()] + '[***]'
    return text[:16000]

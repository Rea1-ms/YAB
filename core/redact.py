"""Sanitize before buffering, forwarding or formatting a diagnostic."""
import os
import re
import threading

_PRIVATE = re.compile(
    r'(?i)(?:password|passwd|pwd|passphrase|secret|token|cookie|authorization|bearer|basic\s+|'
    r'api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|webhook|sctkey|credential|sessionid|'
    r'push_\w+|proxy|chat_id|(?:user_?id|group_id|corp_?id|device_keys?|pushkey|sckey|apikey)\b["\x27]?\s*[:=]|密码|令牌|密钥|凭据|口令|'
    r'\b(?:key|auth|config|headers|params|配置)\b["\x27]?\s*[:=]|'
    r'(?:https?|socks5?|wss?|ftp)://|eyJ[\w-]+\.[\w-]+\.|(?:gh[pousr]_|sk-)[\w-]{8})'
)
_CONTROL = re.compile(r'\x1b\[[0-9;]*[a-zA-Z]|[\x00-\x08\x0b-\x1f\u200b-\u200f\ufeff]')


_values = set()
_lock = threading.Lock()


_PARAM = re.compile(
    r'(?i)(?:.*(?:password|passwd|passphrase|token|secret|key|keys|webhook|proxy|url)|'
    r'headers?|cookie|authorization|bearer|sign|ciphertext|credential|pwd|endpoint|'
    r'user(?:name|_?id)?|group_id|chat_id|corp_?id|agentid|openid|touser|qq|email|from|to)'
)


def remember_private(data):
    """Remember only protected fields, including short passwords and numeric identifiers."""
    def collect(value, private=False):
        if isinstance(value, dict):
            for name, child in value.items():
                yield from collect(child, private or bool(_PARAM.fullmatch(str(name))))
        elif isinstance(value, list):
            for child in value:
                yield from collect(child, private)
        elif private and type(value) in (int, str) and str(value).strip():
            yield _CONTROL.sub('', str(value))

    with _lock:
        for key, value in data.items():
            if key == 'push_onepush':
                _values.update(collect(value))
            elif key.startswith('push_') or _PARAM.fullmatch(key):
                _values.update(collect(value, True))


def _clean(value):
    try:
        return _CONTROL.sub('', str(value))
    except Exception:
        return '[***]'


def _mask(text):
    with _lock:
        secrets = set(_values)
    for name in ('BAAS_WEBUI_TOKEN', 'YAB_DESKTOP_UPDATE_TOKEN'):
        if secret := os.environ.get(name):
            secrets.add(secret)
    for secret in sorted(secrets, key=len, reverse=True):
        if not secret:
            continue
        if len(secret) < 4 or secret.isdecimal():
            text = re.sub(r'(?<![a-zA-Z0-9])' + re.escape(secret) + r'(?![a-zA-Z0-9])', '[***]', text)
        else:
            text = text.replace(secret, '[***]')
    hit = _PRIVATE.search(text)
    if hit:
        text = text[:hit.start()] + '[***]'
    return text[:16000]


def _compact(text):
    text = text.replace('\\n', '\n')
    return ''.join(part.strip() for part in text.split('\n')) if '\n' in text else text


_WAIT = re.compile(r'''(?i)["']?[:=]?(?:bearer|basic)?["']?''')


class Redactor:
    """One ordered input source. Keep only a possible field name, never the value."""

    def __init__(self):
        self._lock = threading.Lock()
        self._waiting = self._folded = False
        self._prefix = ''

    def __call__(self, value):
        text = _clean(value)
        with self._lock:
            compact = _compact(text)
            joined = self._prefix + compact.lstrip()
            split = bool(self._prefix and (hit := _PRIVATE.search(joined)) and hit.start() < len(self._prefix))
            hide = split or self._waiting or (self._folded and text[:1].isspace())
            label = joined if split else compact
            sensitive = _PRIVATE.search(label)
            suffix = label[sensitive.end():] if sensitive else label
            self._waiting = bool((self._waiting or sensitive) and
                                 _WAIT.fullmatch(''.join(suffix.split())))
            self._folded = bool(sensitive or hide)
            tail = re.search(r'[A-Za-z_-]{1,32}$', joined.rstrip()) if not self._folded else None
            self._prefix = tail[0] if tail else ''
            if hide:
                return '[***]'
            return _mask(compact if sensitive else text)


def redact(value):
    text = _clean(value)
    if '\n' in text or '\\n' in text:
        compact = _compact(text)
        if _PRIVATE.search(compact):
            return _mask(compact)
    return _mask(text)

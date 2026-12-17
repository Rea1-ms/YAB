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


def _secrets():
    with _lock:
        secrets = set(_values)
    for name in ('BAAS_WEBUI_TOKEN', 'YAB_DESKTOP_UPDATE_TOKEN'):
        if secret := os.environ.get(name):
            secrets.add(secret)
    return sorted(secrets, key=len, reverse=True)


def _mask(text, secrets):
    for secret in secrets:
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


_WAIT = re.compile(r'''(?i)["']?[:=]?(?:bearer|basic)?["']?(?:[|>][1-9+-]{0,2})?''')
_AUTH = re.compile(r'(?i)\b(?:bearer|basic)\s+\S+')
_FRAGMENT = re.compile(r'''(?:^|[\s:="'(])([^\s:="'(]+)$''')


def _continuation(text):
    # A bare credential-like suffix, not a normal message or channel label.
    return (re.fullmatch(r'[A-Za-z0-9._~+/=-]+', text)
            and re.search(r'[0-9._~+/=-]', text))


class Redactor:
    """One ordered input source. Retain field prefixes and possible registered suffixes only."""

    def __init__(self):
        self._lock = threading.Lock()
        self._waiting = self._folded = False
        self._prefix = ''
        self._auth = False
        self._remaining = ()

    def __call__(self, value):
        text = _clean(value)
        with self._lock:
            compact = _compact(text)
            secrets = _secrets()
            value = compact.strip()
            # Mask the leading part immediately: it cannot be withdrawn from
            # the cache after a later record completes a registered secret.
            if self._remaining and value:
                rest, self._remaining = self._remaining, ()
                if any(value == part or (value.startswith(part) and not value[len(part)].isalnum())
                       for part in rest):
                    text = compact = '[***]'
                elif partial := tuple(part[len(value):] for part in rest if part.startswith(value)):
                    self._remaining = partial
                    text = compact = '[***]'
            if value and compact != '[***]':
                # Try the full token first: a registered value may itself contain
                # ':' or '='. A single unlabelled character is ambiguous, so
                # suppress only its matching continuation in the next record.
                word = value.rsplit(None, 1)[-1]
                tail = _FRAGMENT.search(word)
                for fragment in dict.fromkeys((word, tail[1] if tail else word)):
                    self._remaining = tuple(s[len(fragment):] for s in secrets
                                            if len(s) > len(fragment) and s.startswith(fragment))
                    if self._remaining:
                        if len(value) > 1:
                            text = compact = compact.rstrip()[:-len(fragment)] + '[***]'
                        break
            joined = self._prefix + compact.lstrip()
            split = bool(self._prefix and (hit := _PRIVATE.search(joined)) and hit.start() < len(self._prefix))
            hide = (split or self._waiting or (self._folded and text[:1].isspace())
                    or (self._auth and _continuation(value)))
            self._auth = bool(_AUTH.search(compact)) if value else self._auth
            label = joined if split else compact
            sensitive = _PRIVATE.search(label)
            suffix = label[sensitive.end():] if sensitive else label
            self._waiting = bool((self._waiting or sensitive) and
                                 _WAIT.fullmatch(''.join(suffix.split())))
            self._folded = bool(sensitive or hide)
            tail = re.search(r'[A-Za-z_\u4e00-\u9fff-]{1,32}$', joined.rstrip()) if not self._folded else None
            self._prefix = tail[0] if tail else ''
            if hide:
                return '[***]'
            return _redact_text(text, compact, secrets)


def _redact_text(text, compact, secrets):
    if compact != text and (_PRIVATE.search(compact) or any(s in compact for s in secrets)):
        text = compact
    return _mask(text, secrets)


def redact(value):
    text = _clean(value)
    return _redact_text(text, _compact(text), _secrets())

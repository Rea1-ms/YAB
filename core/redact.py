"""Sanitize before buffering, forwarding or formatting a diagnostic."""
import os
import re
import threading

_PRIVATE = re.compile(
    r'(?i)(?:password|passwd|pwd|passphrase|secret|token|cookie|authorization|bearer|basic\s+|'
    r'api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|webhook|sctkey|credential|session[_-]?id|'
    r'push_\w+|proxy|chat_id|密码|令牌|密钥|凭据|口令|'
    r'(?:\b[\w-]*(?:keys?|url)|\b(?:auth|config|headers?|params|sign|ciphertext|endpoint|'
    r'user(?:name|_?id)?|group_id|corp_?id|agent_?id|openid|touser|qq|email|from|to)\b|配置)["\x27]?\s*[:=：]|'
    r'(?:https?|socks5?h?|wss?|ftp)://|eyJ[\w-]+\.[\w-]+\.|(?:gh[pousr]_|sk-)[\w-]{8})'
)
_CONTROL = re.compile(r'\x1b\[[0-9;]*[a-zA-Z]|[\x00-\x08\x0b-\x1f\u200b-\u200f\ufeff]')


_values = set()
_lock = threading.Lock()


_PARAM = re.compile(
    r'(?i)(?:.*(?:password|passwd|passphrase|token|secret|key|keys|webhook|proxy|url)|'
    r'headers?|cookie|authorization|bearer|sign|ciphertext|credential|pwd|endpoint|session[_-]?id|'
    r'user(?:name|_?id)?|group_id|chat_id|corp_?id|agent_?id|openid|touser|qq|email|from|to)'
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
            private = key != 'push_onepush' and (key.startswith('push_') or bool(_PARAM.fullmatch(key)))
            _values.update(collect(value, private))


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


def _mask(text, secrets, head=0, tail=0):
    # All offsets refer to the same unmodified text. Replacing any match
    # first can invalidate another matching span (including an overlap).
    ranges = []
    if head:
        ranges.append((0, head))
    if tail:
        ranges.append((len(text) - tail, len(text)))
    if hit := _PRIVATE.search(text):
        ranges.append((hit.start(), len(text)))
    for secret in secrets:
        if not secret:
            continue
        if len(secret) < 4 or secret.isdecimal():
            pattern = r'(?<![a-zA-Z0-9])' + re.escape(secret) + r'(?![a-zA-Z0-9])'
            ranges.extend(m.span() for m in re.finditer(pattern, text))
        else:
            start = text.find(secret)
            while start != -1:
                ranges.append((start, start + len(secret)))
                start = text.find(secret, start + 1)
    if not ranges:
        return text[:16000]
    pieces = []
    end = 0
    for left, right in sorted(ranges):
        if left >= end:
            pieces.extend((text[end:left], '[***]'))
        end = max(end, right)
    pieces.append(text[end:])
    return ''.join(pieces)[:16000]


def _compact(text):
    text = text.replace('\\n', '\n')
    return ''.join(part.strip() for part in text.split('\n')) if '\n' in text else text


_WAIT = re.compile(r'''(?i)["']?[:=]?(?:bearer|basic)?["']?(?:[|>][1-9+-]{0,2})?''')
_AUTH_LINES = 8
_AUTH = re.compile(r'(?i)\b(?:bearer|basic)\s+\S+')


def _prefix_size(text, secret):
    # Linear prefix matching only in the portion that could span the boundary.
    # The common case (no first character, or an exact prefix) needs no table.
    start = text.find(secret[0], -len(secret))
    if start < 0 or text.endswith(secret):
        return 0
    tail = text[start:]
    if secret.startswith(tail):
        return len(tail)
    # Prefix function for overlapping candidates, e.g. 'abab' before 'abc'.
    matched = 0
    failure = [0] * len(tail)
    for i, char in enumerate(tail):
        if i:
            j = failure[i - 1]
            while j and secret[j] != secret[i]:
                j = failure[j - 1]
            failure[i] = j + (secret[j] == secret[i])
        while matched and char != secret[matched]:
            matched = failure[matched - 1]
        if char == secret[matched]:
            matched += 1
    return matched


def _fragments(value, secrets, pending):
    # No message history. At most one offset per registered value per source.
    head = tail = 0
    next_offsets = {}
    for secret in secrets:
        if len(secret) < 2:
            continue
        offset = pending.get(secret, 0)
        if offset:
            if len(value) < len(secret) - offset and secret.startswith(value, offset):
                next_offsets[secret] = offset + len(value)
                head = len(value)
                continue
            if value.startswith(secret[offset:]):
                head = max(head, len(secret) - offset)
        size = _prefix_size(value, secret)
        if size:
            next_offsets[secret] = size
            # Don't truncate an ordinary word just because its last letters
            # match another registered prefix. Still track the continuation.
            embedded = len(value) > size and re.fullmatch('[a-z]+', value[-size - 1:])
            if len(value) > 1 and not embedded:
                tail = max(tail, size)
    return head, tail, next_offsets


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
        self._auth = 0
        self._offsets = {}

    def __call__(self, value):
        text = _clean(value)
        with self._lock:
            compact = _compact(text)
            secrets = _secrets()
            value = compact.strip()
            head = tail = 0
            if value:
                head, tail, self._offsets = _fragments(value, secrets, self._offsets)
            joined = self._prefix + compact.lstrip()
            split = bool(self._prefix and (hit := _PRIVATE.search(joined)) and hit.start() < len(self._prefix))
            continuation = self._auth and _continuation(value)
            hide = split or self._waiting or (self._folded and text[:1].isspace()) or continuation
            if value:
                self._auth = _AUTH_LINES if _AUTH.search(compact) else (self._auth - 1 if continuation else 0)
            label = joined if split else compact
            sensitive = _PRIVATE.search(label)
            suffix = label[sensitive.end():] if sensitive else label
            self._waiting = bool((self._waiting or sensitive) and
                                 _WAIT.fullmatch(''.join(suffix.split())))
            self._folded = bool(sensitive or hide)
            label_tail = re.search(r'[A-Za-z_\u4e00-\u9fff-]{1,32}$', joined.rstrip()) if not self._folded else None
            self._prefix = label_tail[0] if label_tail else ''
            if hide:
                return '[***]'
            if head or tail:
                return _mask(value, secrets, head, tail)
            return _redact_text(text, compact, secrets)


def _redact_text(text, compact, secrets):
    if compact != text and (_PRIVATE.search(compact) or any(s in compact for s in secrets)):
        text = compact
    return _mask(text, secrets)


def redact(value):
    text = _clean(value)
    return _redact_text(text, _compact(text), _secrets())

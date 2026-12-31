"""Shared official Global coupon windows and per-profile redemption receipts."""

import time
from datetime import datetime
from pathlib import Path
from threading import Lock
from time import monotonic

import requests

from core import coupon_news
from core.config.config_io import config_lock, read_json, replace_json
from core.coupon_news import Coupon


def _ms(instant):
    return int(datetime.fromisoformat(instant).timestamp() * 1000)


# The last minute in each notice is inclusive. Store the first unavailable instant.
COUPONS: tuple[Coupon, ...] = (
    {'region': 'Global', 'code': 'SNOWYTEAPARTY26', 'reward': 300,
     'start': _ms('2026-12-25T01:00:00+00:00'), 'end': _ms('2026-12-31T15:00:00+00:00'),
     'source': 'https://forum.nexon.com/bluearchive-en/board_view?board=3028&thread=3609682'},
    {'region': 'Global', 'code': 'HANAWOTADOTTE', 'reward': 600,
     'start': _ms('2026-10-23T10:00:00+00:00'), 'end': _ms('2026-11-09T15:00:00+00:00'),
     'source': 'https://forum.nexon.com/bluearchive-en/board_view?board=3218&thread=3567607'},
)


def available(coupon: Coupon) -> bool:
    return coupon['start'] <= time.time() * 1000 < coupon['end']


class Catalog:
    def __init__(self):
        self.snapshot = {'rows': COUPONS, 'updated': None, 'stale': True}
        self._lock = Lock()
        self._next = 0

    def refresh(self):
        # Only the worker and HTTP thread pool do network I/O. Profile writes read the last snapshot.
        with self._lock:
            if monotonic() < self._next:
                return self.snapshot
            try:
                rows = coupon_news.fetch()
            except (requests.RequestException, ValueError, KeyError, TypeError, OverflowError, OSError):
                self.snapshot = {**self.snapshot, 'stale': True}
            else:
                now = int(time.time() * 1000)
                for item in self.snapshot['rows']:
                    if item['end'] <= now:
                        rows.setdefault(item['code'], item)
                ordered = sorted(rows.values(), key=lambda item: item['start'], reverse=True)
                self.snapshot = {'rows': ordered, 'updated': now, 'stale': False}
            self._next = monotonic() + 60
            return self.snapshot


catalog = Catalog()


def receipts(folder):
    try:
        return read_json(Path(folder) / 'global_coupons.json', dict)[0]
    except FileNotFoundError:
        return {}


def record(folder, code, status):
    with config_lock:
        data = receipts(folder)
        if status:
            data[code] = status
        else:
            data.pop(code, None)
        replace_json(Path(folder) / 'global_coupons.json', data, indent=2)


def mark(folder, code, redeemed):
    if type(redeemed) is not bool or not any(c['code'] == code and available(c) for c in catalog.snapshot['rows']):
        raise ValueError('兑换码无效或已过期')
    with config_lock:
        if receipts(folder).get(code) == 'success':
            raise ValueError('已有成功回执')
        record(folder, code, 'manual' if redeemed else None)

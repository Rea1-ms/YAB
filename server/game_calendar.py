"""Only public calendar data crosses this boundary. No profile or device information is sent."""

import asyncio
import time
from datetime import datetime, timedelta, timezone

import requests

BEIJING = timezone(timedelta(hours=8))


def _timestamp(value):
    stamp = datetime.fromisoformat(value)
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=BEIJING)
    return int(stamp.timestamp() * 1000)


def _fetch(url):
    response = requests.get(url, timeout=(3, 6), allow_redirects=False)
    response.raise_for_status()
    data = response.json()
    if not isinstance(data, dict) or not isinstance(data.get('activities'), list):
        raise TypeError('Invalid calendar')
    rows = []
    for item in data['activities']:
        if not isinstance(item, dict) or not isinstance(item.get('name'), str) or not item['name'].strip():
            continue
        try:
            start = _timestamp(item.get('startTime'))
            end = _timestamp(item.get('endTime'))
        except (ValueError, TypeError, OverflowError):
            continue
        if start < end:
            rows.append({'name': item['name'].strip(), 'kind': str(item.get('kind') or ''),
                         'start': start, 'end': end})
    if not rows and data['activities']:
        raise ValueError('No usable calendar entries')
    return rows


class GameCalendar:
    def __init__(self):
        self.sources = {region: f'https://starrailassistant.top/api/v1/activity/ba-{region.lower()}.json'
                        for region in ('CN', 'Global', 'JP')}
        self._locks = {region: asyncio.Lock() for region in self.sources}
        self._cache = {}
        self._next = {}

    async def get(self, region):
        async with self._locks[region]:
            if time.monotonic() >= self._next.get(region, 0):
                try:
                    rows = await asyncio.to_thread(_fetch, self.sources[region])
                except (requests.RequestException, ValueError, TypeError):
                    self._cache[region] = {**self._cache.get(region, {}), 'stale': True}
                else:
                    self._cache[region] = {'rows': rows, 'updated': int(time.time() * 1000), 'stale': False}
                self._next[region] = time.monotonic() + 60
            return self._cache[region]

"""Read public Global announcements without forwarding profile or game data."""

import re
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from typing import TypedDict

import requests


class Coupon(TypedDict):
    region: str
    code: str
    reward: int
    start: int
    end: int
    source: str


_FORUM = 'https://forum.nexon.com'
_BOARDS = ('3028', '3218')  # Global English announcements and events
_DATE = r'\d{1,2}/\d{1,2} \([A-Za-z]{3}\) \d{1,2}:\d{2} [AP]M'
_PERIOD = re.compile(rf'Event Period\s*[-:]?\s*({_DATE})\s*[–—~-]\s*({_DATE})\s*\(UTC\)', re.IGNORECASE)


class _Notice(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.cells = []
        self.cell_start = None

    def handle_starttag(self, tag, _attrs):
        if tag in ('p', 'br', 'td', 'th'):
            self.parts.append(' ')
        if tag in ('td', 'th'):
            self.cell_start = len(self.parts)

    def handle_data(self, data):
        self.parts.append(data)

    def handle_endtag(self, tag):
        if tag in ('td', 'th') and self.cell_start is not None:
            self.cells.append(' '.join(''.join(self.parts[self.cell_start:]).split()))
            self.cell_start = None


def _instant(text, reference):
    # English month/day notices omit the year. Resolve New Year relative to publication, then start.
    date, day, clock, suffix = text.upper().split()
    month, dom = map(int, date.split('/'))
    hour, minute = map(int, clock.split(':'))
    year = reference.year + (reference.month - month > 6) - (month - reference.month > 6)
    if not 1 <= hour <= 12:
        raise ValueError('Invalid 12-hour time')
    instant = datetime(year, month, dom, hour % 12 + (12 if suffix == 'PM' else 0), minute, tzinfo=timezone.utc)
    if day[1:-1] != ('MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN')[instant.weekday()]:
        raise ValueError('Inconsistent weekday')
    return instant


def _parse(post):
    notice = _Notice()
    notice.feed(post['content'])
    notice.close()
    text = ' '.join(''.join(notice.parts).split())
    codes = [value for label, value in zip(notice.cells, notice.cells[1:])
             if re.search(r'\bcoupon(?: code)?$', label, re.IGNORECASE) and re.fullmatch('[A-Z0-9]{4,40}', value)]
    rewards = [m[1] for cell in notice.cells if (m := re.fullmatch(r'Pyroxenes?\s*[x×]\s*([1-9]\d{0,5})', cell, re.IGNORECASE))]
    periods = _PERIOD.findall(text)
    if len(codes) != 1 or len(rewards) != 1 or len(periods) != 1:
        return None
    if not isinstance(post['createDate'], int) or not 0 < post['createDate'] < 4102444800:
        return None
    published = datetime.fromtimestamp(post['createDate'], timezone.utc)
    try:
        start = _instant(periods[0][0], published)
        last = _instant(periods[0][1], start)
    except ValueError:
        return None
    if last < start or last - start > timedelta(days=90):
        return None
    return Coupon(region='Global', code=codes[0], reward=int(rewards[0]), start=int(start.timestamp()) * 1000,
                  end=int(last.timestamp() + 60) * 1000,
                  source=f"{_FORUM}/bluearchive-en/board_view?board={post['boardId']}&thread={post['threadId']}")


def _official(post, board):
    return (post['communityId'] == '314' and post['boardId'] == board and post['user']['isAdmin'] is True
            and post['release'] == 'ON' and post['isDelete'] is False and not post['isWebHide']
            and re.fullmatch('[0-9]+', post['threadId']))


def _get(session, path):
    response = session.get(f'{_FORUM}/api/v1/{path}', timeout=(3, 5), allow_redirects=False)
    response.raise_for_status()
    return response.json()


def fetch():
    rows = {}
    with requests.Session() as session:
        for board in _BOARDS:
            listing = _get(session, f'board/{board}/threads?alias=bluearchive-en&pageNo=1&paginationType=PAGING'
                                    '&pageSize=30&blockSize=5&hideType=WEB')
            if not isinstance(listing['threads'], list) or not listing['threads']:
                raise ValueError('Empty announcement board')
            for entry in listing['threads']:
                if not _official(entry, board) or not re.search(r'coupon|gift|live\s*stream', entry['title'], re.IGNORECASE):
                    continue
                post = _get(session, f"thread/{entry['threadId']}")
                if (not _official(post, board) or post['threadId'] != entry['threadId']
                        or post['title'] != entry['title']):
                    continue
                item = _parse(post)
                if item:
                    rows.setdefault(item['code'], item)
    return rows

import type { PanelsData } from './types';

export const regions = { CN: '国服', Global: '国际服', JP: '日服' } as const;
export type Region = keyof typeof regions;
export type GameEvent = {
  name: string;
  kind: string;
  start: number;
  end: number;
  exchange?: number;
  source?: string;
  activity?: string;
  maintenance?: boolean;
};
export type Feed = { rows?: GameEvent[]; updated?: number; stale: boolean };

const beijing = (date: string) => Date.parse(`${date}:00+08:00`);
export const day = 86400000;
const offset = day / 3;
export const midnight = (time: number) => Math.floor((time + offset) / day) * day - offset;
export function stamp(time: number, dateOnly = false) {
  const iso = new Date(time + offset).toISOString();
  return iso.slice(5, 10).replace('-', '/') + (dateOnly ? '' : ' ' + iso.slice(11, 16));
}

// 公告写到最后一分钟时，保存下一分钟作为排他截止。维护后的开放时间只显示日期。
const confirmed: Record<Region, (GameEvent & { match: string })[]> = {
  CN: [
    {
      name: '魔法少女 Heavy Caliber',
      match: '魔法少女',
      kind: '活动',
      maintenance: true,
      start: beijing('2026-12-17T00:00'),
      end: beijing('2026-12-31T14:00'),
      exchange: beijing('2027-01-07T14:00'),
      source: 'https://bluearchive-cn.com/news/2047',
    },
    {
      name: '月华梦骚 · 复刻',
      match: '月华梦骚',
      kind: '活动',
      start: beijing('2026-12-31T14:00'),
      end: beijing('2027-01-07T14:00'),
      exchange: beijing('2027-01-14T14:00'),
      source: 'https://bluearchive-cn.com/news/2058',
    },
    {
      name: '普通任务掉落 2 倍',
      match: '普通难度',
      kind: '多倍活动',
      start: beijing('2026-12-31T04:00'),
      end: beijing('2027-01-04T04:00'),
      source: 'https://bluearchive-cn.com/news/2035',
    },
    {
      name: '困难任务掉落 2 倍',
      match: '困难难度',
      kind: '多倍活动',
      start: beijing('2027-01-04T04:00'),
      end: beijing('2027-01-07T04:00'),
      source: 'https://bluearchive-cn.com/news/2035',
    },
  ],
  Global: [
    {
      name: '夏空的约定 · 复刻',
      match: '夏日天空的约定',
      kind: '活动',
      activity: 'ThePromiseOfTheSummerSky',
      start: beijing('2026-12-22T13:30'),
      end: beijing('2027-01-05T10:00'),
      exchange: beijing('2027-01-12T10:00'),
      source: 'https://forum.nexon.com/bluearchive-en/board_view?board=3217&thread=3606189',
    },
    {
      name: '特别委托掉落 2 倍',
      match: '特殊任务',
      kind: '多倍活动',
      start: beijing('2026-12-29T03:00'),
      end: beijing('2027-01-05T03:00'),
      source: 'https://forum.nexon.com/bluearchive-en/board_view?board=3218&thread=3587150',
    },
  ],
  JP: [
    {
      name: 'ENGAGE! ～崔尼蒂森林隐藏的秘密～',
      match: 'ENGAGE!',
      kind: '活动',
      maintenance: true,
      start: beijing('2026-12-23T00:00'),
      end: beijing('2027-01-06T10:00'),
      exchange: beijing('2027-01-13T10:00'),
      source: 'https://bluearchive.jp/news/newsJump/725',
    },
  ],
};

export function calendar(region: Region, feed: GameEvent[], now: number) {
  const local = confirmed[region];
  const extra = feed.filter(
    (row) =>
      !local.some(
        (known) => midnight(known.start) === midnight(row.start) && row.name.includes(known.match),
      ),
  );
  return [...local, ...extra]
    .filter((row) => (row.exchange ?? row.end) > now)
    .sort((a, b) => {
      const upcoming = Number(a.start > now) - Number(b.start > now);
      if (upcoming) return upcoming;
      if (a.start > now) return a.start - b.start;
      return (a.end > now ? a.end : a.exchange!) - (b.end > now ? b.end : b.exchange!);
    });
}

const sweep = {
  page: 'config',
  section: 'config-sweep',
  panel: 'sweepCountConfig',
  label: '扫荡设置',
} as const;
const story = {
  page: 'schedule',
  section: 'schedule-story',
  panel: 'eventMap',
  label: '活动一键执行',
} as const;
const mainline = { ...sweep, panel: 'mainlinePriority', label: '主线清除体力' } as const;
const battle = { page: 'config', section: 'config-battle' } as const;
const lesson = {
  page: 'config',
  section: 'config-daily',
  panel: 'schedulePriority',
  label: '日程',
} as const;

export function targets(
  row: GameEvent,
  region: Region,
  panels: PanelsData | null | undefined,
  now: number,
) {
  if (!panels || panels.activity?.server !== region || now >= row.end) return [];
  function links() {
    if (row.activity && row.activity === panels?.activity?.id && panels.activity.revision)
      return [story, sweep];
    if (row.kind === '爬塔')
      return [{ ...battle, panel: 'finalRestriction', label: '制约解除决战' }];
    if (row.kind === '战术测试')
      return [{ ...battle, panel: 'drillConfig', label: '战术综合测试' }];
    if (row.name.startsWith('总力战'))
      return [{ ...battle, panel: 'totalForceFightPriority', label: '总力战' }];
    if (row.kind === '多倍活动') {
      const result = [];
      if (/普通任务|困难任务|任务（(?:普通|困难)难度）/.test(row.name)) result.push(mainline);
      if (/特别委托|特殊任务|特别依赖|特别依頼|悬赏通缉|悬赏委托|学[园院]交流会/.test(row.name))
        result.push(sweep);
      if (row.name.includes('日程')) result.push(lesson);
      return result;
    }
    return [];
  }
  return links().filter((link) =>
    panels.panels.some((p) => p.id === link.panel && p.page === link.page),
  );
}

export const coupons = [
  {
    region: 'Global',
    code: 'SNOWYTEAPARTY26',
    reward: 300,
    start: beijing('2026-12-25T09:00'),
    end: beijing('2026-12-31T23:00'),
    source: 'https://forum.nexon.com/bluearchive-en/board_view?board=3028&thread=3609682',
  },
  {
    region: 'Global',
    code: 'HANAWOTADOTTE',
    reward: 600,
    start: beijing('2026-10-23T18:00'),
    end: beijing('2026-11-09T23:00'),
    source: 'https://forum.nexon.com/bluearchive-en/board_view?board=3218&thread=3567607',
  },
];

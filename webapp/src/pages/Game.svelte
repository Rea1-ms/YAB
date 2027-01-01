<script lang="ts">
  import { onMount } from 'svelte';
  import { navigate } from '../app/router';
  import { getDirStores } from '../features/profile/stores';
  import { calendar, day, midnight, regions, stamp, targets } from '../features/runtime/game';
  import { getRuntime } from '../features/runtime/state';
  import { api } from '../shared/api/api';
  import { connected } from '../shared/api/connection';
  import type { Coupon, Feed, Region } from '../shared/api/types';
  import { t } from '../shared/i18n';
  import { pageWidths } from '../shared/ui/layout';
  import PageLayout from '../shared/ui/PageLayout.svelte';
  import SectionTabs from '../shared/ui/SectionTabs.svelte';
  import SectionPanel from '../shared/ui/SectionPanel.svelte';
  import { pageMemory, preparePanel } from '../shared/utils/page-memory';
  import { toast } from '../shared/utils/toast';

  let { dir }: { dir: string } = $props();
  // svelte-ignore state_referenced_locally
  const { panels } = getDirStores(dir);
  // svelte-ignore state_referenced_locally
  const runtime = getRuntime(dir);
  let couponFeed = $state.raw<Feed<Coupon>>();
  const coupons = $derived(couponFeed?.rows ?? []);
  const receipts = $derived($panels?.couponReceipts ?? {});
  let submitting = $state(false);
  const busy = $derived(!$connected || !$runtime || $runtime.running || submitting);
  async function redeem() {
    if (busy) return;
    submitting = true;
    try {
      if ((await api.tasks.run(dir, 'redeem_code')) !== undefined)
        toast('info', $t('兑换任务已启动，请在主页查看日志'));
    } finally {
      submitting = false;
    }
  }
  const sections = [
    { id: 'calendar', label: '活动日历' },
    { id: 'coupons', label: '兑换码' },
  ];
  const memory = pageMemory();
  let tab = $state(memory.section ?? 'calendar');
  const profile = $derived($panels?.activity?.server);
  let selected = $state<Region>();
  const region = $derived(selected ?? (profile === 'Global' || profile === 'JP' ? profile : 'CN'));
  const mismatched = $derived(profile !== region);
  let now = $state(Date.now());
  let feeds = $state.raw<Partial<Record<Region, Feed>>>({});
  const feed = $derived(feeds[region]);
  let refreshing = $state(false);
  let reload = $state(0);
  let history = $state(false);
  const rows = $derived(calendar(region, feed?.rows ?? [], now));
  const available = $derived(
    coupons.filter((c) => c.region === region && c.start <= now && c.end > now),
  );
  const expired = $derived(coupons.filter((c) => c.region === region && c.end <= now));
  const remainingCodes = $derived(available.filter((c) => mismatched || !receipts[c.code]).length);
  const first = $derived(midnight(Math.min(now, ...rows.map((r) => r.start))));
  const last = $derived(midnight(Math.max(now, ...rows.map((r) => r.exchange ?? r.end))) + day);
  const position = (time: number) => (100 * (time - first)) / (last - first);
  const tickStep = $derived(Math.max(1, Math.ceil((last - first) / day / 5)) * day);
  const ticks = $derived(
    Array.from({ length: Math.ceil((last - first) / tickStep) }, (_, i) => first + i * tickStep),
  );

  onMount(() => {
    let clock: ReturnType<typeof setTimeout>;
    function tick() {
      now = Date.now();
      clock = setTimeout(tick, 60000 - (now % 60000));
    }
    tick();
    const update = setInterval(() => {
      reload++;
    }, 1800000);
    return () => {
      clearTimeout(clock);
      clearInterval(update);
    };
  });

  $effect(() => {
    const showCodes = tab === 'coupons';
    const key = region;
    if (showCodes && key !== 'Global') return;
    const controller = new AbortController();
    void reload;
    refreshing = true;
    const { signal } = controller;
    const update = showCodes
      ? api.coupons(signal).then((result) => {
          if (!signal.aborted) couponFeed = result;
        })
      : api.calendar(key, signal).then((result) => {
          if (!signal.aborted) feeds = { ...feeds, [key]: result };
        });
    update
      .catch(() => {
        if (signal.aborted) return;
        if (showCodes) couponFeed = { ...couponFeed, stale: true };
        else feeds = { ...feeds, [key]: { ...feeds[key], stale: true } };
      })
      .finally(() => {
        if (!signal.aborted) refreshing = false;
      });
    return () => {
      controller.abort();
      refreshing = false;
    };
  });

  function remaining(until: number) {
    const minutes = Math.ceil((until - now) / 60000);
    if (minutes >= 1440) return `${Math.floor(minutes / 1440)}d ${Math.floor(minutes / 60) % 24}h`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  }

  async function copy(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      toast('success', $t('复制成功'));
    } catch {
      toast('error', $t('请手动选择并复制兑换码'));
    }
  }
</script>

<PageLayout title="游戏资讯" section={tab + region} maxWidth={pageWidths.game}>
  {#snippet actions()}
    <div class="regions">
      {#each Object.entries(regions) as [key, label] (key)}
        <button
          aria-pressed={region === key}
          onclick={() => {
            if (region === key) return;
            selected = key as Region;
            history = false;
          }}
        >
          {$t(label)}
        </button>
      {/each}
    </div>
  {/snippet}
  {#snippet navigation()}
    <div class="tabs">
      <SectionTabs
        {sections}
        active={tab}
        label="游戏资讯"
        vertical={false}
        onselect={(id) => {
          memory.section = tab = id;
        }}
      />
    </div>
  {/snippet}
  <SectionPanel id="calendar" active={tab === 'calendar'}>
    <div class="strip">
      <div class="legend">
        <span class="live">{$t('进行中')}</span><span class="next">{$t('即将开始')}</span><span
          class="shop"
        >
          {$t('兑换期')}
        </span>
      </div>
      <span>{$t('北京时间')} · {$t('排期仅供参考')}</span>
    </div>
    {#if mismatched && profile}<div class="hint">{$t('切回当前配置区服可查看任务设置')}</div>{/if}
    {#if rows.length}
      <div class="card chart">
        <div class="line axis" aria-hidden="true">
          <span>{$t('活动日历')} · {rows.length}</span>
          <div class="track">
            {#each ticks as time (time)}
              {#if position(time) < 91}
                <span style:left={position(time) + '%'}>
                  {stamp(time, true)}
                </span>
              {/if}
            {/each}
          </div>
          <span>{$t('任务设置')}</span>
        </div>
        {#each rows as row (row)}
          {const upcoming = $derived(now < row.start)}
          {const grace = $derived(now >= row.end)}
          {const limit = $derived(upcoming ? row.start : grace ? row.exchange! : row.end)}
          {const links = $derived(targets(row, region, $panels, now))}
          <article class="line">
            <div class="info">
              <strong>{row.name}</strong>
              <div class="date">
                {stamp(row.start, row.maintenance)}{row.maintenance ? $t('维护后') : ''} –
                {stamp(row.end - 1000)}
              </div>
              {#if row.exchange}
                <div class="date exchange">
                  {$t('兑换至')}
                  {stamp(row.exchange - 1000)}
                </div>
              {/if}
              {#if row.source}
                <a href={row.source} target="_blank" rel="noreferrer">{$t('官方公告')} ↗</a>
              {/if}
            </div>
            <div class="duration">
              <div class="track bar" aria-hidden="true">
                <span
                  class={{ upcoming, grace }}
                  style:left={position(row.start) + '%'}
                  style:width={position(row.end) - position(row.start) + '%'}
                ></span>
                {#if row.exchange}
                  <span
                    class="extension"
                    style:left={position(row.end) + '%'}
                    style:width={position(row.exchange) - position(row.end) + '%'}
                  ></span>
                {/if}
                <i style:left={position(now) + '%'}></i>
              </div>
              <div class={['status', { soon: limit - now < day && !upcoming }]}>
                {$t(upcoming ? '距开始' : grace ? '兑换剩余' : '剩余')}
                {remaining(limit)}
              </div>
            </div>
            <div class="links">
              {#if grace}
                <span>{$t('手动兑换')}</span>
              {:else if mismatched}
                <span>—</span>
              {:else if links.length}
                <span class="supported">{$t('已适配')}</span>
                {#each links as link (link.panel)}
                  <button
                    class="mini"
                    onclick={() => {
                      preparePanel(dir, link.page, link.section, link.panel);
                      navigate(dir, link.page);
                    }}
                  >
                    {$t(link.label)} →
                  </button>
                {/each}
              {:else}
                <span>{$t('暂无适配')}</span>
              {/if}
            </div>
          </article>
        {/each}
      </div>
    {:else if !refreshing}
      <div class="card empty">{$t('暂无活动排期')}</div>
    {/if}
    <div class="strip">
      <div role="status">
        <a
          href="https://starrailassistant.top/reference/public-api/"
          target="_blank"
          rel="noreferrer"
        >
          {$t('星铁助手')} ↗
        </a>
        {#if refreshing}
          · {$t('更新中…')}
        {:else if feed?.stale}
          · {$t('更新失败，显示已有资料')}
        {/if}
        {#if feed?.updated}
          · {$t('上次更新')} {stamp(feed.updated)}
        {/if}
      </div>
      <button class="mini" disabled={refreshing} onclick={() => reload++}>{$t('刷新')}</button>
    </div>
  </SectionPanel>
  <SectionPanel id="coupons" active={tab === 'coupons'}>
    <div class="strip">
      <span>{$t('可兑换')} · {remainingCodes} · {$t('北京时间')}</span>
      {#if region === 'Global'}
        <a
          class="btn primary"
          href="https://mcoupon.nexon.com/bluearchive"
          target="_blank"
          rel="noreferrer"
        >
          {$t('前往官方兑换')} ↗
        </a>
      {/if}
    </div>
    {#if !mismatched && $panels?.couponAndroid && available.length}
      <div class="strip">
        <span>{$t('仅支持安卓国际服英文界面，可在调度中启用自动兑换码。')}</span>
        <button class="btn primary" disabled={busy || !remainingCodes} onclick={redeem}>
          {$t('自动兑换全部有效码')}
        </button>
      </div>
    {/if}
    {#if !available.length && !refreshing}
      <div class="card empty">
        {$t('本服暂无已收录的有效兑换码')}
      </div>
    {/if}
    {#each available as c (c.code)}
      {const status = $derived(receipts[c.code])}
      <article class="card coupon">
        <div>
          <code>{c.code}</code>
          <p>{$t('青辉石')} × {c.reward} · {$t('兑换至')} {stamp(c.end - 1000)}</p>
          <a href={c.source} target="_blank" rel="noreferrer">{$t('官方公告')} ↗</a>
        </div>
        <div class="tools">
          <button class="btn" onclick={() => copy(c.code)}>{$t('复制兑换码')}</button>
          {#if !mismatched}
            {#if status === 'success'}
              <span class="supported">{$t('兑换成功')}</span>
            {:else}
              {#if status === 'pending'}
                <span class="soon">
                  {$t('回执待核对，已暂停重试')}
                </span>
              {/if}
              <button
                class={['btn', { supported: status === 'manual' }]}
                disabled={busy}
                aria-pressed={status === 'manual'}
                onclick={() => api.markCoupon(dir, c.code, status !== 'manual')}
              >
                {$t(status === 'manual' ? '已兑换' : '标为已兑换')}
              </button>
            {/if}
          {/if}
        </div>
      </article>
    {/each}
    {#if expired.length}
      <details class="card" bind:open={history}>
        <summary>{$t('已过期')} · {expired.length}</summary>
        {#each expired as c (c.code)}
          <div class="strip old">
            {#if !mismatched && receipts[c.code]}
              <span>
                {$t(
                  receipts[c.code] === 'success'
                    ? '兑换成功'
                    : receipts[c.code] === 'manual'
                      ? '已兑换'
                      : '回执待核对，已暂停重试',
                )}
              </span>
            {/if}
            <code>{c.code}</code><span>{$t('青辉石')} × {c.reward} · {stamp(c.end - 1000)}</span><a
              href={c.source}
              target="_blank"
              rel="noreferrer"
            >
              {$t('官方公告')} ↗
            </a>
          </div>
        {/each}
      </details>
    {/if}
    {#if region === 'Global'}
      <div class="strip">
        <div role="status">
          <a
            href="https://forum.nexon.com/bluearchive-en/board_list?board=3028"
            target="_blank"
            rel="noreferrer"
          >
            {$t('官方公告')} ↗
          </a>
          {#if refreshing}
            · {$t('更新中…')}
          {:else if couponFeed?.stale}
            · {$t('更新失败，显示已有资料')}
          {/if}
          {#if couponFeed?.updated}
            · {$t('上次更新')} {stamp(couponFeed.updated)}
          {/if}
        </div>
        <button class="mini" disabled={refreshing} onclick={() => reload++}>{$t('刷新')}</button>
      </div>
      <div class="hint">{$t('从国际服官方公告在线更新兑换码，兑换记录按配置保存。')}</div>
    {/if}
  </SectionPanel>
</PageLayout>

<style>
  .tabs {
    flex-basis: 100%;
    --section-tabs-margin: 0;
  }
  .strip,
  .legend,
  .regions,
  .coupon,
  .tools {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .strip,
  .coupon {
    justify-content: space-between;
  }
  .strip,
  .date,
  .links,
  .status,
  .axis,
  .hint {
    color: var(--muted);
    font-size: 13px;
    line-height: 1.6;
  }
  .regions {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 3px;
    gap: 2px;
  }
  .regions button {
    border: none;
    cursor: pointer;
    font: inherit;
    color: var(--muted);
    padding: 5px 12px;
    background: none;
    border-radius: 6px;
  }
  .regions button:hover {
    color: var(--text);
  }
  .regions button[aria-pressed='true'] {
    color: var(--accent);
    background: var(--panel2);
  }
  .legend span::before {
    content: '';
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 3px;
    margin-right: 5px;
  }
  .live::before,
  .bar span {
    background: var(--accent);
  }
  .next::before,
  .bar span.upcoming {
    background: transparent;
    border: 1px solid var(--accent);
  }
  .shop::before,
  .bar span.extension {
    background: var(--l4);
  }
  .chart {
    padding: 0 18px;
    overflow: hidden;
  }
  .line {
    display: grid;
    grid-template-columns: minmax(230px, 34%) 1fr minmax(128px, 18%);
    align-items: center;
    gap: 20px;
    padding: 16px 0;
  }
  .line + .line,
  .old {
    border-top: 1px solid var(--border);
  }
  .axis {
    padding: 10px 0;
  }
  .axis > span:last-child {
    text-align: right;
  }
  .track {
    position: relative;
  }
  .track span,
  .bar i {
    position: absolute;
  }
  .axis .track span {
    top: 50%;
    transform: translateY(-50%);
    font-variant-numeric: tabular-nums;
  }
  .bar {
    height: 10px;
    border-radius: 4px;
    background: var(--border);
  }
  .bar span {
    height: 100%;
    border-radius: 4px;
    min-width: 2px;
  }
  .bar .grace {
    opacity: 0.28;
  }
  .bar i {
    top: -4px;
    height: 18px;
    width: 2px;
    background: var(--text);
    border-radius: 2px;
  }
  .info {
    overflow-wrap: anywhere;
    line-height: 1.5;
  }
  strong {
    display: block;
    font-size: 15px;
    margin-bottom: 4px;
  }
  .status {
    margin-top: 8px;
    font-variant-numeric: tabular-nums;
  }
  .exchange {
    color: var(--l4);
  }
  .soon {
    color: var(--l2);
  }
  .links {
    display: flex;
    align-items: end;
    flex-direction: column;
    gap: 5px;
    text-align: right;
  }
  .supported {
    color: var(--ok);
  }
  .mini,
  a {
    color: var(--accent);
  }
  a {
    font-size: 13px;
    text-decoration: none;
  }
  a:hover {
    text-decoration: underline;
  }
  .empty {
    padding: 40px 16px;
    text-align: center;
    color: var(--muted);
  }
  .coupon,
  details {
    padding: 18px;
  }
  .coupon p {
    margin: 8px 0;
  }
  code {
    font: 600 18px var(--mono);
    user-select: all;
    overflow-wrap: anywhere;
  }
  summary {
    cursor: pointer;
  }
  .old {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
    padding-top: 12px;
    margin-top: 12px;
    font-variant-numeric: tabular-nums;
  }
  .old code {
    grid-area: 1 / 1;
    font-size: 14px;
  }
  .old span:first-child {
    grid-area: 2 / 1 / auto / -1;
  }
  @container (max-width: 600px) {
    .old {
      grid-template-columns: minmax(0, 1fr);
      gap: 4px;
    }
  }
  @container (max-width: 780px) {
    .chart {
      padding: 0 12px;
    }
    .line {
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 12px;
    }
    .duration {
      grid-column: 1/-1;
      grid-row: 2;
    }
    .links {
      max-width: 140px;
    }
    .axis {
      display: block;
      height: 36px;
    }
    .axis > span {
      display: none;
    }
    .axis .track {
      margin-top: 8px;
    }
    .regions button {
      padding-inline: 7px;
    }
  }
</style>

<script lang="ts">
  import { api } from '../../shared/api/api';
  import apIcon from './assets/resources/currency_icon_ap.webp';
  import creditIcon from './assets/resources/currency_icon_gold.webp';
  import pyroxeneIcon from './assets/resources/currency_icon_gem.webp';
  import arenaIcon from './assets/resources/item_icon_arenacoin.webp';
  import bountyIcon from './assets/resources/item_icon_chasercoin.webp';
  import pieceIcon from './assets/resources/item_icon_craftitem_0.webp';
  import keystoneIcon from './assets/resources/item_icon_craftitem_1.webp';
  import passIcon from './assets/resources/item_icon_pass.webp';
  import { fullText } from '../../shared/utils/full-text';
  import { locale, t } from '../../shared/i18n';
  import { collapse } from '../../shared/utils/motion';
  import { getDirStores } from '../profile/stores';
  import type { AssetCount, AssetsData } from '../../shared/api/types';

  let { dir, id, visible }: { dir: string; id: string; visible: boolean } = $props();
  // 由外层按配置目录重新挂载。
  // svelte-ignore state_referenced_locally
  const { args } = getDirStores(dir);

  let data = $state<AssetsData | null>(null);
  let now = $state(Date.now() / 1000);
  const isJp = $derived(String($args?.server ?? '').includes('日服'));
  const language = $derived($locale.replace('_', '-'));
  const numberFormat = $derived(new Intl.NumberFormat(language));
  const compactFormat = $derived(
    new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 2 }),
  );
  const ageFormat = $derived(new Intl.RelativeTimeFormat(language));
  const minutesPerUnit = { minute: 1, hour: 60, day: 1440 };
  const shortAgeFormats = $derived.by(() => {
    const unitFormat = (unit: keyof typeof minutesPerUnit) =>
      new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'narrow' });
    return { minute: unitFormat('minute'), hour: unitFormat('hour'), day: unitFormat('day') };
  });
  const timestampFormat = $derived(
    new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }),
  );

  $effect(() => {
    if (!visible) return;
    const profile = dir;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;

    async function refresh(): Promise<void> {
      now = Date.now() / 1000;
      try {
        const latest = await api.assets.get(profile);
        if (active) data = latest;
      } catch {
        // 断线时保留上次读数，重连后继续刷新。
      } finally {
        if (active) timer = setTimeout(() => void refresh(), 2000);
      }
    }

    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  });

  function knownCount(value?: number | null): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  function age(time: number) {
    const minutes = Math.max(0, Math.floor((now - time) / 60));
    const unit = minutes < 60 ? 'minute' : minutes < 1440 ? 'hour' : 'day';
    const elapsed = Math.floor(minutes / minutesPerUnit[unit]);
    const relative = minutes === 0 ? $t('刚刚') : ageFormat.format(-elapsed, unit);
    const date = new Date(time * 1000);

    return {
      short: minutes === 0 ? relative : shortAgeFormats[unit].format(elapsed),
      relative,
      title: relative + ' · ' + timestampFormat.format(date),
      datetime: date.toISOString(),
    };
  }

  interface Cell {
    label: string;
    icon: string;
    amount?: number;
    limit?: number;
    time?: number;
    prefix?: string;
  }

  function counter(label: string, icon: string, asset?: AssetCount | null): Cell {
    return { label, icon, amount: knownCount(asset?.count), time: asset?.time };
  }

  const cells = $derived.by<Cell[]>(() => {
    const limit = knownCount(data?.ap?.max);
    const list: Cell[] = [
      { ...counter('体力', apIcon, data?.ap), limit: limit || undefined },
      counter('信用点', creditIcon, data?.creditpoints),
      counter('青辉石', pyroxeneIcon, data?.pyroxene),
      counter('竞技币', arenaIcon, data?.tactical_challenge_coin),
      counter('悬赏币', bountyIcon, data?.bounty_coin),
      { label: '制造石', icon: keystoneIcon, amount: knownCount(data?.Keystone) },
      { label: '制造石碎片', icon: pieceIcon, amount: knownCount(data?.['Keystone-Piece']) },
    ];
    if (isJp) {
      list.push({
        label: 'Pass',
        icon: passIcon,
        amount: knownCount(data?._pass?.level),
        prefix: 'Lv.',
      });
    }
    return list;
  });

  // Skip assets with no extra information in the keyboard tab order.
  function focusForDetails(hasTimestamp: boolean) {
    return (asset: HTMLElement) => {
      if (hasTimestamp) {
        asset.tabIndex = 0;
        return;
      }
      const observer = new ResizeObserver(() => {
        const values = asset.querySelectorAll<HTMLElement>(
          '.asset-label span, .amount, .full-value',
        );
        for (const value of values) {
          if (value.clientWidth && value.scrollWidth > value.clientWidth) {
            asset.tabIndex = 0;
            return;
          }
        }
        asset.removeAttribute('tabindex');
      });
      observer.observe(asset);
      return () => observer.disconnect();
    };
  }
</script>

{#if visible}
  <section class="assets card" {id} aria-label={$t('资源')} inert={!visible} transition:collapse>
    <dl class={['asset-list', { 'with-pass': isJp }]}>
      {#each cells as { label, icon, amount, limit, time, prefix = '' } (label)}
        {const heading = $derived($t(label))}
        {const fullValue = $derived(
          amount === undefined ? undefined : prefix + numberFormat.format(amount),
        )}
        {const compactValue = $derived(
          amount !== undefined && amount >= 1_000_000
            ? prefix + compactFormat.format(amount)
            : undefined,
        )}
        {const updated = $derived(
          amount !== undefined && time && time > 0 && time <= 8.64e12 ? age(time) : undefined,
        )}
        {const valueText = $derived(
          fullValue === undefined
            ? $t('未知')
            : fullValue + (limit === undefined ? '' : ' / ' + numberFormat.format(limit)),
        )}
        <div
          class="asset"
          {@attach focusForDetails(Boolean(updated))}
          {@attach fullText(`${heading} · ${valueText}${updated ? '\n' + updated.title : ''}`)}
        >
          <dt>
            <span class="asset-label">
              <img src={icon} alt="" width="16" height="16" />
              <span>{heading}</span>
            </span>
            {#if updated}
              <time class="asset-age" datetime={updated.datetime} aria-label={updated.relative}>
                {updated.short}
              </time>
            {/if}
          </dt>
          <dd
            class={{ unknown: fullValue === undefined, 'has-compact': compactValue !== undefined }}
          >
            {#if fullValue !== undefined}
              <span
                class={[
                  'amount',
                  { 'over-cap': amount !== undefined && limit !== undefined && amount > limit },
                ]}
              >
                <span class="full-value">{fullValue}</span>
                {#if compactValue}
                  <span class="compact-value" aria-hidden="true">{compactValue}</span>
                {/if}
              </span>
              {#if limit !== undefined}
                <span class="limit">/ {numberFormat.format(limit)}</span>
              {/if}
            {:else}
              <span aria-hidden="true">—</span>
              <span class="accessible-text">{$t('未知')}</span>
            {/if}
          </dd>
        </div>
      {/each}
    </dl>
  </section>
{/if}

<style>
  .assets {
    flex: none;
    margin-block-end: var(--page-card-gap);
  }
  .asset-list {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 1px;
    overflow: clip;
    margin: 0;
  }
  .asset {
    container: asset / inline-size;
    grid-column: span 2;
    min-width: 0;
    padding: var(--space-8) clamp(var(--space-6), 1cqw, var(--space-12));
    box-shadow:
      -1px 0 var(--border),
      0 -1px var(--border);
  }
  .asset-list:not(.with-pass) .asset:nth-child(n + 4),
  .asset-list.with-pass .asset:nth-child(n + 7) {
    grid-column: span 3;
  }
  @container (min-width: 425px) {
    .asset-list {
      grid-template-columns: repeat(12, minmax(0, 1fr));
    }
    .asset,
    .asset-list:not(.with-pass) .asset:nth-child(4),
    .asset-list.with-pass .asset:nth-child(n + 7) {
      grid-column: span 3;
    }
    .asset-list:not(.with-pass) .asset:nth-child(n + 5) {
      grid-column: span 4;
    }
  }
  @container (min-width: 790px) {
    .asset-list:not(.with-pass) {
      grid-template-columns: 1fr 1.3fr repeat(4, 1fr) 1.1fr;
    }
    .asset-list:not(.with-pass) .asset:nth-child(n) {
      grid-column: auto;
    }
  }
  @container (min-width: 880px) {
    .asset-list.with-pass {
      grid-template-columns: 1fr 1.3fr repeat(4, 1fr) 1.1fr 1fr;
    }
    .asset-list.with-pass .asset:nth-child(n) {
      grid-column: auto;
    }
  }

  dt,
  .asset-label,
  dd {
    display: flex;
    align-items: center;
    gap: var(--space-4);
    min-width: 0;
  }
  dt {
    justify-content: space-between;
    color: var(--muted);
    font-size: var(--font-size-caption);
    line-height: 16px;
  }
  .asset-label img,
  .asset-age {
    flex: none;
  }
  .asset-label img {
    object-fit: contain;
  }
  .asset-label span,
  .amount {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .asset-age {
    font-size: var(--font-size-micro);
    font-variant-numeric: tabular-nums;
  }
  dd {
    align-items: baseline;
    margin: var(--space-3) 0 0;
    color: var(--text);
    font-size: var(--font-size-title);
    font-weight: var(--weight-strong);
    line-height: 20px;
    font-variant-numeric: tabular-nums;
  }
  .over-cap {
    color: var(--l2);
  }
  .limit,
  .unknown {
    color: var(--muted);
    font-size: var(--font-size-caption);
    font-weight: var(--weight-regular);
    white-space: nowrap;
  }
  .compact-value {
    display: none;
  }
  .accessible-text {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  @container asset (width < 108px) {
    .has-compact .full-value {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    .compact-value {
      display: inline;
    }
  }
</style>

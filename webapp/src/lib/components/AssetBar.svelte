<script lang="ts">
  import { api } from '../api';
  import { locale, t } from '../i18n';
  import { getDirStores } from '../stores';
  import type { AssetCount, AssetsData } from '../types';

  let { dir }: { dir: string } = $props();
  // 由外层按配置目录重新挂载。
  // svelte-ignore state_referenced_locally
  const { args } = getDirStores(dir);

  let data = $state<AssetsData | null>(null);
  let now = $state(Date.now() / 1000);
  const isJp = $derived(String($args?.server ?? '').includes('日服'));
  const language = $derived($locale.replace('_', '-'));
  const numberFormat = $derived(new Intl.NumberFormat(language));
  const ageFormat = $derived(new Intl.RelativeTimeFormat(language));
  const timestampFormat = $derived(
    new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }),
  );

  async function refresh(): Promise<void> {
    try {
      data = await api.assets.get(dir);
    } catch {
      // 断线时保留上次读数，重连后继续刷新。
    }
  }

  $effect(() => {
    void refresh();
    const timer = setInterval(() => {
      now = Date.now() / 1000;
      void refresh();
    }, 2000);
    return () => clearInterval(timer);
  });

  function formatValue(value: number | null | undefined): string | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
      ? numberFormat.format(value)
      : undefined;
  }

  function formatAge(time: number): string {
    const minutes = Math.max(0, Math.floor((now - time) / 60));
    if (minutes < 1) return $t('刚刚');
    if (minutes < 60) return ageFormat.format(-minutes, 'minute');
    const hours = Math.floor(minutes / 60);
    return hours < 24
      ? ageFormat.format(-hours, 'hour')
      : ageFormat.format(-Math.floor(hours / 24), 'day');
  }

  interface Cell {
    label: string;
    value?: string;
    time?: number;
  }

  function counter(label: string, asset?: AssetCount | null, withLimit = false): Cell {
    let value = formatValue(asset?.count);
    if (value && withLimit) value += ' / ' + (formatValue(asset?.max) ?? $t('未知'));
    return { label, value, time: asset?.time };
  }

  const cells = $derived.by<Cell[]>(() => {
    const list: Cell[] = [
      counter('体力', data?.ap, true),
      counter('信用点', data?.creditpoints),
      counter('青辉石', data?.pyroxene),
      counter('竞技币', data?.tactical_challenge_coin),
      counter('悬赏币', data?.bounty_coin),
      { label: '制造石', value: formatValue(data?.Keystone) },
      { label: '制造石碎片', value: formatValue(data?.['Keystone-Piece']) },
    ];
    if (isJp) {
      const level = formatValue(data?._pass?.level);
      list.push({ label: 'Pass', value: level && 'Lv.' + level });
    }
    return list;
  });
</script>

<dl class="assets card" class:with-pass={isJp} aria-label={$t('资源')}>
  {#each cells as { label, value, time } (label)}
    {@const knownTime = value && typeof time === 'number' && Number.isFinite(time) && time > 0}
    <div class="asset" title={knownTime ? timestampFormat.format(time * 1000) : undefined}>
      <dt>{$t(label)}</dt>
      <dd class:unknown={!value}>{value ?? $t('未知')}</dd>
      {#if knownTime}
        <dd class="asset-age">{formatAge(time)}</dd>
      {/if}
    </div>
  {/each}
</dl>

<style>
  .assets {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    flex: none;
    margin: 0;
    padding: 5px;
    gap: 4px;
  }
  @container (width < 320px) {
    .assets:not(.with-pass) .asset:last-child {
      grid-column: 1 / -1;
    }
  }
  @container (320px <= width < 360px) {
    .assets {
      grid-template-columns: repeat(6, minmax(0, 1fr));
    }
    .asset {
      grid-column: span 2;
    }
    .assets:not(.with-pass) .asset:nth-child(n + 4),
    .assets.with-pass .asset:nth-child(n + 7) {
      grid-column: span 3;
    }
  }
  @container (min-width: 360px) {
    .assets {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
  @container (min-width: 790px) {
    .assets:not(.with-pass) {
      grid-template-columns: repeat(7, minmax(0, 1fr));
    }
  }
  @container (min-width: 880px) {
    .assets.with-pass {
      grid-template-columns: repeat(8, minmax(0, 1fr));
    }
  }
  .asset {
    min-width: 0;
    padding: 9px 8px;
    border-radius: 5px;
    background: var(--panel2);
    overflow-wrap: anywhere;
  }
  dt {
    color: var(--muted);
    font-size: 12px;
    line-height: 1.2;
  }
  dd {
    margin: 4px 0 0;
    color: var(--text);
    font-size: clamp(13px, 1.8cqw, 17px);
    font-weight: 650;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }
  dd.unknown {
    color: var(--muted);
    font-weight: 400;
  }
  dd.asset-age {
    color: var(--muted);
    font-size: 11px;
    font-weight: 400;
  }
</style>

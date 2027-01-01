<script lang="ts">
  import { t } from '../../../shared/i18n';
  import { lessonSettings } from '../lesson';

  let {
    regions = [],
    levels = [],
    levelLabels = [],
    times,
    priorities,
    catalog,
    onChange,
  }: {
    regions: string[];
    levels: string[];
    levelLabels: string[];
    times: unknown; // lesson_times 现值（int[]）
    priorities: unknown; // lesson_each_region_object_priority 现值（string[][]）
    catalog: unknown;
    onChange: (times: number[], priorities: string[][]) => void;
  } = $props();

  const { names, counts, tiers, validCount, validRow, review } = $derived(
    lessonSettings(regions, levels, catalog, times, priorities),
  );
  const indices = $derived(
    regions.map((region) => {
      const i = names.indexOf(region);
      return names.lastIndexOf(region) === i ? i : -1;
    }),
  );
  const timesList: number[] = $derived(indices.map((i) => (validCount(counts[i]) ? counts[i] : 0)));
  const priList: string[][] = $derived(
    indices.map((i) => (validRow(tiers[i]) ? tiers[i] : [...levels])),
  );

  function toggleLevel(i: number, level: string): void {
    const cur = priList[i];
    // 勾选集合保持 levels 的固定顺序
    const next = cur.includes(level)
      ? cur.filter((x) => x !== level)
      : levels.filter((l) => cur.includes(l) || l === level);
    const pri = [...priList];
    pri[i] = next;
    onChange(timesList, pri);
  }

  function commitTime(i: number, raw: string): void {
    const next = [...timesList];
    next[i] = Math.min(99, Math.max(0, Math.trunc(Number(raw) || 0)));
    onChange(next, priList);
  }
</script>

<div class="wrap">
  {#if review && regions.length}
    <p class="hint" role="status">
      {$t('日程已暂停。请核对下方按区域名称匹配的设置，未匹配或无效的次数已置零。')}
    </p>
    <details>
      <summary>{$t('查看原日程设置')}</summary>
      {#each Array(Math.max(names.length, counts.length, tiers.length)).keys() as i (i)}
        <div>{names[i] ?? `#${i + 1}`} · {counts[i] ?? '—'} · {JSON.stringify(tiers[i])}</div>
      {/each}
    </details>
  {/if}
  <div class="head" aria-hidden="true">
    <span class="hregion">{$t('区域')}</span>
    {#each levelLabels as lab, i (lab + i)}
      <span class="hlv">{$t(lab)}</span>
    {/each}
    <span class="htimes">{$t('次数')}</span>
  </div>
  {#each regions as region, i (region)}
    <div class="row">
      <span class="region">{$t(region)}</span>
      {#each levels as level, j (level)}
        {const tier = $derived($t(levelLabels[j] ?? level))}
        <label class="lv">
          <span class="compact">{tier}</span>
          <input
            type="checkbox"
            aria-label={`${$t(region)} · ${tier}`}
            disabled={review}
            checked={priList[i].includes(level)}
            onchange={() => toggleLevel(i, level)}
          />
        </label>
      {/each}
      <label class="count">
        <span class="compact">{$t('次数')}</span>
        <input
          class="input times"
          aria-label={`${$t(region)} · ${$t('次数')}`}
          type="number"
          min="0"
          max="99"
          disabled={review}
          value={timesList[i]}
          onchange={(e) => commitTime(i, (e.currentTarget as HTMLInputElement).value)}
        />
      </label>
    </div>
  {/each}
  {#if regions.length === 0}
    <span class="dim">{$t('暂无区域数据')}</span>
  {:else if review}
    <button class="btn" type="button" onclick={() => onChange(timesList, priList)}>
      {$t('确认并保存日程设置')}
    </button>
  {/if}
</div>

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    container-type: inline-size;
    gap: var(--space-6);
    overflow-wrap: anywhere;
  }
  .head,
  .row {
    display: grid;
    grid-template-columns: minmax(0, 3fr) repeat(4, minmax(0, 1fr)) 76px;
    gap: var(--space-4);
    align-items: center;
    text-align: center;
    font-size: var(--font-size-control);
  }
  .head,
  .compact {
    color: var(--muted);
    font-size: var(--font-size-caption);
  }
  .compact {
    display: none;
  }
  .region,
  .hregion {
    text-align: start;
  }
  .lv,
  .count {
    display: grid;
    place-items: center;
    min-width: 0;
    min-height: var(--control-height);
  }
  .lv:has(:enabled),
  input[type='checkbox']:enabled {
    cursor: pointer;
  }
  input[type='checkbox'] {
    accent-color: var(--accent);
    margin: 0;
    width: 16px;
    height: 16px;
  }
  .times {
    width: 100%;
    min-width: 0;
    min-height: var(--control-height);
  }
  @container (max-width: 520px) {
    .head {
      display: none;
    }
    .row {
      grid-template-columns: repeat(4, minmax(0, 1fr)) 68px;
      grid-template-rows: auto auto 34px;
    }
    .row + .row {
      border-top: 1px solid var(--border);
      padding-top: var(--space-8);
    }
    .region {
      grid-column: 1 / -1;
    }
    .lv,
    .count {
      grid-row: 2 / 4;
      grid-template-rows: subgrid;
    }
    .compact {
      display: block;
    }
  }
</style>

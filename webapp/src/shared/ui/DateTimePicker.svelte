<script lang="ts">
  import { tick } from 'svelte';
  import { locale, t } from '../i18n';
  import Icon from './Icon.svelte';
  import Popover from './Popover.svelte';

  let {
    value,
    label,
    oncommit,
    date = true,
    id,
    disabled = false,
  }: {
    value: string;
    label: string;
    oncommit: (value: string) => void;
    date?: boolean;
    id?: string;
    disabled?: boolean;
  } = $props();

  const pad = (number: number) => String(number).padStart(2, '0');
  const dayKey = (day: Date) =>
    `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  const atNoon = (key: string) => new Date(`${key}T12:00:00`);
  const hours = Array.from({ length: 24 }, (_, i) => pad(i));
  const minutes = Array.from({ length: 60 }, (_, i) => pad(i));
  let today = $state(new Date());
  let month = $state(new Date());
  let activeDay = $state('');
  let selectedDay = $state('');
  let hour = $state('');
  let minute = $state('');
  let error = $state(false);
  let initialized = $state(false);

  const language = $derived($locale.replace('_', '-'));
  const dateFormat = $derived(
    new Intl.DateTimeFormat(language, { year: 'numeric', month: '2-digit', day: '2-digit' }),
  );
  const longDate = $derived(new Intl.DateTimeFormat(language, { dateStyle: 'full' }));
  const monthFormat = $derived(
    new Intl.DateTimeFormat(language, { month: 'long', year: 'numeric' }),
  );
  const firstWeekday = $derived($locale === 'zh_CN' ? 1 : 0);
  const weekdays = $derived.by(() => {
    const format = new Intl.DateTimeFormat(language, { weekday: 'short', timeZone: 'UTC' });
    return Array.from({ length: 7 }, (_, i) =>
      format.format(Date.UTC(2024, 0, 7 + i + firstWeekday)),
    );
  });
  const weeks = $derived.by(() => {
    const year = month.getFullYear();
    const index = month.getMonth();
    const offset = (new Date(year, index, 1).getDay() - firstWeekday + 7) % 7;
    return Array.from({ length: 6 }, (_, row) =>
      Array.from(
        { length: 7 },
        (_, column) => new Date(year, index, 1 - offset + row * 7 + column, 12),
      ),
    );
  });
  const display = $derived(
    date && value ? `${dateFormat.format(atNoon(value.slice(0, 10)))} ${value.slice(11)}` : value,
  );

  function selectDay(day: Date): void {
    selectedDay = dayKey(day);
    activeDay = selectedDay;
    month = day;
    error = false;
  }

  async function prepare(panel: HTMLDivElement): Promise<void> {
    initialized = true;
    today = new Date();
    selectDay(date && value ? atNoon(value.slice(0, 10)) : today);
    const time = date ? value.slice(11) : value;
    hour = time ? time.slice(0, 2) : pad(today.getHours());
    minute = time ? time.slice(3, 5) : pad(today.getMinutes());
    await tick();
    if (panel.matches(':popover-open')) {
      panel.querySelector<HTMLElement>(date ? '[data-day][tabindex="0"]' : '.picker-hour')?.focus();
    }
  }

  function moveMonth(offset: number): void {
    month = new Date(month.getFullYear(), month.getMonth() + offset, 1, 12);
    activeDay = dayKey(month);
  }

  async function moveDay(event: KeyboardEvent, day: Date): Promise<void> {
    const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[
      event.key as 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'
    ];
    if (offset === undefined) return;
    event.preventDefault();
    const panel = (event.currentTarget as HTMLElement).closest('.date-time-panel');
    month = new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset, 12);
    activeDay = dayKey(month);
    await tick();
    panel?.querySelector<HTMLElement>('[data-day][tabindex="0"]')?.focus();
  }

  function confirm(event: SubmitEvent, close: () => void): void {
    event.preventDefault();
    const time = `${hour}:${minute}`;
    const next = date ? `${selectedDay}T${time}` : time;
    if (date) {
      const local = new Date(next);
      if (
        dayKey(local) !== selectedDay ||
        pad(local.getHours()) !== hour ||
        pad(local.getMinutes()) !== minute
      ) {
        error = true;
        return;
      }
    }
    close();
    if (next !== value) oncommit(next);
  }
</script>

<div class={['date-time-picker', { 'with-date': date }]}>
  <Popover
    {id}
    {disabled}
    label={display ? `${label} · ${display}` : label}
    triggerClass="input date-time-trigger"
    panelClass="date-time-panel"
    placement="start"
    onopen={prepare}
  >
    {#snippet trigger()}
      <span class={{ dim: !display }}>{display || $t('选择日期和时间')}</span>
      <Icon name={date ? 'schedule' : 'clock'} size={15} />
    {/snippet}
    {#snippet children(close)}
      {#if initialized}
        <form class="picker-form" onsubmit={(event) => confirm(event, close)}>
          {#if date}
            <div class="calendar-heading">
              <span aria-live="polite">{monthFormat.format(month)}</span>
              <div class="month-actions">
                <button
                  class="mini previous"
                  type="button"
                  aria-label={$t('上个月')}
                  onclick={() => moveMonth(-1)}
                >
                  <Icon name="chevron" size={14} />
                </button>
                <button
                  class="mini"
                  type="button"
                  aria-label={$t('下个月')}
                  onclick={() => moveMonth(1)}
                >
                  <Icon name="chevron" size={14} />
                </button>
              </div>
            </div>
            <div class="calendar" role="grid" aria-label={monthFormat.format(month)}>
              <div class="calendar-row weekdays" role="row">
                {#each weekdays as weekday, i (i)}<span role="columnheader">{weekday}</span>{/each}
              </div>
              {#each weeks as week, i (i)}
                <div class="calendar-row" role="row">
                  {#each week as day (day.getTime())}
                    {const key = $derived(dayKey(day))}
                    <div role="gridcell" aria-selected={key === selectedDay}>
                      <button
                        type="button"
                        class={[
                          'calendar-day',
                          {
                            outside: day.getMonth() !== month.getMonth(),
                            selected: key === selectedDay,
                          },
                        ]}
                        data-day={key}
                        tabindex={key === activeDay ? 0 : -1}
                        aria-label={longDate.format(day)}
                        aria-current={key === dayKey(today) ? 'date' : undefined}
                        onclick={() => selectDay(day)}
                        onkeydown={(event) => moveDay(event, day)}
                      >
                        {day.getDate()}
                      </button>
                    </div>
                  {/each}
                </div>
              {/each}
            </div>
          {/if}
          <div class={['picker-time', { 'with-calendar': date }]}>
            <select
              class="input picker-hour"
              aria-label={$t('时')}
              bind:value={hour}
              onchange={() => (error = false)}
            >
              {#each hours as option (option)}<option value={option}>{option}</option>{/each}
            </select>
            <span aria-hidden="true">:</span>
            <select
              class="input picker-minute"
              aria-label={$t('分')}
              bind:value={minute}
              onchange={() => (error = false)}
            >
              {#each minutes as option (option)}<option value={option}>{option}</option>{/each}
            </select>
            {#if date}
              <button class="mini today" type="button" onclick={() => selectDay(today)}>
                {$t('今天')}
              </button>
            {/if}
          </div>
          {#if error}<p class="picker-error" role="alert">{$t('时间格式无效')}</p>{/if}
          <div class="picker-actions dialog-actions">
            <button class="btn" type="button" onclick={close}>{$t('取消')}</button>
            <button class="btn primary" type="submit">{$t('确定')}</button>
          </div>
        </form>
      {/if}
    {/snippet}
  </Popover>
</div>

<style>
  .date-time-picker.with-date {
    width: 180px;
  }
  .date-time-picker :global(.date-time-trigger) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-8);
    width: 100%;
    min-height: var(--control-height-md);
    text-align: start;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .date-time-picker :global(.date-time-trigger:disabled) {
    opacity: 0.6;
    cursor: not-allowed;
  }
  .date-time-picker :global(.date-time-trigger svg) {
    flex: none;
    color: var(--muted);
  }
  .picker-form {
    display: grid;
    gap: var(--space-8);
    padding: var(--space-7);
  }
  .calendar-heading,
  .month-actions,
  .picker-time,
  .picker-actions {
    display: flex;
    align-items: center;
    gap: var(--space-6);
  }
  .calendar-heading {
    justify-content: space-between;
    font-weight: var(--weight-semibold);
  }
  .month-actions button {
    width: var(--control-height-sm);
    height: var(--control-height-sm);
    display: grid;
    place-items: center;
    padding: 0;
  }
  .previous :global(svg) {
    transform: rotate(180deg);
  }
  .calendar {
    width: min(258px, calc(100vw - 40px));
  }
  .calendar-row {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: var(--space-2);
  }
  .weekdays {
    color: var(--muted);
    font-size: var(--font-size-tiny);
    text-align: center;
    margin-bottom: var(--space-4);
  }
  .calendar-day {
    width: 100%;
    min-height: 29px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: var(--menu-item-radius);
    background: none;
    color: var(--text);
    font: inherit;
    font-size: var(--font-size-caption);
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .calendar-day:focus-visible {
    outline-offset: var(--focus-inset);
  }
  .calendar-day:hover {
    background: var(--menu-item-highlight);
  }
  .calendar-day.outside {
    color: var(--muted);
  }
  .calendar-day[aria-current='date'] {
    border-color: var(--accent);
  }
  .calendar-day.selected {
    background: var(--accent);
    color: var(--on-accent);
    font-weight: var(--weight-strong);
  }
  .calendar-day.selected:focus-visible {
    outline-color: var(--on-accent);
  }
  .picker-time.with-calendar {
    border-top: 1px solid var(--border);
    padding-top: var(--space-8);
  }
  .picker-time select {
    min-width: 58px;
    font-variant-numeric: tabular-nums;
  }
  .today {
    margin-inline-start: auto;
  }
  .picker-error {
    color: var(--danger);
    margin: 0;
  }
</style>

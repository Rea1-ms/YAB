import { writable } from 'svelte/store';
import { SvelteMap } from 'svelte/reactivity';
import type { ConfigArgs, ConfigWriteMethod } from '../../shared/api/types';
import type { api } from '../../shared/api/api';
import type { ConflictRow } from '../../shared/utils/merge.ts';
import { equal, mergeFields } from '../../shared/utils/merge.ts';

type Fields = Record<string, unknown>;
type Draft = { base: unknown; prior?: Change; raw?: string };
type RenameSession = { base: unknown; prior?: Change; ready: boolean };
type Change = {
  method: ConfigWriteMethod;
  values: Fields;
  base: Fields;
  inputs: Map<string, Draft>;
  rename?: RenameSession;
  written?: ConfigArgs;
  blocked?: boolean;
};
type Conflict = { rows: ConflictRow[]; canKeep: boolean };

export class ProfileEditor {
  readonly conflict = writable<Conflict | null>(null);
  readonly generation = writable(0);
  readonly args = writable<ConfigArgs | null>(null);
  private latest?: ConfigArgs;
  private changes: Change[] = [];
  private writing?: Change;
  private drafts = new SvelteMap<string, Draft>();
  private discarding = false;
  private disposed = false;
  private queue = Promise.resolve(true);
  private ignored = new Set<string>();

  private readonly dir: string;
  private readonly write: typeof api.config.write;
  private readonly onMissingRevision: () => void;
  constructor(dir: string, write: ProfileEditor['write'], onMissingRevision: () => void) {
    this.dir = dir;
    this.write = write;
    this.onMissingRevision = onMissingRevision;
  }

  dispose() {
    this.disposed = true;
    this.changes = [];
    this.drafts.clear();
    this.latest = undefined;
    this.args.set(null);
    this.conflict.set(null);
  }

  mark(key: string) {
    const draft = this.drafts.get(key);
    const prior = this.writing && key in this.writing.values ? this.writing : draft?.prior;
    this.drafts.set(key, { base: draft ? draft.base : this.latest?.[key], prior });
  }

  getDraftText(key: string): string | undefined {
    return this.drafts.get(key)?.raw;
  }

  trackDraft(key: string, value: unknown, raw?: string) {
    this.mark(key);
    const input = this.drafts.get(key)!;
    input.raw = raw;
    return async () => {
      // A displayed optimistic value is safe to release only after acknowledgement.
      if (this.changes.some((change) => key in change.values)) await this.queue;
      if (
        this.drafts.get(key) !== input ||
        this.changes.some((change) => key in change.values) ||
        !equal(input.base, value)
      )
        return false;
      this.drafts.delete(key);
      this.publish();
      return true;
    };
  }

  receive(snapshot: ConfigArgs) {
    if (this.disposed || this.ignored.has(String(snapshot._revision))) return;
    this.latest = snapshot;
    if (!this.writing) this.publish();
  }

  private publish() {
    const latest = this.latest;
    if (!latest) return;
    const data = { ...latest };
    delete data._revision;
    const rows: Conflict['rows'] = [];
    let canKeep = false;
    // A control may still be debouncing or validating. Keep its displayed baseline
    // stable until it supplies a value, without freezing unrelated controls.
    for (const [key, draft] of this.drafts) {
      data[key] = draft.base;
      if (!equal(draft.base, latest[key]) && !this.changes.some((c) => c.inputs.has(key))) {
        rows.push({ key, base: draft.base, latest: latest[key], mine: draft.raw });
      }
    }
    for (const change of this.changes) {
      const merged = mergeFields(change.base, latest, change.values);
      Object.assign(data, merged.patch);
      rows.push(...merged.rows);
      if (merged.rows.length) canKeep = true;
      else if (change.blocked && !this.writing) {
        // A newer push can resolve a conflict even while another write is pending.
        change.blocked = false;
        this.queue = this.queue.then(() => this.send(change));
      }
    }
    this.args.set(data);
    this.conflict.set(!this.writing && rows.length ? { rows, canKeep } : null);
  }

  beginRename(displayedName: string) {
    // ConfigScan may precede the profile push. Follow only the write visible at open.
    const prior = this.writing?.values.name === displayedName ? this.writing : undefined;
    const session: RenameSession = {
      base: this.latest?.name,
      prior,
      ready: typeof this.latest?._revision === 'string',
    };
    return {
      name: prior ? displayedName : String(session.base ?? displayedName),
      save: (name: string) => this.save('set', { name }, session),
    };
  }

  save(method: ConfigWriteMethod, values: ConfigArgs, rename?: RenameSession): Promise<boolean> {
    if (this.discarding || this.disposed) return Promise.resolve(false);
    if (typeof this.latest?._revision !== 'string' || (rename && !rename.ready)) {
      this.onMissingRevision();
      return Promise.resolve(false);
    }
    const inputs = new Map<string, Draft>();
    const base: Fields = {};
    for (const key of Object.keys(values)) {
      const draft = !rename && this.drafts.get(key);
      if (draft) inputs.set(key, draft);
      base[key] = rename ? rename.base : draft ? draft.base : this.latest[key];
    }
    const change: Change = { method, values, inputs, base, rename };
    // Keep unrelated fields in a grouped submission when a correction supersedes one.
    for (const previous of this.changes) {
      if (previous === this.writing) continue;
      const overlap = Object.keys(values).filter((key) => key in previous.values);
      if (!overlap.length) continue;
      previous.values = { ...previous.values };
      for (const key of overlap) {
        if (!rename) base[key] = previous.base[key];
        delete previous.values[key];
        previous.inputs.delete(key);
      }
    }
    this.changes = this.changes.filter((c) => Object.keys(c.values).length);
    this.changes.push(change);
    this.publish();
    return (this.queue = this.queue.then(() => this.send(change)));
  }

  private complete(change: Change, written: ConfigArgs) {
    change.written = written;
    if (change.rename) change.rename.base = written.name;
    this.changes = this.changes.filter((c) => c !== change);
    for (const [key, input] of change.inputs) {
      if (this.drafts.get(key) === input) this.drafts.delete(key);
    }
    for (const key of Object.keys(change.values)) {
      const draft = this.drafts.get(key);
      for (const next of this.changes) {
        if (
          !next.rename &&
          key in next.values &&
          (!next.inputs.has(key) || next.inputs.get(key)?.prior === change)
        ) {
          next.base[key] = written[key];
        }
      }
      if (draft?.prior === change) {
        draft.base = written[key];
        draft.prior = undefined;
      }
    }
  }

  private async send(change: Change): Promise<boolean> {
    const { method, values, rename } = change;
    if (rename?.prior) {
      if (rename.prior.written) rename.base = rename.prior.written.name;
      rename.prior = undefined;
      change.base.name = rename.base;
    }
    while (this.changes.includes(change) && typeof this.latest?._revision === 'string') {
      const snapshot = this.latest;
      const revision = this.latest._revision;
      const { patch, rows } = mergeFields(change.base, snapshot, values);
      change.blocked = rows.length > 0;
      if (change.blocked) break;
      const key = Object.keys(patch)[0];
      if (!key) {
        this.complete(change, snapshot);
        break;
      }
      const params = method === 'set_fields' ? { values: patch } : { key, value: patch[key] };
      this.writing = change;
      const result = await this.write(this.dir, method, params, revision);
      this.writing = undefined;
      if (this.disposed) return false;
      if (result?.type === 'conflict') {
        if (this.latest === snapshot || this.latest._revision === revision)
          this.latest = result.snapshot;
        if (this.latest._revision === revision) break;
        continue;
      }
      if (result?.type === 'ack') {
        const written = result.snapshot;
        if (revision !== written._revision) {
          this.ignored.add(revision);
          if (this.ignored.size > 128) this.ignored.delete(this.ignored.values().next().value!);
        }
        // A later push may already include a peer edit made after this write.
        if (this.latest._revision === revision) this.latest = written;
        this.complete(change, written);
      } else {
        this.changes = this.changes.filter((c) => c !== change);
        for (const draft of this.drafts.values()) {
          if (draft.prior === change) draft.prior = undefined;
        }
      }
      break;
    }
    this.publish();
    return !!change.written;
  }

  resolve(keep: boolean, applied?: (values: Fields) => void) {
    if (!this.latest || this.writing) return;
    if (!keep) {
      this.changes = [];
      this.drafts.clear();
      this.discarding = true;
      this.generation.update((n) => n + 1);
      setTimeout(() => {
        this.discarding = false;
      }, 0);
      this.publish();
      return;
    }
    // Confirm only the values actually displayed. Any subsequent revision must merge again.
    const pending = this.changes.filter((change) => {
      const { rows } = mergeFields(change.base, this.latest!, change.values);
      for (const row of rows) change.base[row.key] = row.latest;
      if (rows.length) change.blocked = false;
      return rows.length;
    });
    this.publish();
    return (this.queue = this.queue.then(async () => {
      for (const change of pending) {
        if (!change.written && !(await this.send(change))) return false;
        applied?.(change.values);
      }
      if (!this.drafts.size && !this.changes.length && !this.disposed)
        this.generation.update((n) => n + 1);
      return true;
    }));
  }
}

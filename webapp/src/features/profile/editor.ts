import { writable } from 'svelte/store';
import type { ConfigArgs, ConfigWriteMethod } from '../../shared/api/types';
type Change = {
  method: ConfigWriteMethod;
  values: ConfigArgs;
  inputs: [string, number][];
  written?: ConfigArgs;
};
type RenameSession = { revision: unknown; prior?: Change };
type Conflict = { latest: ConfigArgs; mine: ConfigArgs; changed: ConfigArgs };

// Each profile has a serialized queue. Never replay edits over an unseen revision.
export class ProfileEditor {
  readonly conflict = writable<Conflict | null>(null);
  readonly generation = writable(0);
  private base?: ConfigArgs;
  private latest?: ConfigArgs;
  private changes: Change[] = [];
  private writing?: Change;
  private drafts = new Map<string, number>();
  private discarding = false;
  private input = 0;
  private queue = Promise.resolve(true);
  private ignored = new Set<string>();

  private readonly dir: string;
  private readonly write: typeof import('../../shared/api/api').api.config.write;
  private readonly onMissingRevision: () => void;
  constructor(dir: string, write: ProfileEditor['write'], onMissingRevision: () => void) {
    this.dir = dir;
    this.write = write;
    this.onMissingRevision = onMissingRevision;
  }
  readonly args = writable<ConfigArgs | null>(null);
  private disposed = false;
  dispose() {
    this.disposed = true;
    this.changes = [];
    this.drafts.clear();
    this.latest = undefined;
    this.base = undefined;
    this.args.set(null);
    this.conflict.set(null);
  }
  mark(key: string) {
    this.drafts.set(key, ++this.input);
  }

  trackDraft(key: string, value: unknown) {
    this.mark(key);
    const input = this.drafts.get(key);
    return async () => {
      // Another editor may be displaying an optimistic value for the same key.
      const pending = () =>
        (this.writing && key in this.writing.values) ||
        this.changes.some((change) => key in change.values);
      if (pending()) await this.queue;
      if (
        input === undefined ||
        this.drafts.get(key) !== input ||
        JSON.stringify(this.base?.[key]) !== JSON.stringify(value) ||
        pending()
      )
        return false;
      this.drafts.delete(key);
      if (!this.writing && this.latest && !this.drafts.size && !this.changes.length) {
        this.base = this.latest;
        this.latest = undefined;
        this.publish();
      }
      return true;
    };
  }

  receive(snapshot: ConfigArgs) {
    if (this.disposed) return;
    if (this.ignored.has(String(snapshot._revision))) return;
    if (this.base && (this.writing || this.drafts.size || this.changes.length)) {
      if (snapshot._revision !== this.base._revision) this.latest = snapshot;
      if (!this.writing) this.publish();
      return;
    }
    this.base = snapshot;
    this.publish();
  }

  private publish() {
    if (!this.base) return;
    const latest = this.latest;
    // A task can update the profile while the same edits are already on disk.
    // Accept that snapshot without replaying writes (especially completed sweeps).
    if (
      latest &&
      !this.writing &&
      this.changes.length &&
      this.changes.every((change) =>
        Object.entries(change.values).every(
          ([key, value]) => JSON.stringify(latest[key]) === JSON.stringify(value),
        ),
      ) &&
      [...this.drafts].every(([key, version]) =>
        this.changes.some((c) => c.inputs.some(([k, v]) => k === key && v === version)),
      )
    ) {
      for (const change of this.changes) change.written = latest;
      this.changes = [];
      this.drafts.clear();
      this.base = latest;
      this.latest = undefined;
    }
    const mine: ConfigArgs = Object.assign({}, ...this.changes.map((c) => c.values));
    const data = { ...this.base };
    delete data._revision;
    this.args.set({ ...data, ...mine });
    const changed = Object.fromEntries(
      Object.entries(this.latest ?? {}).filter(
        ([key, value]) =>
          key !== '_revision' && JSON.stringify(data[key]) !== JSON.stringify(value),
      ),
    );
    this.conflict.set(this.latest && !this.writing ? { latest: this.latest, mine, changed } : null);
  }

  // The dialog owns this snapshot. Opening or cancelling it never marks the page dirty.
  beginRename(displayedName: string) {
    // ConfigScan can arrive before the corresponding profile push or reply.
    // Pin the visible snapshot, or follow just that one in-flight write if it succeeds.
    const snapshot = this.latest ?? this.base;
    const prior =
      !this.latest && this.writing?.values.name === displayedName ? this.writing : undefined;
    const session: RenameSession = { revision: snapshot?._revision, prior };
    return {
      name: prior ? displayedName : String(snapshot?.name ?? displayedName),
      save: (name: string) => this.save('set', { name }, session),
    };
  }

  save(method: ConfigWriteMethod, values: ConfigArgs, rename?: RenameSession): Promise<boolean> {
    if (this.discarding || this.disposed) return Promise.resolve(false);
    if (
      typeof this.base?._revision !== 'string' ||
      (rename && typeof rename.revision !== 'string')
    ) {
      this.onMissingRevision();
      return Promise.resolve(false);
    }
    // Only the form request for this edit may clear it. A separate dialog can write the same key.
    const inputs = rename ? [] : [...this.drafts].filter(([key]) => key in values);
    const change = { method, values, inputs };
    // A corrected draft supersedes the failed or queued edit to the same fields.
    this.changes = this.changes.filter((c) => !Object.keys(c.values).every((k) => k in values));
    this.changes.push(change);
    this.publish();
    return (this.queue = this.queue.then(() => this.send(change, rename)));
  }

  private async send(change: Change, rename?: RenameSession): Promise<boolean> {
    if (rename?.prior) {
      rename.revision = rename.prior.written?._revision ?? rename.revision;
      rename.prior = undefined;
    }
    const revision = rename ? rename.revision : this.base?._revision;
    if (change.written) return true;
    if (!this.changes.includes(change) || this.latest || typeof revision !== 'string') return false;
    const { method, values } = change;
    const key = Object.keys(values)[0];
    const params = method === 'set_fields' ? { values } : { key, value: values[key] };
    this.writing = change;
    const result = await this.write(this.dir, method, params, revision);
    this.writing = undefined;
    if (this.disposed) return false;
    if (result?.type === 'ack') {
      const written = result.snapshot;
      change.written = written;
      // A later edit in the same dialog may build only on its own successful write.
      if (rename) rename.revision = written._revision;
      if (revision !== written._revision) {
        this.ignored.add(revision);
        if (this.ignored.size > 128) this.ignored.delete(this.ignored.values().next().value!);
      }
      if (this.latest?.['_revision'] === written._revision) this.latest = undefined;
      this.base = written;
      this.changes = this.changes.filter((c) => c !== change);
      for (const [key, version] of change.inputs) {
        if (this.drafts.get(key) === version) this.drafts.delete(key);
      }
      if (!this.drafts.size && !this.changes.length && this.latest) {
        this.base = this.latest;
        this.latest = undefined;
      }
    } else if (result?.type === 'conflict') {
      this.latest ??= result.snapshot;
    } else if (!this.latest) {
      // Validation and transport errors are not saved values. Editors keep their own drafts.
      this.changes = this.changes.filter((c) => c !== change);
    }
    this.publish();
    return !!change.written;
  }

  resolve(keep: boolean) {
    if (!this.latest || this.writing) return;
    this.base = this.latest;
    this.latest = undefined;
    if (!keep) {
      this.changes = [];
      this.drafts.clear();
      // Unmount flushes pending debounced controls. Discard also covers that flush.
      this.discarding = true;
      this.generation.update((n) => n + 1);
      setTimeout(() => {
        this.discarding = false;
      }, 0);
    }
    this.publish();
    if (keep) {
      const input = this.input;
      const pending = [...this.changes];
      this.queue = this.queue.then(async () => {
        for (const change of pending) if (!(await this.send(change))) return false;
        if (this.input === input && !this.drafts.size && !this.latest && !this.changes.length) {
          this.generation.update((n) => n + 1);
        }
        return true;
      });
    }
  }
}

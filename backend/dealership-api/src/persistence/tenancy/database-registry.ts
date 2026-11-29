import type { IUnitOfWorkFactory } from "../unit-of-work/unit-of-work.factory.interface";
import { placementUnavailable } from "./tenant-catalog";

export interface FactoryLease {
  factory: IUnitOfWorkFactory;
  release(): void;
}
export interface FactoryRegistry {
  acquireAsync(profileId: string): Promise<FactoryLease>;
}
export interface DatabaseEntry {
  factory: IUnitOfWorkFactory;
  closeAsync(): Promise<void>;
}
interface LiveEntry extends DatabaseEntry {
  users: number;
  used: number;
  retiring: boolean;
}

/** A fixed number of pool sets, independent of tenant/profile count. Only idle entries may be evicted. */
export class DatabaseRegistry implements FactoryRegistry {
  private readonly _live = new Map<string, LiveEntry>();
  private _queue: Promise<unknown> = Promise.resolve();
  private _sequence = 0;
  private _closed = false;

  private readonly _profiles: ReadonlySet<string>;
  private readonly _slots: number;
  private readonly _open: (profileId: string) => DatabaseEntry;

  public constructor(profiles: ReadonlySet<string>, slots: number, open: (profileId: string) => DatabaseEntry) {
    this._profiles = profiles;
    this._slots = slots;
    this._open = open;
    if (slots < 1 || (profiles.size > 1 && slots < 2)) {
      throw new Error("Database profiles need at least two registry slots.");
    }
  }

  public async acquireAsync(profileId: string): Promise<FactoryLease> {
    if (this._closed || !this._profiles.has(profileId)) {
      throw placementUnavailable();
    }
    const existing = this._live.get(profileId);
    if (existing?.retiring) {
      throw placementUnavailable();
    }
    // Reusing a live set does not change capacity. In particular, shared health never queues behind an idle
    // dedicated pool's teardown (which may still be waiting for a timed-out connection to return).
    if (existing) {
      return this.lease(existing);
    }
    const result = this._queue.then(async () => {
      if (this._closed || !this._profiles.has(profileId)) {
        throw placementUnavailable();
      }
      let entry = this._live.get(profileId);
      if (entry?.retiring) {
        throw placementUnavailable();
      }
      if (!entry) {
        if (this._live.size >= this._slots) {
          const idle = [...this._live.entries()]
            .filter(([id, value]) => id !== "shared" && value.users === 0)
            .toSorted((left, right) => left[1].used - right[1].used)[0];
          if (!idle) {
            throw placementUnavailable();
          }
          // Closing completes before opening a replacement: even connections in teardown count against the budget.
          idle[1].retiring = true;
          await idle[1].closeAsync();
          this._live.delete(idle[0]);
        }
        entry = { ...this._open(profileId), users: 0, used: 0, retiring: false };
        this._live.set(profileId, entry);
      }
      return this.lease(entry);
    });
    this._queue = result.catch(() => null);
    return result;
  }

  private lease(entry: LiveEntry): FactoryLease {
    entry.users++;
    entry.used = ++this._sequence;
    let released = false;
    return {
      factory: entry.factory,
      release: () => {
        if (!released) {
          released = true;
          entry.users--;
        }
      },
    };
  }

  public async closeAsync(): Promise<void> {
    this._closed = true;
    await this._queue;
    await Promise.all([...this._live.values()].map((entry) => entry.closeAsync()));
    this._live.clear();
  }
}

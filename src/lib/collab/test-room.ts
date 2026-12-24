// Test helper: several providers on one simulated network, store and clock.

import { ManualClock, seededRandom } from './clock';
import { CollabProvider, type CollabProviderOptions } from './provider';
import { MemoryCollabServer, MemoryCollabStore } from './store';
import { MemoryHub, type MemoryHubOptions, type MemoryTransport } from './transport';

export interface Client {
  provider: CollabProvider;
  transport: MemoryTransport;
  store: MemoryCollabStore;
  page: EventTarget;
}

interface RoomOptions extends Omit<MemoryHubOptions, 'clock'> {
  failRate?: number;
}

export class Room {
  readonly clock = new ManualClock();
  readonly server = new MemoryCollabServer();
  readonly hub: MemoryHub;
  readonly random: () => number;
  readonly clients: Client[] = [];

  constructor(private readonly options: RoomOptions = {}) {
    this.hub = new MemoryHub({ ...options, clock: this.clock });
    this.random = seededRandom((options.seed ?? 1) + 1);
  }

  join(overrides: Partial<CollabProviderOptions> = {}, { online = true, mode = 'ok' as MemoryCollabStore['mode'] } = {}): Client {
    const id = `user-${this.clients.length + 1}`;
    const transport = this.hub.connect({ online });
    const store = new MemoryCollabStore(this.server, {
      clock: this.clock,
      random: this.random,
      failRate: this.options.failRate,
    });
    store.mode = mode;
    const page = new EventTarget();
    const provider = new CollabProvider({
      transport,
      store,
      page,
      canWrite: true,
      user: { id, name: id },
      initialText: 'seed',
      clock: this.clock,
      random: this.random,
      ...overrides,
    });
    const client = { provider, transport, store, page };
    this.clients.push(client);
    return client;
  }

  /** The tab dies: nothing more gets out. */
  crash(client: Client) {
    client.transport.setOnline(false);
    client.store.mode = 'hang';
    void client.provider.destroy();
  }

  sentBy(client: Client, event?: string) {
    return this.hub.sent.filter((message) => message.from === client.transport && (!event || message.event === event));
  }
}

export const textOf = (client: Client) => client.provider.text.toString();

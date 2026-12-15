import { api, type Game, type Host, type Me, Signaling } from "./api";
import { loadRemote } from "./settings";

type Listener = () => void;

/** App-wide state: account, computers and the merged game library. */
class Store {
  me: Me | null = null;
  hosts: Host[] = [];
  games: Game[] = [];
  loaded = false;
  sig = new Signaling();
  private listeners = new Set<Listener>();
  private libTimer?: number;

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  emit(): void { this.listeners.forEach((l) => l()); }

  async init(): Promise<void> {
    this.me = await api<Me>("GET", "/api/me");
    loadRemote(this.me.settings);
    await Promise.all([this.loadHosts(), this.loadLibrary()]);
    this.loaded = true;
    this.sig.on((m) => this.onMessage(m));
    this.sig.start();
    this.emit();
  }

  async loadHosts(): Promise<void> { this.hosts = await api<Host[]>("GET", "/api/hosts"); }
  async loadLibrary(): Promise<void> { this.games = await api<Game[]>("GET", "/api/library"); }

  async refresh(): Promise<void> {
    await Promise.all([this.loadHosts(), this.loadLibrary()]);
    this.emit();
  }

  private onMessage(m: any): void {
    if (m.type === "host.status") {
      const h = this.hosts.find((x) => x.id === m.hostId);
      if (!h) { this.refresh().catch(() => {}); return; }
      h.online = m.online;
      if (m.status) h.status = m.status;
      for (const g of this.games) if (g.hostId === m.hostId) g.hostOnline = m.online;
      this.emit();
    } else if (m.type === "library.updated") {
      clearTimeout(this.libTimer);
      this.libTimer = window.setTimeout(() => this.refresh().catch(() => {}), 300);
    } else if (m.type === "settings.updated" && m.deviceId !== this.me?.deviceId) {
      api<Me>("GET", "/api/me").then((me) => { this.me = me; loadRemote(me.settings); this.emit(); }).catch(() => {});
    }
  }

  async toggleFavorite(g: Game): Promise<void> {
    const path = `/api/favorites/${g.hostId}/${encodeURIComponent(g.id)}`;
    g.favorite = !g.favorite;
    this.emit();
    try { await api(g.favorite ? "PUT" : "DELETE", path); } catch (e) { g.favorite = !g.favorite; this.emit(); throw e; }
  }

  find(hostId: string, gameId: string): Game | undefined {
    return this.games.find((g) => g.hostId === hostId && g.id === gameId);
  }

  reset(): void {
    this.sig.stop();
    this.sig = new Signaling();
    this.me = null;
    this.hosts = [];
    this.games = [];
    this.loaded = false;
  }
}

export const store = new Store();

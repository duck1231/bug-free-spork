import { api, type Signaling } from "../api";
import type { Quality } from "../settings";

export interface StreamStats {
  fps: number;
  width: number;
  height: number;
  bitrateKbps: number;
  rttMs: number | null;
  lossPct: number;
  decodeMs: number | null;
  jitterBufferMs: number | null;
  connection: string; // "LAN (direct)", "Internet (direct P2P)", "Relay (TURN)"
  codec: string;
  framesDropped: number;
}

export interface HostStatus { encoder?: string; hardware?: boolean; quality?: Quality; game?: string; gameId?: string; path?: string }

export interface SessionCallbacks {
  onState: (state: "connecting" | "connected" | "reconnecting" | "ended", detail?: string) => void;
  onTrack: (stream: MediaStream) => void;
  onStats: (s: StreamStats) => void;
  onHostStatus: (s: HostStatus) => void;
  onEvent: (e: { event: string; message?: string; title?: string }) => void;
  onRumble: (i: number, strong: number, weak: number) => void;
  onQualityChange: (q: Quality, reason: string) => void;
}

/**
 * One streaming connection to a host. The browser is the WebRTC offerer;
 * video/audio are receive-only. Data channels: "input" (unordered, no
 * retransmits: gamepad state & mouse motion), "input-r" (reliable: key and
 * button edges) and "control" (reliable: quality, status, rumble).
 */
export class StreamSession {
  private pc: RTCPeerConnection | null = null;
  private sessionId: string | null = null;
  private input: RTCDataChannel | null = null;
  private inputR: RTCDataChannel | null = null;
  private control: RTCDataChannel | null = null;
  private unsub: (() => void) | null = null;
  private statsTimer?: number;
  private prev: { bytes: number; lost: number; recv: number; t: number; decode: number; frames: number; jb: number; jbCount: number } | null = null;
  private ended = false;
  private reconnects = 0;
  private disconnectTimer?: number;
  private requestId = 0;
  private pendingCandidates: RTCIceCandidateInit[] = [];

  // Adaptive bitrate state.
  quality: Quality;
  private target: Quality;
  private badSecs = 0;
  private goodSecs = 0;
  private lastChange = 0;
  adaptive = true;

  constructor(private sig: Signaling, private hostId: string, private gameId: string | undefined, quality: Quality, private cb: SessionCallbacks) {
    this.quality = { ...quality };
    this.target = { ...quality };
  }

  async start(): Promise<void> {
    this.cb.onState(this.reconnects ? "reconnecting" : "connecting");
    let iceServers: RTCIceServer[] = [];
    try { iceServers = (await api("GET", "/api/ice-servers")).iceServers; } catch { /* fall back to host candidates */ }
    if (this.ended) return;
    const pc = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" });
    this.pc = pc;

    const video = pc.addTransceiver("video", { direction: "recvonly" });
    pc.addTransceiver("audio", { direction: "recvonly" });
    // Prefer H.264 (what the host encodes with hardware).
    const caps = RTCRtpReceiver.getCapabilities?.("video");
    if (caps && "setCodecPreferences" in video) {
      const h264 = caps.codecs.filter((c) => /h264/i.test(c.mimeType));
      const rest = caps.codecs.filter((c) => !/h264/i.test(c.mimeType));
      try { video.setCodecPreferences([...h264, ...rest]); } catch { /* ignore */ }
    }
    this.input = pc.createDataChannel("input", { ordered: false, maxRetransmits: 0 });
    this.inputR = pc.createDataChannel("input-r", { ordered: true });
    this.control = pc.createDataChannel("control", { ordered: true });
    this.control.onmessage = (e) => this.onControl(JSON.parse(e.data));
    this.control.onopen = () => this.sendControl({ t: "status" });

    pc.ontrack = (e) => {
      // Lowest latency playout (Chrome: playoutDelayHint; standard: jitterBufferTarget).
      const r = e.receiver as any;
      if ("jitterBufferTarget" in r) r.jitterBufferTarget = 0;
      if ("playoutDelayHint" in r) r.playoutDelayHint = 0;
      if (e.streams[0]) this.cb.onTrack(e.streams[0]);
      else this.cb.onTrack(new MediaStream([e.track]));
    };
    pc.onicecandidate = (e) => {
      if (!e.candidate) return;
      if (this.sessionId) this.sig.send({ type: "signal", sessionId: this.sessionId, data: { candidate: e.candidate.toJSON() } });
      else this.pendingCandidates.push(e.candidate.toJSON());
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === "connected") {
        clearTimeout(this.disconnectTimer);
        this.reconnects = 0;
        this.cb.onState("connected");
        this.startStats();
      } else if (st === "disconnected") {
        // Brief network switches (Wi-Fi → 4G) often recover on their own.
        clearTimeout(this.disconnectTimer);
        this.disconnectTimer = window.setTimeout(() => this.reconnect("connection lost"), 4000);
      } else if (st === "failed") {
        this.reconnect("connection failed");
      }
    };

    const myRequest = ++this.requestId;
    this.unsub = this.sig.on((m) => this.onSignal(m, myRequest));
    this.sig.send({ type: "session.start", hostId: this.hostId, gameId: this.reconnects ? undefined : this.gameId, quality: this.quality, requestId: myRequest });
  }

  private async onSignal(m: any, req: number): Promise<void> {
    const pc = this.pc;
    if (!pc) return;
    if (m.type === "session.created" && m.requestId === req) {
      this.sessionId = m.sessionId;
      for (const c of this.pendingCandidates.splice(0)) this.sig.send({ type: "signal", sessionId: this.sessionId, data: { candidate: c } });
      return;
    }
    if (m.type === "session.error" && m.requestId === req) {
      return this.finish(m.reason === "host offline" ? "Your PC is offline. Make sure GameBridge Host is running." : `Could not connect: ${m.reason}`);
    }
    if (m.type === "ws.closed" && pc.connectionState !== "connected") return; // signaling reconnects itself
    if (m.sessionId !== this.sessionId) return;
    switch (m.type) {
      case "session.ready": {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.sig.send({ type: "signal", sessionId: this.sessionId, data: { sdp: pc.localDescription } });
        break;
      }
      case "signal":
        if (m.data?.sdp) await pc.setRemoteDescription(m.data.sdp);
        else if (m.data?.candidate) await pc.addIceCandidate(m.data.candidate).catch(() => {});
        break;
      case "session.event":
        this.cb.onEvent(m.data ?? {});
        break;
      case "session.end":
        if (pc.connectionState === "connected" && /replaced/.test(m.reason ?? "")) return this.finish("Another device took over this PC.");
        if (pc.connectionState !== "connected" && !this.ended) return this.reconnect(m.reason ?? "ended");
        return this.finish(m.reason);
    }
  }

  private onControl(m: any): void {
    if (m.t === "status") this.cb.onHostStatus(m);
    else if (m.t === "rumble") this.cb.onRumble(m.i, m.strong, m.weak);
  }

  private reconnect(reason: string): void {
    if (this.ended) return;
    this.teardown();
    if (++this.reconnects > 6) return this.finish(`Disconnected (${reason}).`);
    this.cb.onState("reconnecting", reason);
    setTimeout(() => this.start().catch((e) => this.finish(String(e))), Math.min(1000 * this.reconnects, 5000));
  }

  private startStats(): void {
    clearInterval(this.statsTimer);
    this.prev = null;
    this.statsTimer = window.setInterval(() => this.collect().catch(() => {}), 1000);
  }

  private async collect(): Promise<void> {
    const pc = this.pc;
    if (!pc) return;
    const report = await pc.getStats();
    let inbound: any, pair: any, codec = "";
    const byId = new Map<string, any>();
    report.forEach((s: any) => {
      byId.set(s.id, s);
      if (s.type === "inbound-rtp" && s.kind === "video") inbound = s;
      if (s.type === "transport" && s.selectedCandidatePairId) pair = s.selectedCandidatePairId;
    });
    if (!pair) report.forEach((s: any) => { if (s.type === "candidate-pair" && s.nominated && s.state === "succeeded") pair = s.id; });
    const cp = typeof pair === "string" ? byId.get(pair) : null;
    const remote = cp ? byId.get(cp.remoteCandidateId) : null;
    const local = cp ? byId.get(cp.localCandidateId) : null;
    if (inbound?.codecId) codec = (byId.get(inbound.codecId)?.mimeType ?? "").replace("video/", "");
    const types = [local?.candidateType, remote?.candidateType];
    const connection = types.includes("relay") ? "Relay (TURN)" : types.every((t) => t === "host") ? "Local network (direct)" : types.some(Boolean) ? "Internet (direct P2P)" : "—";
    const now = performance.now();
    const cur = {
      bytes: inbound?.bytesReceived ?? 0, lost: Math.max(0, inbound?.packetsLost ?? 0), recv: inbound?.packetsReceived ?? 0, t: now,
      decode: inbound?.totalDecodeTime ?? 0, frames: inbound?.framesDecoded ?? 0, jb: inbound?.jitterBufferDelay ?? 0, jbCount: inbound?.jitterBufferEmittedCount ?? 0,
    };
    const p = this.prev;
    this.prev = cur;
    if (!p) return;
    const dt = (cur.t - p.t) / 1000;
    const dLost = cur.lost - p.lost;
    const dRecv = cur.recv - p.recv;
    const lossPct = dLost + dRecv > 0 ? (100 * dLost) / (dLost + dRecv) : 0;
    const dFrames = cur.frames - p.frames;
    const stats: StreamStats = {
      fps: inbound?.framesPerSecond ?? Math.round(dFrames / dt),
      width: inbound?.frameWidth ?? 0,
      height: inbound?.frameHeight ?? 0,
      bitrateKbps: Math.round(((cur.bytes - p.bytes) * 8) / dt / 1000),
      rttMs: cp?.currentRoundTripTime != null ? Math.round(cp.currentRoundTripTime * 1000) : null,
      lossPct,
      decodeMs: dFrames > 0 ? ((cur.decode - p.decode) / dFrames) * 1000 : null,
      jitterBufferMs: cur.jbCount - p.jbCount > 0 ? ((cur.jb - p.jb) / (cur.jbCount - p.jbCount)) * 1000 : null,
      connection,
      codec,
      framesDropped: inbound?.framesDropped ?? 0,
    };
    this.cb.onStats(stats);
    this.adapt(stats);
  }

  /** Simple loss-based bitrate control. Each change restarts the encoder (~0.3 s), so be conservative. */
  private adapt(s: StreamStats): void {
    if (!this.adaptive) return;
    if (s.lossPct > 3) { this.badSecs++; this.goodSecs = 0; } else if (s.lossPct < 0.5) { this.goodSecs++; this.badSecs = 0; } else { this.badSecs = 0; this.goodSecs = 0; }
    const since = Date.now() - this.lastChange;
    if (this.badSecs >= 2 && since > 5000 && this.quality.bitrateKbps > 1500) {
      this.applyQuality({ ...this.quality, bitrateKbps: Math.max(1500, Math.round(this.quality.bitrateKbps * 0.7)) }, `packet loss ${s.lossPct.toFixed(1)}%`);
    } else if (this.goodSecs >= 15 && since > 15000 && this.quality.bitrateKbps < this.target.bitrateKbps) {
      this.applyQuality({ ...this.quality, bitrateKbps: Math.min(this.target.bitrateKbps, Math.round(this.quality.bitrateKbps * 1.25)) }, "connection improved");
      this.goodSecs = 0;
    }
  }

  private applyQuality(q: Quality, reason: string): void {
    this.quality = q;
    this.lastChange = Date.now();
    this.sendControl({ t: "quality", ...q });
    this.cb.onQualityChange(q, reason);
  }

  /** User-chosen quality (also becomes the adaptive target). Game keeps running. */
  setQuality(q: Quality): void {
    this.target = { ...q };
    this.applyQuality({ ...q }, "settings");
  }

  sendInput(m: object): void {
    if (this.input?.readyState === "open") this.input.send(JSON.stringify(m));
  }
  sendReliable(m: object): void {
    if (this.inputR?.readyState === "open") this.inputR.send(JSON.stringify(m));
  }
  sendControl(m: object): void {
    if (this.control?.readyState === "open") this.control.send(JSON.stringify(m));
  }

  private teardown(): void {
    clearInterval(this.statsTimer);
    clearTimeout(this.disconnectTimer);
    this.unsub?.();
    this.unsub = null;
    if (this.sessionId) this.sig.send({ type: "session.end", sessionId: this.sessionId });
    this.sessionId = null;
    this.pendingCandidates = [];
    this.pc?.close();
    this.pc = null;
  }

  private finish(reason?: string): void {
    if (this.ended) return;
    this.ended = true;
    this.teardown();
    this.cb.onState("ended", reason);
  }

  stop(): void {
    this.finish("You disconnected.");
  }
}

// 桌宠之间的本地通信总线（预留接口）。
//
// 目标：多只桌宠（可以是同一程序的多实例，也可以是别的角色外壳）在同一台
// 电脑上互相说话，将来接上模型后可以做「桌宠互聊」和「用户 + 两只桌宠」
// 的三方对话。
//
// 设计取舍：
// - 只绑 127.0.0.1，不对外监听、不依赖任何外部服务器，隐私上等价于本机进程通信。
// - 第一个启动的实例当 broker（占住端口），其余实例连上来经它转发；
//   broker 退出时客户端会自动重试并重新竞选，不需要用户干预。
// - 消息是纯 JSON 行协议（NDJSON），不校验内容，只校验信封结构，
//   这样换一个模型/一个角色外壳也能对接。
//
// 消息信封：
//   { v: 1, id, from, to, kind, text?, action?, ts, replyTo? }
//   from/to 是实例 ID；to 为 "*" 表示广播。
//   kind: hello | presence | say | action | invite | reply | bye
const net = require('node:net');
const os = require('node:os');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const PROTOCOL_VERSION = 1;
const DEFAULT_PORT = 48710;
const MAX_LINE = 64 * 1024;
const HEARTBEAT_MS = 20_000;
const PEER_TTL_MS = 75_000;
const RECONNECT_MS = 4_000;
const ALLOWED_KINDS = new Set(['hello', 'presence', 'say', 'action', 'invite', 'reply', 'bye']);

function newId() {
  return crypto.randomUUID();
}

function sanitize(incoming) {
  if (!incoming || typeof incoming !== 'object') return null;
  const kind = String(incoming.kind || '');
  if (!ALLOWED_KINDS.has(kind)) return null;
  const to = String(incoming.to || '*').slice(0, 64);
  const from = String(incoming.from || '').slice(0, 64);
  if (!from) return null;
  return {
    v: PROTOCOL_VERSION,
    id: String(incoming.id || '').slice(0, 64) || newId(),
    from,
    to,
    kind,
    name: incoming.name == null ? undefined : String(incoming.name).slice(0, 32),
    text: incoming.text == null ? undefined : String(incoming.text).slice(0, 500),
    action: incoming.action == null ? undefined : String(incoming.action).slice(0, 32),
    ts: Number(incoming.ts) || Date.now(),
    replyTo: incoming.replyTo == null ? undefined : String(incoming.replyTo).slice(0, 64),
  };
}

class PetLink extends EventEmitter {
  constructor(options = {}) {
    super();
    this.port = Number(options.port) || DEFAULT_PORT;
    this.name = String(options.name || os.hostname()).slice(0, 32);
    this.role = 'guest';
    this.selfId = newId();
    this.peers = new Map();          // id -> { id, name, kind, seenAt }
    this.server = null;
    this.socket = null;              // broker 连接（guest 模式）
    this.sockets = new Set();        // broker 侧的客户端连接
    this.timers = [];
    this.stopped = true;
    this.buffer = '';
    this.retryTimer = null;
  }

  get status() {
    return {
      running: !this.stopped,
      role: this.role,
      selfId: this.selfId,
      name: this.name,
      port: this.port,
      peers: [...this.peers.values()].map(({ id, name, kind, seenAt }) => ({ id, name, kind, seenAt })),
    };
  }

  start() {
    if (!this.stopped) return this.status;
    this.stopped = false;
    this._listen();
    this.timers.push(setInterval(() => this._heartbeat(), HEARTBEAT_MS));
    this.timers.push(setInterval(() => this._sweep(), HEARTBEAT_MS));
    for (const timer of this.timers) timer.unref?.();
    return this.status;
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this._sendRaw({ id: newId(), from: this.selfId, to: '*', kind: 'bye', ts: Date.now() });
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (this.socket) { this.socket.destroy(); this.socket = null; }
    if (this.server) { this.server.close(); this.server = null; }
    this.peers.clear();
    this.role = 'guest';
  }

  setName(name) {
    this.name = String(name || '').slice(0, 32) || os.hostname();
    this._heartbeat();
  }

  /** 发消息。to 省略或 "*" 表示广播给所有对端。 */
  send({ to = '*', kind = 'say', text, action, replyTo } = {}) {
    const envelope = sanitize({
      v: PROTOCOL_VERSION, id: newId(), from: this.selfId, to, kind, text, action,
      ts: Date.now(), replyTo,
    });
    if (!envelope) throw new Error(`不支持的消息类型：${kind}`);
    this._sendRaw(envelope);
    return envelope;
  }

  // ── 内部：连接管理 ──
  _listen() {
    const server = net.createServer((socket) => this._attach(socket, 'server'));
    server.once('error', (error) => {
      if (error && error.code === 'EADDRINUSE') {
        // 已经有一只桌宠占着端口，当客户端连过去
        this.role = 'guest';
        this._connect();
        return;
      }
      this.emit('error', error);
    });
    server.listen(this.port, '127.0.0.1', () => {
      this.role = 'broker';
      this.emit('role', this.role);
      this._heartbeat();
    });
    server.unref?.();
    this.server = server;
  }

  _connect() {
    if (this.stopped) return;
    const socket = net.connect({ port: this.port, host: '127.0.0.1' });
    socket.once('connect', () => {
      this.role = 'guest';
      this.emit('role', this.role);
      this._attach(socket, 'client');
      this._heartbeat();
    });
    socket.once('error', () => {
      socket.destroy();
      this._retry();
    });
  }

  _retry() {
    if (this.stopped || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopped) this._listen();
    }, RECONNECT_MS);
    this.retryTimer.unref?.();
  }

  _attach(socket, side) {
    if (side === 'client') this.socket = socket;
    else this.sockets.add(socket);
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (buffer.length > MAX_LINE) { buffer = ''; return; }
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) this._accept(line, socket, side);
      }
    });
    const drop = () => {
      if (side === 'client') { this.socket = null; this._retry(); }
      else this.sockets.delete(socket);
    };
    socket.on('close', drop);
    socket.on('error', drop);
  }

  _accept(line, socket, side) {
    let payload;
    try {
      payload = JSON.parse(line);
    } catch (_) {
      return;
    }
    const envelope = sanitize(payload);
    if (!envelope || envelope.from === this.selfId) return;

    if (envelope.kind === 'hello' || envelope.kind === 'presence') {
      const isNew = !this.peers.has(envelope.from);
      this._touch(envelope);
      if (this.role === 'broker') {
        this._relay(envelope, socket);
        // 新来的实例只能看到 broker，不会知道还有谁；把已知对端补发给它。
        if (isNew && socket && !socket.destroyed) {
          const announce = (peer) => socket.write(JSON.stringify({
            v: PROTOCOL_VERSION, id: newId(), from: peer.id, to: '*', kind: 'presence',
            name: peer.name, ts: Date.now(),
          }) + '\n');
          announce({ id: this.selfId, name: this.name });
          for (const peer of this.peers.values()) if (peer.id !== envelope.from) announce(peer);
        }
      }
      return;
    }
    if (envelope.kind === 'bye') {
      this.peers.delete(envelope.from);
      this.emit('peers', this.status.peers);
      return;
    }
    this._touch(envelope);
    if (envelope.to === '*' || envelope.to === this.selfId) this.emit('message', envelope);
    if (this.role === 'broker') this._relay(envelope, socket);
  }

  _touch(envelope) {
    const existed = this.peers.has(envelope.from);
    this.peers.set(envelope.from, {
      id: envelope.from,
      name: envelope.name || envelope.from.slice(0, 8),
      kind: envelope.kind,
      seenAt: Date.now(),
    });
    if (!existed) this.emit('peers', this.status.peers);
  }

  _relay(envelope, fromSocket) {
    const line = JSON.stringify(envelope) + '\n';
    for (const socket of this.sockets) {
      if (socket === fromSocket || socket.destroyed) continue;
      socket.write(line);
    }
  }

  _sendRaw(envelope) {
    const line = JSON.stringify(envelope) + '\n';
    try {
      if (this.role === 'broker') {
        for (const socket of this.sockets) if (!socket.destroyed) socket.write(line);
      } else if (this.socket && !this.socket.destroyed) {
        this.socket.write(line);
      }
    } catch (error) {
      this.emit('error', error);
    }
  }

  _heartbeat() {
    if (this.stopped) return;
    this._sendRaw({
      id: newId(), from: this.selfId, to: '*', kind: 'presence',
      name: this.name, ts: Date.now(),
    });
  }

  _sweep() {
    const cutoff = Date.now() - PEER_TTL_MS;
    let changed = false;
    for (const [id, peer] of this.peers) {
      if (peer.seenAt < cutoff) { this.peers.delete(id); changed = true; }
    }
    if (changed) this.emit('peers', this.status.peers);
  }
}

module.exports = { PetLink, PROTOCOL_VERSION, DEFAULT_PORT, ALLOWED_KINDS, sanitize };

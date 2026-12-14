// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Minimal Foxglove WebSocket client for foxglove_bridge 3.x.
//
// The bridge accepts only the `foxglove.sdk.v1` subprotocol (checked against
// 3.7.0); @foxglove/ws-protocol's client offers `foxglove.websocket.v1`,
// which the bridge refuses, so this speaks the protocol directly. It is
// small: JSON control messages plus one binary frame type for data.
//
// Reconnects by itself and restores subscriptions; control is never
// restored (the user takes it again).

import { parse } from '@foxglove/rosmsg';
import { MessageReader, MessageWriter } from '@foxglove/rosmsg2-serialization';

export const SUBPROTOCOL = 'foxglove.sdk.v1';
// Binary opcodes. Server -> client:
const OP_MESSAGE_DATA = 0x01;
const OP_SERVICE_RESPONSE = 0x03;
// Client -> server:
const OP_CLIENT_MESSAGE = 0x01;
const OP_SERVICE_REQUEST = 0x02;
const MAX_RETRY_MS = 5000;
const CALL_TIMEOUT_MS = 3000;

interface Service {
  id: number;
  name: string;
  writer: MessageWriter;
  reader: MessageReader;
}

interface ClientChannel {
  id: number;
  topic: string;
  schemaName: string;
  schema: string;
  writer: MessageWriter;
}

interface PendingCall {
  resolve: (msg: RosMessage) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Channel {
  id: number;
  topic: string;
  encoding: string; // 'cdr' or 'json'
  schemaName: string;
  schema: string;
}

export type LinkState = 'connecting' | 'connected' | 'disconnected';
// Decoded message, typed loosely: displays read the fields they know.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RosMessage = any;
export type MessageHandler = (msg: RosMessage, topic: string) => void;

export class BridgeClient {
  /** Called after the bridge announces services (each connect). */
  onServicesChanged?: () => void;
  onLinkState?: (state: LinkState) => void;

  private ws?: WebSocket;
  private retryMs = 500;
  private readonly channelsByTopic = new Map<string, Channel>();
  private readonly decoders = new Map<number, (data: Uint8Array) => RosMessage>();
  private readonly handlers = new Map<string, Set<MessageHandler>>();
  private readonly subIdByTopic = new Map<string, number>();
  private readonly topicBySubId = new Map<number, string>();
  private nextSubId = 1;
  private readonly textDecoder = new TextDecoder();
  private readonly textEncoder = new TextEncoder();
  private readonly warned = new Set<string>();
  private readonly services = new Map<string, Service>();
  private readonly pendingCalls = new Map<number, PendingCall>();
  private nextCallId = 1;
  private readonly clientChannels = new Map<number, ClientChannel>();
  private nextClientChannelId = 1;

  constructor(readonly url: string) {}

  start(): void {
    this.connect();
  }

  get state(): LinkState {
    if (this.ws?.readyState === WebSocket.OPEN) return 'connected';
    if (this.ws?.readyState === WebSocket.CONNECTING) return 'connecting';
    return 'disconnected';
  }

  /** True while the bridge advertises `topic` (it exists and is whitelisted). */
  hasTopic(topic: string): boolean {
    return this.channelsByTopic.has(topic);
  }

  /** Receive `topic`; returns the unsubscribe function. */
  subscribe(topic: string, handler: MessageHandler): () => void {
    let set = this.handlers.get(topic);
    if (!set) {
      set = new Set();
      this.handlers.set(topic, set);
    }
    set.add(handler);
    this.ensureSubscribed(topic);
    return () => {
      const s = this.handlers.get(topic);
      if (!s) return;
      s.delete(handler);
      if (s.size === 0) {
        this.handlers.delete(topic);
        this.dropSubscription(topic);
      }
    };
  }

  private connect(): void {
    this.onLinkState?.('connecting');
    const ws = new WebSocket(this.url, [SUBPROTOCOL]);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      this.retryMs = 500;
      if (this.clientChannels.size) this.advertiseClientChannels([...this.clientChannels.values()]);
      this.onLinkState?.('connected');
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') this.onJson(JSON.parse(ev.data));
      else this.onBinary(ev.data as ArrayBuffer);
    };
    ws.onclose = () => {
      // The server forgets our subscriptions; keep the handlers so they are
      // restored when the channels are advertised again.
      this.channelsByTopic.clear();
      this.decoders.clear();
      this.subIdByTopic.clear();
      this.topicBySubId.clear();
      this.services.clear();
      for (const [id, call] of this.pendingCalls) {
        clearTimeout(call.timer);
        call.reject(new Error('link lost'));
        this.pendingCalls.delete(id);
      }
      this.onLinkState?.('disconnected');
      setTimeout(() => this.connect(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private onJson(msg: any): void {
    switch (msg.op) {
      case 'advertise':
        for (const ch of msg.channels as Channel[]) this.addChannel(ch);
        break;
      case 'unadvertise':
        for (const id of msg.channelIds as number[]) this.removeChannel(id);
        break;
      case 'advertiseServices':
        for (const s of msg.services) this.addService(s);
        this.onServicesChanged?.();
        break;
      case 'unadvertiseServices':
        for (const [name, s] of this.services) {
          if ((msg.serviceIds as number[]).includes(s.id)) this.services.delete(name);
        }
        break;
      case 'serviceCallFailure': {
        const call = this.pendingCalls.get(msg.callId);
        if (call) {
          this.pendingCalls.delete(msg.callId);
          clearTimeout(call.timer);
          call.reject(new Error(msg.message ?? 'service call failed'));
        }
        break;
      }
      case 'status':
        console.info(`bridge status (${msg.level}): ${msg.message}`);
        break;
      default:
        break; // serverInfo, connectionGraphUpdate, ... not needed yet
    }
  }

  private addChannel(ch: Channel): void {
    let decode: ((data: Uint8Array) => RosMessage) | undefined;
    if (ch.encoding === 'cdr') {
      try {
        const reader = new MessageReader(parse(ch.schema, { ros2: true }));
        decode = (data) => reader.readMessage(data);
      } catch (e) {
        console.warn(`cannot parse schema ${ch.schemaName} for ${ch.topic}`, e);
        return;
      }
    } else if (ch.encoding === 'json') {
      decode = (data) => JSON.parse(this.textDecoder.decode(data));
    } else {
      return;
    }
    this.channelsByTopic.set(ch.topic, ch);
    this.decoders.set(ch.id, decode);
    if (this.handlers.has(ch.topic)) this.ensureSubscribed(ch.topic);
  }

  private removeChannel(id: number): void {
    for (const [topic, ch] of this.channelsByTopic) {
      if (ch.id !== id) continue;
      this.channelsByTopic.delete(topic);
      this.decoders.delete(id);
      const subId = this.subIdByTopic.get(topic);
      if (subId !== undefined) {
        this.subIdByTopic.delete(topic);
        this.topicBySubId.delete(subId);
      }
    }
  }

  private ensureSubscribed(topic: string): void {
    if (this.subIdByTopic.has(topic) || this.ws?.readyState !== WebSocket.OPEN) return;
    const ch = this.channelsByTopic.get(topic);
    if (!ch) return; // subscribed when the bridge advertises it
    const id = this.nextSubId++;
    this.subIdByTopic.set(topic, id);
    this.topicBySubId.set(id, topic);
    this.send({ op: 'subscribe', subscriptions: [{ id, channelId: ch.id }] });
  }

  private dropSubscription(topic: string): void {
    const id = this.subIdByTopic.get(topic);
    if (id === undefined) return;
    this.subIdByTopic.delete(topic);
    this.topicBySubId.delete(id);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.send({ op: 'unsubscribe', subscriptionIds: [id] });
    }
  }

  /** True while the bridge offers `name` (it exists and is whitelisted). */
  hasService(name: string): boolean {
    return this.services.has(name);
  }

  /** Call a ROS service through the bridge; rejects on failure or timeout. */
  callService(name: string, request: object, timeoutMs = CALL_TIMEOUT_MS): Promise<RosMessage> {
    const service = this.services.get(name);
    if (!service || this.ws?.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`${name} is not available`));
    }
    const callId = this.nextCallId++;
    const payload = service.writer.writeMessage(request);
    const encoding = this.textEncoder.encode('cdr');
    const frame = new Uint8Array(1 + 4 + 4 + 4 + encoding.length + payload.length);
    const view = new DataView(frame.buffer);
    view.setUint8(0, OP_SERVICE_REQUEST);
    view.setUint32(1, service.id, true);
    view.setUint32(5, callId, true);
    view.setUint32(9, encoding.length, true);
    frame.set(encoding, 13);
    frame.set(payload, 13 + encoding.length);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCalls.delete(callId);
        reject(new Error(`${name}: no answer in ${timeoutMs / 1000} s`));
      }, timeoutMs);
      this.pendingCalls.set(callId, { resolve, reject, timer });
      this.ws!.send(frame);
    });
  }

  /** Announce a topic this client publishes; kept across reconnects. */
  advertiseClientChannel(topic: string, schemaName: string, schema: string): number {
    const id = this.nextClientChannelId++;
    const channel = { id, topic, schemaName, schema, writer: new MessageWriter(parse(schema, { ros2: true })) };
    this.clientChannels.set(id, channel);
    if (this.ws?.readyState === WebSocket.OPEN) this.advertiseClientChannels([channel]);
    return id;
  }

  /** Publish on a client channel; false if the link is down. */
  publish(channelId: number, message: object): boolean {
    const channel = this.clientChannels.get(channelId);
    if (!channel || this.ws?.readyState !== WebSocket.OPEN) return false;
    const payload = channel.writer.writeMessage(message);
    const frame = new Uint8Array(5 + payload.length);
    new DataView(frame.buffer).setUint8(0, OP_CLIENT_MESSAGE);
    new DataView(frame.buffer).setUint32(1, channelId, true);
    frame.set(payload, 5);
    this.ws.send(frame);
    return true;
  }

  private advertiseClientChannels(channels: ClientChannel[]): void {
    this.send({
      op: 'advertise',
      channels: channels.map((c) => ({
        id: c.id, topic: c.topic, encoding: 'cdr', schemaName: c.schemaName,
        schema: c.schema, schemaEncoding: 'ros2msg',
      })),
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private addService(s: any): void {
    // foxglove_bridge 3.x: request/response objects; older: *Schema strings.
    const requestSchema: string | undefined = s.request?.schema ?? s.requestSchema;
    const responseSchema: string | undefined = s.response?.schema ?? s.responseSchema;
    if (requestSchema === undefined || responseSchema === undefined) return;
    try {
      this.services.set(s.name, {
        id: s.id,
        name: s.name,
        writer: new MessageWriter(parse(requestSchema, { ros2: true })),
        reader: new MessageReader(parse(responseSchema, { ros2: true })),
      });
    } catch (e) {
      console.warn(`cannot parse service ${s.name}`, e);
    }
  }

  private onServiceResponse(view: DataView, buf: ArrayBuffer): void {
    const serviceId = view.getUint32(1, true);
    const callId = view.getUint32(5, true);
    const encodingLength = view.getUint32(9, true);
    const call = this.pendingCalls.get(callId);
    if (!call) return;
    this.pendingCalls.delete(callId);
    clearTimeout(call.timer);
    const service = [...this.services.values()].find((s) => s.id === serviceId);
    if (!service) {
      call.reject(new Error('service went away'));
      return;
    }
    try {
      call.resolve(service.reader.readMessage(new Uint8Array(buf, 13 + encodingLength)));
    } catch (e) {
      call.reject(e as Error);
    }
  }

  private onBinary(buf: ArrayBuffer): void {
    const view = new DataView(buf);
    if (view.getUint8(0) === OP_SERVICE_RESPONSE) {
      this.onServiceResponse(view, buf);
      return;
    }
    if (view.getUint8(0) !== OP_MESSAGE_DATA) return;
    // op (1) + subscription id (4) + log time ns (8), then the message.
    const topic = this.topicBySubId.get(view.getUint32(1, true));
    if (topic === undefined) return;
    const ch = this.channelsByTopic.get(topic);
    const decode = ch && this.decoders.get(ch.id);
    const handlers = this.handlers.get(topic);
    if (!decode || !handlers) return;
    let msg: RosMessage;
    try {
      msg = decode(new Uint8Array(buf, 13));
    } catch (e) {
      if (!this.warned.has(topic)) {
        this.warned.add(topic);
        console.warn(`cannot decode ${topic}`, e);
      }
      return;
    }
    for (const h of handlers) h(msg, topic);
  }

  private send(msg: object): void {
    this.ws?.send(JSON.stringify(msg));
  }
}

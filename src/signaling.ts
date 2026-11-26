/** The example's signalling client: it talks to tools/signaling_server.js. */
export type Role = 'host' | 'viewer';

export type SignalingEvent =
  | { type: 'joined'; peers: Role[] }
  | { type: 'peer-joined'; role: Role }
  | { type: 'peer-left'; role: Role }
  | { type: 'signal'; data: unknown }
  | { type: 'error'; message: string }
  | { type: 'closed' };

export class Signaling {
  private socket: WebSocket | null = null;
  private listener: (event: SignalingEvent) => void = () => {};

  /** Connects, joins `room` as `role`, and resolves when the relay confirmed the join. */
  connect(url: string, room: string, role: Role, listener: (event: SignalingEvent) => void): Promise<Role[]> {
    this.listener = listener;
    return new Promise<Role[]>((resolve, reject) => {
      const socket = new WebSocket(url);
      this.socket = socket;
      let settled = false;
      const timer = setTimeout(() => fail(new Error(`The signalling relay did not answer (${url}).`)), 10_000);
      const fail = (error: Error) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(error);
        }
      };
      socket.onopen = () => socket.send(JSON.stringify({ type: 'join', room, role }));
      socket.onerror = () => fail(new Error(`Cannot reach the signalling relay at ${url}.`));
      socket.onmessage = message => {
        let event: SignalingEvent;
        try {
          event = JSON.parse(String(message.data)) as SignalingEvent;
        } catch {
          return;
        }
        if (event.type === 'joined' && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(event.peers);
        } else if (event.type === 'error' && !settled) {
          fail(new Error(event.message));
        } else {
          this.listener(event);
        }
      };
      socket.onclose = () => {
        fail(new Error('The signalling relay closed the connection.'));
        if (this.socket === socket) this.listener({ type: 'closed' });
      };
    });
  }

  /** Sends an offer, answer or ICE candidate to the other peer. */
  send(data: unknown): void {
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify({ type: 'signal', data }));
  }

  close(): void {
    const socket = this.socket;
    this.socket = null;
    this.listener = () => {};
    socket?.close();
  }
}

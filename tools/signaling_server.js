#!/usr/bin/env node
// A tiny WebRTC signalling relay for the example app (development only: no authentication, no TLS).
//
//   node tools/signaling_server.js [port]          (default 8787, listens on all interfaces)
//
// One host and one viewer per room. Messages are JSON:
//   client -> server  {type:'join', room, role:'host'|'viewer'}     server -> client  {type:'joined', peers:[role,...]}
//   client -> server  {type:'signal', data}                         server -> peer    {type:'signal', data}   (offer / answer / candidate)
//   server -> peer    {type:'peer-joined', role} / {type:'peer-left', role}
// Your app owns the real signalling in production; this only exists so two phones can find each other on a LAN.
const { WebSocketServer } = require('ws');

const port = Number(process.argv[2] || process.env.PORT || 8787);
const rooms = new Map(); // room -> { host?: WebSocket, viewer?: WebSocket }

function send(ws, message) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
}

function other(info) {
  const room = rooms.get(info.room);
  return room ? room[info.role === 'host' ? 'viewer' : 'host'] : undefined;
}

const wss = new WebSocketServer({ port, host: '0.0.0.0' });
wss.on('connection', ws => {
  const info = { room: null, role: null };
  ws.on('message', raw => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (message.type === 'join') {
      if (info.room || !message.room || (message.role !== 'host' && message.role !== 'viewer')) return;
      const room = rooms.get(message.room) ?? {};
      if (room[message.role]) {
        send(ws, { type: 'error', message: `The room already has a ${message.role}.` });
        return;
      }
      room[message.role] = ws;
      rooms.set(message.room, room);
      info.room = message.room;
      info.role = message.role;
      const peer = other(info);
      send(ws, { type: 'joined', peers: peer ? [message.role === 'host' ? 'viewer' : 'host'] : [] });
      send(peer, { type: 'peer-joined', role: message.role });
      console.log(`[${info.room}] ${info.role} joined`);
    } else if (message.type === 'signal' && info.room) {
      send(other(info), { type: 'signal', data: message.data });
    }
  });
  ws.on('close', () => {
    if (!info.room) return;
    const room = rooms.get(info.room);
    if (room && room[info.role] === ws) {
      delete room[info.role];
      send(room[info.role === 'host' ? 'viewer' : 'host'], { type: 'peer-left', role: info.role });
      if (!room.host && !room.viewer) rooms.delete(info.room);
      console.log(`[${info.room}] ${info.role} left`);
    }
  });
});
wss.on('listening', () => console.log(`Signalling relay on ws://0.0.0.0:${port}`));

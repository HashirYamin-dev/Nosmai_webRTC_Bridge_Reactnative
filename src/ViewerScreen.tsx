import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RTCIceCandidate, RTCPeerConnection, RTCSessionDescription, RTCView } from 'react-native-webrtc';

import { configHint, iceServers, type AppConfig } from './config';
import { NosmaiWebRTCBridge } from 'react-native-nosmai-webrtc-bridge';

import { debugLog } from './debugLog';
import { Signaling, type SignalingEvent } from './signaling';
import { StatsOverlay, type OverlayStats } from './StatsOverlay';
import { BigButton, colors, RoundButton } from './ui';

interface Props {
  config: AppConfig;
  room: string;
  onExit: () => void;
}

type Phase = 'connecting' | 'waitingForHost' | 'live' | 'stopping' | 'stopped' | 'failed';

const EMPTY: OverlayStats = { fps: 0, width: 0, height: 0, bitrateKbps: 0, connection: '' };

/** Joins the room, answers the broadcaster's offer and shows its filtered video. Viewers need no Nosmai license. */
export function ViewerScreen({ config, room: roomName, onExit }: Props) {
  const [phase, setPhase] = useState<Phase>('connecting');
  const [status, setStatus] = useState('Connecting…');
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [stats, setStats] = useState<OverlayStats>(EMPTY);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const sigRef = useRef<Signaling | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const phaseRef = useRef<Phase>('connecting');
  const endedByHost = useRef(false);
  const hasVideo = useRef(false);
  const last = useRef<{ frames: number; bytes: number; at: number } | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const alive = useRef(true);

  const changePhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    if (alive.current) setPhase(next);
  }, []);

  const log = useCallback((next: OverlayStats) => {
    debugLog(
      `viewer state=${phaseRef.current} endedByHost=${endedByHost.current} video=${hasVideo.current} ` +
        `fps=${next.fps.toFixed(0)} ${next.width}x${next.height} ${next.bitrateKbps.toFixed(0)}kbps connection=${next.connection || '-'}`,
    );
  }, []);

  const sample = useCallback(async () => {
    const pc = pcRef.current;
    if (!pc) return;
    let inbound: Record<string, number> | undefined;
    try {
      const report = await pc.getStats();
      report.forEach((entry: Record<string, unknown>) => {
        if (entry.type === 'inbound-rtp' && (entry.kind === 'video' || entry.mediaType === 'video')) inbound = entry as Record<string, number>;
      });
    } catch {
      inbound = undefined;
    }
    const now = Date.now();
    let fps = 0;
    let kbps = 0;
    if (inbound && last.current && now > last.current.at) {
      const seconds = (now - last.current.at) / 1000;
      fps = ((inbound.framesDecoded ?? 0) - last.current.frames) / seconds;
      kbps = (((inbound.bytesReceived ?? 0) - last.current.bytes) * 8) / 1000 / seconds;
    }
    last.current = inbound ? { frames: inbound.framesDecoded ?? 0, bytes: inbound.bytesReceived ?? 0, at: now } : null;
    const next: OverlayStats = {
      fps: Math.max(0, fps),
      width: inbound?.frameWidth ?? 0,
      height: inbound?.frameHeight ?? 0,
      bitrateKbps: Math.max(0, kbps),
      connection: pc.connectionState ?? '',
    };
    if (!alive.current) return;
    setStats(next);
    log(next);
  }, [log]);

  const closePeer = useCallback(() => {
    const pc = pcRef.current;
    pcRef.current = null;
    last.current = null;
    hasVideo.current = false;
    if (alive.current) setStreamUrl(null);
    pc?.close();
  }, []);

  const handle = useCallback(
    async (event: SignalingEvent) => {
      const sig = sigRef.current;
      if (!sig) return;
      if (event.type === 'peer-left' && event.role === 'host') {
        // The broadcaster left: the live is over.
        if (!endedByHost.current) {
          endedByHost.current = true;
          if (timer.current) clearInterval(timer.current);
          timer.current = null;
          closePeer();
          changePhase('stopped');
          setStatus('The broadcaster ended the live');
          log(EMPTY);
        }
      } else if (event.type === 'peer-joined' && event.role === 'host') {
        endedByHost.current = false;
        changePhase('waitingForHost');
        setStatus('Broadcaster joined — connecting…');
      } else if (event.type === 'signal') {
        const data = event.data as { kind?: string; sdp?: unknown; candidate?: unknown };
        if (data.kind === 'offer') {
          // A (new) broadcaster is offering: forget a previous end and make sure the stats keep running.
          endedByHost.current = false;
          timer.current ??= setInterval(() => void sample(), 1000);
          closePeer();
          const pc = new RTCPeerConnection({ iceServers });
          pcRef.current = pc;
          pc.addEventListener('icecandidate', (e: { candidate?: { toJSON(): unknown } | null }) => {
            if (e.candidate) sig.send({ kind: 'candidate', candidate: e.candidate.toJSON() });
          });
          pc.addEventListener('track', e => {
            if (e.track?.kind !== 'video' || !e.streams?.[0]) return;
            hasVideo.current = true;
            setStreamUrl(e.streams[0].toURL());
            changePhase('live');
            setStatus(`Watching ${roomName}`);
          });
          pc.addEventListener('connectionstatechange', () => {
            if (pcRef.current === pc && pc.connectionState === 'failed') {
              changePhase('failed');
              setStatus('The connection failed');
            }
          });
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp as never));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          sig.send({ kind: 'answer', sdp: answer });
        } else if (data.kind === 'candidate' && data.candidate && pcRef.current) {
          await pcRef.current.addIceCandidate(new RTCIceCandidate(data.candidate as never));
        }
      } else if (event.type === 'closed' && alive.current && phaseRef.current !== 'stopped' && phaseRef.current !== 'stopping') {
        changePhase('failed');
        setStatus('The signalling connection closed');
      }
    },
    [changePhase, closePeer, log, roomName, sample],
  );

  const leave = useCallback(async () => {
    if (leaving) return;
    setLeaving(true);
    changePhase('stopping');
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    closePeer();
    sigRef.current?.close();
    sigRef.current = null;
    changePhase('stopped');
    log(EMPTY);
    onExit();
  }, [changePhase, closePeer, leaving, log, onExit]);

  useEffect(() => {
    alive.current = true;
    void NosmaiWebRTCBridge.keepScreenOn(true);
    (async () => {
      const hint = configHint(config);
      if (hint) {
        changePhase('failed');
        setStatus(hint);
        return;
      }
      try {
        const sig = new Signaling();
        sigRef.current = sig;
        setStatus(`Joining ${roomName}…`);
        // Messages are handled one at a time: the offer must be applied before the candidates behind it.
        const peers = await sig.connect(config.signalingUrl, roomName, 'viewer', event => {
          queue.current = queue.current.then(() => handle(event)).catch(e => debugLog(`viewer signal error: ${String(e)}`));
        });
        if (!alive.current) return;
        changePhase('waitingForHost');
        setStatus(peers.includes('host') ? 'Broadcaster is here — connecting…' : 'Connected — waiting for the broadcaster');
        timer.current = setInterval(() => void sample(), 1000);
      } catch (e) {
        if (!alive.current) return;
        changePhase('failed');
        setStatus(`Failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    })();
    return () => {
      alive.current = false;
      void NosmaiWebRTCBridge.keepScreenOn(false);
      if (timer.current) clearInterval(timer.current);
      pcRef.current?.close();
      sigRef.current?.close();
    };
    // Joins once per screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      void leave();
      return true;
    });
    return () => subscription.remove();
  }, [leave]);

  const active = phase === 'waitingForHost' || phase === 'live';
  return (
    <View style={styles.root}>
      {streamUrl && !leaving ? <RTCView streamURL={streamUrl} style={StyleSheet.absoluteFill} objectFit="contain" /> : null}
      <SafeAreaView style={StyleSheet.absoluteFill} pointerEvents="box-none">
        <View style={styles.topRow} pointerEvents="box-none">
          <RoundButton label="‹" onPress={leave} />
          <View style={styles.stateChip}>
            <Text style={styles.stateText}>{phase}</Text>
          </View>
          <View style={styles.spacer} />
        </View>
        {active ? (
          <View style={styles.stats} pointerEvents="none">
            <StatsOverlay stats={stats} host={false} />
          </View>
        ) : null}
        <View style={styles.spacer} pointerEvents="none" />
        <Text style={styles.status}>{status}</Text>
        <View style={styles.bottom}>
          <BigButton label="Leave" color={colors.red} disabled={leaving} onPress={leave} />
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 8 },
  spacer: { flex: 1 },
  stateChip: { backgroundColor: colors.card, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 },
  stateText: { color: '#fff', fontSize: 12 },
  stats: { paddingHorizontal: 8, alignSelf: 'flex-start' },
  status: { color: '#fff', fontSize: 12, padding: 12 },
  bottom: { paddingHorizontal: 16, paddingBottom: 12 },
});

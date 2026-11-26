import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RTCIceCandidate, RTCPeerConnection, RTCSessionDescription, type MediaStream } from 'react-native-webrtc';
import { NosmaiCameraView, NosmaiWebRTCBridge, type NosmaiFilter } from 'react-native-nosmai-webrtc-bridge';

import { configHint, iceServers, type AppConfig } from './config';
import { debugLog } from './debugLog';
import { Signaling, type SignalingEvent } from './signaling';
import { StatsOverlay, type OverlayStats } from './StatsOverlay';
import { BigButton, colors, RoundButton } from './ui';

interface Props {
  config: AppConfig;
  room: string;
  onExit: () => void;
  /** Test automation: go live as soon as the preview is ready. */
  autoStart?: boolean;
  /** Test automation: stop this many seconds after going live (0 or omitted: never). */
  autoStopAfter?: number;
}

type Phase = 'idle' | 'connecting' | 'waiting' | 'live' | 'stopping' | 'stopped' | 'failed';

const NONE = 'none';
const EMPTY: OverlayStats = { fps: 0, width: 0, height: 0, bitrateKbps: 0, connection: '' };

/**
 * Full 9:16 Nosmai preview; Start Live sends exactly that processed video over a WebRTC peer connection to the viewer. Nosmai
 * owns the camera the whole time; the bridge only turns its frames into a WebRTC track.
 */
export function HostScreen({ config, room: roomName, onExit, autoStart, autoStopAfter }: Props) {
  const [nosmaiReady, setNosmaiReady] = useState(false);
  const [previewMounted, setPreviewMounted] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);
  const [status, setStatus] = useState('Starting…');
  const [phase, setPhase] = useState<Phase>('idle');
  const [showStats, setShowStats] = useState(true);
  // true: the host's preview looks like what viewers get; false (Nosmai's default) flips it left-right. Preview only.
  const [mirror, setMirror] = useState(true);
  const [filters, setFilters] = useState<NosmaiFilter[]>([]);
  const [activeFilter, setActiveFilter] = useState(NONE);
  const [applying, setApplying] = useState(false);
  const [starting, setStarting] = useState(false);
  const [closing, setClosing] = useState(false);
  const [stats, setStats] = useState<OverlayStats>(EMPTY);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const sigRef = useRef<Signaling | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastBytes = useRef<{ bytes: number; at: number } | null>(null);
  const active_ = useRef(false);
  const statsTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoStarted = useRef(false);
  const phaseRef = useRef<Phase>('idle');
  const alive = useRef(true);
  const effects = NosmaiWebRTCBridge.effects;

  const changePhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    if (alive.current) setPhase(next);
  }, []);

  // Permissions, then Nosmai (the share context is registered inside initialize, before Nosmai starts).
  useEffect(() => {
    alive.current = true;
    (async () => {
      try {
        const permissions = await NosmaiWebRTCBridge.requestPermissions({ microphone: false });
        if (!permissions.camera) throw new Error('Camera permission is required to host.');
        await NosmaiWebRTCBridge.initialize({
          androidLicenseKey: config.nosmaiLicenseKey,
          iosLicenseKey: config.nosmaiIosLicenseKey,
        });
        if (!alive.current) return;
        setNosmaiReady(true);
        setStatus('Opening camera…');
      } catch (e) {
        if (alive.current) setFatal(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive.current = false;
    };
  }, [config.nosmaiLicenseKey, config.nosmaiIosLicenseKey]);

  // Nosmai requires the preview to be mounted before processing starts.
  useEffect(() => {
    if (!nosmaiReady || !previewMounted) return;
    // The native view can lag behind the React layout on a cold start ("Mount NosmaiCameraView before starting"): retry briefly.
    let cancelled = false;
    (async () => {
      for (let attempt = 1; attempt <= 8 && !cancelled; attempt += 1) {
        try {
          await effects.startProcessing();
          return;
        } catch (e) {
          if (attempt === 8 || !alive.current) {
            if (alive.current) setStatus(`Camera error: ${e instanceof Error ? e.message : String(e)}`);
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 400));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [nosmaiReady, previewMounted, effects]);

  const loadFilters = useCallback(async () => {
    const found: NosmaiFilter[] = [];
    try {
      found.push(...(await effects.getLocalFilters()));
    } catch (e) {
      console.warn('[NosmaiWebRTCExample] local filters', e);
    }
    try {
      found.push(...(await effects.getCloudFilters({ page: 1, limit: 30 })).filters);
    } catch (e) {
      console.warn('[NosmaiWebRTCExample] cloud filters', e);
    }
    if (alive.current) setFilters(found);
  }, [effects]);

  const onCameraReady = useCallback(() => {
    // Nosmai calls this again after every camera switch; only the first one matters here.
    if (cameraReady) return;
    setCameraReady(true);
    setStatus('Preview ready');
    void loadFilters();
  }, [cameraReady, loadFilters]);

  const applyFilter = async (filter: NosmaiFilter | null) => {
    if (applying || !cameraReady) return;
    setApplying(true);
    try {
      if (filter == null) {
        await effects.clearAll();
        setActiveFilter(NONE);
        setStatus('Filters cleared');
      } else {
        let path = filter.path;
        if (filter.location === 'cloud' && (!filter.isDownloaded || !path)) {
          setStatus(`Downloading ${filter.displayName}…`);
          path = (await effects.downloadCloudFilter(filter)).path;
        }
        if (!path) throw new Error('No local .nosmai path');
        if (!(await effects.applyEffect(path))) throw new Error('Nosmai rejected the package');
        setActiveFilter(filter.id);
        setStatus(`Applied ${filter.displayName}`);
      }
    } catch (e) {
      setStatus(`Filter failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (alive.current) setApplying(false);
    }
  };

  const sample = useCallback(async () => {
    const pc = pcRef.current;
    if (!pc) return;
    const native = await NosmaiWebRTCBridge.stats();
    let out: Record<string, number> | undefined;
    try {
      const report = await pc.getStats();
      report.forEach((entry: Record<string, unknown>) => {
        if (entry.type === 'outbound-rtp' && (entry.kind === 'video' || entry.mediaType === 'video')) out = entry as Record<string, number>;
      });
    } catch {
      out = undefined;
    }
    const now = Date.now();
    let kbps = 0;
    if (out?.bytesSent != null) {
      if (lastBytes.current && now > lastBytes.current.at) {
        kbps = ((out.bytesSent - lastBytes.current.bytes) * 8) / (now - lastBytes.current.at);
      }
      lastBytes.current = { bytes: out.bytesSent, at: now };
    }
    const next: OverlayStats = {
      nosmaiFps: native.nosmaiFps,
      sendFps: native.sendFps,
      fps: out?.framesPerSecond ?? 0,
      width: out?.frameWidth ?? native.width,
      height: out?.frameHeight ?? native.height,
      bitrateKbps: Math.max(0, kbps),
      framesSent: native.framesSent,
      framesDropped: native.framesDropped,
      transport: native.transport,
      note: native.lastError,
      connection: pc.connectionState ?? '',
    };
    if (!alive.current) return;
    setStats(next);
    debugLog(
      `host state=${phaseRef.current} preview=${next.nosmaiFps?.toFixed(1)} send=${next.sendFps?.toFixed(1)} webrtc=${next.fps.toFixed(0)}fps ` +
        `${next.width}x${next.height} ${next.bitrateKbps.toFixed(0)}kbps sent=${next.framesSent} drop=${next.framesDropped} ` +
        `path=${next.transport || '-'} connection=${next.connection}`,
    );
  }, []);

  const closePeer = useCallback(() => {
    const pc = pcRef.current;
    pcRef.current = null;
    lastBytes.current = null;
    if (pc) {
      pc.close();
    }
  }, []);

  /** (Re)creates the peer connection with Nosmai's stream and sends an offer to the viewer. */
  const offerToViewer = useCallback(async () => {
    const stream = streamRef.current;
    const sig = sigRef.current;
    if (!stream || !sig) return;
    closePeer();
    const pc = new RTCPeerConnection({ iceServers });
    pcRef.current = pc;
    stream.getTracks().forEach(track => pc.addTrack(track, stream));
    pc.addEventListener('icecandidate', (event: { candidate?: { toJSON(): unknown } | null }) => {
      if (event.candidate) sig.send({ kind: 'candidate', candidate: event.candidate.toJSON() });
    });
    pc.addEventListener('connectionstatechange', () => {
      if (pcRef.current !== pc) return;
      if (pc.connectionState === 'connected') {
        changePhase('live');
        setStatus(`LIVE in ${roomName}`);
      } else if (pc.connectionState === 'failed') {
        changePhase('waiting');
        setStatus('The viewer connection failed; waiting for a viewer');
      }
    });
    const offer = await pc.createOffer({});
    await pc.setLocalDescription(offer);
    sig.send({ kind: 'offer', sdp: offer });
    setStatus('Offer sent to the viewer…');
  }, [changePhase, closePeer, roomName]);

  const onSignal = useCallback(
    async (event: SignalingEvent) => {
      if (event.type === 'peer-joined' && event.role === 'viewer') {
        await offerToViewer();
      } else if (event.type === 'peer-left' && event.role === 'viewer') {
        closePeer();
        if (phaseRef.current === 'live') {
          changePhase('waiting');
          setStatus('The viewer left; waiting for a viewer');
        }
      } else if (event.type === 'signal') {
        const data = event.data as { kind?: string; sdp?: unknown; candidate?: unknown };
        const pc = pcRef.current;
        if (!pc) return;
        if (data.kind === 'answer') await pc.setRemoteDescription(new RTCSessionDescription(data.sdp as never));
        else if (data.kind === 'candidate' && data.candidate) await pc.addIceCandidate(new RTCIceCandidate(data.candidate as never));
      } else if (event.type === 'closed' && active_.current) {
        changePhase('failed');
        setStatus('The signalling connection closed');
      }
    },
    [changePhase, closePeer, offerToViewer],
  );

  const stopLive = useCallback(async () => {
    if (!active_.current) return;
    active_.current = false;
    changePhase('stopping');
    setStatus('Stopping…');
    if (statsTimer.current) clearInterval(statsTimer.current);
    statsTimer.current = null;
    if (autoStopTimer.current) clearTimeout(autoStopTimer.current);
    autoStopTimer.current = null;
    try {
      // Stop producing before closing the peer connection.
      await NosmaiWebRTCBridge.stopStreaming();
    } catch (e) {
      debugLog(`stopStreaming failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    streamRef.current = null;
    closePeer();
    sigRef.current?.close();
    sigRef.current = null;
    void NosmaiWebRTCBridge.keepScreenOn(false);
    changePhase('stopped');
    debugLog('host state=stopped');
    if (alive.current) setStatus('Live ended');
  }, [changePhase, closePeer]);

  const startLive = async () => {
    const hint = configHint(config);
    if (hint) {
      setStatus(hint);
      return;
    }
    setStarting(true);
    active_.current = true;
    void NosmaiWebRTCBridge.keepScreenOn(true);
    changePhase('connecting');
    setStatus('Preparing…');
    try {
      streamRef.current = await NosmaiWebRTCBridge.createVideoStream();
      const sig = new Signaling();
      sigRef.current = sig;
      setStatus(`Joining ${roomName}…`);
      const peers = await sig.connect(config.signalingUrl, roomName, 'host', event => void onSignal(event));
      changePhase('waiting');
      setStatus(`Waiting for a viewer in ${roomName}…`);
      statsTimer.current = setInterval(() => void sample(), 1000);
      if (peers.includes('viewer')) await offerToViewer();
      if (autoStopAfter) {
        // The countdown starts when the viewer is connected, so a late viewer still sees a full live.
        const wait = setInterval(() => {
          if (phaseRef.current === 'live') {
            clearInterval(wait);
            autoStopTimer.current = setTimeout(() => {
              debugLog('host auto-stop');
              void stopLive();
            }, autoStopAfter * 1000);
          }
        }, 500);
      }
    } catch (e) {
      active_.current = false;
      await NosmaiWebRTCBridge.stopStreaming().catch(() => {});
      streamRef.current = null;
      closePeer();
      sigRef.current?.close();
      sigRef.current = null;
      if (statsTimer.current) clearInterval(statsTimer.current);
      changePhase('failed');
      if (alive.current) setStatus(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (alive.current) setStarting(false);
    }
  };

  const toggleLive = async () => {
    if (active_.current) await stopLive();
    else await startLive();
  };

  useEffect(() => {
    if (!autoStart || !cameraReady || autoStarted.current) return;
    autoStarted.current = true;
    debugLog('host auto-start');
    void startLive();
    // Runs once when the preview becomes ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, cameraReady]);

  const exit = useCallback(async () => {
    if (closing) return;
    setClosing(true);
    try {
      await stopLive();
      if (NosmaiWebRTCBridge.isInitialized) await effects.stopProcessing();
    } catch {
      /* Leaving anyway. */
    }
    onExit();
  }, [closing, effects, onExit, stopLive]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      void exit();
      return true;
    });
    return () => subscription.remove();
  }, [exit]);

  useEffect(
    () => () => {
      if (statsTimer.current) clearInterval(statsTimer.current);
      if (autoStopTimer.current) clearTimeout(autoStopTimer.current);
      void NosmaiWebRTCBridge.stopStreaming().catch(() => {});
      void NosmaiWebRTCBridge.keepScreenOn(false);
      pcRef.current?.close();
      sigRef.current?.close();
    },
    [],
  );

  const isLive = phase === 'live';
  const active = phase === 'connecting' || phase === 'waiting' || phase === 'live';
  const busy = starting || phase === 'stopping';

  return (
    <View style={styles.root}>
      {fatal != null ? (
        <View style={styles.center}>
          <Text style={styles.message}>{fatal}</Text>
        </View>
      ) : nosmaiReady ? (
        // The whole 9:16 frame, exactly what viewers receive. Filling a taller screen would crop the sides.
        <View style={styles.previewBox}>
          <View style={styles.frame916}>
            <NosmaiCameraView
              style={StyleSheet.absoluteFill}
              cameraPosition="front"
              mirror={mirror}
              onLayout={() => setPreviewMounted(true)}
              onReady={onCameraReady}
              onError={e => setStatus(`Camera error: ${e.message}`)}
            />
          </View>
        </View>
      ) : (
        <View style={styles.center}>
          <ActivityIndicator color="#fff" />
        </View>
      )}

      <SafeAreaView style={StyleSheet.absoluteFill} pointerEvents="box-none">
        <View style={styles.topRow} pointerEvents="box-none">
          <RoundButton label="‹" onPress={exit} />
          {isLive ? (
            <View style={styles.liveChip}>
              <Text style={styles.liveText}>LIVE</Text>
            </View>
          ) : null}
          <View style={styles.spacer} />
          <RoundButton label="🪞" active={mirror} onPress={() => setMirror(v => !v)} />
          <RoundButton label="📊" active={showStats} onPress={() => setShowStats(v => !v)} />
          <RoundButton label="🔄" onPress={() => void effects.switchCamera().catch(() => {})} />
        </View>
        {showStats && active ? (
          <View style={styles.stats} pointerEvents="none">
            <StatsOverlay stats={stats} host />
          </View>
        ) : null}
        <View style={styles.spacer} pointerEvents="none" />
        {nosmaiReady && cameraReady ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            <Chip label="None" selected={activeFilter === NONE} onPress={() => void applyFilter(null)} />
            {filters.map(filter => (
              <Chip
                key={filter.id}
                label={filter.displayName || filter.name}
                selected={activeFilter === filter.id}
                onPress={() => void applyFilter(filter)}
              />
            ))}
          </ScrollView>
        ) : null}
        <Text style={styles.status}>{status}</Text>
        <View style={styles.bottom}>
          <BigButton
            label={active ? 'Stop Live' : 'Start Live'}
            color={active ? colors.red : colors.blue}
            disabled={busy || closing || !cameraReady}
            onPress={toggleLive}
          />
        </View>
      </SafeAreaView>
    </View>
  );
}

function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, selected && styles.chipSelected]}>
      <Text style={styles.chipText}>{selected ? `✓ ${label}` : label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  center: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', padding: 24 },
  message: { color: '#fff', textAlign: 'center' },
  previewBox: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  frame916: { width: '100%', aspectRatio: 9 / 16 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, paddingTop: 4 },
  spacer: { flex: 1 },
  liveChip: { backgroundColor: colors.red, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  liveText: { color: '#fff', fontWeight: 'bold', fontSize: 12 },
  stats: { paddingHorizontal: 8, paddingTop: 8, alignSelf: 'flex-start' },
  chips: { paddingHorizontal: 8, gap: 8, paddingBottom: 8 },
  chip: { backgroundColor: colors.card, borderRadius: 8, paddingHorizontal: 14, height: 36, justifyContent: 'center' },
  chipSelected: { backgroundColor: 'rgba(45,140,255,0.55)' },
  chipText: { color: '#fff', fontSize: 13 },
  status: { color: '#fff', fontSize: 12, paddingHorizontal: 12, paddingBottom: 8 },
  bottom: { paddingHorizontal: 16, paddingBottom: 12 },
});

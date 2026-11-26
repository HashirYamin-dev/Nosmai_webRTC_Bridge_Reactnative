import localConfig from '../config/local.json';

/**
 * Build-time configuration of this example (config/local.json, git-ignored).
 *
 * The example signals through a small relay you run on your machine (`npm run signaling`); set SIGNALING_URL to its address as the
 * phones see it, for example ws://192.168.1.20:8787. Real apps bring their own signalling.
 */
export interface AppConfig {
  /** Nosmai key for Android (bound to the application id). */
  nosmaiLicenseKey: string;
  /** Nosmai key for iOS (bound to the bundle identifier). Empty: the Android key is used. */
  nosmaiIosLicenseKey: string;
  signalingUrl: string;
  room: string;
  /** Test automation: open the `host` or `viewer` screen at launch. Empty: show the home screen. */
  autoRole: '' | 'host' | 'viewer';
  /** Test automation: host goes live as soon as the preview is ready. */
  autoStart: boolean;
  /** Test automation: the host stops itself this many seconds after going live (0: never). */
  autoStopAfter: number;
}

type Raw = Record<string, string | undefined>;

export function configFrom(raw: Raw): AppConfig {
  return {
    nosmaiLicenseKey: raw.NOSMAI_LICENSE_KEY ?? '',
    nosmaiIosLicenseKey: raw.NOSMAI_IOS_LICENSE_KEY || raw.NOSMAI_LICENSE_KEY || '',
    signalingUrl: (raw.SIGNALING_URL ?? '').trim(),
    room: raw.ROOM || 'nosmai-live',
    autoRole: raw.AUTO_ROLE === 'host' || raw.AUTO_ROLE === 'viewer' ? raw.AUTO_ROLE : '',
    autoStart: raw.AUTO_START === '1',
    autoStopAfter: Number(raw.AUTO_STOP_AFTER) > 0 ? Number(raw.AUTO_STOP_AFTER) : 0,
  };
}

export const appConfig: AppConfig = configFrom(localConfig as Raw);

/** A hint when the config cannot work, else null. */
export function configHint(config: AppConfig): string | null {
  if (!config.signalingUrl) return 'SIGNALING_URL is not set in config/local.json (run npm run signaling and use its address).';
  if (!/^wss?:\/\//.test(config.signalingUrl)) return 'SIGNALING_URL must start with ws:// or wss://.';
  return null;
}

/** STUN is enough on a LAN or behind simple NATs; add TURN servers for restrictive networks. */
export const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];

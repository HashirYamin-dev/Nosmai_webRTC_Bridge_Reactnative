import { configFrom, configHint } from '../src/config';
import { statsLines } from '../src/StatsOverlay';

test('maps config keys and falls back to the Android Nosmai key on iOS', () => {
  const config = configFrom({ NOSMAI_LICENSE_KEY: 'a', ROOM: '' });
  expect(config.nosmaiIosLicenseKey).toBe('a');
  expect(config.room).toBe('nosmai-live');
  expect(configFrom({ NOSMAI_LICENSE_KEY: 'a', NOSMAI_IOS_LICENSE_KEY: 'i' }).nosmaiIosLicenseKey).toBe('i');
  expect(configFrom({ AUTO_ROLE: 'host', AUTO_START: '1', AUTO_STOP_AFTER: '20' })).toMatchObject({ autoRole: 'host', autoStart: true, autoStopAfter: 20 });
  expect(configFrom({ AUTO_ROLE: 'nope' }).autoRole).toBe('');
});

test('explains a missing or malformed signalling URL', () => {
  expect(configHint(configFrom({}))).toContain('SIGNALING_URL');
  expect(configHint(configFrom({ SIGNALING_URL: 'http://x' }))).toContain('ws://');
  expect(configHint(configFrom({ SIGNALING_URL: 'ws://192.168.1.2:8787' }))).toBeNull();
});

test('stats overlay lines for host and viewer', () => {
  const base = { fps: 29, width: 720, height: 1280, bitrateKbps: 1800, connection: 'connected' };
  const host = statsLines({ ...base, nosmaiFps: 30.1, sendFps: 29.7, transport: 'pixelbuffer', framesSent: 5, framesDropped: 1 }, true);
  expect(host.headline).toContain('30.1');
  expect(host.lines.join('\n')).toContain('1800 kbps');
  const viewer = statsLines(base, false);
  expect(viewer.headline).toBe('fps 29');
  expect(viewer.lines.join('\n')).toContain('connection connected');
});

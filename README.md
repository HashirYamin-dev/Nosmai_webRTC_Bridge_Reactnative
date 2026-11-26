# Nosmai × WebRTC for React Native

Send **Nosmai** beauty filters, AR effects and virtual backgrounds over a plain **WebRTC** peer connection from a React Native app.
Nosmai processes the camera on the GPU; this bridge hands the processed frames to `react-native-webrtc` as a video track, and you add it
to your own `RTCPeerConnection`. Android and iOS.

- **`packages/react-native-nosmai-webrtc-bridge`**: the bridge. Its [README](packages/react-native-nosmai-webrtc-bridge/README.md) is the API reference.
- **Root app**: an example app (Home, Host, Viewer) that uses it, plus a tiny signalling relay (`tools/signaling_server.js`).

It uses the same model as the other Nosmai bridges: **Nosmai owns the camera and the on-screen preview; your app owns the peer connection,
signalling, STUN/TURN and audio. The bridge only exposes Nosmai's output to WebRTC as a video track.** Frames never cross into JavaScript.

## How it works

```
Camera ─► Nosmai (beauty / filter / AR, GPU) ─┬─► NosmaiCameraView        (what the host sees)
                                              └─► Bridge (native) ─► WebRTC video track
                                                    Android: GL texture in a shared EGL group (no copy)
                                                    iOS:     IOSurface-backed CVPixelBuffer
                                                           ▼
                       your RTCPeerConnection.addTrack(track) ─► (your signalling) ─► viewer (RTCView)
```

The bridge plugs into `react-native-webrtc` through the public entry points it provides for other native modules (Android
`WebRTCModule.createVideoTrack`, iOS `WebRTCModule.peerConnectionFactory` and `localTracks`).

## Requirements

| | |
|---|---|
| React Native | 0.81+ (tested on 0.81.5, new architecture on) |
| Packages | `react-native-webrtc` ^155, `@nosmai/react-native-effects-sdk` ^2.0.1 |
| Android | minSdk 24, JDK 17, Android SDK 36. The example builds `arm64-v8a` only (`reactNativeArchitectures` in `android/gradle.properties`) |
| iOS | iOS 15.1+, a recent Xcode, CocoaPods, a real iPhone (`JitsiWebRTC` 155 comes with `react-native-webrtc`) |
| Accounts | A **Nosmai license key** (bound to the app id). No WebRTC account is needed: any signalling works, the example ships a relay |

Expo Go is not supported (custom native code).

## Quick start (example app)

```bash
npm install

# 1. Nosmai Android SDK (proprietary, git-ignored)
tools/fetch-nosmai-android.sh

# 2. Configuration (git-ignored)
cp config/local.example.json config/local.json     # NOSMAI_LICENSE_KEY, NOSMAI_IOS_LICENSE_KEY, SIGNALING_URL

# 3. The signalling relay, on your computer (development only, no authentication)
npm run signaling                                   # ws://0.0.0.0:8787

# 4a. Android: build with an app id your Nosmai key was issued for, install, run
cd android && ./gradlew :app:assembleDebug -PNOSMAI_APP_ID=your.licensed.app.id && cd ..
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb reverse tcp:8081 tcp:8081 && adb reverse tcp:8787 tcp:8787 && npm start     # and SIGNALING_URL=ws://localhost:8787

# 4b. iOS (a real iPhone; the Nosmai iOS key and a signing team are needed)
cd ios && pod install && cd ..
DEVELOPMENT_TEAM=YOUR_TEAM_ID BUNDLE_ID=your.licensed.bundle.id tools/ios_build.sh <device-udid>
```

On the Home screen open **Host** on one phone (grant camera, pick a filter, **Start Live**) and **Viewer** on another, in the same room.
The host shows *waiting* until a viewer joins, then *live*.

### Configuration (`config/local.json`)

| Key | Meaning |
|---|---|
| `NOSMAI_LICENSE_KEY` | Nosmai key for Android, bound to the Android application id |
| `NOSMAI_IOS_LICENSE_KEY` | Nosmai key for iOS, bound to the iOS bundle identifier (falls back to the Android key if empty) |
| `SIGNALING_URL` | The relay as the phones see it: `ws://<your computer's LAN IP>:8787` (both phones on the same Wi-Fi), or `ws://localhost:8787` on Android with `adb reverse tcp:8787 tcp:8787` |
| `ROOM` | The room both phones join (one host and one viewer per room) |
| `AUTO_ROLE`, `AUTO_START`, `AUTO_STOP_AFTER` | Test automation only: open `host` / `viewer` at launch, go live automatically (`"1"`), and stop the host N seconds after going live |

The relay is for development. In a real app use your own signalling, add TURN servers to `iceServers` for restrictive networks, and
secure the connection (`wss://`).

## App ids, keys and secrets

- **The example app ids are placeholders** (Android `applicationId` and iOS bundle identifier are both `com.example.nosmaiwebrtcbridge`).
  **Nosmai license keys are bound to the app id**, so build with the id your key was issued for:
  `./gradlew :app:assembleDebug -PNOSMAI_APP_ID=your.licensed.id` (read only from that Gradle property), and on iOS
  `BUNDLE_ID=your.licensed.bundle.id` plus `DEVELOPMENT_TEAM` for `tools/ios_build.sh` (it overrides the bundle identifier on the `xcodebuild`
  command line). `PKG=your.licensed.id` does the same for `tools/two_phone_test.sh`.
- **Nothing secret is committed.** `config/local.json` and `android/app/libs/*.aar` are git-ignored.
- Keys placed in a built app (for example in a bundled JS bundle) are readable from it (`ios/build` is git-ignored for that reason).

## Repository layout

| Path | What |
|---|---|
| `packages/react-native-nosmai-webrtc-bridge/src` | TypeScript API: `initialize`, `createVideoTrack`, `createVideoStream`, `stopStreaming`, stats |
| `packages/react-native-nosmai-webrtc-bridge/android` | Kotlin/Java: Nosmai texture pump, capturer and capture controller, RN module |
| `packages/react-native-nosmai-webrtc-bridge/ios` | Objective-C: frame pump, Nosmai frame tap, RN module |
| `packages/react-native-nosmai-webrtc-bridge/NATIVE_CONTRACT.md` | The native module contract |
| `App.tsx`, `src/` | Example app (Home, Host, Viewer, signalling client) |
| `__tests__/`, `packages/.../__tests__/` | Jest tests |
| `tools/` | `signaling_server.js`, `fetch-nosmai-android.sh`, `two_phone_test.sh`, `ios_build.sh`, `mirror_check.py` |
| `android/`, `ios/` | The example app's native projects |

## Testing

```bash
npx tsc --noEmit                    # types
npx jest                            # 13 tests: license flow, track creation against fakes, config, stats overlay

npm start                                                                   # Metro, for a debug build
PKG=your.licensed.id tools/two_phone_test.sh HOST_SERIAL VIEWER_SERIAL      # Android: host waits → viewer joins → live → host stops → repeat
tools/mirror_check.py host.png viewer.png                                   # is the host preview flipped against the stream?

# iOS: bake a role into the bundle (AUTO_ROLE / AUTO_START / AUTO_STOP_AFTER), install, and read the native log
DEVELOPMENT_TEAM=... BUNDLE_ID=... tools/ios_build.sh <host-udid> host 1 60      # goes live once a viewer joins, stops itself 60 s later
DEVELOPMENT_TEAM=... BUNDLE_ID=... tools/ios_build.sh <viewer-udid> viewer
xcrun devicectl device process launch --device <udid> --console --terminate-existing YOUR.BUNDLE.ID
```

The example logs `host state=… preview=… send=… webrtc=…fps` and `viewer state=… fps=…` once per second (to the native log on iOS, where
JavaScript logs are not visible with `devicectl`).

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `license_rejected` | The Nosmai key is not for this app id: build with the id of the key |
| Remote video is black (Android) | The share context was registered too late. Use `NosmaiWebRTCBridge.initialize` (it registers it before Nosmai starts) and do not call `NosmaiCameraSdk.initialize` yourself |
| "Cannot reach the signalling relay" | Start `npm run signaling`; the phone must reach `SIGNALING_URL` (same Wi-Fi and the computer's LAN IP, or `adb reverse tcp:8787 tcp:8787` and `ws://localhost:8787` on Android). iOS asks for Local Network access on first use: allow it |
| Host stays *waiting* | No viewer joined the same room, or the viewer could not reach the relay |
| Stream stops when the iPhone screen locks | iOS suspends a locked app. The example keeps the screen on while hosting and viewing (`NosmaiWebRTCBridge.keepScreenOn`) |
| Host shows no frames / "No video sent" | Keep the Nosmai preview mounted and visible while live; Nosmai only produces frames while it renders |
| Android: `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | An app with the same id and another signing key is installed; uninstall it |
| Debug app shows a red/blank screen | Metro is not reachable: `npm start` and `adb reverse tcp:8081 tcp:8081` |
| Nosmai SDK classes not found at build | Run `tools/fetch-nosmai-android.sh` (it also creates the `nosmai-release.aar` alias the Nosmai RN SDK compiles against) |
| iOS: "Unable to launch … device was not unlocked" | Unlock the phone before `devicectl ... launch` |
| iOS: build fails on missing `ios/build/generated/...` after deleting `ios/build` | Run `pod install` again (React Native's codegen output lives there) |

## Status

Verified on devices (debug build on Android, Release build on iOS), host and viewer on two phones in one room through the example relay:

- **Android** (OnePlus CPH2515 host, OnePlus N200 viewer): license check, preview and filters, host LIVE (preview ~30 fps, send ~30 fps, GPU texture
  path), WebRTC sender at 30 fps and ~2 Mbps (the stream starts small and ramps up to 720x1280, the viewer decoded 352x640 to 720x1280), viewer
  playback at ~28.5 fps average, host Stop seen by the viewer (`endedByHost`), Stop/Start repeat, no crashes.
- **iOS** (iPhone SE host, iPhone XR viewer, Release build): host LIVE (preview ~30 fps, send ~30 fps, 0 dropped, 720x1280), viewer playback at
  ~30 fps (58 samples, all at 27 fps or more), host auto-stop seen by the viewer 38 ms later.

Not done or not verified: the picture orientation and mirroring by eye, Android↔iOS in one room, release/R8 builds on Android, audio, TURN and
different networks (both phones were on one LAN or reached the relay through `adb reverse`), simulcast, long sessions, background/reconnect, more
than one viewer.

## Licenses

The glue code is provided as is; see the library README. The **Nosmai Effects SDK** and WebRTC are third-party products under their own
licenses and terms, and are not included here.

<p align="center">
  <img src="docs/images/banner.png" alt="FaceCast: screen and face recorder for Windows. Free and open source." width="100%">
</p>

<h1 align="center">FaceCast Recorder</h1>

<p align="center">
  <b>Record your screen and your face, then edit by chatting with AI. Free, open source, and everything stays on your PC.</b><br>
  Windows only · Version 1.0.0 · Built by <a href="https://cogntix.com">Cogntix</a>
</p>

<p align="center">
  <a href="https://github.com/Cogntix/facecast-recorder/releases/latest"><b>Download for Windows</b></a> ·
  <a href="#demo">Watch the demo</a> ·
  <a href="#privacy-everything-stays-on-your-pc">Privacy</a> ·
  <a href="#contributing">Contribute</a>
</p>

---

## Why we built it

At Cogntix we record a lot of product demos. Most recorders cost a monthly subscription, and the free ones cut you off after a few minutes. So we built our own recorder and made it open source. No account, no time limit, no watermark you didn't ask for.

## Demo

https://github.com/user-attachments/assets/cc6a0351-78b6-449d-826f-642b9660ac10

*A 2½ minute walkthrough recorded and edited with FaceCast itself.*

## Features in 1.0.0

### Record
- Record a **whole screen, one window or an area you drag**. Works with several monitors.
- **Face cam** in any corner, as a **circle, rounded square or square**, in three sizes, mirrored if you like.
- **Background blur** behind your face (MediaPipe, runs on your PC).
- **Camera and microphone pickers**, a live **mic level meter**, and an optional **computer sound** track.
- Quality: **480p, 720p or 1080p**, recorded at a steady 30 fps. Uses your NVIDIA, Intel or AMD graphics card to encode when it can.
- A **floating control bar** (pause, mute, camera on/off, move/shape/size your face, stop) that is **never recorded**.
- A **live face preview** window (only you see it) on the monitor you are recording.
- 3-2-1 countdown, and shortcuts: **Ctrl+Shift+R** start/stop, **Ctrl+Shift+P** pause.
- The FaceCast window itself can appear in your video (good for demoing FaceCast), or you can hide it in Settings.

### Library
- Every recording is saved as an **MP4** in `Videos\FaceCast`, with a thumbnail, length, size and quality.
- Rename, delete (to the Recycle Bin), show in folder, and **Save a copy to any folder**.

### Studio: edit by chatting
- Chat on the right, **live frame-by-frame preview** on the left. Type an edit in plain words, for example *"cut the first 5 seconds and zoom in on the price table at 0:40"*.
- Cuts, trims, speed, volume, fades, titles and captions, **zoom in and out**, logo overlays, intro and outro cards, background music, and pictures, music or clips you attach.
- **Every save is a new version.** The original recording never changes.
- **Trim tool** with drag handles that shows the exact frame.
- **The token cost and time are shown before you send.**
- **Bring your own key**: Anthropic (Claude), OpenAI, Google Gemini, or any OpenAI-compatible service.

### Auto edit
- Analyses the recording and lists suggestions: dead air at the start and end, long pauses, background noise, quiet audio, missing fades, your brand, zooms.
- Tick what you want and press **Apply**. The pause, noise and loudness checks run on your PC for free.
- It **runs in the background**: keep recording or editing while it works.

### Noise removal
- **Off, Light, Medium or Strong**, using an offline noise-removal model (RNNoise).
- An **audio track view shows exactly what was removed**. Click a part to hear before and after.
- Volume levelling to a standard online-video loudness.

### Brand kit
- Your logo as a **watermark**, **intro and outro cards** in your colours, and branded title boxes.
- Add them from the Brand switch or the **"+" menu** in the chat.

### Settings
- **AI connection status** (connected, key not working, or not checked) and **how much you have spent** through your key, per provider and in total.
- Keys are **encrypted with Windows** and stored only on your PC.

## How it works

<p align="center"><img src="docs/images/workflow.png" alt="How FaceCast works: record, save, ask for an edit, preview and render on your PC, new version" width="100%"></p>

| | | |
|---|---|---|
| <img src="docs/images/1-record.png" alt="Record your screen and face" width="100%"> | <img src="docs/images/2-face-cam.png" alt="Face cam shapes and background blur" width="100%"> | <img src="docs/images/3-edit-with-ai.png" alt="Edit with AI" width="100%"> |
| <img src="docs/images/4-clean-audio.png" alt="Auto edit and noise removal" width="100%"> | <img src="docs/images/5-brand-and-save.png" alt="Brand kit and save a copy" width="100%"> | |

## Privacy: everything stays on your PC

**FaceCast has no server and no account. Recording, editing and rendering all happen on your computer.**

- **Your video is never uploaded.** Recordings, versions, brand files and settings stay on your PC.
- **The AI never edits your video.** It only writes a short edit plan in text (JSON), for example *"cut 0:00 to 0:05, zoom 2× at 0:40"*. FaceCast checks that plan and does every cut, zoom, title and render **locally with FFmpeg**. AI suggestions don't change anything until you apply them and press Save.
- **What the AI provider receives**, only when you send a chat request or run Auto edit with AI:
  - your request text, file names and the current edit plan;
  - with **"Sees video"** on: small **still snapshots** (640 px JPEGs) of the video, never the video file. Turn it off and only text is sent;
  - only if you tick **"Let AI listen"** in Auto edit: the voice audio track, so the AI can spot filler words. It is off unless you tick it, and only works with Gemini or OpenAI.
- Everything else is local and free: the pause, noise and loudness checks, noise removal, blur, previews and rendering.
- **You use your own API key** and pay your provider directly. The key is encrypted with Windows (DPAPI) and only sent to the provider you chose.
- **No analytics, no tracking.** A local log file helps with troubleshooting; it never leaves your PC.

## System requirements

| | |
|---|---|
| **Operating system** | **Windows 11**, or **Windows 10 version 2004 (build 19041) or later**. 64-bit (x64) only. Windows 10 version 2004 or later is needed so the control bar and face preview are left out of the video. |
| **Not supported** | macOS, Linux, Windows on ARM, 32-bit Windows, Windows 7 and 8 |
| **Processor** | 4 cores recommended for 1080p recording with blur |
| **Memory** | 8 GB RAM recommended |
| **Graphics** | Any. An NVIDIA, Intel or AMD GPU speeds up encoding; blur needs WebGL2 (any up-to-date driver) |
| **Disk** | About 520 MB for the app, plus about 60 MB per minute of 1080p video |
| **Camera and mic** | Any webcam and microphone Windows can use (optional) |
| **Internet** | Not needed. Only AI editing uses the internet. |

## Install

1. Download **`FaceCast-Recorder-Setup-1.0.0.exe`** from [Releases](https://github.com/Cogntix/facecast-recorder/releases/latest).
2. Run it and click **Install**. No administrator rights needed; it installs for your Windows user.
3. **"Windows protected your PC"**: the 1.0.0 installer is not yet code-signed, so Windows SmartScreen shows this for a new download. Click **More info**, then **Run anyway**. You can check the source here and build it yourself (below).
4. Uninstall any time from **Settings > Apps** or the Start menu. Your recordings are kept.

## Use

1. **Record:** pick a screen, window or area, set your face and mic, press **Start recording**. Use the floating bar to pause or stop.
2. **Library:** open a recording, or click the download icon to save a copy anywhere.
3. **Studio:** describe an edit, watch the preview, press **Save** for a new version. Try **Auto edit** for suggestions.
4. **Settings:** add your AI key (optional), your brand, and the save folder.

## Build from source

Tested with these versions:

| Tool | Version |
|---|---|
| Windows | 10 (2004+) or 11, x64 |
| Node.js | 20 LTS or 22 LTS |
| Electron | 45.8.2 |
| electron-builder | 26.18 |
| FFmpeg / FFprobe | bundled via `ffmpeg-static` 5.3 / `ffprobe-static` 3.1 |
| MediaPipe Selfie Segmentation | 0.1.1675465747 |
| NSIS | 3.0.4 (downloaded on first build) |

```bat
git clone https://github.com/Cogntix/facecast-recorder.git
cd facecast-recorder
npm install
npm start            :: run in development
build-windows.bat    :: build dist\FaceCast-Recorder-Setup-1.0.0.exe
```

To try the installer screens: `npx electron . --setup`. For the uninstaller screens: `npx electron . --uninstall`.

**Code signing (optional):** set `FACECAST_CERT_THUMBPRINT` (certificate in the Windows store), or `CSC_LINK` and `CSC_KEY_PASSWORD` (.pfx), before running `build-windows.bat`. Both the app and the installer are then signed and timestamped. Without them the build still works, unsigned.

## Project structure

| Path | What it is |
|---|---|
| `main.js` | Starts the app, registers the `app://` and `media://` protocols, and picks app, setup or uninstall mode |
| `preload.js` | The safe bridge between the screens and the back end |
| `lib/app-main.js` | Windows, capture, recording, library, Studio and Auto edit back end |
| `lib/media.js` | FFmpeg: MP4 conversion, hardware encoders, waveforms, probes |
| `lib/editplan.js` | Turns an edit plan into an FFmpeg filter graph (cuts, zooms, titles, denoise, music) |
| `lib/ai.js` | AI providers, prompts, cost estimates, Auto edit analysis |
| `lib/analyze.js` | Local checks: silences, loudness, frozen frames, snapshots |
| `lib/planops.js`, `lib/projects.js` | Edit plan operations, per-recording project files and versions |
| `lib/settings.js` | Settings, encrypted keys, spend tracking, render speed learning |
| `lib/installer.js` | The branded installer and uninstaller |
| `src/` | All screens: Record, Library, Studio, Settings, control bar, face preview, setup |
| `src/compositor.js` | Draws screen + face into the recorded frames at 30 fps |
| `src/previewer.js` | Live preview of an edit plan, frame by frame |
| `scripts/` | Build, NSIS launcher, code signing |
| `assets/` | Icon, installer splash, noise-removal model |

## Contributing

Everyone is welcome to contribute: bug reports, ideas and pull requests. See [CONTRIBUTING.md](CONTRIBUTING.md).

- Fork the repo, make your change on a branch, and open a **pull request** to `main`.
- Every pull request is reviewed, and the **maintainer merges** it. Nobody else can push or merge to `main`.
- Please keep FaceCast **local-first**: no telemetry, no accounts, and nothing sent to the internet without a clear switch in the app.

## Credits and licences

FaceCast Recorder is © 2026 [Cogntix](https://cogntix.com), released under the [MIT License](LICENSE).

It builds on these open-source projects, each under its own licence: [Electron](https://www.electronjs.org/) (MIT), [FFmpeg](https://ffmpeg.org/) (LGPL/GPL, via ffmpeg-static), [MediaPipe Selfie Segmentation](https://github.com/google/mediapipe) (Apache 2.0), [RNNoise](https://github.com/xiph/rnnoise) (BSD) with the [rnnoise-models](https://github.com/GregorR/rnnoise-models) speech model, [electron-builder](https://www.electron.build/) (MIT) and [NSIS](https://nsis.sourceforge.io/) (zlib).

# Contributing to FaceCast Recorder

Thanks for helping. Bug reports, ideas, docs and code are all welcome.

## How changes get in

1. **Fork** this repository and create a branch from `main` (for example `fix/controller-corner`).
2. Make your change, run the app (`npm install`, then `npm start`) and test it on **Windows 10 (2004+) or 11, x64**.
3. Open a **pull request** to `main`, fill in the template, and add screenshots or a short clip for UI changes.
4. The maintainer reviews every pull request. Only the maintainer can merge into `main`; nobody can push to it directly.

## Ground rules

- **Local first.** No telemetry, accounts or background uploads. Anything that uses the internet must be behind a clear switch in the app and explained in the README's privacy section.
- **The AI never touches the video.** AI features return an edit plan; all media work stays in FFmpeg on the user's PC.
- **Windows only** for now. Please don't add macOS or Linux code paths without opening an issue first.
- Plain JavaScript, HTML and CSS (no framework). Match the existing style: 2-space indent, single quotes, small functions with a comment where the reason isn't obvious.
- Keep the UI copy short and in plain English.
- Don't commit `node_modules`, `dist`, API keys, certificates or recordings.

## Reporting a bug

Open an issue with your Windows version, the FaceCast version, the steps to reproduce, and the log file (Settings > Open log file). Remove anything private first.

## Licence

By contributing you agree that your contribution is released under the [MIT License](LICENSE).

# OpenRouter Chat

A modern, sleek chat interface for communicating with AI models through [OpenRouter](https://openrouter.ai/). Built with Node.js and vanilla JavaScript.

![Dark Theme](https://img.shields.io/badge/theme-dark%20%2F%20light-6366f1)
![Node.js](https://img.shields.io/badge/node-%3E%3D18-green)
![License](https://img.shields.io/badge/license-MIT-blue)

## Features

- **Multi-model support** — Access hundreds of AI models (Claude, GPT-4o, Gemini, Llama, DeepSeek, and more) through a single interface
- **Image generation** — Switch to **Image** mode to create images with FLUX, Nano Banana, GPT Image, Seedream, Qwen Image, Grok Imagine, Recraft, and more. Control aspect ratio, resolution, quality, output format (PNG / JPEG / WebP / SVG / GIF), background, and count, or attach reference images for image-to-image editing
- **Speech generation (TTS)** — **Speech** mode turns text into audio with ElevenLabs, Gemini TTS, Fish Audio, Qwen TTS, MiniMax, and others; choose voice, format, and speed, then play or download
- **Video generation** — **Video** mode runs text-to-video and image-to-video jobs on Veo, Seedance, Wan, Grok Imagine, FLUX Video, Runway, and more, with duration, resolution, aspect ratio, audio options, and optional first-frame / last-frame images; progress is shown while the job runs and the finished MP4 plays inline
- **Streaming responses** — Real-time token-by-token output with a live cursor
- **Projects** — Create project spaces with shared files and custom instructions (like Claude Projects / Grok Projects / Perplexity Spaces). All project context is automatically available to every chat within the project
- **File attachments** — Attach images, PDFs, text/code files, and audio or video clips to any chat via button, drag-and-drop, or clipboard paste
- **Markdown rendering** — Full support for headings, code blocks, tables, lists, and blockquotes
- **Code blocks with copy** — Syntax-highlighted code with language labels and one-click copy
- **Conversation history** — Multiple conversations saved locally with sidebar navigation
- **Dark / Light theme** — Toggle between themes in Settings
- **System prompt** — Configure a custom system prompt for all conversations
- **Stop generation** — Cancel a response mid-stream
- **Responsive design** — Works on desktop and smaller screens

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) v18 or later
- An [OpenRouter API key](https://openrouter.ai/keys)

### Installation

```bash
git clone https://github.com/amberwit/openrouter-chat.git
cd openrouter-chat
npm install
```

### Run

```bash
npm start
```

Or run the server directly with Node:

```bash
node server.js
```

Then open **http://localhost:3000** in your browser.

> **PowerShell users:** If you see a "running scripts is disabled on this system" error when using `npm start`, you can either run `node server.js` directly, or fix it for the current user:
>
> ```powershell
> Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
> ```
>
> After that, `npm start` will work going forward.

### Generation modes: Chat, Image, Speech, Video

Use the mode switcher in the top bar to pick what you want to create:

- **Chat** — the original text chat with any OpenRouter chat model. Attachments are sent according to type: images as `image_url`, PDFs as `file`, text/code inline, **audio** (mp3, wav, ogg/opus, flac, m4a, aac, aiff) as `input_audio`, and **video** (mp4, webm, mov, m4v, mkv, mpg) as `video_url` — the model must support the matching input modality. Other binary files are only noted by name and size.
- **Image** — generates images from a prompt. The model list comes from OpenRouter's Image API (FLUX, Nano Banana, GPT Image, Seedream, Qwen Image, Grok Imagine, Recraft, …). Options such as aspect ratio, resolution, quality, output format (PNG / JPEG / WebP / SVG / GIF, where the model supports it), background, and count appear above the input and adapt to the selected model. Use the paperclip to attach reference images for editing (sent as `input_references`).
- **Speech** — text-to-speech. Choose a voice, output format (MP3 is preferred for browser playback; raw PCM responses are wrapped as WAV automatically) and speed where the model supports them.
- **Video** — submits an asynchronous video job and shows live progress (`Queued` → `Generating video…` with progress). Options such as duration, resolution, aspect ratio, and audio are read from the model. Attach one image to use it as the first frame, or two images to use them as the first and last frame (image-to-video; model dependent). You can keep using the app or click **Stop waiting** while a job runs; finished videos play inline and can be downloaded.

Generated images, audio, and videos are saved in the `generated/` folder (git-ignored) and served from `/generated/…`, so conversations only store lightweight URLs. Deleting `generated/` removes the saved files. Media generation is billed by OpenRouter per image, audio clip, or video according to the selected model.

### Desktop launcher (Windows)

For one-click launching, use the included launcher instead of running the server manually:

- **`launch.vbs`** — double-click it to start the server hidden in the background and open **http://localhost:3000** in your default browser. If the server is already running it simply opens the browser. Pass `/nobrowser` to start the server only.
- **`openrouter-chat.ico`** — the application icon (the app also uses it as its browser tab icon).

To create a desktop shortcut: right-click `launch.vbs` → **Send to** → **Desktop (create shortcut)**, then open the shortcut's Properties → **Change Icon** and pick `openrouter-chat.ico` in this folder.

The server keeps running in the background so later launches are instant. To stop it, end the `node` process in Task Manager (or sign out of Windows). If you move the project folder, recreate the shortcut from the new location.

### Setup

1. Click **Settings** (bottom-left corner)
2. Paste your OpenRouter API key
3. Click **Save Settings**
4. Choose a model from the dropdown at the top
5. Start chatting!

## Project Structure

```
openrouter-chat/
├── server.js            # Express server — proxies requests to OpenRouter
├── launch.vbs           # Windows launcher — starts the server hidden and opens the browser
├── openrouter-chat.ico  # App icon used for the desktop shortcut
├── assets/
│   └── icon.svg         # Icon source
├── generated/           # Generated images, audio, video (created on demand, git-ignored)
├── package.json
└── public/
    ├── index.html       # Chat UI markup
    ├── styles.css       # Dark/light theme styles
    ├── app.js           # Frontend logic (streaming, conversations, media modes, markdown)
    └── favicon.ico      # Browser tab icon
```

## How It Works

The Express server acts as a lightweight proxy between the browser and the OpenRouter API. This keeps your API key out of browser network logs and handles Server-Sent Events (SSE) streaming. All conversation data is stored in the browser's `localStorage` — nothing is sent to any server other than OpenRouter.

## License

MIT

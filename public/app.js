// ===== State =====
function loadStoredJson(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

function loadStoredConversations() {
  const conversations = loadStoredJson('openrouter_conversations', []);
  if (!Array.isArray(conversations)) return [];
  return conversations.filter((conv) => conv && typeof conv === 'object' && Array.isArray(conv.messages));
}

function loadStoredProjects() {
  const projects = loadStoredJson('openrouter_projects', []);
  if (!Array.isArray(projects)) return [];
  return projects
    .filter((project) => project && typeof project === 'object')
    .map((project) => ({
      ...project,
      files: Array.isArray(project.files) ? project.files : [],
      conversations: Array.isArray(project.conversations) ? project.conversations : [],
    }));
}

const state = {
  apiKey: localStorage.getItem('openrouter_api_key') || '',
  systemPrompt: localStorage.getItem('openrouter_system_prompt') || '',
  theme: localStorage.getItem('openrouter_theme') || 'dark',
  selectedModel: localStorage.getItem('openrouter_model') || '',
  conversations: loadStoredConversations(),
  currentConvId: null,
  models: [],
  isStreaming: false,
  abortController: null,
  pendingAttachments: [],
  projects: loadStoredProjects(),
  currentProjectId: null,
  pendingProjectFiles: [],
  editingProjectId: null,
  mode: 'chat',
  imageModels: [],
  ttsModels: [],
  videoModels: [],
  imageModel: localStorage.getItem('openrouter_image_model') || '',
  ttsModel: localStorage.getItem('openrouter_speech_model') || '',
  videoModel: localStorage.getItem('openrouter_video_model') || '',
  catalogsLoaded: { image: false, speech: false, video: false },
  mediaOptions: {
    image: { aspect_ratio: '', resolution: '', quality: '', n: '' },
    speech: { voice: '', response_format: '', speed: '' },
    video: { duration: '', resolution: '', aspect_ratio: '', generate_audio: '' },
  },
  pollingJobs: new Set(),
  videoCancel: new Set(),
};

// ===== DOM Elements =====
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const els = {
  sidebar: $('#sidebar'),
  sidebarToggle: $('#sidebar-toggle'),
  newChatBtn: $('#new-chat-btn'),
  sidebarContent: $('#sidebar-content'),
  modelSelector: $('#model-selector'),
  modeSwitcher: $('#mode-switcher'),
  mediaOptions: $('#media-options'),
  messagesContainer: $('#messages-container'),
  messages: $('#messages'),
  welcome: $('#welcome'),
  messageInput: $('#message-input'),
  sendBtn: $('#send-btn'),
  stopBtn: $('#stop-btn'),
  charCount: $('#char-count'),
  modelLabel: $('#model-label'),
  settingsBtn: $('#settings-btn'),
  settingsModal: $('#settings-modal'),
  closeSettings: $('#close-settings'),
  apiKeyInput: $('#api-key-input'),
  toggleKeyVis: $('#toggle-key-visibility'),
  systemPromptInput: $('#system-prompt-input'),
  saveSettings: $('#save-settings'),
  attachBtn: $('#attach-btn'),
  fileInput: $('#file-input'),
  attachmentPreviews: $('#attachment-previews'),
  projectSelector: $('#project-selector'),
  newProjectBtn: $('#new-project-btn'),
  projectModal: $('#project-modal'),
  closeProjectModal: $('#close-project-modal'),
  projectModalTitle: $('#project-modal-title'),
  projectNameInput: $('#project-name-input'),
  projectDescInput: $('#project-desc-input'),
  projectInstructionsInput: $('#project-instructions-input'),
  projectFileList: $('#project-file-list'),
  projectFileInput: $('#project-file-input'),
  addProjectFileBtn: $('#add-project-file-btn'),
  saveProjectBtn: $('#save-project-btn'),
  deleteProjectBtn: $('#delete-project-btn'),
};

// ===== Initialization =====
async function init() {
  applyTheme(state.theme);
  els.apiKeyInput.value = state.apiKey;
  els.systemPromptInput.value = state.systemPrompt;

  bindEvents();
  renderProjectSelector();

  // Load models first so the open conversation's saved model can be restored.
  if (state.apiKey) {
    await fetchModels();
  }

  renderSidebarContent();

  const convs = getActiveConversations();
  if (convs.length > 0) {
    loadConversation(convs[0].id);
  }
}

// ===== Event Bindings =====
function bindEvents() {
  // Sidebar
  els.sidebarToggle.addEventListener('click', () => {
    els.sidebar.classList.toggle('collapsed');
  });
  els.newChatBtn.addEventListener('click', newChat);

  // Input
  els.messageInput.addEventListener('input', autoResize);
  els.messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  });
  els.sendBtn.addEventListener('click', sendMessage);
  els.stopBtn.addEventListener('click', stopStreaming);

  // Model selector
  els.modelSelector.addEventListener('change', (e) => {
    setSelectedModelForMode(state.mode, e.target.value);
    updateModelLabel();
    if (state.mode !== 'chat') renderMediaOptions();
  });

  // Generation mode switcher (Chat / Image / Speech / Video)
  els.modeSwitcher.addEventListener('click', (e) => {
    const btn = e.target.closest('.mode-btn');
    if (btn) setMode(btn.dataset.mode);
  });

  // Settings
  els.settingsBtn.addEventListener('click', openSettings);
  els.closeSettings.addEventListener('click', closeSettings);
  els.settingsModal.querySelector('.modal-backdrop').addEventListener('click', closeSettings);
  els.saveSettings.addEventListener('click', saveSettings);

  // API key visibility toggle
  els.toggleKeyVis.addEventListener('click', () => {
    const input = els.apiKeyInput;
    input.type = input.type === 'password' ? 'text' : 'password';
  });

  // Theme buttons
  $$('.theme-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.theme-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.theme = btn.dataset.theme;
    });
  });

  // Hint cards (delegated: the welcome screen element is re-attached on every render)
  els.messages.addEventListener('click', (e) => {
    const card = e.target.closest('.hint-card');
    if (!card) return;
    els.messageInput.value = card.dataset.prompt;
    autoResize();
    els.messageInput.focus();
  });

  // Escape to close modals
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!els.projectModal.classList.contains('hidden')) {
        closeProjectModal();
      } else if (!els.settingsModal.classList.contains('hidden')) {
        closeSettings();
      }
    }
  });

  // File attachment button
  els.attachBtn.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
      addAttachments([...e.target.files]);
      e.target.value = '';
    }
  });

  // Drag and drop
  const wrapper = $('#input-wrapper');
  wrapper.addEventListener('dragover', (e) => {
    e.preventDefault();
    wrapper.classList.add('drag-over');
  });
  wrapper.addEventListener('dragleave', (e) => {
    e.preventDefault();
    wrapper.classList.remove('drag-over');
  });
  wrapper.addEventListener('drop', (e) => {
    e.preventDefault();
    wrapper.classList.remove('drag-over');
    const files = [...e.dataTransfer.files];
    if (files.length > 0) addAttachments(files);
  });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());

  // Paste images from clipboard
  els.messageInput.addEventListener('paste', (e) => {
    const items = [...(e.clipboardData?.items || [])];
    const fileItems = items.filter((item) => item.kind === 'file');
    if (fileItems.length > 0) {
      e.preventDefault();
      const files = fileItems
        .map((item) => {
          const file = item.getAsFile();
          if (file && file.name === 'image.png') {
            return new File([file], `pasted-image-${Date.now()}.png`, { type: file.type });
          }
          return file;
        })
        .filter(Boolean);
      addAttachments(files);
    }
  });

  // Project selector
  els.projectSelector.addEventListener('change', (e) => {
    state.currentProjectId = e.target.value || null;
    state.currentConvId = null;
    renderSidebarContent();
    const convs = getActiveConversations();
    if (convs.length > 0) {
      loadConversation(convs[0].id);
    } else {
      newChat();
    }
  });

  // Project buttons
  els.newProjectBtn.addEventListener('click', openNewProjectModal);
  els.closeProjectModal.addEventListener('click', closeProjectModal);
  els.projectModal.querySelector('.modal-backdrop').addEventListener('click', closeProjectModal);
  els.saveProjectBtn.addEventListener('click', saveProject);
  els.deleteProjectBtn.addEventListener('click', deleteCurrentProject);
  els.addProjectFileBtn.addEventListener('click', () => els.projectFileInput.click());
  els.projectFileInput.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
      addProjectFiles([...e.target.files]);
      e.target.value = '';
    }
  });
}

// ===== Theme =====
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('openrouter_theme', theme);
  $$('.theme-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.theme === theme);
  });
}

// ===== Models =====
const POPULAR_MODELS = {
  chat: [
    'anthropic/claude-sonnet-4',
    'anthropic/claude-3.5-sonnet',
    'openai/gpt-4o',
    'openai/gpt-4o-mini',
    'google/gemini-2.0-flash-001',
    'google/gemini-2.5-pro-preview',
    'meta-llama/llama-3.3-70b-instruct',
    'deepseek/deepseek-chat',
    'deepseek/deepseek-r1',
  ],
  image: [
    'black-forest-labs/flux-3-image',
    'black-forest-labs/flux.2-pro',
    'google/gemini-nano-banana-3',
    'google/gemini-3-pro-image',
    'openai/gpt-image-2',
    'bytedance-seed/seedream-5-0-pro',
    'qwen/qwen-image-3-pro',
    'x-ai/grok-imagine-image-2.0',
  ],
  speech: [
    'elevenlabs/eleven-v4',
    'elevenlabs/eleven-v3',
    'google/gemini-2.5-pro-tts',
    'fish-audio/s3-pro',
    'qwen/qwen-audio-3.1-tts-plus',
    'minimax/speech-2.8-hd',
  ],
  video: [
    'google/veo-3.1',
    'google/veo-3.1-fast',
    'bytedance/seedance-2.6',
    'x-ai/grok-imagine-video',
    'black-forest-labs/flux-3-video',
    'runway/gen-4.5',
    'alibaba/wan-3.0',
  ],
};

const CATALOG_ENDPOINTS = {
  image: { url: '/api/images/models', stateKey: 'imageModels', label: 'image models' },
  speech: { url: '/api/tts/models', stateKey: 'ttsModels', label: 'speech models' },
  video: { url: '/api/videos/models', stateKey: 'videoModels', label: 'video models' },
};

function getModelsForMode(mode) {
  if (mode === 'image') return state.imageModels;
  if (mode === 'speech') return state.ttsModels;
  if (mode === 'video') return state.videoModels;
  return state.models;
}

function getSelectedModelForMode(mode) {
  if (mode === 'image') return state.imageModel;
  if (mode === 'speech') return state.ttsModel;
  if (mode === 'video') return state.videoModel;
  return state.selectedModel;
}

function setSelectedModelForMode(mode, id) {
  if (mode === 'image') {
    state.imageModel = id;
    localStorage.setItem('openrouter_image_model', id);
  } else if (mode === 'speech') {
    state.ttsModel = id;
    localStorage.setItem('openrouter_speech_model', id);
  } else if (mode === 'video') {
    state.videoModel = id;
    localStorage.setItem('openrouter_video_model', id);
  } else {
    state.selectedModel = id;
    localStorage.setItem('openrouter_model', id);
  }
}

function parseErrorMessage(raw, data, status) {
  if (data && data.error) {
    const message = typeof data.error === 'string' ? data.error : data.error.message;
    if (message) return message;
  }
  return (raw && raw.length < 500 ? raw : '') || `HTTP ${status}`;
}

async function fetchModels() {
  try {
    const res = await fetch('/api/models', {
      headers: { 'X-Api-Key': state.apiKey },
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok || data.error) {
      const message = parseErrorMessage('', data, res.status);
      console.error('Error fetching models:', message);
      if (state.mode === 'chat') showModelError(message);
      return;
    }

    state.models = (data.data || [])
      .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));

    if (state.mode === 'chat') {
      populateModelSelector();
      enableInput();
    }
  } catch (err) {
    console.error('Failed to fetch models:', err);
    if (state.mode === 'chat') showModelError('Could not reach the server');
  }
}

async function ensureCatalogForMode(mode) {
  const catalog = CATALOG_ENDPOINTS[mode];
  if (!catalog || state.catalogsLoaded[mode] || state.isStreaming) return;
  if (!state.apiKey) {
    els.modelSelector.innerHTML = '<option value="">Set API key first</option>';
    els.modelSelector.disabled = true;
    els.modelLabel.textContent = '';
    return;
  }

  els.modelSelector.innerHTML = '<option value="">Loading models…</option>';
  els.modelSelector.disabled = true;
  els.modelLabel.textContent = '';

  try {
    const res = await fetch(catalog.url, { headers: { 'X-Api-Key': state.apiKey } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      const message = parseErrorMessage('', data, res.status);
      console.error(`Error fetching ${catalog.label}:`, message);
      if (state.mode === mode) showModelError(message);
      return;
    }

    const list = (Array.isArray(data.data) ? data.data : [])
      .filter((m) => m && m.id)
      .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
    if (list.length === 0) {
      if (state.mode === mode) showModelError('No models available');
      return;
    }

    state[catalog.stateKey] = list;
    state.catalogsLoaded[mode] = true;
    if (state.mode === mode) {
      populateModelSelector();
      enableInput();
    }
  } catch (err) {
    console.error(`Failed to fetch ${catalog.label}:`, err);
    if (state.mode === mode) showModelError('Could not reach the server');
  }
}

function showModelError(message) {
  els.modelSelector.innerHTML = '';
  const option = document.createElement('option');
  option.value = '';
  option.textContent = 'Failed to load models';
  els.modelSelector.appendChild(option);
  els.modelSelector.disabled = true;
  els.modelLabel.textContent = message;
}

function populateModelSelector() {
  const selector = els.modelSelector;
  const mode = state.mode;
  const models = getModelsForMode(mode);
  selector.innerHTML = '';

  if (models.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = mode === 'chat' ? 'Set API key first' : 'Select a model';
    selector.appendChild(opt);
    selector.disabled = true;
    renderMediaOptions();
    return;
  }

  const groups = {};
  models.forEach((m) => {
    const provider = m.id.split('/')[0] || 'other';
    if (!groups[provider]) groups[provider] = [];
    groups[provider].push(m);
  });

  const popular = POPULAR_MODELS[mode] || [];
  const popularGroup = document.createElement('optgroup');
  popularGroup.label = 'Popular';
  popular.forEach((id) => {
    const model = models.find((m) => m.id === id);
    if (model) {
      const opt = document.createElement('option');
      opt.value = model.id;
      opt.textContent = model.name || model.id;
      popularGroup.appendChild(opt);
    }
  });
  if (popularGroup.children.length > 0) {
    selector.appendChild(popularGroup);
  }

  Object.keys(groups).sort().forEach((provider) => {
    const optgroup = document.createElement('optgroup');
    optgroup.label = provider;
    groups[provider].forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.name || m.id;
      optgroup.appendChild(opt);
    });
    selector.appendChild(optgroup);
  });

  const current = getSelectedModelForMode(mode);
  if (current && models.some((m) => m.id === current)) {
    selector.value = current;
  } else {
    const fallback = popular.find((id) => models.some((m) => m.id === id)) || models[0].id;
    selector.value = fallback;
    setSelectedModelForMode(mode, fallback);
  }

  selector.disabled = false;
  updateModelLabel();
  renderMediaOptions();
}

function updateModelLabel() {
  const models = getModelsForMode(state.mode);
  const id = getSelectedModelForMode(state.mode);
  const model = models.find((m) => m.id === id);
  els.modelLabel.textContent = model ? (model.name || model.id) : '';
}

// ===== Generation Modes =====
function updateInputPlaceholder() {
  const placeholders = {
    chat: 'Send a message...',
    image: 'Describe the image you want to create...',
    speech: 'Enter text to convert to speech...',
    video: 'Describe the video you want to create...',
  };
  els.messageInput.placeholder = placeholders[state.mode] || placeholders.chat;
}

function setMode(mode) {
  if (mode !== 'chat' && !CATALOG_ENDPOINTS[mode]) return;
  if (state.mode === mode || state.isStreaming) return;

  state.mode = mode;
  $$('.mode-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.mode === mode));
  updateInputPlaceholder();

  els.attachBtn.classList.toggle('hidden', mode === 'speech');
  els.attachBtn.title = mode === 'image' ? 'Attach reference image(s)'
    : mode === 'video' ? 'Attach first-frame / last-frame image (in that order)'
    : 'Attach file';

  if (mode === 'chat') {
    if (!state.apiKey) {
      populateModelSelector();
      renderMediaOptions();
      return;
    }
    populateModelSelector();
    const conv = getCurrentConv();
    if (conv && conv.model && state.models.some((m) => m.id === conv.model)) {
      els.modelSelector.value = conv.model;
      state.selectedModel = conv.model;
      updateModelLabel();
    }
    if (state.models.length > 0) enableInput();
  } else if (state.catalogsLoaded[mode]) {
    populateModelSelector();
    enableInput();
  } else {
    els.messageInput.disabled = true;
    els.sendBtn.disabled = true;
    renderMediaOptions();
    ensureCatalogForMode(mode);
  }
}

// ===== Media Generation Options =====
const MEDIA_OPTION_DEFS = {
  image: [
    { key: 'aspect_ratio', label: 'Aspect' },
    { key: 'resolution', label: 'Resolution' },
    { key: 'quality', label: 'Quality' },
    { key: 'output_format', label: 'Format', format: (v) => String(v).toUpperCase() },
    { key: 'background', label: 'Background' },
    { key: 'n', label: 'Count' },
  ],
  speech: [
    { key: 'voice', label: 'Voice' },
    { key: 'response_format', label: 'Format', prefer: ['mp3', 'wav', 'opus', 'flac', 'pcm'] },
    { key: 'speed', label: 'Speed' },
  ],
  video: [
    { key: 'duration', label: 'Duration', format: (v) => (Number(v) < 0 ? 'Auto' : `${v}s`) },
    { key: 'resolution', label: 'Resolution' },
    { key: 'aspect_ratio', label: 'Aspect' },
    { key: 'generate_audio', label: 'Audio' },
  ],
};

function getModelParamDescriptors(mode, model) {
  if (!model) return {};
  if (mode === 'image') return model.supported_parameters || {};
  const output = Array.isArray(model.output_modalities) ? model.output_modalities[0] : null;
  return (output && output.supported_parameters) || {};
}

function getSelectedMediaModel() {
  const models = getModelsForMode(state.mode);
  return models.find((m) => m.id === getSelectedModelForMode(state.mode)) || null;
}

function makeEnumControl(def, desc, selected) {
  let values = (Array.isArray(desc.values) ? desc.values : []).slice();
  const select = document.createElement('select');
  select.dataset.option = def.key;

  if (def.key === 'voice' || def.key === 'response_format') {
    // A voice is always required; the audio format prefers a browser-playable codec.
    let value = String(selected[def.key] ?? '');
    if (!values.some((v) => String(v) === value)) value = '';
    if (!value && def.prefer) value = def.prefer.find((p) => values.some((v) => String(v) === p)) || '';
    if (!value) value = values.length ? String(values[0]) : '';
    selected[def.key] = value;
    values.forEach((v) => {
      const opt = document.createElement('option');
      opt.value = String(v);
      opt.textContent = def.format ? def.format(v) : String(v);
      select.appendChild(opt);
    });
    select.value = value;
    return select;
  }

  // Omitting a parameter means "auto", so drop literal "auto" values (and -1 durations) to avoid duplicates.
  values = values.filter((v) => String(v).toLowerCase() !== 'auto');
  if (def.key === 'duration') {
    values = values.filter((v) => Number(v) >= 0).sort((a, b) => Number(a) - Number(b));
  }
  let value = String(selected[def.key] ?? '');
  if (value !== '' && !values.some((v) => String(v) === value)) value = '';
  selected[def.key] = value;

  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = 'Auto';
  select.appendChild(auto);
  values.forEach((v) => {
    const opt = document.createElement('option');
    opt.value = String(v);
    opt.textContent = def.format ? def.format(v) : String(v);
    select.appendChild(opt);
  });
  select.value = value;
  return select;
}

function renderMediaOptions() {
  const container = els.mediaOptions;
  container.innerHTML = '';
  const mode = state.mode;
  if (mode === 'chat') {
    container.classList.add('hidden');
    return;
  }

  const model = getSelectedMediaModel();
  const params = getModelParamDescriptors(mode, model);
  const selected = state.mediaOptions[mode];
  const defs = MEDIA_OPTION_DEFS[mode] || [];
  let shown = 0;

  defs.forEach((def) => {
    const desc = params[def.key];
    if (!desc) return;
    let control = null;

    if (desc.type === 'enum') {
      control = makeEnumControl(def, desc, selected);
      control.addEventListener('change', () => { selected[def.key] = control.value; });
    } else if (def.key === 'n' && desc.type === 'range') {
      const max = Math.min(Math.max(Number(desc.max) || 1, 1), 4);
      const min = Math.max(Number(desc.min) || 1, 1);
      if (max <= min) return;
      let value = String(selected.n ?? '');
      if (value !== '' && (Number(value) < min || Number(value) > max)) value = '';
      selected.n = value;
      control = document.createElement('select');
      control.dataset.option = 'n';
      const auto = document.createElement('option');
      auto.value = '';
      auto.textContent = 'Auto';
      control.appendChild(auto);
      for (let i = min; i <= max; i += 1) {
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = String(i);
        control.appendChild(opt);
      }
      control.value = value;
      control.addEventListener('change', () => { selected.n = control.value; });
    } else if (def.key === 'speed' && desc.type === 'range') {
      control = document.createElement('input');
      control.type = 'number';
      control.dataset.option = 'speed';
      control.min = String(desc.min);
      control.max = String(desc.max);
      control.step = '0.05';
      control.placeholder = 'Auto';
      control.value = selected.speed ?? '';
      control.addEventListener('change', () => {
        const n = Number(control.value);
        selected.speed = control.value === '' || !Number.isFinite(n)
          ? ''
          : String(Math.min(Math.max(n, desc.min), desc.max));
        control.value = selected.speed;
      });
    } else if (desc.type === 'boolean') {
      let value = String(selected[def.key] ?? '');
      if (!['', 'true', 'false'].includes(value)) value = '';
      selected[def.key] = value;
      control = document.createElement('select');
      control.dataset.option = def.key;
      [['', 'Auto'], ['true', 'On'], ['false', 'Off']].forEach(([v, label]) => {
        const opt = document.createElement('option');
        opt.value = v;
        opt.textContent = label;
        control.appendChild(opt);
      });
      control.value = value;
      control.addEventListener('change', () => { selected[def.key] = control.value; });
    }

    if (!control) return;
    const label = document.createElement('label');
    label.className = 'media-option';
    const labelText = document.createElement('span');
    labelText.textContent = def.label;
    label.appendChild(labelText);
    label.appendChild(control);
    container.appendChild(label);
    shown += 1;
  });

  let hint = '';
  if (mode === 'image' && params.input_references && params.input_references.type === 'range') {
    const maxRefs = Number(params.input_references.max) || 0;
    if (maxRefs >= 1) {
      hint = `Attach up to ${maxRefs} image${maxRefs === 1 ? '' : 's'} as reference${maxRefs === 1 ? '' : 's'}`;
    }
  } else if (mode === 'video' && model && Array.isArray(model.supported_frame_images)) {
    const frames = model.supported_frame_images;
    if (frames.includes('first_frame')) {
      hint = frames.includes('last_frame')
        ? 'Attach 1 image = first frame · 2 images = first + last frame'
        : 'Attach 1 image = first frame';
    }
  }
  if (hint) {
    const hintEl = document.createElement('span');
    hintEl.className = 'media-hint';
    hintEl.textContent = hint;
    container.appendChild(hintEl);
  }

  container.classList.toggle('hidden', shown === 0 && !hint);
}

function buildMediaRequestOptions(mode, params) {
  const selected = state.mediaOptions[mode];
  const out = {};
  Object.keys(selected).forEach((key) => {
    const raw = selected[key];
    if (raw === '' || raw === undefined || raw === null) return;
    const desc = params[key];
    if (!desc) return;
    if (desc.type === 'enum') {
      const original = (desc.values || []).find((v) => String(v) === String(raw));
      if (original !== undefined) out[key] = original;
    } else if (desc.type === 'boolean') {
      if (raw === 'true') out[key] = true;
      else if (raw === 'false') out[key] = false;
    } else {
      const n = Number(raw);
      if (Number.isFinite(n)) out[key] = n;
    }
  });
  return out;
}

// ===== Input =====
function enableInput() {
  els.messageInput.disabled = false;
  els.sendBtn.disabled = false;
  els.attachBtn.disabled = false;
  updateInputPlaceholder();
}

function autoResize() {
  const el = els.messageInput;
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 200) + 'px';
}

// ===== Helpers =====
function generateId(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function getActiveConversations() {
  if (state.currentProjectId) {
    const project = getCurrentProject();
    return project ? project.conversations : [];
  }
  return state.conversations;
}

function getProject(id) {
  return state.projects.find((p) => p.id === id);
}

function getCurrentProject() {
  return state.currentProjectId ? getProject(state.currentProjectId) : null;
}

function saveCurrentConversations() {
  if (state.currentProjectId) {
    saveProjects();
  } else {
    saveConversations();
  }
}

// ===== File Attachments =====
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico']);
const AUDIO_FORMAT_BY_EXT = {
  mp3: 'mp3', wav: 'wav', ogg: 'ogg', opus: 'ogg', flac: 'flac', m4a: 'm4a', aac: 'aac', aiff: 'aiff',
};
const AUDIO_EXTENSIONS = new Set(Object.keys(AUDIO_FORMAT_BY_EXT));
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv', 'mpg', 'mpeg']);
const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'csv', 'json', 'xml', 'html', 'htm', 'css', 'js', 'ts',
  'jsx', 'tsx', 'py', 'java', 'c', 'cpp', 'h', 'hpp', 'cs', 'rb', 'go',
  'rs', 'swift', 'kt', 'php', 'pl', 'r', 'scala', 'lua', 'sh', 'bash',
  'zsh', 'bat', 'ps1', 'sql', 'yaml', 'yml', 'toml', 'ini', 'cfg',
  'conf', 'log', 'env', 'dockerfile', 'makefile', 'gitignore',
  'editorconfig', 'properties', 'vue', 'svelte',
]);

function categorizeFile(file) {
  const ext = String(file.name || '').split('.').pop().toLowerCase();
  const type = file.type || '';
  // Extension checks come first: e.g. .ts files are sometimes reported as video/mp2t.
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (ext === 'pdf') return 'pdf';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  if (type.startsWith('image/')) return 'image';
  if (type === 'application/pdf') return 'pdf';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('text/')) return 'text';
  return 'binary';
}

function base64FromDataUrl(dataUrl) {
  const str = String(dataUrl || '');
  const comma = str.indexOf(',');
  return comma >= 0 ? str.slice(comma + 1) : str;
}

function buildAudioContentPart(name, dataUrl) {
  const ext = String(name || '').split('.').pop().toLowerCase();
  return {
    type: 'input_audio',
    input_audio: { data: base64FromDataUrl(dataUrl), format: AUDIO_FORMAT_BY_EXT[ext] || 'wav' },
  };
}

function buildVideoContentPart(dataUrl) {
  return { type: 'video_url', video_url: { url: dataUrl } };
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsText(file, 'UTF-8');
  });
}

async function processFile(file) {
  const category = categorizeFile(file);
  const attachment = {
    id: generateId('f'),
    name: file.name,
    size: file.size,
    type: file.type,
    category,
    dataUrl: null,
    textContent: null,
    preview: null,
  };

  if (category === 'image') {
    attachment.dataUrl = await readFileAsDataUrl(file);
    attachment.preview = URL.createObjectURL(file);
  } else if (category === 'text') {
    attachment.textContent = await readFileAsText(file);
  } else {
    attachment.dataUrl = await readFileAsDataUrl(file);
  }

  return attachment;
}

async function addAttachments(files) {
  for (const file of files) {
    if (file.size > 20 * 1024 * 1024) {
      alert(`File "${file.name}" is too large (${(file.size / 1024 / 1024).toFixed(1)}MB). Maximum is 20MB.`);
      continue;
    }
    try {
      const attachment = await processFile(file);
      state.pendingAttachments.push(attachment);
    } catch (err) {
      console.error(`Failed to read file "${file.name}":`, err);
    }
  }
  renderAttachmentPreviews();
}

function removeAttachment(id) {
  const idx = state.pendingAttachments.findIndex((a) => a.id === id);
  if (idx !== -1) {
    const att = state.pendingAttachments[idx];
    if (att.preview) URL.revokeObjectURL(att.preview);
    state.pendingAttachments.splice(idx, 1);
  }
  renderAttachmentPreviews();
}

function clearAttachments() {
  state.pendingAttachments.forEach((a) => {
    if (a.preview) URL.revokeObjectURL(a.preview);
  });
  state.pendingAttachments = [];
  renderAttachmentPreviews();
}

function renderAttachmentPreviews() {
  const container = els.attachmentPreviews;
  container.innerHTML = '';

  if (state.pendingAttachments.length === 0) {
    container.classList.add('hidden');
    return;
  }

  container.classList.remove('hidden');
  state.pendingAttachments.forEach((att) => {
    const div = document.createElement('div');
    div.className = `attachment-preview ${att.category === 'image' ? 'image-preview' : 'file-preview'}`;
    if (att.category === 'image') {
      div.innerHTML = `
        <img src="${att.preview || att.dataUrl}" alt="${escapeHtml(att.name)}">
        <button class="remove-attachment" title="Remove">&times;</button>
      `;
    } else {
      const ext = att.name.split('.').pop().toUpperCase().slice(0, 4);
      div.innerHTML = `
        <div class="file-icon">${ext}</div>
        <div class="file-info">
          <div class="file-name" title="${escapeHtml(att.name)}">${escapeHtml(att.name)}</div>
          <div class="file-size">${formatFileSize(att.size)}</div>
        </div>
        <button class="remove-attachment" title="Remove">&times;</button>
      `;
    }
    div.querySelector('.remove-attachment').addEventListener('click', () => removeAttachment(att.id));
    container.appendChild(div);
  });
}

// ===== Projects =====
function renderProjectSelector() {
  const selector = els.projectSelector;
  while (selector.options.length > 1) selector.remove(1);
  state.projects.forEach((project) => {
    const opt = document.createElement('option');
    opt.value = project.id;
    opt.textContent = project.name;
    selector.appendChild(opt);
  });
  if (state.currentProjectId) {
    selector.value = state.currentProjectId;
  }
}

function saveProjects() {
  state.projects.forEach((project) => {
    project.conversations.forEach((conv) => {
      conv.messages.forEach((msg, idx) => {
        if (msg.attachmentMeta && idx < conv.messages.length - 10) {
          msg.attachmentMeta.forEach((att) => { att.dataUrl = null; });
        }
      });
    });
  });
  try {
    localStorage.setItem('openrouter_projects', JSON.stringify(state.projects));
  } catch (e) {
    alert('Storage is full. Try deleting old conversations or project files.');
  }
}

function openNewProjectModal() {
  state.editingProjectId = null;
  state.pendingProjectFiles = [];
  els.projectModalTitle.textContent = 'New Project';
  els.projectNameInput.value = '';
  els.projectDescInput.value = '';
  els.projectInstructionsInput.value = '';
  els.deleteProjectBtn.classList.add('hidden');
  els.saveProjectBtn.textContent = 'Create Project';
  renderProjectFileList();
  els.projectModal.classList.remove('hidden');
  els.projectNameInput.focus();
}

function openEditProjectModal(projectId) {
  const project = getProject(projectId);
  if (!project) return;
  state.editingProjectId = projectId;
  state.pendingProjectFiles = project.files.map((f) => ({ ...f }));
  els.projectModalTitle.textContent = 'Edit Project';
  els.projectNameInput.value = project.name;
  els.projectDescInput.value = project.description || '';
  els.projectInstructionsInput.value = project.instructions || '';
  els.deleteProjectBtn.classList.remove('hidden');
  els.saveProjectBtn.textContent = 'Save Changes';
  renderProjectFileList();
  els.projectModal.classList.remove('hidden');
  els.projectNameInput.focus();
}

function closeProjectModal() {
  els.projectModal.classList.add('hidden');
  state.editingProjectId = null;
  state.pendingProjectFiles = [];
}

async function addProjectFiles(files) {
  for (const file of files) {
    if (state.pendingProjectFiles.length >= 10) {
      alert('Maximum 10 project files allowed.');
      break;
    }
    if (file.size > 5 * 1024 * 1024) {
      alert(`File "${file.name}" is too large. Max 5MB per file.`);
      continue;
    }
    try {
      const processed = await processFile(file);
      state.pendingProjectFiles.push(processed);
    } catch (err) {
      console.error(`Failed to process project file "${file.name}":`, err);
    }
  }
  renderProjectFileList();
}

function renderProjectFileList() {
  const container = els.projectFileList;
  container.innerHTML = '';
  state.pendingProjectFiles.forEach((file, index) => {
    const entry = document.createElement('div');
    entry.className = 'project-file-entry';
    const ext = file.name.split('.').pop().toUpperCase().slice(0, 4);
    entry.innerHTML = `
      <div class="file-info">
        <div class="file-icon">${ext}</div>
        <span class="file-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
        <span class="file-size">${formatFileSize(file.size)}</span>
      </div>
      <button class="remove-file-btn" title="Remove">&times;</button>
    `;
    entry.querySelector('.remove-file-btn').addEventListener('click', () => {
      state.pendingProjectFiles.splice(index, 1);
      renderProjectFileList();
    });
    container.appendChild(entry);
  });
}

function saveProject() {
  const name = els.projectNameInput.value.trim();
  if (!name) {
    els.projectNameInput.focus();
    return;
  }

  const description = els.projectDescInput.value.trim();
  const instructions = els.projectInstructionsInput.value.trim();
  const files = state.pendingProjectFiles.map((f) => ({
    id: f.id, name: f.name, size: f.size, type: f.type, category: f.category,
    textContent: f.textContent, dataUrl: f.dataUrl,
  }));

  const isNewProject = !state.editingProjectId;
  if (state.editingProjectId) {
    const project = getProject(state.editingProjectId);
    if (project) {
      project.name = name;
      project.description = description;
      project.instructions = instructions;
      project.files = files;
      project.updatedAt = Date.now();
    }
  } else {
    const project = {
      id: generateId('prj'),
      name, description, instructions, files,
      conversations: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    state.projects.unshift(project);
    state.currentProjectId = project.id;
    els.projectSelector.value = project.id;
  }

  saveProjects();
  renderProjectSelector();
  renderSidebarContent();
  closeProjectModal();

  // closeProjectModal() clears editingProjectId, so use the flag captured above.
  if (isNewProject) {
    newChat();
  }
}

function deleteCurrentProject() {
  if (!state.editingProjectId) return;
  const project = getProject(state.editingProjectId);
  if (!project) return;

  const convCount = project.conversations.length;
  const msg = convCount > 0
    ? `Delete "${project.name}" and its ${convCount} conversation(s)? This cannot be undone.`
    : `Delete "${project.name}"? This cannot be undone.`;
  if (!confirm(msg)) return;

  project.conversations.forEach((c) => cancelVideoPollsForConversation(c));
  state.projects = state.projects.filter((p) => p.id !== state.editingProjectId);
  if (state.currentProjectId === state.editingProjectId) {
    state.currentProjectId = null;
    state.currentConvId = null;
  }

  saveProjects();
  renderProjectSelector();
  closeProjectModal();
  els.projectSelector.value = '';
  renderSidebarContent();
  newChat();
}

// ===== Sidebar Rendering =====
function renderSidebarContent() {
  const container = els.sidebarContent;
  container.innerHTML = '';

  if (!state.currentProjectId) {
    const listDiv = document.createElement('div');
    listDiv.className = 'sidebar-conversations';
    container.appendChild(listDiv);
    renderConversationListInto(listDiv, state.conversations);
    return;
  }

  const project = getCurrentProject();
  if (!project) return;

  // Project header
  const header = document.createElement('div');
  header.className = 'project-header';
  header.innerHTML = `
    <div class="project-header-top">
      <h3 title="${escapeHtml(project.name)}">${escapeHtml(project.name)}</h3>
      <div class="project-header-actions">
        <button class="edit-project-btn" title="Edit project">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
          </svg>
        </button>
      </div>
    </div>
    ${project.description ? `<div class="project-description">${escapeHtml(project.description)}</div>` : ''}
  `;
  header.querySelector('.edit-project-btn').addEventListener('click', () => openEditProjectModal(project.id));
  container.appendChild(header);

  // Project files
  if (project.files.length > 0) {
    const filesSection = document.createElement('div');
    filesSection.className = 'project-files-section';
    filesSection.innerHTML = `<div class="section-label">Files (${project.files.length})</div>`;
    project.files.forEach((file) => {
      const fileItem = document.createElement('div');
      fileItem.className = 'project-file-item';
      const ext = file.name.split('.').pop().toUpperCase().slice(0, 4);
      fileItem.innerHTML = `<div class="file-icon">${ext}</div><span>${escapeHtml(file.name)}</span>`;
      filesSection.appendChild(fileItem);
    });
    container.appendChild(filesSection);
  }

  // Project instructions summary
  if (project.instructions) {
    const instrDiv = document.createElement('div');
    instrDiv.className = 'project-instructions-summary';
    instrDiv.textContent = project.instructions.slice(0, 120) + (project.instructions.length > 120 ? '...' : '');
    instrDiv.title = 'Click to edit instructions';
    instrDiv.addEventListener('click', () => openEditProjectModal(project.id));
    container.appendChild(instrDiv);
  }

  // Conversations list
  const listDiv = document.createElement('div');
  listDiv.className = 'sidebar-conversations';
  container.appendChild(listDiv);
  renderConversationListInto(listDiv, project.conversations);
}

function renderConversationListInto(container, conversations) {
  container.innerHTML = '';
  conversations.forEach((conv) => {
    const div = document.createElement('div');
    div.className = `conv-item${conv.id === state.currentConvId ? ' active' : ''}`;
    div.innerHTML = `
      <span class="conv-title" title="${escapeHtml(conv.title)}">${escapeHtml(conv.title)}</span>
      <button class="conv-rename" title="Rename">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
        </svg>
      </button>
      <button class="conv-delete" title="Delete">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
        </svg>
      </button>
    `;
    div.addEventListener('click', () => loadConversation(conv.id));
    div.querySelector('.conv-rename').addEventListener('click', (e) => startRenameConversation(conv.id, div, e));
    div.querySelector('.conv-delete').addEventListener('click', (e) => deleteConversation(conv.id, e));
    container.appendChild(div);
  });
}

function startRenameConversation(id, div, e) {
  e.stopPropagation();
  const convs = getActiveConversations();
  const conv = convs.find((c) => c.id === id);
  if (!conv) return;

  const titleEl = div.querySelector('.conv-title');
  const renameBtn = div.querySelector('.conv-rename');
  const deleteBtn = div.querySelector('.conv-delete');

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'conv-title-input';
  input.value = conv.title;

  titleEl.replaceWith(input);
  renameBtn.style.display = 'none';
  deleteBtn.style.display = 'none';
  input.focus();
  input.select();

  let finished = false;
  const finish = (save) => {
    if (finished) return;
    finished = true;
    const newTitle = input.value.trim();
    if (save && newTitle && newTitle !== conv.title) {
      conv.title = newTitle;
      saveCurrentConversations();
    }
    renderSidebarContent();
  };

  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
    if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
  });
  // Re-rendering the sidebar removes the focused input and fires blur, so finish() ignores calls after the first.
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (ev) => ev.stopPropagation());
}

// ===== Conversations =====
function newChat() {
  state.currentConvId = null;
  clearAttachments();
  renderMessages([]);
  els.welcome.classList.remove('hidden');
  renderSidebarContent();
  els.messageInput.focus();
}

function createConversation(firstMessage) {
  const conv = {
    id: generateId('conv'),
    title: firstMessage.slice(0, 80),
    messages: [],
    model: state.selectedModel,
    createdAt: Date.now(),
  };

  if (state.currentProjectId) {
    const project = getCurrentProject();
    if (project) {
      project.conversations.unshift(conv);
      saveProjects();
    }
  } else {
    state.conversations.unshift(conv);
    saveConversations();
  }

  state.currentConvId = conv.id;
  renderSidebarContent();
  return conv;
}

function getCurrentConv() {
  const convs = getActiveConversations();
  return convs.find((c) => c.id === state.currentConvId);
}

function loadConversation(id) {
  state.currentConvId = id;
  const conv = getCurrentConv();
  if (!conv) return;

  if (state.mode === 'chat' && conv.model && state.models.find((m) => m.id === conv.model)) {
    els.modelSelector.value = conv.model;
    state.selectedModel = conv.model;
    updateModelLabel();
  }

  renderMessages(conv.messages);
  renderSidebarContent();
  resumeVideoPolls(conv);
}

function cancelVideoPollsForConversation(conv) {
  if (!conv) return;
  conv.messages.forEach((m) => {
    if (m && m.kind === 'video' && m.status === 'pending') state.videoCancel.add(m.id);
  });
}

function deleteConversation(id, e) {
  e.stopPropagation();
  cancelVideoPollsForConversation(getActiveConversations().find((c) => c.id === id));

  if (state.currentProjectId) {
    const project = getCurrentProject();
    if (project) {
      project.conversations = project.conversations.filter((c) => c.id !== id);
      saveProjects();
    }
  } else {
    state.conversations = state.conversations.filter((c) => c.id !== id);
    saveConversations();
  }

  if (state.currentConvId === id) {
    newChat();
  }
  renderSidebarContent();
}

function saveConversations() {
  state.conversations.forEach((conv) => {
    conv.messages.forEach((msg, idx) => {
      if (msg.attachmentMeta && idx < conv.messages.length - 10) {
        msg.attachmentMeta.forEach((att) => { att.dataUrl = null; });
      }
    });
  });
  try {
    localStorage.setItem('openrouter_conversations', JSON.stringify(state.conversations));
  } catch (e) {
    alert('Storage is full. Try deleting old conversations.');
  }
}

// ===== Messages =====
function renderMessages(messages) {
  els.messages.innerHTML = '';
  if (messages.length === 0) {
    els.messages.appendChild(els.welcome);
    els.welcome.classList.remove('hidden');
    return;
  }

  els.welcome && els.welcome.classList.add('hidden');
  messages.forEach((msg) => {
    if (msg.kind) {
      appendMediaEl(msg);
    } else {
      appendMessageEl(msg.role, msg.content, msg.attachmentMeta, msg.displayText);
    }
  });
  scrollToBottom();
}

function appendMessageEl(role, content, attachmentMeta, displayText) {
  if (els.welcome) els.welcome.classList.add('hidden');

  const div = document.createElement('div');
  div.className = `message ${role}`;
  const avatarLabel = role === 'user' ? 'U' : 'AI';

  div.innerHTML = `
    <div class="message-avatar">${avatarLabel}</div>
    <div class="message-body">
      <div class="message-attachments"></div>
      <div class="message-content"></div>
    </div>
  `;

  const attachmentsEl = div.querySelector('.message-attachments');
  const contentEl = div.querySelector('.message-content');

  if (attachmentMeta && attachmentMeta.length > 0) {
    attachmentMeta.forEach((att) => {
      if (att.category === 'image' && att.dataUrl) {
        const img = document.createElement('img');
        img.src = att.dataUrl;
        img.alt = att.name;
        img.title = att.name;
        img.addEventListener('click', () => openDataUrlInNewTab(att.dataUrl));
        attachmentsEl.appendChild(img);
      } else {
        const fileEl = document.createElement('div');
        fileEl.className = 'message-attachment-file';
        const ext = att.name.split('.').pop().toUpperCase().slice(0, 4);
        fileEl.innerHTML = `<div class="file-icon">${ext}</div><span>${escapeHtml(att.name)}</span>`;
        attachmentsEl.appendChild(fileEl);
      }
    });
  }

  if (role === 'assistant') {
    const textContent = extractTextFromContent(content);
    contentEl.innerHTML = renderMarkdown(textContent || '');
    addCopyButtons(contentEl);
  } else {
    const userText = displayText !== undefined ? displayText : extractTextFromContent(content);
    if (userText) contentEl.textContent = userText;
  }

  els.messages.appendChild(div);
  scrollToBottom();
  return div;
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  }
  return '';
}

// Browsers block top-level navigation to data: URLs, so open a blob: URL instead.
function openDataUrlInNewTab(dataUrl) {
  try {
    const comma = dataUrl.indexOf(',');
    const mime = (dataUrl.slice(0, comma).match(/^data:([^;,]+)/) || [])[1] || 'application/octet-stream';
    const binary = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
    window.open(blobUrl, '_blank');
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  } catch {
    window.open(dataUrl, '_blank');
  }
}

function renderMarkdown(text) {
  if (!text) return '';
  try {
    const html = marked.parse(text, { breaks: true, gfm: true });
    return DOMPurify.sanitize(html);
  } catch {
    return escapeHtml(text);
  }
}

function addCopyButtons(container) {
  container.querySelectorAll('pre').forEach((pre) => {
    const code = pre.querySelector('code');
    if (!code) return;
    const langClass = [...code.classList].find((c) => c.startsWith('language-'));
    const lang = langClass ? langClass.replace('language-', '') : 'code';
    const header = document.createElement('div');
    header.className = 'code-header';
    header.innerHTML = `
      <span>${escapeHtml(lang)}</span>
      <button class="copy-btn" onclick="copyCode(this)">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
        </svg>
        Copy
      </button>
    `;
    pre.insertBefore(header, pre.firstChild);
  });
}

window.copyCode = function (btn) {
  const pre = btn.closest('pre');
  const code = pre.querySelector('code');
  navigator.clipboard.writeText(code.textContent).then(() => {
    btn.textContent = 'Copied!';
    setTimeout(() => {
      btn.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
        </svg>
        Copy
      `;
    }, 1500);
  });
};

function scrollToBottom() {
  els.messagesContainer.scrollTop = els.messagesContainer.scrollHeight;
}

// ===== Build API Messages =====
function buildApiMessages(conv) {
  const messages = [];
  const project = getCurrentProject();

  // 1. System prompt: project instructions + global
  let systemContent = '';
  if (project && project.instructions) {
    systemContent += project.instructions;
  }
  if (state.systemPrompt) {
    if (systemContent) systemContent += '\n\n';
    systemContent += state.systemPrompt;
  }
  if (systemContent) {
    messages.push({ role: 'system', content: systemContent });
  }

  // 2. Inject project files as context
  if (project && project.files.length > 0) {
    const fileParts = [];
    fileParts.push({
      type: 'text',
      text: 'The following files are provided as project context. Use them to inform your responses.',
    });

    project.files.forEach((file) => {
      if (file.category === 'text' && file.textContent) {
        fileParts.push({
          type: 'text',
          text: `[Project File: ${file.name}]\n\`\`\`\n${file.textContent}\n\`\`\``,
        });
      } else if (file.category === 'pdf' && file.dataUrl) {
        fileParts.push({ type: 'text', text: `[Project File: ${file.name}]` });
        fileParts.push({ type: 'file', file: { filename: file.name, file_data: file.dataUrl } });
      } else if (file.category === 'image' && file.dataUrl) {
        fileParts.push({ type: 'text', text: `[Project File: ${file.name}]` });
        fileParts.push({ type: 'image_url', image_url: { url: file.dataUrl } });
      } else if (file.category === 'audio' && file.dataUrl) {
        fileParts.push({ type: 'text', text: `[Project File: ${file.name}]` });
        fileParts.push(buildAudioContentPart(file.name, file.dataUrl));
      } else if (file.category === 'video' && file.dataUrl) {
        fileParts.push({ type: 'text', text: `[Project File: ${file.name}]` });
        fileParts.push(buildVideoContentPart(file.dataUrl));
      } else if (file.category === 'binary') {
        fileParts.push({
          type: 'text',
          text: `[Project File: ${file.name} — binary file, contents not included]`,
        });
      }
    });

    messages.push({ role: 'user', content: fileParts });
    messages.push({ role: 'assistant', content: 'I\'ve reviewed the project files and I\'m ready to help. What would you like to discuss?' });
  }

  // 3. Conversation messages (generated media is not part of the text chat context)
  conv.messages.forEach((m) => {
    if (m.kind) return;
    messages.push({ role: m.role, content: m.content });
  });

  return messages;
}

// ===== Send Message =====
async function sendMessage() {
  if (state.mode !== 'chat') {
    await submitMediaGeneration();
    return;
  }

  const text = els.messageInput.value.trim();
  const attachments = [...state.pendingAttachments];

  if ((!text && attachments.length === 0) || state.isStreaming) return;

  if (!state.apiKey) {
    openSettings();
    return;
  }

  const displayText = text || '(attached files)';
  if (!state.currentConvId) {
    createConversation(displayText);
  }

  const conv = getCurrentConv();

  // Build content for API
  let apiContent;
  if (attachments.length > 0) {
    apiContent = [];
    attachments.forEach((att) => {
      if (att.category === 'text') {
        apiContent.push({ type: 'text', text: `[File: ${att.name}]\n\`\`\`\n${att.textContent}\n\`\`\`` });
      }
    });
    if (text) {
      apiContent.push({ type: 'text', text });
    }
    attachments.forEach((att) => {
      if (att.category === 'image' && att.dataUrl) {
        apiContent.push({ type: 'image_url', image_url: { url: att.dataUrl } });
      } else if (att.category === 'audio' && att.dataUrl) {
        apiContent.push(buildAudioContentPart(att.name, att.dataUrl));
      } else if (att.category === 'video' && att.dataUrl) {
        apiContent.push(buildVideoContentPart(att.dataUrl));
      } else if (att.category === 'pdf' && att.dataUrl) {
        apiContent.push({ type: 'file', file: { filename: att.name, file_data: att.dataUrl } });
      } else if (att.category === 'binary') {
        apiContent.push({ type: 'text', text: `[Attached binary file: ${att.name} (${formatFileSize(att.size)})]` });
      }
    });
  } else {
    apiContent = text;
  }

  const storedMessage = {
    role: 'user',
    content: apiContent,
    displayText: text,
    attachmentMeta: attachments.length > 0
      ? attachments.map((a) => ({
          name: a.name, size: a.size, category: a.category,
          dataUrl: a.category === 'image' ? a.dataUrl : null,
        }))
      : undefined,
  };
  conv.messages.push(storedMessage);
  conv.model = state.selectedModel;
  saveCurrentConversations();

  appendMessageEl('user', apiContent, storedMessage.attachmentMeta, text);
  els.messageInput.value = '';
  els.messageInput.style.height = 'auto';
  clearAttachments();

  // Build messages array for API (project-aware)
  const apiMessages = buildApiMessages(conv);

  // Start streaming
  state.isStreaming = true;
  els.sendBtn.classList.add('hidden');
  els.stopBtn.classList.remove('hidden');
  els.messageInput.disabled = true;

  const assistantDiv = appendMessageEl('assistant', '');
  assistantDiv.classList.add('streaming');
  const contentEl = assistantDiv.querySelector('.message-content');

  let fullResponse = '';
  const startTime = Date.now();

  try {
    state.abortController = new AbortController();

    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': state.apiKey },
      body: JSON.stringify({ model: state.selectedModel, messages: apiMessages }),
      signal: state.abortController.signal,
    });

    if (!res.ok) {
      const rawError = await res.text();
      let message = rawError;
      try {
        const parsedError = JSON.parse(rawError);
        message = (typeof parsedError.error === 'string' ? parsedError.error : parsedError.error?.message) || rawError;
      } catch { /* keep raw text */ }
      throw new Error(message || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6).trim();
        if (data === '[DONE]') continue;
        let parsed;
        try {
          parsed = JSON.parse(data);
        } catch {
          continue; // skip malformed chunks
        }
        if (parsed.error) {
          throw new Error(parsed.error.message || (typeof parsed.error === 'string' ? parsed.error : 'The request failed'));
        }
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          fullResponse += delta;
          contentEl.innerHTML = renderMarkdown(fullResponse);
          scrollToBottom();
        }
      }
    }

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    const metaDiv = document.createElement('div');
    metaDiv.className = 'message-meta';
    metaDiv.textContent = `${elapsed}s`;
    assistantDiv.querySelector('.message-body').appendChild(metaDiv);

    conv.messages.push({ role: 'assistant', content: fullResponse });
    saveCurrentConversations();
  } catch (err) {
    if (err.name === 'AbortError') {
      if (fullResponse) {
        conv.messages.push({ role: 'assistant', content: fullResponse });
        saveCurrentConversations();
      }
    } else {
      contentEl.innerHTML = `<div class="message-error">Error: ${escapeHtml(err.message)}</div>`;
    }
  } finally {
    addCopyButtons(contentEl);
    assistantDiv.classList.remove('streaming');
    state.isStreaming = false;
    state.abortController = null;
    els.sendBtn.classList.remove('hidden');
    els.stopBtn.classList.add('hidden');
    els.messageInput.disabled = false;
    els.messageInput.focus();
  }
}

function stopStreaming() {
  if (state.abortController) state.abortController.abort();
}

// ===== Media Generation (image / speech / video) =====
const MEDIA_AVATARS = {
  image: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>',
  speech: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>',
  video: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>',
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function appendMediaEl(msg) {
  if (els.welcome) els.welcome.classList.add('hidden');

  const div = document.createElement('div');
  div.className = `message media-message ${msg.kind}`;
  div.dataset.msgId = msg.id || '';

  const avatar = document.createElement('div');
  avatar.className = 'message-avatar media-avatar';
  avatar.innerHTML = MEDIA_AVATARS[msg.kind] || MEDIA_AVATARS.image;

  const body = document.createElement('div');
  body.className = 'message-body media-body';

  const promptEl = document.createElement('div');
  promptEl.className = 'media-prompt';
  promptEl.textContent = msg.prompt || '';
  body.appendChild(promptEl);

  const content = document.createElement('div');
  content.className = 'media-content';
  body.appendChild(content);

  div.appendChild(avatar);
  div.appendChild(body);
  renderMediaContent(content, msg);
  els.messages.appendChild(div);
  scrollToBottom();
  return div;
}

function renderMediaContent(container, msg) {
  container.innerHTML = '';
  const messageEl = container.closest('.message');
  const pinToBottom = () => {
    if (messageEl && messageEl === els.messages.lastElementChild) scrollToBottom();
  };

  if (msg.status === 'pending') {
    const status = document.createElement('div');
    status.className = 'media-status';
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    const text = document.createElement('span');
    text.className = 'media-status-text';
    if (msg.kind === 'video') {
      text.textContent = msg.videoStatus ? videoStatusText(msg, Date.now()) : 'Submitting video job…';
    } else {
      text.textContent = msg.kind === 'image' ? 'Generating image…' : 'Generating speech…';
    }
    status.appendChild(spinner);
    status.appendChild(text);
    container.appendChild(status);

    if (msg.kind === 'video') {
      const cancel = document.createElement('button');
      cancel.className = 'media-cancel-btn';
      cancel.textContent = 'Stop waiting';
      cancel.addEventListener('click', () => { state.videoCancel.add(msg.id); });
      container.appendChild(cancel);
    }
    return;
  }

  if (msg.status === 'error') {
    const err = document.createElement('div');
    err.className = 'message-error';
    err.textContent = `Error: ${msg.error || 'Generation failed'}`;
    container.appendChild(err);
    return;
  }

  const media = Array.isArray(msg.media) ? msg.media : [];

  if (msg.kind === 'image') {
    const grid = document.createElement('div');
    grid.className = 'media-grid';
    media.forEach((item, idx) => {
      const fig = document.createElement('figure');
      fig.className = 'media-item';
      const img = document.createElement('img');
      img.src = item.url;
      img.alt = `${msg.prompt || 'Generated image'} (${idx + 1})`;
      img.loading = 'lazy';
      img.addEventListener('click', () => window.open(item.url, '_blank', 'noopener'));
      img.addEventListener('load', pinToBottom);
      fig.appendChild(img);
      grid.appendChild(fig);
    });
    container.appendChild(grid);
  } else if (msg.kind === 'speech') {
    media.forEach((item) => {
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = item.url;
      audio.className = 'media-audio';
      container.appendChild(audio);
    });
  } else if (msg.kind === 'video') {
    media.forEach((item) => {
      const video = document.createElement('video');
      video.controls = true;
      video.preload = 'metadata';
      video.playsInline = true;
      video.src = item.url;
      video.className = 'media-video';
      video.addEventListener('loadedmetadata', pinToBottom);
      container.appendChild(video);
    });
  }

  if (media.length > 0) {
    const actions = document.createElement('div');
    actions.className = 'media-actions';
    media.forEach((item, idx) => {
      const link = document.createElement('a');
      link.href = item.url;
      link.className = 'media-action-btn';
      link.target = '_blank';
      link.rel = 'noopener';
      link.download = (String(item.url).split('/').pop() || 'download').split('?')[0];
      link.textContent = media.length > 1 ? `Download ${idx + 1}` : 'Download';
      actions.appendChild(link);
    });
    container.appendChild(actions);
  }

  const meta = document.createElement('div');
  meta.className = 'media-meta';
  const bits = [msg.modelName || msg.model];
  if (msg.kind === 'speech') {
    if (msg.voice) bits.push(`voice: ${msg.voice}`);
    if (msg.format) bits.push(msg.format);
  }
  meta.textContent = bits.filter(Boolean).join(' · ');
  container.appendChild(meta);
}

function updateMediaEl(msg, conv) {
  if (state.currentConvId !== conv.id) return;
  const el = els.messages.querySelector(`[data-msg-id="${msg.id}"]`);

  if (!conv.messages.includes(msg)) {
    // Cancelled before anything was produced: remove the placeholder card.
    if (el) el.remove();
    if (conv.messages.length === 0) renderMessages([]);
    return;
  }
  if (!el) {
    renderMessages(conv.messages);
    return;
  }
  const content = el.querySelector('.media-content');
  if (content) renderMediaContent(content, msg);
  scrollToBottom();
}

function videoStatusText(msg, startedAt) {
  const elapsed = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  const label = msg.videoStatus === 'in_progress' ? 'Generating video' : 'Queued';
  const progress = msg.progress !== null && msg.progress !== undefined && Number.isFinite(Number(msg.progress))
    ? ` · ${Math.round(Number(msg.progress))}%`
    : '';
  return `${label}…${progress} · ${elapsed}s`;
}

function updateVideoPendingText(msg, conv, startedAt) {
  if (state.currentConvId !== conv.id) return;
  const el = els.messages.querySelector(`[data-msg-id="${msg.id}"]`);
  if (!el) return;
  const statusEl = el.querySelector('.media-status-text');
  if (statusEl) statusEl.textContent = videoStatusText(msg, startedAt);
}

async function sleepUnlessCancelled(msgId, ms) {
  let remaining = ms;
  while (remaining > 0) {
    if (state.videoCancel.has(msgId)) return false;
    const step = Math.min(250, remaining);
    await sleep(step);
    remaining -= step;
  }
  return !state.videoCancel.has(msgId);
}

async function pollVideoGeneration(msg, conv) {
  if (!msg.jobId || state.pollingJobs.has(msg.id)) return;
  state.pollingJobs.add(msg.id);
  const startedAt = Date.now();
  let failures = 0;

  try {
    while (true) {
      const keepGoing = await sleepUnlessCancelled(msg.id, 4000);
      if (!keepGoing) {
        state.videoCancel.delete(msg.id);
        msg.status = 'error';
        msg.error = 'Stopped waiting. The video job may still finish on OpenRouter.';
        saveCurrentConversations();
        updateMediaEl(msg, conv);
        return;
      }

      let res;
      let raw = '';
      try {
        res = await fetch(`/api/videos/${encodeURIComponent(msg.jobId)}`, {
          headers: { 'X-Api-Key': state.apiKey },
        });
        raw = await res.text();
      } catch (err) {
        failures += 1;
        if (failures >= 3) throw new Error('Could not reach the server while checking the video job');
        continue;
      }

      let data = null;
      try { data = JSON.parse(raw); } catch { /* ignore non-JSON */ }
      if (!res.ok) {
        failures += 1;
        if (failures >= 3) throw new Error(parseErrorMessage(raw, data, res.status));
        continue;
      }
      failures = 0;

      if (data.status === 'completed' && data.url) {
        msg.status = 'done';
        msg.media = [{ url: data.url, media_type: data.media_type || 'video/mp4' }];
        delete msg.videoStatus;
        delete msg.progress;
        saveCurrentConversations();
        updateMediaEl(msg, conv);
        return;
      }
      if (data.status === 'failed' || data.status === 'cancelled' || data.status === 'expired') {
        throw new Error(data.error || `Video generation ${data.status}`);
      }

      msg.videoStatus = data.status || 'pending';
      msg.progress = data.progress;
      updateVideoPendingText(msg, conv, startedAt);
    }
  } catch (err) {
    msg.status = 'error';
    msg.error = err.message || 'Video generation failed';
    saveCurrentConversations();
    updateMediaEl(msg, conv);
  } finally {
    state.pollingJobs.delete(msg.id);
  }
}

function resumeVideoPolls(conv) {
  let changed = false;
  conv.messages.forEach((msg) => {
    if (!msg || msg.kind !== 'video' || msg.status !== 'pending') return;
    if (msg.jobId) {
      pollVideoGeneration(msg, conv);
    } else {
      msg.status = 'error';
      msg.error = 'Video job was interrupted before it started.';
      changed = true;
    }
  });
  if (changed) {
    saveCurrentConversations();
    if (state.currentConvId === conv.id) renderMessages(conv.messages);
  }
}

async function submitMediaGeneration() {
  const text = els.messageInput.value.trim();
  if (!text || state.isStreaming) return;

  if (!state.apiKey) {
    openSettings();
    return;
  }

  const mode = state.mode;
  const model = getSelectedMediaModel();
  if (!model) return;

  const params = getModelParamDescriptors(mode, model);
  const options = buildMediaRequestOptions(mode, params);
  const images = state.pendingAttachments.filter((a) => a.category === 'image' && a.dataUrl);
  const body = { model: model.id, ...options };

  if (mode === 'image') {
    body.prompt = text;
    if (images.length > 0) {
      const refRange = params.input_references && params.input_references.type === 'range' ? params.input_references : null;
      const maxRefs = refRange ? Number(refRange.max) : 0;
      if (!refRange || !(maxRefs >= 1)) {
        alert('This image model does not accept reference images.');
        return;
      }
      body.input_references = images.slice(0, maxRefs)
        .map((a) => ({ type: 'image_url', image_url: { url: a.dataUrl } }));
    }
  } else if (mode === 'speech') {
    body.input = text;
  } else if (mode === 'video') {
    body.prompt = text;
    if (images.length > 2) {
      alert('Video mode accepts at most 2 images: the first frame and the last frame.');
      return;
    }
    if (images.length > 0) {
      const frames = model.supported_frame_images || [];
      if (!frames.includes('first_frame')) {
        alert('This video model does not accept frame images.');
        return;
      }
      body.frame_images = [{ type: 'image_url', image_url: { url: images[0].dataUrl }, frame_type: 'first_frame' }];
      if (images.length > 1) {
        if (!frames.includes('last_frame')) {
          alert('This video model accepts a first-frame image only (no last frame).');
          return;
        }
        body.frame_images.push({ type: 'image_url', image_url: { url: images[1].dataUrl }, frame_type: 'last_frame' });
      }
    }
  }

  const endpoint = mode === 'image' ? '/api/images/generate'
    : mode === 'speech' ? '/api/tts'
    : '/api/videos/generate';

  if (!state.currentConvId) createConversation(text);
  const conv = getCurrentConv();
  if (!conv) return;

  const msg = {
    id: generateId('msg'),
    role: 'assistant',
    kind: mode,
    prompt: text,
    model: model.id,
    modelName: model.name || model.id,
    status: 'pending',
    createdAt: Date.now(),
  };
  if (mode === 'speech') {
    msg.voice = options.voice || '';
    msg.format = options.response_format || '';
  }

  conv.messages.push(msg);
  saveCurrentConversations();

  els.messageInput.value = '';
  els.messageInput.style.height = 'auto';
  clearAttachments();

  appendMediaEl(msg);
  state.isStreaming = true;
  els.sendBtn.classList.add('hidden');
  els.stopBtn.classList.remove('hidden');
  els.messageInput.disabled = true;
  state.abortController = new AbortController();

  let startPolling = false;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': state.apiKey },
      body: JSON.stringify(body),
      signal: state.abortController.signal,
    });
    const raw = await res.text();
    let data = null;
    try { data = JSON.parse(raw); } catch { /* keep raw */ }
    if (!res.ok) throw new Error(parseErrorMessage(raw, data, res.status));
    if (!data) throw new Error('Invalid response from server');

    if (mode === 'video') {
      if (!data.id) throw new Error('Server did not return a video job id');
      msg.jobId = data.id;
      msg.videoStatus = data.status || 'pending';
      saveCurrentConversations();
      startPolling = true;
    } else if (mode === 'image') {
      msg.media = Array.isArray(data.images) ? data.images.filter((i) => i && i.url) : [];
      if (msg.media.length === 0) throw new Error('No image was returned');
      msg.status = 'done';
      saveCurrentConversations();
    } else {
      if (!data.url) throw new Error('No audio was returned');
      msg.media = [{ url: data.url, media_type: data.media_type || 'audio/mpeg' }];
      if (data.format) msg.format = data.format;
      msg.status = 'done';
      saveCurrentConversations();
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      const idx = conv.messages.indexOf(msg);
      if (idx !== -1) conv.messages.splice(idx, 1);
      saveCurrentConversations();
    } else {
      msg.status = 'error';
      msg.error = err.message || 'Generation failed';
      saveCurrentConversations();
    }
  } finally {
    state.isStreaming = false;
    state.abortController = null;
    els.sendBtn.classList.remove('hidden');
    els.stopBtn.classList.add('hidden');
    els.messageInput.disabled = false;
    els.messageInput.focus();
    updateMediaEl(msg, conv);
  }

  if (startPolling) pollVideoGeneration(msg, conv);
}

// ===== Settings =====
function openSettings() {
  els.settingsModal.classList.remove('hidden');
  els.apiKeyInput.value = state.apiKey;
  els.systemPromptInput.value = state.systemPrompt;
  els.apiKeyInput.focus();
}

function closeSettings() {
  els.settingsModal.classList.add('hidden');
}

function saveSettings() {
  const newKey = els.apiKeyInput.value.trim();
  const keyChanged = newKey !== state.apiKey;
  state.apiKey = newKey;
  state.systemPrompt = els.systemPromptInput.value.trim();
  localStorage.setItem('openrouter_api_key', state.apiKey);
  localStorage.setItem('openrouter_system_prompt', state.systemPrompt);
  applyTheme(state.theme);
  if (keyChanged && state.apiKey) {
    state.catalogsLoaded = { image: false, speech: false, video: false };
    state.imageModels = [];
    state.ttsModels = [];
    state.videoModels = [];
    fetchModels();
    if (state.mode !== 'chat') ensureCatalogForMode(state.mode);
  }
  closeSettings();
}

// ===== Start =====
init();

const APP_VERSION = '1.1.2';
const DB_NAME = 'meu-player-db';
const DB_VERSION = 1;
const audio = document.querySelector('#audio');
const $ = (s) => document.querySelector(s);
const state = { songs: [], playlists: [], queue: [], currentIndex: -1, objectUrl: null, shuffle: false, repeat: 'off', selectedSong: null, selectedPlaylist: null, installPrompt: null, saveTimer: null };

function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('playlists')) db.createObjectStore('playlists', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('inbox')) db.createObjectStore('inbox', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function storeAction(store, mode, action) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    let tx, request;
    try {
      tx = db.transaction(store, mode);
      request = action(tx.objectStore(store));
    } catch (error) {
      db.close();
      reject(error);
      return;
    }
    tx.oncomplete = () => { db.close(); resolve(request.result); };
    tx.onabort = () => { db.close(); reject(tx.error || request.error || new Error('Gravação interrompida')); };
  });
}
const getAll = (s) => storeAction(s, 'readonly', (o) => o.getAll());
const put = (s, v) => storeAction(s, 'readwrite', (o) => o.put(v));
const remove = (s, k) => storeAction(s, 'readwrite', (o) => o.delete(k));
const get = (s, k) => storeAction(s, 'readonly', (o) => o.get(k));

function id() { return crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`; }
function formatTime(value) { if (!Number.isFinite(value)) return '0:00'; const m = Math.floor(value / 60); return `${m}:${String(Math.floor(value % 60)).padStart(2, '0')}`; }
function safeText(value) { return String(value || '').replace(/[\u0000-\u001f]/g, '').trim(); }
function baseName(name) { return name.replace(/\.[^.]+$/, ''); }
function status(message) { $('#status').textContent = message; }
function updateConnection() { const online = navigator.onLine; const badge = $('#connectionStatus'); badge.textContent = online ? 'Online' : 'Offline'; badge.className = `connection ${online ? 'online' : 'offline'}`; }
function savePlaybackSoon() { clearTimeout(state.saveTimer); state.saveTimer = setTimeout(savePlayback, 250); }
async function savePlayback() { const currentId = state.queue[state.currentIndex] || null; await put('settings', { key: 'playback', currentId, queue: state.queue, position: audio.currentTime || 0, shuffle: state.shuffle, repeat: state.repeat, volume: audio.volume }); }

function syncSafe(bytes) {
  let value = ''; for (let i = 0; i < bytes.length; i += 0x8000) value += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return value;
}
function decodeText(bytes, encoding = 3) {
  try {
    if (encoding === 0) return safeText(new TextDecoder('windows-1252').decode(bytes));
    if (encoding === 1) return safeText(new TextDecoder(bytes[0] === 0xfe ? 'utf-16be' : 'utf-16').decode(bytes));
    if (encoding === 2) return safeText(new TextDecoder('utf-16be').decode(bytes));
    return safeText(new TextDecoder('utf-8').decode(bytes));
  } catch { return safeText(syncSafe(bytes)); }
}
function readID3(buffer) {
  const b = new Uint8Array(buffer); const out = {};
  if (b.length < 10 || syncSafe(b.subarray(0, 3)) !== 'ID3') return out;
  const version = b[3]; const tagSize = ((b[6] & 127) << 21) | ((b[7] & 127) << 14) | ((b[8] & 127) << 7) | (b[9] & 127);
  let p = 10; const end = Math.min(b.length, 10 + tagSize);
  while (p + 10 <= end) {
    const frame = syncSafe(b.subarray(p, p + 4));
    const size = version === 4 ? ((b[p+4]&127)<<21)|((b[p+5]&127)<<14)|((b[p+6]&127)<<7)|(b[p+7]&127) : ((b[p+4]<<24)>>>0)|(b[p+5]<<16)|(b[p+6]<<8)|b[p+7];
    if (!/^[A-Z0-9]{4}$/.test(frame) || size <= 0 || p + 10 + size > end) break;
    const data = b.subarray(p + 10, p + 10 + size); if (data.length > 1 && frame[0] === 'T') {
      const text = decodeText(data.subarray(1), data[0]); if (frame === 'TIT2') out.title = text; if (frame === 'TPE1') out.artist = text; if (frame === 'TALB') out.album = text;
    } p += 10 + size;
  }
  return out;
}
async function fingerprint(file) {
  const head = await file.slice(0, Math.min(file.size, 65536)).arrayBuffer();
  if (crypto.subtle) return [...new Uint8Array(await crypto.subtle.digest('SHA-256', head))].map((x) => x.toString(16).padStart(2, '0')).join('') + `-${file.size}`;
  return `${file.name}-${file.size}-${file.lastModified}`;
}
function probeDuration(file) {
  return new Promise((resolve) => { const a = new Audio(); const url = URL.createObjectURL(file); const done = (v=0) => { URL.revokeObjectURL(url); resolve(v); }; a.onloadedmetadata = () => done(a.duration); a.onerror = () => done(); a.src = url; setTimeout(done, 7000); });
}

async function importFiles(fileList, source = 'seletor') {
  const files = [...fileList].filter((f) => f.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|flac)$/i.test(f.name));
  if (!files.length) { $('#importResult').textContent = 'Nenhum arquivo de áudio compatível foi escolhido.'; return; }
  $('#importProgress').hidden = false; $('#importProgress').max = files.length; let imported = 0, duplicates = 0, failed = 0;
  const known = new Set(state.songs.map((s) => s.fingerprint));
  for (const file of files) {
    try {
      const fp = await fingerprint(file); if (known.has(fp)) { duplicates++; $('#importProgress').value++; continue; }
      let tags = {}; if (/\.mp3$/i.test(file.name) || file.type === 'audio/mpeg') tags = readID3(await file.slice(0, Math.min(file.size, 1024 * 1024)).arrayBuffer());
      const song = { id: id(), name: file.name, title: tags.title || baseName(file.name), artist: tags.artist || '', album: tags.album || '', duration: await probeDuration(file), type: file.type || 'audio/mpeg', size: file.size, fingerprint: fp, addedAt: Date.now(), source, blob: file };
      await put('songs', song); state.songs.push(song); known.add(fp); imported++;
    } catch (error) { console.error(error); failed++; }
    $('#importProgress').value++;
  }
  $('#importProgress').hidden = true; $('#importResult').textContent = `${imported} importada(s), ${duplicates} duplicada(s), ${failed} falha(s).`;
  renderSongs(); updateStorage(); status(`${state.songs.length} música(s) na biblioteca`);
}

function songMeta(song) { return [song.artist || 'Artista desconhecido', song.album, formatTime(song.duration)].filter(Boolean).join(' • '); }
function renderSongs() {
  const query = safeText($('#searchInput').value).toLocaleLowerCase('pt-BR');
  const list = state.songs.filter((s) => [s.title, s.artist, s.album, s.name].join(' ').toLocaleLowerCase('pt-BR').includes(query));
  $('#songList').replaceChildren(...list.map((song) => {
    const row = document.createElement('div'); row.className = `song${state.queue[state.currentIndex] === song.id ? ' current' : ''}`;
    const main = document.createElement('button'); main.className = 'song-main'; main.innerHTML = `<div class="song-title"></div><div class="song-meta"></div>`; main.querySelector('.song-title').textContent = song.title; main.querySelector('.song-meta').textContent = songMeta(song); main.onclick = () => playQueue(list.map((x) => x.id), list.indexOf(song));
    const more = document.createElement('button'); more.className = 'more'; more.textContent = '•••'; more.setAttribute('aria-label', `Opções de ${song.title}`); more.onclick = () => { state.selectedSong = song; $('#songDialogTitle').textContent = song.title; $('#songDialog').showModal(); };
    row.append(main, more); return row;
  }));
  $('#emptyLibrary').hidden = list.length > 0;
}
function renderPlaylists() {
  $('#playlistList').replaceChildren(...state.playlists.map((p) => {
    const row = document.createElement('div'); row.className = 'playlist'; const main = document.createElement('button'); main.className = 'playlist-main'; main.innerHTML = '<div class="playlist-title"></div><div class="playlist-meta"></div>'; main.querySelector('.playlist-title').textContent = p.name; main.querySelector('.playlist-meta').textContent = `${p.songIds.length} música(s)`; main.onclick = () => openPlaylist(p);
    const more = document.createElement('button'); more.className = 'more'; more.textContent = '•••'; more.onclick = () => { state.selectedPlaylist = p; $('#playlistDialogTitle').textContent = p.name; $('#playlistDialog').showModal(); }; row.append(main, more); return row;
  })); $('#emptyPlaylists').hidden = state.playlists.length > 0;
}
function openPlaylist(p) { if (!p.songIds.length) return alert('Esta playlist está vazia.'); playQueue(p.songIds); showView('playerView'); }
function renderQueue() {
  $('#queueList').replaceChildren(...state.queue.map((songId, index) => { const song = state.songs.find((s) => s.id === songId); const row = document.createElement('button'); row.className = `queue-item${index === state.currentIndex ? ' current' : ''}`; row.textContent = song ? `${index + 1}. ${song.title}` : 'Música removida'; row.onclick = () => loadIndex(index, true); return row; }));
}

async function playQueue(ids, index = 0) { const valid = ids.filter((songId) => state.songs.some((s) => s.id === songId)); const wantedId = valid[Math.max(0, index)]; state.queue = state.shuffle ? shuffleCopy(valid) : valid; await loadIndex(Math.max(0, state.queue.indexOf(wantedId)), true); }
function shuffleCopy(items) { const copy = [...items]; for (let i = copy.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [copy[i], copy[j]] = [copy[j], copy[i]]; } return copy; }
async function loadIndex(index, autoplay = false) {
  if (!state.queue.length) return; state.currentIndex = (index + state.queue.length) % state.queue.length; const song = state.songs.find((s) => s.id === state.queue[state.currentIndex]); if (!song) return next();
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl); state.objectUrl = URL.createObjectURL(song.blob); audio.src = state.objectUrl;
  $('#nowTitle').textContent = song.title; $('#nowArtist').textContent = [song.artist, song.album].filter(Boolean).join(' • ') || 'Artista desconhecido'; $('#duration').textContent = formatTime(song.duration); updateMediaSession(song); renderSongs(); renderQueue();
  savePlaybackSoon(); if (autoplay) try { await audio.play(); } catch { status('Toque em reproduzir para iniciar o áudio'); }
}
function next(fromEnded = false) { if (!state.queue.length) return; if (fromEnded && state.repeat === 'one') { audio.currentTime = 0; audio.play(); return; } if (state.currentIndex + 1 >= state.queue.length && state.repeat === 'off') { audio.pause(); audio.currentTime = 0; savePlaybackSoon(); return; } loadIndex(state.currentIndex + 1, true); }
function previous() { if (audio.currentTime > 3) { audio.currentTime = 0; return; } loadIndex(state.currentIndex - 1, true); }
function updateMediaSession(song) {
  if (!('mediaSession' in navigator)) return; navigator.mediaSession.metadata = new MediaMetadata({ title: song.title, artist: song.artist || 'Artista desconhecido', album: song.album || 'Meu Player' });
}
function setMediaActions() { if (!('mediaSession' in navigator)) return; const actions = { play: () => audio.play(), pause: () => audio.pause(), previoustrack: previous, nexttrack: () => next(false), seekbackward: (d) => { audio.currentTime = Math.max(0, audio.currentTime - (d.seekOffset || 10)); }, seekforward: (d) => { audio.currentTime = Math.min(audio.duration || Infinity, audio.currentTime + (d.seekOffset || 10)); }, seekto: (d) => { if (d.seekTime != null) audio.currentTime = d.seekTime; } }; for (const [name, fn] of Object.entries(actions)) try { navigator.mediaSession.setActionHandler(name, fn); } catch {} }

async function restorePlayback() { const saved = await get('settings', 'playback'); if (!saved) return; state.shuffle = !!saved.shuffle; state.repeat = ['off', 'all', 'one'].includes(saved.repeat) ? saved.repeat : 'off'; audio.volume = Number.isFinite(saved.volume) ? saved.volume : 1; $('#volume').value = audio.volume; $('#shuffleButton').classList.toggle('on', state.shuffle); $('#repeatButton').classList.toggle('on', state.repeat !== 'off'); $('#repeatButton').textContent = state.repeat === 'one' ? '↻1' : '↻'; const ids = (saved.queue || []).filter((songId) => state.songs.some((s) => s.id === songId)); if (saved.currentId && !ids.includes(saved.currentId) && state.songs.some((s) => s.id === saved.currentId)) ids.push(saved.currentId); if (!ids.length) return; state.queue = ids; const index = Math.max(0, ids.indexOf(saved.currentId)); const restorePosition = () => { if (Number.isFinite(saved.position) && saved.position < audio.duration) audio.currentTime = saved.position; }; audio.addEventListener('loadedmetadata', restorePosition, { once: true }); await loadIndex(index, false); if (audio.readyState >= 1) restorePosition(); }

function showView(id) { document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === id)); document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === id)); if (id === 'settingsView') updateStorage(); }
function playlistPicker(song) { $('#pickerTitle').textContent = `Adicionar “${song.title}”`; $('#pickerContent').replaceChildren(...state.playlists.map((p) => { const label = document.createElement('label'); const input = document.createElement('input'); input.type = 'checkbox'; input.value = p.id; input.checked = p.songIds.includes(song.id); label.append(input, document.createTextNode(p.name)); return label; })); $('#pickerDialog').dataset.mode = 'playlists'; $('#pickerDialog').showModal(); }
function songPicker(playlist) { $('#pickerTitle').textContent = `Músicas de “${playlist.name}”`; $('#pickerContent').replaceChildren(...state.songs.map((s) => { const label = document.createElement('label'); const input = document.createElement('input'); input.type = 'checkbox'; input.value = s.id; input.checked = playlist.songIds.includes(s.id); label.append(input, document.createTextNode(`${s.title} — ${s.artist || 'desconhecido'}`)); return label; })); $('#pickerDialog').dataset.mode = 'songs'; $('#pickerDialog').showModal(); }
function orderPlaylist(playlist) {
  if (playlist.songIds.length < 2) return alert('A playlist precisa ter pelo menos duas músicas para alterar a ordem.');
  $('#pickerTitle').textContent = `Ordem de “${playlist.name}”`; $('#pickerDialog').dataset.mode = 'order';
  const draw = () => { $('#pickerContent').replaceChildren(...playlist.songIds.map((songId, index) => { const song = state.songs.find((s) => s.id === songId); const row = document.createElement('div'); row.className = 'order-row'; const name = document.createElement('span'); name.textContent = `${index + 1}. ${song?.title || 'Música removida'}`; const up = document.createElement('button'); up.type = 'button'; up.textContent = '↑'; up.disabled = index === 0; up.onclick = () => { [playlist.songIds[index - 1], playlist.songIds[index]] = [playlist.songIds[index], playlist.songIds[index - 1]]; draw(); }; const down = document.createElement('button'); down.type = 'button'; down.textContent = '↓'; down.disabled = index === playlist.songIds.length - 1; down.onclick = () => { [playlist.songIds[index + 1], playlist.songIds[index]] = [playlist.songIds[index], playlist.songIds[index + 1]]; draw(); }; row.append(name, up, down); return row; })); };
  draw(); $('#pickerDialog').showModal();
}
function removeSongsPicker(playlist) {
  const dialog = $('#pickerDialog');
  const content = $('#pickerContent');
  $('#pickerTitle').textContent = `Remover de “${playlist.name}”`;
  dialog.dataset.mode = 'remove';
  const songs = new Map(state.songs.map(song => [song.id, song]));
  content.replaceChildren(...playlist.songIds.map(songId => {
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = songId;
    label.append(checkbox, document.createTextNode(songs.get(songId)?.title || 'Faixa indisponível'));
    return label;
  }));
  const hint = document.createElement('p');
  hint.textContent = playlist.songIds.length
    ? 'Marque as faixas que quer retirar e toque em Salvar.'
    : 'Esta playlist está vazia.';
  content.prepend(hint);
  dialog.showModal();
}

async function removePlaylistSongs(playlist, songIds) {
  const removed = new Set(songIds);
  if (!removed.size) return;
  const updated = { ...playlist, songIds: playlist.songIds.filter(id => !removed.has(id)) };
  try {
    await put('playlists', updated);
    playlist.songIds = updated.songIds;
    renderPlaylists();
    status('Playlist atualizada');
  } catch (error) {
    console.error(error);
    alert('Não foi possível atualizar a playlist. Tente novamente.');
  }
}

async function savePicker() { const mode = $('#pickerDialog').dataset.mode; const selected = [...$('#pickerContent').querySelectorAll('input:checked')].map((x) => x.value); if (mode === 'remove') return removePlaylistSongs(state.selectedPlaylist, selected); if (mode === 'playlists') { for (const p of state.playlists) { p.songIds = selected.includes(p.id) ? [...new Set([...p.songIds, state.selectedSong.id])] : p.songIds.filter((x) => x !== state.selectedSong.id); await put('playlists', p); } } else if (mode === 'songs') { state.selectedPlaylist.songIds = selected; await put('playlists', state.selectedPlaylist); } else if (mode === 'order') await put('playlists', state.selectedPlaylist); renderPlaylists(); }

async function exportBackup() {
  status('Preparando backup…'); const songs = state.songs.map((s) => ({ ...s, blob: undefined }));
  for (let i = 0; i < songs.length; i++) { songs[i].data = await blobToDataURL(state.songs[i].blob); }
  const blob = new Blob([JSON.stringify({ app: 'Meu Player', version: APP_VERSION, exportedAt: new Date().toISOString(), songs, playlists: state.playlists })], { type: 'application/json' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `meu-player-backup-${new Date().toISOString().slice(0,10)}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); status('Backup exportado');
}
function blobToDataURL(blob) { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob); }); }
async function restoreBackup(file) {
  if (!confirm('Restaurar este backup e mesclar com sua biblioteca atual?')) return; const backup = JSON.parse(await file.text()); if (backup.app !== 'Meu Player' || !Array.isArray(backup.songs)) throw new Error('Backup inválido');
  const known = new Set(state.songs.map((s) => s.fingerprint)); for (const item of backup.songs) { if (known.has(item.fingerprint)) continue; const blob = await (await fetch(item.data)).blob(); const song = { ...item, data: undefined, blob }; await put('songs', song); state.songs.push(song); }
  for (const playlist of backup.playlists || []) { const existing = state.playlists.find((p) => p.id === playlist.id); if (existing) Object.assign(existing, playlist); else state.playlists.push(playlist); await put('playlists', playlist); }
  renderSongs(); renderPlaylists(); status('Backup restaurado');
}
async function updateStorage() { const audioBytes = state.songs.reduce((total, song) => total + (song.size || song.blob?.size || 0), 0); const library = `${state.songs.length} música(s) • ${(audioBytes / 1048576).toFixed(1)} MB em áudio.`; if (!navigator.storage?.estimate) { $('#storageInfo').textContent = library; return; } const e = await navigator.storage.estimate(); $('#storageInfo').textContent = `${library} O aplicativo usa ${(e.usage / 1048576).toFixed(1)} MB no total, de aproximadamente ${(e.quota / 1048576).toFixed(0)} MB permitidos.`; }
async function consumeInbox() { const items = await getAll('inbox'); if (!items.length) return; await importFiles(items.map((x) => new File([x.blob], x.name, { type: x.type })), 'compartilhar'); for (const x of items) await remove('inbox', x.id); showView('importView'); }

function bindEvents() {
  document.querySelectorAll('[data-view]').forEach((b) => b.onclick = () => showView(b.dataset.view)); document.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => showView(b.dataset.go));
  $('#searchInput').oninput = renderSongs; $('#fileInput').onchange = (e) => importFiles(e.target.files); $('#playAllButton').onclick = () => playQueue(state.songs.map((s) => s.id)); $('#shuffleAllButton').onclick = () => { state.shuffle = true; $('#shuffleButton').classList.add('on'); playQueue(state.songs.map((s) => s.id)); };
  $('#playButton').onclick = () => { if (!audio.src && state.songs.length) playQueue(state.songs.map((s) => s.id)); else audio.paused ? audio.play() : audio.pause(); }; $('#nextButton').onclick = next; $('#previousButton').onclick = previous;
  $('#shuffleButton').onclick = () => { state.shuffle = !state.shuffle; $('#shuffleButton').classList.toggle('on', state.shuffle); savePlaybackSoon(); };
  $('#repeatButton').onclick = () => { state.repeat = state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off'; $('#repeatButton').textContent = state.repeat === 'one' ? '↻1' : '↻'; $('#repeatButton').classList.toggle('on', state.repeat !== 'off'); savePlaybackSoon(); };
  $('#progress').oninput = (e) => { if (audio.duration) audio.currentTime = audio.duration * e.target.value / 1000; }; $('#volume').oninput = (e) => audio.volume = e.target.value;
  audio.ontimeupdate = () => { $('#progress').value = audio.duration ? audio.currentTime / audio.duration * 1000 : 0; $('#elapsed').textContent = formatTime(audio.currentTime); savePlaybackSoon(); if ('mediaSession' in navigator && audio.duration) try { navigator.mediaSession.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate, position: Math.min(audio.currentTime, audio.duration) }); } catch {} }; audio.onplay = () => { $('#playButton').textContent = '⏸'; if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; }; audio.onpause = () => { $('#playButton').textContent = '▶'; savePlaybackSoon(); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'; }; audio.onended = () => next(true); audio.onerror = () => status('Este formato não pôde ser reproduzido neste aparelho.');
  $('#newPlaylistButton').onclick = async () => { const name = prompt('Nome da nova playlist:'); if (!safeText(name)) return; const p = { id: id(), name: safeText(name), songIds: [], createdAt: Date.now() }; state.playlists.push(p); await put('playlists', p); renderPlaylists(); };
  $('#songDialog').addEventListener('close', async () => { const action = $('#songDialog').returnValue; const song = state.selectedSong; if (action === 'play') playQueue([song.id]); if (action === 'playlist') { if (!state.playlists.length) return alert('Crie uma playlist primeiro.'); playlistPicker(song); } if (action === 'delete' && confirm(`Excluir “${song.title}” do aparelho?`)) { await remove('songs', song.id); state.songs = state.songs.filter((s) => s.id !== song.id); for (const p of state.playlists) { p.songIds = p.songIds.filter((x) => x !== song.id); await put('playlists', p); } renderSongs(); renderPlaylists(); } });
  $('#playlistDialog').addEventListener('close', async () => { const action = $('#playlistDialog').returnValue; const p = state.selectedPlaylist; if (action === 'play') openPlaylist(p); if (action === 'add') songPicker(p); if (action === 'remove') removeSongsPicker(p); if (action === 'order') orderPlaylist(p); if (action === 'rename') { const name = prompt('Novo nome:', p.name); if (safeText(name)) { p.name = safeText(name); await put('playlists', p); renderPlaylists(); } } if (action === 'delete' && confirm(`Excluir a playlist “${p.name}”? As músicas serão mantidas.`)) { await remove('playlists', p.id); state.playlists = state.playlists.filter((x) => x.id !== p.id); renderPlaylists(); } });
  $('#pickerDialog').addEventListener('close', () => { if ($('#pickerDialog').returnValue === 'save') savePicker(); });
  $('#persistButton').onclick = async () => { if (!navigator.storage?.persist) return alert('Este navegador não oferece solicitação de persistência.'); alert(await navigator.storage.persist() ? 'Armazenamento persistente concedido.' : 'O iOS não concedeu armazenamento persistente. Mantenha backups.'); updateStorage(); };
  $('#exportButton').onclick = () => exportBackup().catch((e) => alert(`Não foi possível exportar: ${e.message}`)); $('#restoreInput').onchange = (e) => restoreBackup(e.target.files[0]).catch((err) => alert(`Falha ao restaurar: ${err.message}`));
  $('#installButton').onclick = async () => { if (!state.installPrompt) return; state.installPrompt.prompt(); await state.installPrompt.userChoice; state.installPrompt = null; $('#installButton').hidden = true; };
  addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); state.installPrompt = event; $('#installButton').hidden = false; }); addEventListener('appinstalled', () => { state.installPrompt = null; $('#installButton').hidden = true; status('Aplicativo instalado'); }); addEventListener('online', updateConnection); addEventListener('offline', updateConnection); addEventListener('pagehide', savePlayback); updateConnection();
}

async function init() {
  bindEvents(); setMediaActions(); state.songs = await getAll('songs'); state.playlists = await getAll('playlists'); renderSongs(); renderPlaylists(); await restorePlayback(); $('#appVersion').textContent = `Meu Player v${APP_VERSION}`; status(`${state.songs.length} música(s) na biblioteca`); updateStorage();
  if ('serviceWorker' in navigator) { try { await navigator.serviceWorker.register('./sw.js'); await navigator.serviceWorker.ready; $('#offlineReadiness').textContent = 'Pronto para utilização sem internet neste aparelho.'; status('Aplicativo pronto para uso offline'); } catch (e) { console.error('Service worker', e); $('#offlineReadiness').textContent = 'O modo offline ainda não ficou pronto. Recarregue a página conectado.'; } } else $('#offlineReadiness').textContent = 'Este navegador não oferece instalação offline.';
  await consumeInbox();
}
init().catch((error) => { console.error(error); status('Não foi possível abrir o armazenamento local.'); alert('Falha ao iniciar o aplicativo. Verifique se o modo privado está desativado.'); });

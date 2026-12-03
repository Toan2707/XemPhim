(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const roomId = location.pathname.split('/').filter(Boolean).pop();

  let myId = null;

  // ---------------------------------------------------------------
  // Tiện ích giao diện
  // ---------------------------------------------------------------
  let toastTimer;
  function toast(text) {
    $('toast').textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ($('toast').textContent = ''), 4000);
  }

  function setStatus(text, kind) {
    const el = $('status');
    el.textContent = text;
    el.className = 'status ' + (kind || '');
  }

  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const mm = h ? String(m).padStart(2, '0') : String(m);
    return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
  }

  function addMessage(kind, who, text) {
    const li = document.createElement('li');
    li.className = 'msg ' + kind;
    if (kind === 'sys') {
      li.textContent = text;
    } else {
      if (kind !== 'me') {
        const w = document.createElement('span');
        w.className = 'who';
        w.textContent = who;
        li.appendChild(w);
      }
      const b = document.createElement('span');
      b.className = 'bubble';
      b.textContent = text; // textContent để tránh chèn HTML
      li.appendChild(b);
    }
    const list = $('messages');
    list.appendChild(li);
    list.scrollTop = list.scrollHeight;
  }

  let lastUsers = [];
  function renderUsers(users) {
    lastUsers = users;
    syncChars(users);
    syncPeers(users);
    const box = $('users');
    box.replaceChildren();
    for (const u of users) {
      const el = document.createElement('div');
      el.className = 'user';
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.textContent = (u.name || '?').trim().charAt(0).toUpperCase();
      if (isSafeAvatar(u.avatar)) {
        dot.classList.add('has-img');
        dot.style.backgroundImage = 'url("' + u.avatar + '")';
      }
      const name = document.createElement('span');
      name.textContent = u.id === myId ? u.name + ' (bạn)' : u.name;
      el.append(dot, name);

      if (u.mic) {
        const m = document.createElement('span');
        m.className = 'mic-on';
        m.textContent = '🎙️';
        m.title = 'Đang bật mic';
        el.append(m);
      }
      if (u.id !== myId) {
        // Mỗi người tự chỉnh âm lượng giọng của người kia
        const vol = document.createElement('input');
        vol.type = 'range';
        vol.className = 'vol';
        vol.min = '0'; vol.max = '1'; vol.step = '0.05';
        vol.value = String(volumes.has(u.id) ? volumes.get(u.id) : 1);
        vol.title = 'Âm lượng giọng của ' + u.name;
        vol.setAttribute('aria-label', 'Âm lượng giọng của ' + u.name);
        vol.addEventListener('input', () => setPeerVolume(u.id, Number(vol.value)));
        el.append(vol);
      }
      box.appendChild(el);
    }
  }

  // ---------------------------------------------------------------
  // Nhận diện loại link
  // ---------------------------------------------------------------
  function parseSource(url) {
    const yt = url.match(
      /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/);
    if (yt) return { type: 'youtube', id: yt[1] };
    if (/\.m3u8(\?|#|$)/i.test(url)) return { type: 'hls', url };
    if (/\.(mp4|webm|ogg|mov)(\?|#|$)/i.test(url)) return { type: 'file', url };
    return null;
  }

  // ---------------------------------------------------------------
  // Player: mỗi loại trả về cùng một giao diện
  //   getTime, isPlaying, play, pause, seek, setRate, getRate, destroy
  // và gọi handlers: onReady, onPlay(t), onPause(t), onSeek(t), onRate(r), onBlocked
  // ---------------------------------------------------------------
  function createVideoPlayer(box, src, h) {
    const v = document.createElement('video');
    v.controls = true;
    v.playsInline = true;
    v.preload = 'auto';
    box.replaceChildren(v);

    let hls = null;
    if (src.type === 'hls' && window.Hls && Hls.isSupported()) {
      hls = new Hls();
      hls.loadSource(src.url);
      hls.attachMedia(v);
    } else {
      v.src = src.url; // mp4/webm, hoặc HLS gốc trên Safari
    }

    v.addEventListener('loadedmetadata', () => h.onReady(), { once: true });
    v.addEventListener('play', () => h.onPlay(v.currentTime));
    v.addEventListener('pause', () => { if (!v.ended) h.onPause(v.currentTime); });
    v.addEventListener('seeked', () => { h.onBuffer(false); h.onSeek(v.currentTime); });
    // Đang tải / đệm: để nhân vật biết mà quay sang nhìn
    for (const ev of ['loadstart', 'waiting', 'stalled', 'seeking']) v.addEventListener(ev, () => h.onBuffer(true));
    for (const ev of ['playing', 'canplay', 'pause']) v.addEventListener(ev, () => h.onBuffer(false));
    v.addEventListener('ratechange', () => h.onRate(v.playbackRate));
    v.addEventListener('error', () => h.onError());

    return {
      getTime: () => v.currentTime,
      isPlaying: () => !v.paused,
      play: () => v.play().catch(() => h.onBlocked()),
      pause: () => v.pause(),
      seek: t => { v.currentTime = t; },
      setRate: r => { v.playbackRate = r; },
      getRate: () => v.playbackRate,
      destroy: () => {
        if (hls) hls.destroy();
        v.removeAttribute('src');
        v.load();
        box.replaceChildren();
      },
    };
  }

  let ytApiPromise = null;
  function loadYouTubeApi() {
    if (window.YT && YT.Player) return Promise.resolve();
    if (!ytApiPromise) {
      ytApiPromise = new Promise(resolve => {
        window.onYouTubeIframeAPIReady = resolve;
        const s = document.createElement('script');
        s.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(s);
      });
    }
    return ytApiPromise;
  }

  function createYouTubePlayer(box, videoId, h) {
    const holder = document.createElement('div');
    box.replaceChildren(holder);

    let yt = null;
    let ready = false;
    let destroyed = false;
    let playing = false;
    let rate = 1;
    let lastT = 0;
    let lastAt = performance.now();
    let pollTimer = null;
    const queue = [];
    const whenReady = fn => (ready ? fn() : queue.push(fn));

    // YouTube không có sự kiện "seek", nên phát hiện bằng cách so vị trí thực tế
    // với vị trí dự kiến sau mỗi 400ms. Lệch hơn 1 giây là người dùng đã tua.
    function poll() {
      if (!ready || destroyed) return;
      const now = performance.now();
      const actual = yt.getCurrentTime();
      const expected = lastT + (playing ? ((now - lastAt) / 1000) * rate : 0);
      if (Math.abs(actual - expected) > 1) h.onSeek(actual);
      lastT = actual;
      lastAt = now;
    }

    loadYouTubeApi().then(() => {
      if (destroyed) return;
      yt = new YT.Player(holder, {
        videoId,
        width: '100%',
        height: '100%',
        playerVars: { playsinline: 1, rel: 0, origin: location.origin },
        events: {
          onReady: () => {
            ready = true;
            queue.splice(0).forEach(fn => fn());
            pollTimer = setInterval(poll, 400);
            h.onReady();
          },
          onStateChange: e => {
            if (e.data === YT.PlayerState.BUFFERING) {
              h.onBuffer(true);
            } else if (e.data === YT.PlayerState.PLAYING) {
              h.onBuffer(false);
              playing = true;
              lastT = yt.getCurrentTime();
              lastAt = performance.now();
              h.onPlay(lastT);
            } else if (e.data === YT.PlayerState.PAUSED) {
              h.onBuffer(false);
              playing = false;
              lastT = yt.getCurrentTime();
              lastAt = performance.now();
              h.onPause(lastT);
            }
          },
          onPlaybackRateChange: e => { rate = e.data; h.onRate(rate); },
          onError: () => h.onError(),
        },
      });
    });

    return {
      getTime: () => (ready ? yt.getCurrentTime() : 0),
      isPlaying: () => playing,
      play: () => whenReady(() => yt.playVideo()),
      pause: () => whenReady(() => yt.pauseVideo()),
      seek: t => whenReady(() => {
        lastT = t;
        lastAt = performance.now();
        yt.seekTo(t, true);
      }),
      setRate: r => whenReady(() => yt.setPlaybackRate(r)),
      getRate: () => rate,
      destroy: () => {
        destroyed = true;
        clearInterval(pollTimer);
        if (yt && yt.destroy) yt.destroy();
        box.replaceChildren();
      },
    };
  }

  // ---------------------------------------------------------------
  // Đồng bộ
  // ---------------------------------------------------------------
  const conn = new signalR.HubConnectionBuilder()
    .withUrl('/hubs/room')
    .withAutomaticReconnect()
    .build();

  let player = null;
  let playerReady = false;
  let currentUrl = '';
  let lastSnapshot = null;
  let suppressUntil = 0;
  let blockedHinted = false;
  let buffering = false;

  // Khi mình tự điều khiển player theo lệnh từ xa, trình phát sẽ bắn lại các sự kiện
  // play/pause/seeked. Trong một khoảng ngắn ta bỏ qua chúng để không gửi ngược lên server
  // (nếu không hai máy sẽ tua qua tua lại mãi).
  const silent = (ms = 800) => { suppressUntil = Date.now() + ms; };
  const isSilent = () => Date.now() < suppressUntil;

  function send(action, time) {
    if (isSilent() || !player || !playerReady) return;
    conn.invoke('PlayerAction', action, time, player.getRate()).catch(console.error);
  }

  const handlers = {
    onReady: () => {
      playerReady = true;
      if (lastSnapshot) applyState(lastSnapshot, true);
      updateWatch();
    },
    onBuffer: b => { buffering = b; updateWatch(); },
    onPlay: t => { updateWatch(); send('play', t); },
    onPause: t => { updateWatch(); send('pause', t); },
    onSeek: t => send('seek', t),
    onRate: () => send('rate', player ? player.getTime() : 0),
    onBlocked: () => {
      if (blockedHinted) return;
      blockedHinted = true;
      toast('Trình duyệt chặn tự phát. Hãy bấm vào video một lần để cho phép.');
    },
    onError: () => toast('Không phát được video này. Hãy thử link khác.'),
  };

  function showEmpty() {
    $('playerBox').innerHTML =
      '<div class="empty"><b>Chưa có video</b><span>Dán link vào ô phía trên để cả phòng cùng xem.</span></div>';
  }

  function loadVideo(url) {
    if (player) { player.destroy(); player = null; }
    playerReady = false;
    buffering = false;
    currentUrl = url;

    if (!url) { showEmpty(); updateWatch(); return; }

    const src = parseSource(url);
    if (!src) {
      toast('Link này chưa hỗ trợ đồng bộ. Hãy dùng YouTube, .mp4, .webm hoặc .m3u8.');
      showEmpty();
      return;
    }

    silent(2500); // bỏ qua các sự kiện phát sinh lúc tạo player
    const box = $('playerBox');
    player = src.type === 'youtube'
      ? createYouTubePlayer(box, src.id, handlers)
      : createVideoPlayer(box, src, handlers);
    updateWatch();
  }

  // Đưa player về đúng trạng thái server. force = true khi vừa nhận lệnh mới
  // (dùng ngưỡng lệch nhỏ hơn); false khi chỉ là kiểm tra định kỳ.
  function applyState(s, force) {
    lastSnapshot = s;

    if (s.videoUrl !== currentUrl) { loadVideo(s.videoUrl); return; } // onReady sẽ áp dụng tiếp
    if (!player || !playerReady) return;

    silent();
    if (Math.abs(player.getRate() - s.rate) > 0.01) player.setRate(s.rate);
    if (Math.abs(player.getTime() - s.time) > (force ? 0.5 : 1.5)) player.seek(s.time);
    if (s.playing && !player.isPlaying()) player.play();
    if (!s.playing && player.isPlaying()) player.pause();
    updateWatch();
  }

  // ---------------------------------------------------------------
  // Sự kiện từ server
  // ---------------------------------------------------------------
  const verbs = {
    play: () => 'đã bấm phát',
    pause: () => 'đã tạm dừng',
    seek: s => 'đã tua đến ' + fmt(s.time),
    rate: s => 'đổi tốc độ thành ' + s.rate + 'x',
  };

  conn.on('StateChanged', (by, action, snap) => {
    toast(by + ' ' + (verbs[action] ? verbs[action](snap) : 'đã điều khiển video'));
    applyState(snap, true);
  });

  conn.on('VideoChanged', (by, snap) => {
    toast(by + ' đã đổi video');
    blockedHinted = false;
    applyState(snap, true);
  });

  conn.on('Users', renderUsers);
  // Tài khoản này vừa vào phòng ở nơi khác (tab khác / lần tải lại) và đã thay thế phiên này
  conn.on('Replaced', () => addMessage('sys', '', 'Tài khoản này vừa vào phòng ở một tab khác nên tab này đã bị ngắt.'));
  conn.on('System', text => addMessage('sys', '', text));
  conn.on('Chat', (id, name, text) => addMessage(id === myId ? 'me' : 'other', name, text));

  // Kiểm tra lệch giờ mỗi 5 giây
  setInterval(() => {
    if (conn.state !== signalR.HubConnectionState.Connected || !playerReady) return;
    conn.invoke('GetState').then(s => applyState(s, false)).catch(() => {});
  }, 5000);

  // ---------------------------------------------------------------
  // Góc nhân vật
  // ---------------------------------------------------------------
  const EMOTES = ['❤️', '😂', '😭', '😮', '👏', '🤗', '🙈'];
  const chars = new Map(); // connectionId -> { el, head, label, x, walkTimer, busy, look, idleTimer }

  function isSafeAvatar(u) {
    return typeof u === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(u);
  }

  function tintFor(name, lightness = 72) {
    let h = 0;
    for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return 'hsl(' + (h % 360) + ' 65% ' + lightness + '%)';
  }

  function makeChar(id) {
    const part = cls => {
      const d = document.createElement('div');
      d.className = cls;
      return d;
    };
    const el = part('char');
    const figure = part('figure');
    const head = part('head');
    // Thứ tự vẽ: chân (sau cùng) -> thân -> tay -> đầu (trên cùng)
    figure.append(part('leg l'), part('leg r'), part('torso'), part('arm l'), part('arm r'), head);
    const label = part('label');
    const thought = part('thought'); // ⏸ hoặc ⏳ khi video dừng / đang tải
    el.append(figure, label, thought);
    el.style.setProperty('--idle-delay', -(Math.random() * 3).toFixed(2) + 's'); // mỗi người thở lệch nhịp
    $('floor').appendChild(el);

    const c = { el, head, label, figure, x: 0.5, walkTimer: null, busy: false, look: 0, idleTimer: null };

    // Bấm vào nhân vật khác để ôm / đập tay
    const open = e => { e.stopPropagation(); if (id !== myId) openMenu(id); };
    figure.addEventListener('click', e => { if (id !== myId) open(e); });
    figure.addEventListener('keydown', e => {
      if ((e.key === 'Enter' || e.key === ' ') && id !== myId) { e.preventDefault(); open(e); }
    });
    scheduleIdle(c);
    return c;
  }

  // Đi tới x: thời gian đi tỷ lệ với quãng đường (tốc độ gần như đều), chân tay đưa khi đang đi
  function placeChar(c, x) {
    const dx = x - c.x;
    if (Math.abs(dx) < 0.002) return 0;
    const dur = Math.min(2.5, 0.4 + Math.abs(dx) * 3); // giây
    c.x = x;
    c.el.style.transitionDuration = dur + 's';
    c.el.style.left = x * 100 + '%';
    c.el.classList.toggle('dir-left', dx < 0);
    c.el.classList.toggle('dir-right', dx > 0);
    c.el.classList.add('walking');
    clearTimeout(c.walkTimer);
    c.walkTimer = setTimeout(() => c.el.classList.remove('walking', 'dir-left', 'dir-right'), dur * 1000);
    refreshGaze();
    return dur;
  }

  function syncChars(users) {
    const ids = new Set(users.map(u => u.id));
    for (const [id, c] of chars) {
      if (!ids.has(id)) {
        clearTimeout(c.idleTimer);
        clearTimeout(c.walkTimer);
        c.el.remove();
        chars.delete(id);
        if (menuFor === id) closeMenu();
      }
    }
    for (const u of users) {
      let c = chars.get(u.id);
      const isNew = !c;
      if (isNew) { c = makeChar(u.id); chars.set(u.id, c); }

      // Người khác thì bấm được; mình thì không
      const other = u.id !== myId;
      c.figure.title = other ? 'Bấm để ôm hoặc đập tay với ' + u.name : '';
      if (other) {
        c.figure.setAttribute('role', 'button');
        c.figure.tabIndex = 0;
        c.figure.setAttribute('aria-label', 'Ôm hoặc đập tay với ' + u.name);
      } else {
        c.figure.removeAttribute('role');
        c.figure.removeAttribute('tabindex');
        c.figure.removeAttribute('aria-label');
      }

      c.el.classList.toggle('me', u.id === myId);
      c.el.style.setProperty('--tint', tintFor(u.name || '?'));
      c.el.style.setProperty('--tint-dark', tintFor(u.name || '?', 42));
      c.label.textContent = u.name;
      if (isSafeAvatar(u.avatar)) {
        c.head.style.backgroundImage = 'url("' + u.avatar + '")';
        c.head.textContent = '';
      } else {
        c.head.style.backgroundImage = '';
        c.head.textContent = (u.name || '?').trim().charAt(0).toUpperCase();
      }
      if (isNew) { c.x = u.x; c.el.style.left = u.x * 100 + '%'; }
    }
    refreshGaze();
  }

  // Gửi vị trí tối đa ~10 lần/giây
  let moveTimer = null;
  let pendingX = 0;
  function sendMove(x) {
    pendingX = x;
    if (moveTimer) return;
    moveTimer = setTimeout(() => {
      moveTimer = null;
      conn.invoke('MoveTo', pendingX).catch(() => {});
    }, 100);
  }

  function moveSelf(x) {
    const c = chars.get(myId);
    if (!c || c.busy) return; // đang ôm / đập tay thì đứng yên
    x = Math.min(0.96, Math.max(0.04, x));
    placeChar(c, x);
    sendMove(x);
  }

  function showEmote(id, emoji) {
    const c = chars.get(id);
    if (!c) return;
    const s = document.createElement('span');
    s.className = 'emote';
    s.textContent = emoji;
    c.el.appendChild(s);
    setTimeout(() => s.remove(), 1900);
  }

  conn.on('Moved', (id, x) => { const c = chars.get(id); if (c) placeChar(c, x); });
  conn.on('Emote', showEmote);

  $('floor').addEventListener('click', e => {
    closeMenu();
    const r = $('floor').getBoundingClientRect();
    moveSelf((e.clientX - r.left) / r.width);
  });

  // Phím mũi tên chỉ hoạt động khi sàn đang được focus (bấm vào sàn trước),
  // để không tranh với phím tua của trình phát video.
  $('floor').addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const c = chars.get(myId);
    if (!c) return;
    e.preventDefault();
    moveSelf(c.x + (e.key === 'ArrowLeft' ? -0.05 : 0.05));
  });


  // ---------------------------------------------------------------
  // Nhân vật "xem" video: nhìn lên màn hình khi đang phát,
  // quay sang nhìn nhau khi video tạm dừng hoặc đang tải
  // ---------------------------------------------------------------
  function watchMode() {
    if (!player) return 'idle';
    if (!playerReady || buffering) return 'loading';
    return player.isPlaying() ? 'playing' : 'paused';
  }

  function updateWatch() {
    $('floor').dataset.watch = watchMode();
    refreshGaze();
  }

  // Hướng đầu (độ xoay quanh trục dọc): tới người gần nhất. Chỉ có một mình thì nhìn thẳng ra ngoài.
  function refreshGaze() {
    const mode = $('floor').dataset.watch || 'idle';
    const list = [...chars.values()];
    for (const c of list) {
      let look = 0;
      if (mode === 'paused' || mode === 'loading') {
        let best = null, bd = Infinity;
        for (const o of list) {
          if (o === c) continue;
          const d = Math.abs(o.x - c.x);
          if (d < bd) { bd = d; best = o; }
        }
        if (best) look = best.x < c.x ? -42 : 42;
      }
      c.look = look;
      if (!c.busy) c.head.style.setProperty('--look', look + 'deg');
    }
  }

  // ---------------------------------------------------------------
  // Chuyển động khi đứng yên (thở, nhún, vẫy tay, vươn vai, lắc lư, liếc nhìn)
  // ---------------------------------------------------------------
  const IDLE_FX = ['hop', 'wave', 'stretch', 'sway', 'look'];

  function scheduleIdle(c) {
    clearTimeout(c.idleTimer);
    c.idleTimer = setTimeout(() => { idleFx(c); scheduleIdle(c); }, 3500 + Math.random() * 5500);
  }

  function idleFx(c) {
    const cl = c.el.classList;
    if (!c.el.isConnected || document.hidden || stageEl.classList.contains('collapsed')) return;
    if (c.busy || cl.contains('walking') || cl.contains('speaking')) return;

    const fx = IDLE_FX[Math.floor(Math.random() * IDLE_FX.length)];
    if (fx === 'look') {
      c.head.style.setProperty('--look', (Math.random() < 0.5 ? -1 : 1) * 36 + 'deg');
      setTimeout(() => { if (!c.busy) c.head.style.setProperty('--look', c.look + 'deg'); }, 1400);
      return;
    }
    const cls = 'fx-' + fx;
    cl.add(cls);
    setTimeout(() => cl.remove(cls), 1800);
  }

  // ---------------------------------------------------------------
  // Ôm / đập tay giữa hai nhân vật
  // ---------------------------------------------------------------
  let menuFor = null;

  function closeMenu() {
    const m = $('floor').querySelector('.pop');
    if (m) m.remove();
    menuFor = null;
  }

  function openMenu(id) {
    closeMenu();
    const c = chars.get(id);
    if (!c) return;
    const floor = $('floor');
    const pop = document.createElement('div');
    pop.className = 'pop';
    pop.setAttribute('role', 'menu');
    pop.addEventListener('click', e => e.stopPropagation());
    for (const [kind, label] of [['hug', '🤗 Ôm'], ['highfive', '🙌 Đập tay']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.setAttribute('role', 'menuitem');
      b.addEventListener('click', () => { closeMenu(); doInteract(id, kind); });
      pop.appendChild(b);
    }
    pop.addEventListener('keydown', e => { if (e.key === 'Escape') { closeMenu(); floor.focus(); } });
    floor.appendChild(pop);
    menuFor = id;

    // Đặt bên cạnh nhân vật (không che đầu), tránh tràn ra khỏi sàn
    const W = floor.clientWidth;
    const cx = c.x * W;
    let left = cx + 34;
    if (left + pop.offsetWidth > W - 4) left = cx - 34 - pop.offsetWidth;
    pop.style.left = Math.max(4, left) + 'px';
    pop.querySelector('button').focus();
  }

  function doInteract(id, kind) {
    const me = chars.get(myId);
    if (!me || me.busy) return;
    conn.invoke('Interact', id, kind)
      .then(ok => { if (!ok) toast('Bạn hoặc người kia đang bận, thử lại sau nhé.'); })
      .catch(() => toast('Không gửi được. Hãy thử lại.'));
  }

  const ACT = {
    hug:      { gapPx: 23, ms: 2000, fx: '❤️', fxAt: 350, fxBottom: 112 },
    highfive: { gapPx: 32, ms: 1300, fx: '✨', fxAt: 480, fxBottom: 84 },
  };

  function spawnFx(emoji, xFrac, bottom) {
    const f = document.createElement('span');
    f.className = 'fx';
    f.textContent = emoji;
    f.style.left = xFrac * 100 + '%';
    f.style.bottom = bottom + 'px';
    $('floor').appendChild(f);
    setTimeout(() => f.remove(), 1500);
  }

  function playInteraction(aId, bId, kind, mid) {
    const act = ACT[kind];
    const a = chars.get(aId), b = chars.get(bId);
    if (!act || !a || !b) return;

    const W = Math.max(200, $('floor').clientWidth);
    const g = act.gapPx / W;
    const m = Math.min(0.96 - g, Math.max(0.04 + g, mid));
    const [left, right] = a.x <= b.x ? [a, b] : [b, a];

    a.busy = b.busy = true;
    if (menuFor === aId || menuFor === bId) closeMenu();

    // 1) cùng đi tới điểm gặp nhau
    const walk = Math.max(placeChar(left, m - g) || 0, placeChar(right, m + g) || 0);

    // 2) quay mặt vào nhau và diễn
    setTimeout(() => {
      const cls = 'act-' + kind;
      left.el.classList.add(cls, 'toward-right');
      right.el.classList.add(cls, 'toward-left');
      left.head.style.setProperty('--look', '22deg');
      right.head.style.setProperty('--look', '-22deg');
      setTimeout(() => spawnFx(act.fx, m, act.fxBottom), act.fxAt);

      // 3) xong thì trả về bình thường
      setTimeout(() => {
        left.el.classList.remove(cls, 'toward-right');
        right.el.classList.remove(cls, 'toward-left');
        a.busy = b.busy = false;
        refreshGaze();
      }, act.ms + 100);
    }, walk * 1000 + 120);
  }

  conn.on('Interact', (aId, bId, kind, mid, aName) => {
    playInteraction(aId, bId, kind, mid);
    if (bId === myId) toast(aName + (kind === 'hug' ? ' đã ôm bạn' : ' đã đập tay với bạn'));
  });

  document.addEventListener('click', e => { if (!e.target.closest('.pop, .figure')) closeMenu(); });

  for (const em of EMOTES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = em;
    b.setAttribute('aria-label', 'Gửi ' + em);
    b.addEventListener('click', () => conn.invoke('Emote', em).catch(() => {}));
    $('emotes').appendChild(b);
  }

  const stageEl = document.querySelector('.stage');
  function setLounge(open) {
    stageEl.classList.toggle('collapsed', !open);
    $('loungeToggle').setAttribute('aria-expanded', String(open));
    $('loungeToggle').textContent = open ? 'Thu nhỏ góc nhân vật' : 'Mở góc nhân vật';
    try { localStorage.setItem('cx_lounge', open ? '1' : '0'); } catch { /* bỏ qua */ }
  }
  $('loungeToggle').addEventListener('click', () => setLounge(stageEl.classList.contains('collapsed')));
  let storedLounge = null;
  try { storedLounge = localStorage.getItem('cx_lounge'); } catch { /* bỏ qua */ }
  // Điện thoại: mặc định thu nhỏ
  setLounge(storedLounge === null ? !matchMedia('(max-width: 900px)').matches : storedLounge === '1');

  // Đổi avatar: cắt vuông, thu về 128x128 rồi gửi lên (không cần upload file lên server)
  $('avatarFile').addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const bmp = await createImageBitmap(f);
      const size = 128;
      const cv = document.createElement('canvas');
      cv.width = cv.height = size;
      const s = Math.min(bmp.width, bmp.height);
      cv.getContext('2d').drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size);
      await conn.invoke('SetAvatar', cv.toDataURL('image/jpeg', 0.82));
    } catch {
      toast('Không đọc được ảnh này. Hãy thử file JPG hoặc PNG.');
    }
  });

  // ---------------------------------------------------------------
  // Giọng nói (WebRTC, kết nối trực tiếp giữa các máy; SignalR chỉ chuyển tiếp thông tin kết nối)
  // ---------------------------------------------------------------
  // Mạng nhà hoặc 4G chặt đôi khi không kết nối trực tiếp được. Khi đó cần thêm máy chủ TURN
  // vào danh sách này, ví dụ: { urls: 'turn:turn.example.com:3478', username: '...', credential: '...' }
  // Danh sách STUN/TURN lấy từ máy chủ (/api/ice) lúc vào phòng; mặc định chỉ có STUN.
  let ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

  async function loadIceServers() {
    try {
      const r = await fetch('/api/ice', { credentials: 'same-origin' });
      if (!r.ok) return;
      const data = await r.json();
      if (Array.isArray(data.iceServers) && data.iceServers.length) ICE_SERVERS = data.iceServers;
    } catch { /* giữ mặc định */ }
  }

  const peers = new Map();   // connectionId -> { pc, audio, sender, polite, makingOffer, ignoreOffer }
  const volumes = new Map(); // connectionId -> 0..1 (mỗi người tự chỉnh)

  let micStream = null;
  let micTrack = null;
  let micOn = false;

  function signal(to, kind, data) {
    conn.invoke('Signal', to, kind, JSON.stringify(data)).catch(() => {});
  }

  // --- Phát hiện ai đang nói (đo âm lượng bằng Web Audio) ---
  let audioCtx = null;
  const meters = new Map(); // connectionId hoặc 'self' -> { source, analyser, data, until }

  function setSpeaking(id, on) {
    const c = chars.get(id === 'self' ? myId : id);
    if (c) c.el.classList.toggle('speaking', on);
  }

  function addMeter(id, stream) {
    removeMeter(id);
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser); // không nối ra loa nên không bị vang
      meters.set(id, { source, analyser, data: new Uint8Array(analyser.fftSize), until: 0 });
    } catch (e) {
      console.warn('Không đo được âm lượng', e);
    }
  }

  function removeMeter(id) {
    const m = meters.get(id);
    if (!m) return;
    try { m.source.disconnect(); } catch { /* bỏ qua */ }
    meters.delete(id);
    setSpeaking(id, false);
  }

  setInterval(() => {
    const now = performance.now();
    for (const [id, m] of meters) {
      m.analyser.getByteTimeDomainData(m.data);
      let sum = 0;
      for (const v of m.data) { const d = (v - 128) / 128; sum += d * d; }
      if (Math.sqrt(sum / m.data.length) > 0.03) m.until = now + 350;
      setSpeaking(id, now < m.until);
    }
  }, 80);

  // --- Kết nối từng cặp (mô hình "perfect negotiation": hai bên cùng chào nhau cũng không bị rối) ---
  function makePeer(id) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.volume = volumes.has(id) ? volumes.get(id) : 1;
    document.body.appendChild(audio);

    // Tạo sẵn đường âm thanh hai chiều: nghe được người kia dù mình chưa bật mic,
    // sau này bật mic chỉ cần gắn track vào, không phải thương lượng lại.
    const sender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
    if (micTrack) sender.replaceTrack(micTrack).catch(() => {});

    const peer = { pc, audio, sender, polite: myId < id, makingOffer: false, ignoreOffer: false };
    peers.set(id, peer);

    pc.onicecandidate = e => { if (e.candidate) signal(id, 'candidate', e.candidate); };

    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        signal(id, 'description', pc.localDescription);
      } catch (e) {
        console.error(e);
      } finally {
        peer.makingOffer = false;
      }
    };

    pc.ontrack = e => {
      const stream = new MediaStream([e.track]);
      audio.srcObject = stream;
      audio.play().catch(() => {});
      addMeter(id, stream);
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') pc.restartIce();
    };

    return peer;
  }

  async function onSignal(from, kind, payload) {
    const peer = peers.get(from) || makePeer(from);
    const pc = peer.pc;
    let data;
    try { data = JSON.parse(payload); } catch { return; }

    try {
      if (kind === 'description') {
        const collision = data.type === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable');
        peer.ignoreOffer = !peer.polite && collision;
        if (peer.ignoreOffer) return;

        await pc.setRemoteDescription(data);
        if (data.type === 'offer') {
          await pc.setLocalDescription();
          signal(from, 'description', pc.localDescription);
        }
      } else if (kind === 'candidate') {
        try { await pc.addIceCandidate(data); }
        catch (e) { if (!peer.ignoreOffer) throw e; }
      }
    } catch (e) {
      console.error('Lỗi signaling', e);
    }
  }

  function closePeer(id) {
    const p = peers.get(id);
    if (!p) return;
    p.pc.close();
    p.audio.srcObject = null;
    p.audio.remove();
    peers.delete(id);
    removeMeter(id);
  }

  function closeAllPeers() {
    for (const id of [...peers.keys()]) closePeer(id);
  }

  function syncPeers(users) {
    const ids = new Set(users.map(u => u.id));
    for (const id of [...peers.keys()]) if (!ids.has(id)) closePeer(id);
    for (const u of users) if (u.id !== myId && !peers.has(u.id)) makePeer(u.id);
  }

  function setPeerVolume(id, v) {
    volumes.set(id, v);
    const p = peers.get(id);
    if (p) p.audio.volume = v;
  }

  conn.on('Signal', onSignal);
  conn.on('Mic', (id, on) => {
    const u = lastUsers.find(x => x.id === id);
    if (u) { u.mic = on; renderUsers(lastUsers); }
  });

  // --- Nút mic ---
  function micError(e) {
    switch (e && e.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'Bạn đã chặn mic. Hãy bấm biểu tượng ổ khóa trên thanh địa chỉ, cho phép micro rồi thử lại.';
      case 'NotFoundError':
        return 'Không tìm thấy micro nào trên thiết bị này.';
      case 'NotReadableError':
        return 'Micro đang được ứng dụng khác sử dụng.';
      default:
        return 'Không bật được mic.';
    }
  }

  function setMic(on) {
    micOn = on;
    if (micTrack) micTrack.enabled = on;
    const btn = $('micBtn');
    btn.textContent = on ? 'Tắt mic' : 'Bật mic';
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
    conn.invoke('SetMic', on).catch(() => {});
  }

  async function toggleMic() {
    if (micTrack) { setMic(!micOn); return; }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('Mic chỉ hoạt động trên HTTPS hoặc localhost.');
      return;
    }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      toast(micError(e));
      return;
    }

    micTrack = micStream.getAudioTracks()[0];
    micTrack.addEventListener('ended', () => { // rút mic hoặc bị thu hồi quyền
      for (const p of peers.values()) p.sender.replaceTrack(null).catch(() => {});
      removeMeter('self');
      micTrack = null;
      micStream = null;
      setMic(false);
      toast('Mic đã ngắt kết nối.');
    });

    for (const p of peers.values()) p.sender.replaceTrack(micTrack).catch(() => {});
    addMeter('self', micStream);
    setMic(true);
    toast('Mic đã bật. Nên dùng tai nghe để tiếng phim không lọt vào mic.');
  }
  $('micBtn').addEventListener('click', toggleMic);

  // ---------------------------------------------------------------
  // Kết nối và vào phòng
  // ---------------------------------------------------------------
  async function join() {
    const snap = await conn.invoke('Join', roomId);
    myId = conn.connectionId;
    applyState(snap, true);
    if (micTrack) conn.invoke('SetMic', micOn).catch(() => {});
  }

  conn.onreconnecting(() => setStatus('Đang nối lại…', 'warn'));
  conn.onreconnected(async () => {
    closeAllPeers();
    myId = conn.connectionId;
    try { await join(); setStatus('Đã kết nối', 'ok'); }
    catch { setStatus('Không vào lại được phòng. Hãy tải lại trang.', 'bad'); }
  });
  conn.onclose(() => setStatus('Mất kết nối. Hãy tải lại trang.', 'bad'));

  async function start() {
    try {
      await loadIceServers(); // phải xong trước khi tạo kết nối giọng nói
      await conn.start();
      myId = conn.connectionId;
      await join();
      setStatus('Đã kết nối', 'ok');
    } catch (e) {
      console.error(e);
      if (/401|Unauthorized/i.test(String(e))) { location.href = loginUrl(); return; }
      setStatus('Không kết nối được máy chủ.', 'bad');
    }
  }

  // ---------------------------------------------------------------
  // Form và nút
  // ---------------------------------------------------------------
  $('roomCode').textContent = roomId;
  const loginUrl = () => '/login.html?next=' + encodeURIComponent(location.pathname);

  // Phải đăng nhập mới vào được phòng
  fetch('/api/auth/me', { credentials: 'same-origin' })
    .then(r => {
      if (r.status === 401) { location.href = loginUrl(); return null; }
      return r.json();
    })
    .then(me => {
      if (!me) return;
      $('gateMsg').textContent = 'Bạn sẽ vào phòng với tên ' + me.displayName + '.';
      $('gateBtn').disabled = false;
    })
    .catch(() => { $('gateMsg').textContent = 'Không kiểm tra được tài khoản. Hãy tải lại trang.'; });

  // Bấm "Vào phòng" cũng là thao tác người dùng, giúp trình duyệt cho phép tự phát video
  $('gateForm').addEventListener('submit', e => {
    e.preventDefault();
    $('gate').hidden = true;
    $('app').hidden = false;
    start();
  });

  $('logoutBtn').addEventListener('click', async () => {
    try { await fetch('/api/auth/logout', { method: 'POST' }); } catch { /* bỏ qua */ }
    location.href = '/';
  });

  $('copyBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      toast('Đã sao chép link phòng.');
    } catch {
      toast('Không sao chép được. Hãy copy link trên thanh địa chỉ.');
    }
  });

  $('urlForm').addEventListener('submit', async e => {
    e.preventDefault();
    const url = $('urlInput').value.trim();
    if (!url) return;
    if (!parseSource(url)) {
      toast('Link này chưa hỗ trợ đồng bộ. Hãy dùng YouTube, .mp4, .webm hoặc .m3u8.');
      return;
    }
    try {
      await conn.invoke('SetVideo', url);
      $('urlInput').value = '';
    } catch (err) {
      toast('Không đổi được video: ' + (err.message || '').replace(/^.*HubException: /, ''));
    }
  });

  $('chatForm').addEventListener('submit', e => {
    e.preventDefault();
    const text = $('chatInput').value.trim();
    if (!text) return;
    conn.invoke('Chat', text).catch(console.error);
    $('chatInput').value = '';
  });
})();

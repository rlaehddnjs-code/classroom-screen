// 선생님 화면: 학생 화면을 모아 보고, 즐겨찾기만 보거나 한 명만 크게 봅니다.
(() => {
  const $ = (id) => document.getElementById(id);
  const socket = io();

  let iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  let room = null;              // { code, key }
  const students = new Map();   // id -> { id, name, pc, pid, pendingIce, stream, state, tile, video }
  let view = 'all';             // 'all' | 'fav'
  let singleId = null;          // 한 명 크게 보기 중인 학생 id

  // 즐겨찾기는 이름으로 기억합니다(새로고침·재접속해도 유지).
  let favorites = new Set();
  try { favorites = new Set(JSON.parse(localStorage.getItem('cs-favorites') || '[]')); } catch (e) {}
  const saveFavs = () => { try { localStorage.setItem('cs-favorites', JSON.stringify([...favorites])); } catch (e) {} };

  fetch('/config').then(r => r.json()).then(c => { iceServers = c.iceServers; }).catch(() => {});
  // 무료 서버가 수업 중에 잠들지 않도록 4분마다 신호를 보냅니다.
  setInterval(() => fetch('/ping').catch(() => {}), 4 * 60 * 1000);

  $('addr').textContent = location.host + '/student';

  // ---------- 교실 만들기 / 이어 쓰기 ----------
  function saveRoom() { try { localStorage.setItem('cs-teacher', JSON.stringify(room)); } catch (e) {} }
  function loadRoom() { try { return JSON.parse(localStorage.getItem('cs-teacher') || 'null'); } catch (e) { return null; } }

  function createRoom(notice) {
    socket.emit('teacher:create', (res) => {
      room = { code: res.code, key: res.key };
      saveRoom();
      for (const id of [...students.keys()]) removeStudent(id);
      showCode();
      render();
      if (notice) alertBar(notice);
    });
  }

  function showCode() {
    $('code').textContent = room ? room.code : '----';
    $('bigCode').textContent = room ? room.code : '----';
  }

  socket.on('connect', () => {
    setConn(true);
    const saved = room || loadRoom();
    if (!saved) return createRoom();
    socket.emit('teacher:resume', saved, (res) => {
      if (!res || !res.ok) {
        // 서버가 다시 시작되었거나 교실이 오래되어 사라진 경우
        createRoom(room ? '서버가 다시 시작되어 새 교실 코드가 나왔어요. 학생들에게 새 코드를 알려 주세요.' : null);
        return;
      }
      room = saved;
      saveRoom();
      showCode();
      const alive = new Set(res.students.map(s => s.id));
      for (const id of [...students.keys()]) if (!alive.has(id)) removeStudent(id);
      for (const s of res.students) ensureStudent(s.id, s.name);
      render();
    });
  });
  socket.on('disconnect', () => setConn(false));

  function setConn(ok) {
    $('connDot').className = 'dot ' + (ok ? 'ok' : 'bad');
    $('connText').textContent = ok ? '연결됨' : '서버 연결 끊김 · 다시 연결 중';
  }

  function alertBar(text) {
    const div = document.createElement('div');
    div.className = 'warnbox';
    div.style.cssText = 'position:fixed;left:50%;top:70px;transform:translateX(-50%);z-index:20;max-width:90%';
    div.textContent = text;
    document.body.appendChild(div);
    setTimeout(() => div.remove(), 10000);
  }

  $('newCodeBtn').onclick = () => {
    if (!confirm('새 교실 코드를 받을까요?\n지금 들어와 있는 학생들은 모두 나가고, 새 코드로 다시 들어와야 해요.')) return;
    if (room) socket.emit('teacher:close', room);
    room = null;
    createRoom();
  };

  $('showCodeBtn').onclick = () => $('overlay').classList.remove('hidden');
  $('overlay').onclick = () => $('overlay').classList.add('hidden');

  // ---------- 학생 관리 ----------
  function ensureStudent(id, name) {
    let s = students.get(id);
    if (s) { if (name) { s.name = name; s.nameEl.textContent = name; } return s; }
    s = { id, name: name || '학생', pc: null, pid: null, pendingIce: [], stream: null, state: 'waiting' };

    const tile = document.createElement('div');
    tile.className = 'tile';
    const video = document.createElement('video');
    video.autoplay = true; video.muted = true; video.playsInline = true;
    const ph = document.createElement('div');
    ph.className = 'placeholder';
    const label = document.createElement('div');
    label.className = 'label';
    const star = document.createElement('button');
    star.className = 'star';
    star.title = '즐겨찾기';
    const nameEl = document.createElement('span');
    nameEl.className = 'name';
    nameEl.textContent = s.name;
    label.append(star, nameEl);
    tile.append(video, ph, label);

    star.onclick = (e) => { e.stopPropagation(); toggleFav(s.name); };
    tile.onclick = () => openSingle(id);

    Object.assign(s, { tile, video, ph, star, nameEl });
    students.set(id, s);
    updateTile(s);
    return s;
  }

  function removeStudent(id) {
    const s = students.get(id);
    if (!s) return;
    closePeer(s);
    s.tile.remove();
    students.delete(id);
    if (singleId === id) closeSingle();
  }

  function closePeer(s) {
    if (s.pc) { try { s.pc.close(); } catch (e) {} }
    s.pc = null; s.pid = null; s.pendingIce = []; s.stream = null;
    s.video.srcObject = null;
  }

  function updateTile(s) {
    const live = s.state === 'live' && s.stream;
    s.video.classList.toggle('hidden', !live);
    s.ph.classList.toggle('hidden', !!live);
    s.ph.textContent = s.state === 'connecting' ? '연결 중…' : '아직 화면을 보내지 않았어요';
    const fav = favorites.has(s.name);
    s.star.textContent = fav ? '★' : '☆';
    s.star.classList.toggle('on', fav);
  }

  function toggleFav(name) {
    if (favorites.has(name)) favorites.delete(name); else favorites.add(name);
    saveFavs();
    for (const s of students.values()) updateTile(s);
    render();
  }

  socket.on('student:joined', ({ id, name }) => { ensureStudent(id, name); render(); });
  socket.on('student:left', ({ id }) => { removeStudent(id); render(); });

  // ---------- WebRTC: 학생 화면 받기 ----------
  socket.on('signal', async ({ from, data }) => {
    if (!data) return;
    const s = students.get(from) || ensureStudent(from, null);

    if (data.type === 'stopped') {
      closePeer(s); s.state = 'waiting'; updateTile(s); render();
      return;
    }

    if (data.type === 'offer') {
      closePeer(s);
      const pid = data.pid;
      const pc = new RTCPeerConnection({ iceServers });
      s.pc = pc; s.pid = pid; s.state = 'connecting';
      updateTile(s);

      pc.ontrack = (e) => {
        if (s.pc !== pc) return;
        s.stream = e.streams[0] || new MediaStream([e.track]);
        s.video.srcObject = s.stream;
        s.video.play().catch(() => {});
        if (singleId === s.id) showSingleVideo(s);
      };
      pc.onicecandidate = (e) => {
        if (e.candidate && s.pc === pc) socket.emit('signal', { to: s.id, data: { type: 'ice', pid, candidate: e.candidate } });
      };
      pc.onconnectionstatechange = () => {
        if (s.pc !== pc) return;
        if (pc.connectionState === 'connected') {
          s.state = 'live';
          if (singleId === s.id) sendQuality(s.id, 'high');
        } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          s.state = 'waiting';
        } else if (pc.connectionState !== 'disconnected') {
          s.state = 'connecting';
        }
        updateTile(s); render();
      };

      try {
        await pc.setRemoteDescription(data.sdp);
        for (const c of s.pendingIce) await pc.addIceCandidate(c).catch(() => {});
        s.pendingIce = [];
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit('signal', { to: s.id, data: { type: 'answer', pid, sdp: pc.localDescription } });
      } catch (err) {
        console.warn('연결 실패', err);
      }
      render();
      return;
    }

    if (data.type === 'ice') {
      if (!s.pc || data.pid !== s.pid) return;
      if (s.pc.remoteDescription) s.pc.addIceCandidate(data.candidate).catch(() => {});
      else s.pendingIce.push(data.candidate);
    }
  });

  function sendQuality(id, level) {
    socket.emit('signal', { to: id, data: { type: 'quality', level } });
  }

  // ---------- 화면 그리기 ----------
  const collator = new Intl.Collator('ko', { numeric: true });
  function sortedList() {
    return [...students.values()].sort((a, b) => collator.compare(a.name, b.name));
  }
  function visibleList() {
    const all = sortedList();
    return view === 'fav' ? all.filter(s => favorites.has(s.name)) : all;
  }

  function render() {
    const all = sortedList();
    const favCount = all.filter(s => favorites.has(s.name)).length;
    $('nJoined').textContent = all.length;
    $('nLive').textContent = all.filter(s => s.state === 'live').length;
    $('cAll').textContent = all.length;
    $('cFav').textContent = favCount;
    $('tabAll').classList.toggle('on', view === 'all');
    $('tabFav').classList.toggle('on', view === 'fav');

    const list = visibleList();
    const grid = $('grid');
    // 보이지 않아야 할 타일은 빼고, 보일 타일은 이름 순서대로 붙입니다.
    const keep = new Set(list.map(s => s.tile));
    for (const el of [...grid.children]) if (!keep.has(el)) el.remove();
    list.forEach((s, i) => {
      if (grid.children[i] !== s.tile) grid.insertBefore(s.tile, grid.children[i] || null);
      if (s.video.srcObject && s.video.paused) s.video.play().catch(() => {});
    });

    const empty = $('empty');
    if (!list.length) {
      empty.classList.remove('hidden');
      if (view === 'fav' && all.length) {
        empty.innerHTML = '<div><b class="em-title">즐겨찾기한 학생이 없어요</b>학생 화면 아래 ☆를 누르면 여기에 모여요.</div>';
      } else {
        empty.innerHTML = '<div><b class="em-title">아직 들어온 학생이 없어요</b>학생들에게 크롬에서 <b class="em-key"></b> 에 접속해<br>교실 코드 <b class="em-key"></b> 를 넣으라고 알려 주세요.</div>';
        const bs = empty.querySelectorAll('.em-key');
        bs[0].textContent = location.host + '/student';
        bs[1].textContent = room ? room.code : '';
      }
    } else {
      empty.classList.add('hidden');
    }
    layout();
    if (singleId) updateSingleBar();
  }

  // 화면을 가장 크게 채우는 칸 수를 계산합니다(16:9 기준).
  function layout() {
    const grid = $('grid');
    const n = grid.children.length;
    if (!n) return;
    const stage = $('stage');
    const W = stage.clientWidth - 20, H = stage.clientHeight - 20, gap = 8, ratio = 16 / 9;
    let best = { cols: 1, w: 0 };
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      let w = (W - gap * (cols - 1)) / cols;
      let h = w / ratio;
      if (h * rows + gap * (rows - 1) > H) { h = (H - gap * (rows - 1)) / rows; w = h * ratio; }
      if (w > best.w) best = { cols, w };
    }
    const w = Math.floor(best.w), h = Math.floor(best.w / ratio);
    grid.style.gridTemplateColumns = `repeat(${best.cols}, ${w}px)`;
    grid.style.gridAutoRows = `${h}px`;
  }
  window.addEventListener('resize', layout);

  $('tabAll').onclick = () => { view = 'all'; render(); };
  $('tabFav').onclick = () => { view = 'fav'; render(); };

  // ---------- 한 명 크게 보기 ----------
  function openSingle(id) {
    const prev = singleId;
    if (prev && prev !== id) sendQuality(prev, 'low');
    singleId = id;
    const s = students.get(id);
    if (!s) return closeSingle();
    $('single').classList.remove('hidden');
    showSingleVideo(s);
    updateSingleBar();
    if (s.state === 'live') sendQuality(id, 'high');
  }

  function showSingleVideo(s) {
    const v = $('singleVideo');
    const live = s.state === 'connecting' || s.state === 'live';
    if (s.stream) {
      if (v.srcObject !== s.stream) v.srcObject = s.stream;
      v.play().catch(() => {});
    } else {
      v.srcObject = null;
    }
    v.classList.toggle('hidden', !s.stream);
    $('singlePlaceholder').classList.toggle('hidden', !!s.stream);
    $('singlePlaceholder').textContent = live ? '연결 중…' : '아직 화면을 보내지 않았어요';
  }

  function updateSingleBar() {
    const s = students.get(singleId);
    if (!s) return closeSingle();
    $('singleName').textContent = s.name;
    const fav = favorites.has(s.name);
    $('singleStar').textContent = fav ? '★' : '☆';
    $('singleStar').classList.toggle('on', fav);
    showSingleVideo(s);
    const list = visibleList();
    const many = list.length > 1;
    $('prevBtn').disabled = !many;
    $('nextBtn').disabled = !many;
  }

  function closeSingle() {
    if (singleId) sendQuality(singleId, 'low');
    singleId = null;
    $('single').classList.add('hidden');
    $('singleVideo').srcObject = null;
  }

  function step(dir) {
    const list = visibleList();
    if (!list.length) return;
    let i = list.findIndex(s => s.id === singleId);
    i = i < 0 ? 0 : (i + dir + list.length) % list.length;
    openSingle(list[i].id);
  }

  $('backBtn').onclick = closeSingle;
  $('prevBtn').onclick = () => step(-1);
  $('nextBtn').onclick = () => step(1);
  $('singleStar').onclick = () => { const s = students.get(singleId); if (s) toggleFav(s.name); };

  document.addEventListener('keydown', (e) => {
    if (!$('overlay').classList.contains('hidden')) {
      if (e.key === 'Escape') $('overlay').classList.add('hidden');
      return;
    }
    if (!singleId) return;
    if (e.key === 'Escape') closeSingle();
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
  });

  setConn(false);
  render();
})();

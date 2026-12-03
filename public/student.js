// 학생 화면: 교실에 들어가서 내 화면을 선생님 PC로 보냅니다.
(() => {
  const $ = (id) => document.getElementById(id);
  const socket = io({ autoConnect: true });

  const QUALITY = {
    // 모아보기용: 부드러움 우선(초당 15장)
    low:  { enc: { maxBitrate: 800000,  maxFramerate: 15, scaleResolutionDownBy: 1.5 }, pref: 'maintain-framerate' },
    // 한 명 크게 보기용: 글씨가 또렷하게
    high: { enc: { maxBitrate: 3000000, maxFramerate: 20, scaleResolutionDownBy: 1 },   pref: 'balanced' }
  };

  let iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  let joined = null;          // { code, name }
  let teacherOnline = false;
  let stream = null;
  let pc = null;
  let sender = null;
  let peerId = 0;             // 연결 시도 번호(오래된 응답 무시용)
  let pendingIce = [];
  let quality = 'low';
  let retryTimer = null;

  fetch('/config').then(r => r.json()).then(c => { iceServers = c.iceServers; }).catch(() => {});

  // 지난번에 쓴 코드·이름 채워 두기
  try {
    $('code').value = localStorage.getItem('cs-code') || '';
    $('name').value = localStorage.getItem('cs-name') || '';
  } catch (e) {}

  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia || !window.RTCPeerConnection) {
    $('browserWarn').classList.remove('hidden');
  }

  // ---------- 교실 들어가기 ----------
  function join() {
    const code = $('code').value.replace(/\D/g, '');
    const name = $('name').value.trim();
    $('joinMsg').textContent = '';
    if (!code) return ($('joinMsg').textContent = '교실 코드를 입력해 주세요.');
    if (!name) return ($('joinMsg').textContent = '이름을 입력해 주세요.');
    if (!socket.connected) return ($('joinMsg').textContent = '서버에 연결하는 중이에요. 잠시 후 다시 눌러 주세요.');
    $('joinBtn').disabled = true;
    socket.emit('student:join', { code, name }, (res) => {
      $('joinBtn').disabled = false;
      if (!res || !res.ok) {
        $('joinMsg').textContent = (res && res.error) || '들어가지 못했어요. 다시 시도해 주세요.';
        return;
      }
      joined = { code, name: res.name };
      teacherOnline = res.teacherOnline;
      try { localStorage.setItem('cs-code', code); localStorage.setItem('cs-name', res.name); } catch (e) {}
      $('myName').textContent = res.name;
      $('myCode').textContent = code;
      $('joinPanel').classList.add('hidden');
      $('sharePanel').classList.remove('hidden');
      updateStatus();
    });
  }
  $('joinBtn').onclick = join;
  $('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });
  $('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('name').focus(); });

  $('leaveLink').onclick = (e) => {
    e.preventDefault();
    stopShare(false);
    try { localStorage.removeItem('cs-code'); } catch (err) {}
    location.reload();
  };

  // ---------- 화면 보내기 ----------
  async function startShare() {
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'monitor', frameRate: { ideal: 20, max: 30 }, width: { max: 1920 }, height: { max: 1080 } },
        audio: false,
        selfBrowserSurface: 'exclude',
        monitorTypeSurfaces: 'include'
      });
    } catch (err) {
      stream = null;
      updateStatus('화면 보내기를 취소했어요. 다시 눌러 주세요.');
      return;
    }
    const track = stream.getVideoTracks()[0];
    try { track.contentHint = 'detail'; } catch (e) {}
    track.addEventListener('ended', () => stopShare(true));
    const surface = track.getSettings && track.getSettings().displaySurface;
    $('surfaceWarn').classList.toggle('hidden', !surface || surface === 'monitor');
    $('shareBtn').classList.add('hidden');
    $('stopBtn').classList.remove('hidden');
    $('shareHint').classList.add('hidden');
    startPeer();
  }

  function stopShare(notify = true) {
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null;
    if (notify && socket.connected && joined) socket.emit('signal', { data: { type: 'stopped' } });
    closePeer();
    $('shareBtn').classList.remove('hidden');
    $('stopBtn').classList.add('hidden');
    $('shareHint').classList.remove('hidden');
    $('surfaceWarn').classList.add('hidden');
    updateStatus();
  }

  $('shareBtn').onclick = startShare;
  $('stopBtn').onclick = () => stopShare(true);

  // ---------- 선생님과 연결(WebRTC) ----------
  function closePeer() {
    clearTimeout(retryTimer);
    if (pc) { try { pc.close(); } catch (e) {} }
    pc = null; sender = null; pendingIce = [];
  }

  async function startPeer() {
    closePeer();
    updateStatus();
    if (!stream || !teacherOnline || !joined || !socket.connected) return;
    const myId = ++peerId;
    pc = new RTCPeerConnection({ iceServers });
    const track = stream.getVideoTracks()[0];
    sender = pc.addTrack(track, stream);
    pc.onicecandidate = (e) => {
      if (e.candidate && myId === peerId) socket.emit('signal', { data: { type: 'ice', pid: myId, candidate: e.candidate } });
    };
    pc.onconnectionstatechange = () => {
      if (myId !== peerId) return;
      updateStatus();
      if (pc.connectionState === 'failed') scheduleRetry();
      if (pc.connectionState === 'disconnected') {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => { if (pc && pc.connectionState === 'disconnected') startPeer(); }, 5000);
      }
    };
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await applyQuality(quality);
      socket.emit('signal', { data: { type: 'offer', pid: myId, sdp: pc.localDescription } });
    } catch (err) {
      scheduleRetry();
    }
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (stream) startPeer(); }, 3000);
  }

  async function applyQuality(level) {
    quality = QUALITY[level] ? level : 'low';
    if (!sender) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      Object.assign(params.encodings[0], QUALITY[quality].enc);
      // 화면 공유는 기본값이 '해상도 유지'라서 인터넷이 조금만 느려도 초당 장수를 확 줄여 버립니다.
      // 모아보기에서는 '부드러움 유지'로 바꿔 끊김을 줄입니다.
      params.degradationPreference = QUALITY[quality].pref;
      await sender.setParameters(params);
    } catch (e) {}
  }

  socket.on('signal', async ({ data }) => {
    if (!data) return;
    if (data.type === 'quality') return applyQuality(data.level);
    if (!pc || data.pid !== peerId) return;
    try {
      if (data.type === 'answer') {
        await pc.setRemoteDescription(data.sdp);
        for (const c of pendingIce) await pc.addIceCandidate(c).catch(() => {});
        pendingIce = [];
      } else if (data.type === 'ice') {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
        else pendingIce.push(data.candidate);
      }
    } catch (e) {}
  });

  // ---------- 연결 상태 변화 ----------
  socket.on('connect', () => {
    if (!joined) return updateStatus();
    // 인터넷이 잠깐 끊겼다 돌아온 경우: 자동으로 다시 들어가기
    socket.emit('student:join', joined, (res) => {
      if (!res || !res.ok) {
        joined = null;
        stopShare(false);
        $('sharePanel').classList.add('hidden');
        $('joinPanel').classList.remove('hidden');
        $('joinMsg').textContent = '교실이 닫혔어요. 선생님께 새 교실 코드를 받아 주세요.';
        return;
      }
      teacherOnline = res.teacherOnline;
      if (stream) startPeer(); else updateStatus();
    });
  });
  socket.on('disconnect', () => { closePeer(); updateStatus(); });
  socket.on('teacher:gone', () => { teacherOnline = false; closePeer(); updateStatus(); });
  socket.on('teacher:back', () => { teacherOnline = true; quality = 'low'; if (stream) startPeer(); else updateStatus(); });
  socket.on('room:closed', () => {
    joined = null;
    stopShare(false);
    $('sharePanel').classList.add('hidden');
    $('joinPanel').classList.remove('hidden');
    $('code').value = '';
    $('joinMsg').textContent = '선생님이 교실을 닫았어요. 새 교실 코드를 받아 주세요.';
  });

  function updateStatus(extra) {
    let cls = 'warn', text;
    if (!socket.connected) { cls = 'bad'; text = '인터넷 연결을 다시 잡는 중이에요…'; }
    else if (!teacherOnline) { text = '선생님 화면이 열리기를 기다리는 중이에요'; }
    else if (!stream) { text = extra || '아직 화면을 보내지 않고 있어요'; }
    else if (pc && pc.connectionState === 'connected') { cls = 'ok'; text = '선생님께 화면을 보내고 있어요'; }
    else { text = '선생님께 연결하는 중…'; }
    $('statusDot').className = 'dot ' + cls;
    $('statusText').textContent = text;
  }
})();

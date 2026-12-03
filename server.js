// 교실 화면 모아보기 - 중계(시그널링) 서버
// 화면 영상은 이 서버를 거치지 않고 학생 PC → 교사 PC로 바로 전달됩니다(WebRTC).
// 이 서버는 "누가 어느 교실에 있는지"와 연결 정보만 잠깐 주고받아 줍니다. 아무것도 저장하지 않습니다.

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const ROOM_KEEP_MS = 60 * 60 * 1000; // 교사가 나간 뒤 교실을 유지하는 시간(1시간)

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e5 });

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/ping', (req, res) => res.send('ok'));

// 연결이 잘 안 되는 학교망을 위해 TURN 서버를 환경변수로 추가할 수 있습니다(선택).
app.get('/config', (req, res) => {
  const iceServers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  if (process.env.TURN_URL) {
    iceServers.push({
      urls: process.env.TURN_URL.split(',').map(s => s.trim()),
      username: process.env.TURN_USERNAME || '',
      credential: process.env.TURN_CREDENTIAL || ''
    });
  }
  res.json({ iceServers });
});

// code -> { teacherId, teacherKey, students: Map<socketId, {name}>, closeTimer }
const rooms = new Map();

function newCode() {
  for (let i = 0; i < 1000; i++) {
    const code = String(Math.floor(1000 + Math.random() * 9000));
    if (!rooms.has(code)) return code;
  }
  return String(Math.floor(100000 + Math.random() * 900000));
}

function cleanName(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().slice(0, 20);
}

function closeRoom(code) {
  const room = rooms.get(code);
  if (!room) return;
  clearTimeout(room.closeTimer);
  for (const id of room.students.keys()) {
    const s = io.sockets.sockets.get(id);
    if (s) {
      s.emit('room:closed');
      s.data.code = null;
    }
  }
  rooms.delete(code);
}

function studentList(room) {
  return [...room.students.entries()].map(([id, s]) => ({ id, name: s.name }));
}

io.on('connection', (socket) => {
  socket.data.role = null;
  socket.data.code = null;

  // 교사: 새 교실 만들기
  socket.on('teacher:create', (cb) => {
    const code = newCode();
    const key = crypto.randomBytes(16).toString('hex');
    rooms.set(code, { teacherId: socket.id, teacherKey: key, students: new Map(), closeTimer: null });
    socket.data.role = 'teacher';
    socket.data.code = code;
    if (typeof cb === 'function') cb({ ok: true, code, key });
  });

  // 교사: 새로고침/재접속 후 같은 교실 이어서 쓰기
  socket.on('teacher:resume', ({ code, key } = {}, cb) => {
    const room = rooms.get(String(code));
    if (!room || room.teacherKey !== key) {
      if (typeof cb === 'function') cb({ ok: false });
      return;
    }
    clearTimeout(room.closeTimer);
    room.closeTimer = null;
    room.teacherId = socket.id;
    socket.data.role = 'teacher';
    socket.data.code = String(code);
    if (typeof cb === 'function') cb({ ok: true, students: studentList(room) });
    for (const id of room.students.keys()) io.to(id).emit('teacher:back');
  });

  // 교사: 교실 닫기(새 코드 받기 전에 호출)
  socket.on('teacher:close', ({ code, key } = {}) => {
    const room = rooms.get(String(code));
    if (room && room.teacherKey === key) closeRoom(String(code));
    socket.data.code = null;
  });

  // 학생: 교실 들어가기
  socket.on('student:join', ({ code, name } = {}, cb) => {
    code = String(code || '').trim();
    name = cleanName(name);
    const room = rooms.get(code);
    if (!name) return typeof cb === 'function' && cb({ ok: false, error: '이름을 입력해 주세요.' });
    if (!room) return typeof cb === 'function' && cb({ ok: false, error: '교실 코드를 다시 확인해 주세요.' });
    if (room.students.size >= 40) return typeof cb === 'function' && cb({ ok: false, error: '교실 인원이 가득 찼어요.' });

    socket.data.role = 'student';
    socket.data.code = code;
    socket.data.name = name;
    room.students.set(socket.id, { name });
    if (room.teacherId) io.to(room.teacherId).emit('student:joined', { id: socket.id, name });
    if (typeof cb === 'function') cb({ ok: true, name, teacherOnline: !!room.teacherId });
  });

  // WebRTC 연결 정보 전달(같은 교실 안에서만)
  socket.on('signal', ({ to, data } = {}) => {
    const room = rooms.get(socket.data.code);
    if (!room) return;
    if (socket.data.role === 'student') {
      // 학생은 언제나 자기 교실의 선생님에게만 보낼 수 있습니다.
      if (!room.teacherId || !room.students.has(socket.id)) return;
      to = room.teacherId;
    } else if (socket.data.role === 'teacher') {
      if (!to) return;
      if (socket.id !== room.teacherId || !room.students.has(to)) return;
    } else return;
    io.to(to).emit('signal', { from: socket.id, data });
  });

  socket.on('disconnect', () => {
    const code = socket.data.code;
    const room = rooms.get(code);
    if (!room) return;
    if (socket.data.role === 'student') {
      room.students.delete(socket.id);
      if (room.teacherId) io.to(room.teacherId).emit('student:left', { id: socket.id });
    } else if (socket.data.role === 'teacher' && room.teacherId === socket.id) {
      room.teacherId = null;
      for (const id of room.students.keys()) io.to(id).emit('teacher:gone');
      room.closeTimer = setTimeout(() => closeRoom(code), ROOM_KEEP_MS);
    }
  });
});

server.listen(PORT, () => console.log(`교실 화면 모아보기 서버 실행 중: http://localhost:${PORT}`));

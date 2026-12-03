# 교실 화면 모아보기

학생 크롬북·노트북 화면을 선생님 PC에서 한눈에 보는 웹앱입니다.

- 반 전체 화면 보기 (자동 분할)
- ☆ 즐겨찾기한 학생만 보기
- 한 명 화면 크게 보기 (화질이 자동으로 올라감, ← → 키로 이동)

## 주소
- 선생님: `https://(내 주소)/teacher`
- 학생: `https://(내 주소)/student`

## Render 설정
- Build Command: `npm install`
- Start Command: `node server.js`
- Instance Type: Free

## 개인정보
- 회원가입이 없습니다. 이름은 수업 중 서버 메모리에만 있고 저장되지 않습니다.
- 화면 영상은 학생 PC에서 선생님 PC로 바로 전달되며(WebRTC), 서버에 녹화·저장되지 않습니다.

## (선택) 학교망에서 화면이 안 뜰 때
Render의 Environment에 TURN 서버 정보를 넣으면 연결이 더 잘 됩니다.
`TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`

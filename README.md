# 가사싱크 (임시 이름)

노래를 들으며 줄이 시작될 때마다 키를 누르면 `.lrc` / `.srt` 가사 자막이 만들어지는 웹사이트.
소리결의 '자막 만들기'를 별도 사이트로 키운 것. 기획은 [PROJECT_BRIEF.txt](PROJECT_BRIEF.txt).

## 실행

```
npm install
npm run dev      # http://localhost:5173
npm test         # Vitest
npm run build    # dist/ (Vercel은 Vite 프로젝트로 자동 인식)
```

## 흐름 (한 페이지, 5단계)

1. **노래 넣기**: 음악 파일(브라우저 안에서만 재생) 또는 유튜브 링크(IFrame 플레이어, youtube-nocookie).
2. **가사 붙여넣기**: 원문·발음·번역을 자동으로 나누고 쓸 가사를 고름. `.lrc`/`.srt`/`.vtt` 파일을 열어 이어서 작업 가능(EUC-KR도 읽음).
3. **싱크 맞추기**
   - 줄 단위: `Space` 줄 시작, `G` 간주, `Z` 되돌리기, `Esc` 마치기. 노래를 뒤로 감으면 그 뒤 기록은 지워져 다시 누름. 목록에서 줄을 누르면 그 줄부터 다시.
   - 단어별: 단어 또는 글자 단위로 `Space`. 줄의 첫 단어 시간이 줄 시간이 됨.
4. **시간 다듬기**: 줄마다 ▶ 듣기, 시간 직접 입력, ±0.1초, '지금'(재생 위치로), 단어별 시간 입력, 줄/간주 추가·삭제, 전체 옮기기.
5. **저장**: `.lrc`(제목·가수 태그, 단어별 시간은 `<mm:ss.xx>` 가라오케 태그), `.srt`.

재생 바: `K` 재생/멈춤, `←/→` 3초, 속도 0.5~1.25×. 작업 내용(가사·시간)은 localStorage에 자동 저장되고 노래 파일은 저장하지 않음.

## 구조

- `src/lyrics/split.ts`: 가사 나누기 (소리결 `lyricTiming.ts`의 `splitLyrics` 그대로)
- `src/lyrics/timer.ts`: `LineTimer`(소리결 `LyricTimer` 확장: 이어서 하기, 특정 줄부터 다시), `WordTimer`
- `src/lyrics/formats.ts`: `.lrc`/`.srt` 쓰기·읽기, 시간 형식
- `src/lyrics/model.ts`: 줄·단어 데이터, 단어 나누기
- `src/player.ts`: 파일/유튜브 플레이어 공통 인터페이스
- `src/main.ts`: 화면

## 배포

GitHub `main` 브랜치에 push하면 Vercel이 자동으로 배포해요: https://lyric-sync-rosy.vercel.app
다른 브랜치를 push하면 미리보기 주소가 따로 만들어져요.

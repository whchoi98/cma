# 글꼴

화면은 글꼴 두 가지를 씁니다. 가운데 대화 영역은 고정폭 글꼴, 세션 목록 같은 틀은 나눔스퀘어입니다.

| 파일 | 내용 | 출처 |
| --- | --- | --- |
| `CMADeskMono-Regular.woff2` | D2Coding Regular의 서브셋. 라틴 문자, 터미널 기호(화살표, 상자 그리기, 도형, 딩뱃, 단위 기호), 한글 음절 11,172자 | `scripts/build-fonts.py` |
| `CMADeskMono-Bold.woff2` | D2Coding Bold의 서브셋. 라틴 문자와 화살표만 포함 | `scripts/build-fonts.py` |
| `NanumSquare_acR.woff2`, `NanumSquare_acB.woff2` | 나눔스퀘어(NanumSquareOTF_ac Regular, Bold). 공식 배포본의 OTF를 글리프 변경 없이 WOFF2로 변환한 파일 | https://hangeul.naver.com/font |

D2Coding은 예약된 글꼴 이름(SIL OFL 1.1의 Reserved Font Name)이라 글리프를 덜어 낸 파일에는 그 이름을 쓸 수 없습니다. 그래서 서브셋의 가족 이름은 `CMA Desk Mono`입니다. 굵은 한글과 기호는 Regular 파일을 브라우저가 굵게 그려서 보여 줍니다(`styles.css`의 `CMA Desk Mono Wide`). 굵은 글자도 한글 한 자가 두 칸 폭을 유지합니다.

`⎿` 문자는 D2Coding에 없어서 글자 대신 스타일시트의 테두리로 그립니다.

서브셋을 다시 만들 때는 다음 명령을 씁니다. `<원본 폴더>`에는 `D2Coding.ttf`와 `D2CodingBold.ttf`가 있어야 합니다.

```bash
uv run --with fonttools --with brotli python scripts/build-fonts.py <원본 폴더> web/ui/fonts
```

라이선스 전문은 `OFL-D2Coding.txt`와 `OFL-NanumSquare.txt`에 있습니다. 두 글꼴 모두 SIL Open Font License 1.1입니다.

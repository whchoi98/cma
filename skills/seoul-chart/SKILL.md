---
name: seoul-chart
description: 사용자가 숫자를 차트나 그래프로 보고 싶어 할 때 조회한 표를 CSV로 저장하고 Python으로 집계해 PNG 차트를 만들어 /mnt/outputs에 저장한다.
---

# 서울 데이터 차트

`seoul` MCP 도구로 조회한 숫자를 CSV로 저장하고 차트 한 장으로 만든다. 한글 제목과 축 이름은 이미지에 설치된 나눔스퀘어로 그려진다.

## 순서

1. 숫자를 조회한다. 서울 데이터는 `seoul` MCP 도구로, 그 밖의 숫자는 `web` 검색으로 가져오고 출처를 적어 둔다.
2. CSV를 쓴다. 첫 줄은 컬럼 이름이고, 한 컬럼은 항목 이름, 한 컬럼은 숫자다. 숫자에 단위를 붙이지 않는다(단위는 `--ylabel`로 준다).
3. 필요하면 pandas로 집계한다. 합계, 평균, 상위 N개처럼 계산이 있으면 계산한 결과를 새 CSV로 저장한다. 행은 200개 이하로 줄인다.
4. 차트를 만든다.
5. 결과 폴더로 복사한다.

```bash
mkdir -p /mnt/workspace/chart && cd /mnt/workspace/chart
# data.csv를 쓴 뒤
python3 /mnt/skills/seoul-chart/chart.py --csv data.csv --x 동 --y 유동인구 \
  --title "동별 유동 인구" --ylabel "명" --out chart.png
cp chart.png data.csv /mnt/outputs/
```

## 옵션

| 옵션 | 뜻 |
| --- | --- |
| `--csv` | 읽을 CSV 파일 |
| `--x` | 항목 이름이 있는 컬럼 |
| `--y` | 숫자 컬럼 |
| `--title` | 차트 제목 |
| `--out` | 저장할 PNG 경로 |
| `--kind` | `bar`(기본), `barh`(항목 이름이 길 때), `line`(시간 순서일 때) |
| `--ylabel` | 값 축의 이름. 단위를 적는다 |

스크립트가 "no column"이나 "has no numbers"로 끝나면 CSV의 컬럼 이름과 값을 고친 뒤 다시 실행한다.

## 규칙

- 파일은 `/mnt/workspace`에서 만든 뒤 `/mnt/outputs`로 `cp`한다.
- 차트 한 장에는 한 가지 비교만 담는다. 비교가 둘이면 차트를 두 장 만든다.
- 답에는 차트가 보여 주는 사실 한두 문장, 파일 이름, 자료 출처와 기준 시각을 쓴다.

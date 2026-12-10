---
name: seoul-report
description: 사용자가 보고서나 파일로 정리해 달라고 할 때 서울 데이터 조회 결과와 웹 검색 결과를 정해진 구성의 Markdown, HTML 보고서로 만들어 /mnt/outputs에 저장한다.
---

# 서울 데이터 보고서

조회하고 검색한 내용을 한 편의 보고서로 묶어 파일 두 개(Markdown, HTML)로 남긴다.

## 자료를 모으는 규칙

- 서울 데이터는 `seoul` MCP 도구로 가져온다. 어떤 도구가 맞는지 모르면 `search_dataset`으로 찾는다.
- 그 밖의 사실(뉴스, 정책, 배경)은 `web` 검색으로 가져온다. 검색 결과를 쓴 문장에는 출처 링크를 붙인다.
- 조회하지 않은 숫자는 쓰지 않는다. 값이 없으면 "자료 없음"으로 둔다.

## 보고서 구성

Markdown 파일을 아래 순서로 쓴다. 제목은 `#` 하나, 장은 `##`를 쓴다.

1. 제목과 한 문단 요약: 결론을 먼저 쓴다.
2. 핵심 수치: 표 하나. 항목, 값, 기준 시각 컬럼을 둔다.
3. 살펴본 내용: 장마다 문단 두세 개. 목록과 표는 비교할 때만 쓴다.
4. 한계: 자료가 없었던 부분과 기준 시각의 차이를 적는다.
5. 출처: 쓴 도구 이름과 웹 검색 링크를 목록으로 적는다.

`report.py`는 제목, 문단, 목록, 표, 링크, 굵은 글씨, 코드 표기만 HTML로 바꾼다. 그림 넣기와 HTML 태그는 글자 그대로 보이므로 쓰지 않는다. 차트는 `seoul-chart`로 따로 만들고 보고서에는 파일 이름만 적는다.

## 파일을 만드는 순서

```bash
mkdir -p /mnt/workspace/report && cd /mnt/workspace/report
# 1. report.md를 쓴다 (write 도구)
# 2. HTML로 바꾼다
python3 /mnt/skills/seoul-report/report.py --md report.md --out report.html
# 3. 결과 폴더로 복사한다
cp report.md report.html /mnt/outputs/
```

- 파일은 `/mnt/workspace`에서 만든 뒤 `/mnt/outputs`로 `cp`한다. `/mnt/outputs`에서 직접 고쳐 쓰지 않는다.
- 같은 대화에서 보고서를 다시 만들면 파일 이름에 주제를 넣어 구분한다. 예: `seongsu-report.md`.
- 끝나면 만든 파일 이름과 요약 세 줄을 답으로 쓴다. 파일은 화면의 `/files`에서 내려받는다고 알려 준다.

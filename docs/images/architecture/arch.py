"""Detailed architecture figure of CMA Desk for the README (Korean, 16:9, dark and light).

One message from the browser to the tools: CloudFront, the VPC origin, the internal ALB, the web Pods, the CMA
API, then the model, the tool runner and the two gateways. Orange arrows are that path; slate arrows are the
stores and targets used along it. Yellow marks storage.

Every value comes from infra/*.yaml, infra/k8s/web.yaml and docs/architecture.md. Change the figure in the same
commit as the template or manifest it shows, then rebuild: bash docs/images/architecture/build.sh
No environment identifier goes into the figure: no account ID, ARN, bucket, cluster, role, node or subnet name.
The helpers (new_page to panel) are the ones of the aws-infographic detailed-architecture template, unchanged.
"""
from infokit import (CODE_FAMILY, THEMES, Doc, badge, card, cw, dot_list, footer_note, header, rw, tag,
                     wrap_balanced)

X0, X1 = 48, 1872          # left and right edge of the body
W = X1 - X0

# The neutral color of frames, network elements and supporting calls. A new color needs both themes and its F twin.
THEMES["dark"].update(slate="#A6ABBE", slateF="#A6ABBE")
THEMES["light"].update(slate="#5F6B7A", slateF="#8A94A2")

S3 = "service/Amazon-Simple-Storage-Service"
EKS = "service/Amazon-Elastic-Kubernetes-Service"
CF = "service/Amazon-CloudFront"
ALB = "resource/Elastic-Load-Balancing_Application-Load-Balancer"
BEDROCK = "service/Amazon-Bedrock"
AGENTCORE = "service/Amazon-Bedrock-AgentCore"
COGNITO = "service/Amazon-Cognito"
DDB = "service/Amazon-DynamoDB"
SECRETS = "service/AWS-Secrets-Manager"
REGION = "group/Region_32"
VPC = "group/Virtual-private-cloud-VPC_32"
PRIV = "group/Private-subnet_32"
USER = "pictogram/user-desktop"

T = dict(
    title="CMA Desk의 상세 아키텍처: 브라우저 요청에서 도구 실행까지",
    sub_en="One message from the browser to CloudFront, the web Pods, CMA and its tools",
    sub_ko="주황 화살표는 메시지 한 번이 지나는 경로, 회색 화살표는 그 경로에서 쓰는 저장소와 호출 대상",
    note="값은 저장소의 CloudFormation 템플릿과 Kubernetes 매니페스트 기준, 2026-12-13, 서울 리전과 도쿄 리전",
    out="AWS 밖",
    edge="글로벌 엣지",
    seoul="서울 리전 (ap-northeast-2)",
    tokyo=("도쿄 리전", "ap-northeast-1"),
    vpc="VPC",
    priv="프라이빗 서브넷",
    https="HTTPS",
    vpco=("VPC origin", "HTTP 80", "X-Origin-Verify"),
    cross="리전 간 호출",
    uses="웹 서버가 쓰는 서비스",
    browser=dict(title="브라우저 (PWA)",
                 lines=["터미널 모양의 웹 화면", "service worker는 앱의 틀만 캐시", "스트림이 끊기면 다시 연결"]),
    cf=dict(title="CloudFront",
            lines=["유일한 외부 진입점", "HTTP는 HTTPS로 리다이렉트", "/assets/*와 /icons/*만 캐시", "origin 응답 대기 60초"]),
    alb=dict(title="내부 ALB",
             lines=["헤더 값이 맞는 요청만 Pod로 전달, 아니면 403", "보안 그룹은 VPC origin의 80번만 허용", "유휴 시간 120초"]),
    pod=dict(title="웹 서버 Pod", chip="cma-desk-web", right="EKS, 복제 2개",
             lines=["Node.js 서버: 화면 제공, 로그인 확인, SSE 전달", "세션 소유자를 DynamoDB에서 확인, 아니면 404",
                    "Pod Identity 역할로 서명해 CMA 호출", "교체될 때 종료 전 20초 대기"]),
    cma=dict(title="CMA API", chip="cma-desk",
             lines=["Claude Managed Agents for Amazon Bedrock", "에이전트 정의: 시스템 prompt, 내장 도구, MCP 서버 2개, Skills",
                    "user.message를 받아 이벤트 스트림으로 응답", "권한 확인이 필요한 호출은 세션을 멈추고 대기",
                    "사용자별 memory store 연결"]),
    cog=dict(title="Cognito 사용자 풀", lines=["가입을 끈 풀, PKCE 로그인"]),
    ddb=dict(title="DynamoDB", lines=["세션 소유자, 대화 내용은 없음"]),
    sec=dict(title="Secrets Manager", lines=["쿠키 서명 키, origin 확인 값"]),
    model=dict(title="모델 추론", chip="global.anthropic.claude-{opus,sonnet,haiku}-5-5", right="global 추론 프로파일",
               lines=["기본은 Sonnet 5.5, 서울이 아닌 상용 리전에서 처리될 수 있음"]),
    run=dict(title="AgentCore Runtime", chip="cma_desk_runner",
             lines=["V2, 세션마다 tool runner 컨테이너 1개", "내장 도구 bash, read, write 실행", "유휴 시간 900초"]),
    s3=dict(title="S3 버킷", lines=["skills/: 읽기 전용 Skill 폴더", "outputs/: 세션별 산출물 폴더",
                                  "tool runner가 /mnt 아래에 마운트"],
            value="outputs/는 7일 뒤 만료"),
    gws=dict(title="AgentCore Gateway", chip="cma-desk-seoul",
             lines=["authorizer AWS_IAM, MCP", "도구 이름 seoul___<도구>", "세션 역할로 InvokeGateway"]),
    mcp=dict(title="Seoul MCP 런타임", lines=["기존 AgentCore Runtime", "게이트웨이의 대상 seoul이 호출",
                                           "이 앱은 변경하지 않음"]),
    gwt=dict(title="AgentCore Gateway", chip="cma-desk-web-search",
             lines=["authorizer AWS_IAM", "도구 이름 web___WebSearch"]),
    ws=dict(title="Web Search Tool", lines=["웹 검색 connector", "서울에서 제공되지 않아 도쿄 사용",
                                            "검색어가 도쿄 리전으로 전달"]),
    panels=[
        ("세션 격리와 권한 경계", [
            "CMA에는 사용자별 격리가 없어 웹 서버의 소유자 확인이 유일한 경계",
            "소유자가 아닌 세션과 memory 요청은 404로 응답",
            "tool runner의 S3 범위는 자기 세션의 outputs/와 skills/",
            "기본 권한 모드는 bash, write, edit와 웹 검색을 실행 전에 확인",
        ]),
        ("서울 밖에서 처리되는 것", [
            "모델 추론: global 추론 프로파일이라 다른 상용 리전에서 처리될 수 있음",
            "웹 검색: 서울에서 제공되지 않아 검색어가 도쿄 리전으로 전달",
            "화면의 /status와 보조 창이 이 두 가지를 표시",
            "그 밖의 자원은 모두 서울 리전에 위치",
        ]),
        ("접속 경로와 스트림 유지", [
            "ALB 보안 그룹은 CloudFront VPC origin의 80번 포트만 허용",
            "스트림에 10초마다 주석 줄, CloudFront 대기 60초, ALB 유휴 120초",
            "Pod 교체 때 이전 Pod는 20초 동안 요청을 처리한 뒤 종료",
            "비밀 값 2개는 Secrets Manager가 생성, 저장소와 로그에 남지 않음",
        ]),
    ],
)

ONCE = "slate"      # stores and targets used along the path
EACH = "orange"     # the path of one message


def new_page(theme):
    """The canvas with the title, the two subtitle lines and the note. Sizes are for a figure shown 1280 px wide."""
    d = Doc(1920, 1080, theme)
    d.rect(0, 0, 1920, 1080, fill="bg")
    header(d, X0, 78, T["title"], T["sub_en"], T["sub_ko"], tsize=46, ssize=23, kosize=20)
    footer_note(d, X1, 1066, T["note"], size=18)
    return d


def code_chip(d, x, y, s, size=17, h=32, pad=11, box=None):
    """A resource name or a parameter in the code font inside a small box. Returns its width."""
    w = cw(s, size) + 2 * pad
    d.rect(x, y, w, h, rx=8, fill="panel", stroke="chipline", sw=1.1)
    d.text(x + pad, y + h / 2 + size * 0.35, s, size, 400, "text", box=box, family=CODE_FAMILY)
    return w


def lines_of(text, size, w, weight=400):
    """Wrap text to width w; a "|" in the text forces a break there."""
    out = []
    for part in text.split("|"):
        out += wrap_balanced(part, size, weight, w) if rw(part, size, weight) > w else [part]
    return out


def comp(d, x, y, w, h, s, icon=None, num=None, color=None, isz=38, tsize=20, ssize=17, tag_icon=None):
    """A component card: icon and title on the first row, then a code chip, wrapped lines and a measured value.

    s["tag"] is a neutral mark after the title (the subnet), with the official group icon tag_icon before it.
    """
    box = (x, y, w, h)
    d.rect(x, y, w, h, rx=12, fill=(color + "F") if color else "panel", fo=0.08 if color else None,
           stroke=color or "line2", sw=1.5 if color else 1.3)
    tx = x + 16
    if icon:
        d.icon(icon, x + 14, y + 12, isz)
        tx = x + 14 + isz + 12
    ty = y + 12 + isz / 2 + tsize * 0.36
    d.text(tx, ty, s["title"], tsize, 700, "text", box=box)
    if s.get("tag"):
        subnet_mark(d, tx + rw(s["title"], tsize, 700) + 12, y + 12 + isz / 2, s["tag"], tag_icon, box=box)
    if s.get("right"):
        d.text(x + w - 16, ty, s["right"], ssize, 700, EACH if color else ONCE, "end", box=box)
    cy = y + 12 + isz + 8
    if s.get("chip"):
        code_chip(d, x + 16, cy, s["chip"], 16, h=30, pad=9, box=box)
        cy += 38
    for entry in s.get("lines", ()):
        for ln in lines_of(entry, ssize, w - 32):
            d.text(x + 16, cy + ssize, ln, ssize, 400, "text2", box=box)
            cy += 24
    if s.get("value"):
        d.text(x + 16, cy + ssize + 2, s["value"], ssize, 700, "yellow" if color == "yellow" else EACH, box=box)
    if num:
        badge(d, x + 3, y + 3, num, r=14, size=16)


def subnet_mark(d, x, mid, text, icon=None, size=15, h=24, box=None):
    """The subnet of a node: the AWS group icon and a neutral chip, centered on mid. Returns the width used."""
    x0 = x
    if icon:
        d.icon(icon, x, mid - 11, 22)
        x += 27
    x += tag(d, x, mid - h / 2, text, color="slate", size=size, h=h, pad=10, box=box)
    return x - x0


def gate(d, xr, mid, text, size=15, h=26, pad=11):
    """A network element as a chip on a path, right edge at xr. Returns its left edge."""
    w = rw(text, size, 700) + 2 * pad
    x, y = xr - w, mid - h / 2
    d.rect(x, y, w, h, rx=h / 2, fill="card")        # hides the path under the chip
    tag(d, x, y, text, color="slate", size=size, h=h, pad=pad)
    return x


def frame(d, x, y, w, h, color="slate", dashed=True, fo=0.05, sw=1.4):
    d.rect(x, y, w, h, rx=14, fill=color + "F", fo=fo, stroke=color, sw=sw, dash="8 6" if dashed else None)


def panel(d, x, y, w, h, title, items):
    box = (x, y, w, h)
    card(d, x, y, w, h)
    d.text(x + 22, y + 38, title, 22, 700, "text", box=box)
    dot_list(d, x + 24, y + 72, w - 46, items, size=17, lh=24, gap=9, color="text2", box=box)


def landscape(theme):
    d = new_page(theme)
    # The set name says the color of the glyph, so the light glyphs go on the dark theme.
    ac = "agentcore-light/" if theme == "dark" else "agentcore-dark/"
    top, mb = 150, 828                     # the map

    # ---- zones: outside AWS, the edge, the Seoul Region with the VPC, the Tokyo Region
    lx, lw = X0, 244
    frame(d, lx, top, lw, 336, "slate", True, 0.04)
    d.text(lx + 16, top + 32, T["out"], 19, 700, "muted")
    card(d, lx, 506, lw, mb - 506)
    d.text(lx + 16, 538, T["edge"], 19, 700, "text")
    rx0, rx1 = 308, 1596
    card(d, rx0, top, rx1 - rx0, mb - top)
    d.icon(REGION, rx0 + 14, top + 8, 28)
    d.text(rx0 + 50, top + 29, T["seoul"], 19, 700, "text")
    tx0 = 1608
    card(d, tx0, top, X1 - tx0, mb - top)
    d.icon(REGION, tx0 + 14, top + 8, 28)
    d.text(tx0 + 50, top + 29, T["tokyo"][0], 19, 700, "text")
    d.text(tx0 + 50, top + 52, T["tokyo"][1], 16, 400, "muted", family=CODE_FAMILY)
    vx, vy, vw = 322, 194, 392
    frame(d, vx, vy, vw, 816 - vy, "slate", True, 0.05)
    d.icon(VPC, vx + 14, vy + 8, 30)
    d.text(vx + 52, vy + 30, T["vpc"], 20, 700, "text")
    subnet_mark(d, vx + 52 + rw(T["vpc"], 20, 700) + 18, vy + 23, T["priv"], PRIV)

    # ---- outside AWS and the edge
    bx, bw = lx + 14, lw - 28
    by, bh = 200, 244
    bbox = (bx, by, bw, bh)
    d.rect(bx, by, bw, bh, rx=12, fill="panel", stroke="line2", sw=1.3)
    d.icon(USER, bx + 12, by + 8, 64)
    d.text(bx + 16, by + 102, T["browser"]["title"], 20, 700, "text", box=bbox)
    cy = by + 114
    for entry in T["browser"]["lines"]:
        for ln in lines_of(entry, 17, bw - 32):
            d.text(bx + 16, cy + 17, ln, 17, 400, "text2", box=bbox)
            cy += 24
    comp(d, bx, 556, bw, 258, T["cf"], icon=CF, num=1)

    # ---- the VPC: the web Pods above, the internal ALB below
    px, pw = vx + 14, vw - 28
    comp(d, px, 252, pw, 262, T["pod"], icon=EKS, num=3)
    ax, aw = 480, px + pw - 480
    comp(d, ax, 560, aw, 242, T["alb"], icon=ALB, num=2)

    # ---- the CMA API and the services of the web server
    cx, cw_ = 742, 304
    comp(d, cx, 194, cw_, 320, T["cma"], icon=BEDROCK, num=4)
    sy = 532
    frame(d, cx, sy, cw_, 816 - sy, "slate", True, 0.05)
    d.text(cx + 14, sy + 24, T["uses"], 16, 700, "muted")
    for i, (key, ic, col) in enumerate((("cog", COGNITO, None), ("ddb", DDB, "yellow"), ("sec", SECRETS, None))):
        comp(d, cx + 12, sy + 34 + i * 82, cw_ - 24, 76, T[key], icon=ic, color=col, isz=24, tsize=18)

    # ---- what CMA calls: the model, the tool runner, the Seoul gateway
    c3, c3w, c4, c4w = 1080, 246, 1354, 232
    comp(d, c3, 194, c4 + c4w - c3, 124, T["model"], icon=BEDROCK, num=5, isz=32)
    r2, r2h, r3, r3h = 358, 224, 598, 218
    comp(d, c3, r2, c3w, r2h, T["run"], icon=ac + "Runtime", num=6, isz=26, tsize=18)
    comp(d, c4, r2, c4w, r2h, T["s3"], icon=S3, color="yellow", isz=30, tsize=19)
    comp(d, c3, r3, c3w, r3h, T["gws"], icon=ac + "Gateway", num=7, isz=26, tsize=18)
    comp(d, c4, r3, c4w, r3h, T["mcp"], icon=ac + "Runtime", isz=26, tsize=18)

    # ---- the Tokyo Region: the web search gateway and its connector
    tcx, tcw = tx0 + 14, X1 - tx0 - 28
    comp(d, tcx, 262, tcw, 200, T["gwt"], icon=ac + "Gateway", num=7, isz=26, tsize=18)
    comp(d, tcx, 520, tcw, 200, T["ws"], icon=AGENTCORE, isz=26, tsize=18)

    # ---- the path of one message
    # 1: the browser -> CloudFront -> the VPC origin -> the ALB
    d.arrow([(231, by + bh), (231, 552)], color=EACH, sw=2.2)
    gate(d, 266, 496, T["https"])
    ay = 680
    d.arrow([(bx + bw, ay), (ax - 4, ay)], color=EACH, sw=2.2)
    gate(d, ax - 12, ay, T["vpco"][0])
    d.text(ax - 12, ay - 22, T["vpco"][1], 16, 700, "text", "end")
    d.text(ax - 12, ay + 34, T["vpco"][2], 15, 400, "text2", "end", family=CODE_FAMILY)
    # 2 and 3: the ALB -> a web Pod
    d.arrow([(ax + aw / 2, 560), (ax + aw / 2, 518)], color=EACH, sw=2.2)
    # 4: the web Pod -> the CMA API
    d.arrow([(px + pw, 330), (cx - 4, 330)], color=EACH, sw=2.2)
    # 5, 6, 7: CMA -> the model, the tool runner, the two gateways
    cr = cx + cw_
    d.arrow([(cr, 256), (c3 - 4, 256)], color=EACH, sw=2.2)
    d.arrow([(cr, 338), (tcx - 4, 338)], color=EACH, sw=2.2)
    gate(d, rx1 - 6, 338, T["cross"])
    d.arrow([(cr, 440), (c3 - 4, 440)], color=EACH, sw=2.2)
    d.arrow([(cr, 492), (cr + 15, 492), (cr + 15, 700), (c3 - 4, 700)], color=EACH, sw=2.2, r=6)

    # ---- stores and targets used along the path
    d.arrow([(px + pw, 470), (px + pw + 22, 470), (px + pw + 22, 610), (cx - 4, 610)], color=ONCE, sw=2.0, r=6)
    d.arrow([(c3 + c3w, 470), (c4 - 4, 470)], color=ONCE, sw=2.0)
    d.arrow([(c3 + c3w, 706), (c4 - 4, 706)], color=ONCE, sw=2.0)
    d.arrow([(tcx + tcw / 2, 462), (tcx + tcw / 2, 516)], color=ONCE, sw=2.0)

    # ---- the three panels
    y2, g = mb + 16, 16
    w3 = (W - 2 * g) / 3
    for i, (title, items) in enumerate(T["panels"]):
        panel(d, X0 + i * (w3 + g), y2, w3, 1044 - y2, title, items)
    return d.svg()

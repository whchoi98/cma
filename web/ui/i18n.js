// Screen text in English and Korean. English follows the wording of a terminal coding
// agent; the agent's answers are Korean in both.

export const STRINGS = {
  en: {
    'start.tagline': 'Claude Managed Agents on Amazon Bedrock',
    'start.help': '/help for help',
    'start.model': 'model: {model}',
    'start.cwd': 'cwd: /mnt/workspace',
    'signin.title': 'Sign in to start',
    'signin.action': 'Sign in',
    'sidebar.label': 'Sessions',
    'sidebar.new': 'New session',
    'sidebar.empty': 'No sessions yet',
    'sidebar.hide': 'Hide sessions',
    'sidebar.show': 'Show sessions',
    'sidebar.signout': 'Sign out',
    'session.untitled': 'New session',
    'session.loading': 'Loading the conversation…',
    'session.terminated': 'This session has ended. Start a new session to continue.',
    'tool.more': '… +{n} lines (ctrl+o to expand)',
    'tool.cut': '… +{n} lines',
    'tool.results': '{n} results',
    'tool.result': '1 result',
    'tool.noResults': 'No results',
    'tool.moreResults': '… +{n} results (ctrl+o to expand)',
    'tool.noOutput': '(No content)',
    'tool.running': 'Running…',
    'tool.waiting': 'Waiting for permission…',
    'tool.denied': 'Denied',
    'tool.toggle': 'Show or hide the full result',
    'notice.interrupted': 'Interrupted · What should the agent do instead?',
    'notice.refusal': 'The model declined to answer this request',
    'error.retrying': 'A request failed. Retrying…',
    'error.exhausted': 'The request failed after several tries. Send the message again.',
    'error.terminal': 'The session stopped on an error. Start a new session.',
    'error.network': "Can't reach the server. Check the connection and try again.",
    'error.daily_limit': "Today's session limit is reached. Try again tomorrow.",
    'error.rate_limited': 'Too many requests. Wait a moment and try again.',
    'error.not_found': 'This session no longer exists',
    'error.upstream_error': 'The agent service returned an error. Try again.',
    'error.invalid_request': 'The request was not accepted',
    'error.forbidden': 'This request is not allowed from here. Reload the page.',
    'error.session_running': 'The agent is working. Try again when it stops.',
    'error.internal_error': 'Something went wrong on the server. Try again.',
    'error.dismiss': 'Dismiss',
  },
  ko: {
    'start.tagline': 'Claude Managed Agents on Amazon Bedrock',
    'start.help': '/help 도움말',
    'start.model': '모델: {model}',
    'start.cwd': 'cwd: /mnt/workspace',
    'signin.title': '로그인하고 시작하세요',
    'signin.action': '로그인',
    'sidebar.label': '세션',
    'sidebar.new': '새 세션',
    'sidebar.empty': '세션이 없습니다',
    'sidebar.hide': '세션 목록 숨기기',
    'sidebar.show': '세션 목록 보기',
    'sidebar.signout': '로그아웃',
    'session.untitled': '새 세션',
    'session.loading': '대화를 불러오는 중…',
    'session.terminated': '세션이 끝났습니다. 새 세션을 시작하세요.',
    'tool.more': '… +{n}줄 (ctrl+o로 펼치기)',
    'tool.cut': '… +{n}줄',
    'tool.results': '결과 {n}개',
    'tool.result': '결과 1개',
    'tool.noResults': '결과 없음',
    'tool.moreResults': '… +{n}개 (ctrl+o로 펼치기)',
    'tool.noOutput': '(내용 없음)',
    'tool.running': '실행 중…',
    'tool.waiting': '권한 확인 대기 중…',
    'tool.denied': '거부함',
    'tool.toggle': '결과 전체를 펼치거나 접기',
    'notice.interrupted': '중단했습니다 · 에이전트가 대신 무엇을 하면 될까요?',
    'notice.refusal': '모델이 이 요청에 답하지 않았습니다',
    'error.retrying': '요청이 실패해 다시 시도하는 중…',
    'error.exhausted': '여러 번 시도했지만 실패했습니다. 메시지를 다시 보내세요.',
    'error.terminal': '오류로 세션이 멈췄습니다. 새 세션을 시작하세요.',
    'error.network': '서버에 연결하지 못했습니다. 연결을 확인하고 다시 시도하세요.',
    'error.daily_limit': '오늘 만들 수 있는 세션 수를 다 썼습니다. 내일 다시 시도하세요.',
    'error.rate_limited': '요청이 너무 많습니다. 잠시 뒤에 다시 시도하세요.',
    'error.not_found': '이 세션은 더 이상 없습니다',
    'error.upstream_error': '에이전트 서비스가 오류를 돌려주었습니다. 다시 시도하세요.',
    'error.invalid_request': '요청이 받아들여지지 않았습니다',
    'error.forbidden': '여기서는 이 요청을 보낼 수 없습니다. 페이지를 새로 고치세요.',
    'error.session_running': '에이전트가 작업 중입니다. 멈춘 뒤에 다시 시도하세요.',
    'error.internal_error': '서버에서 문제가 생겼습니다. 다시 시도하세요.',
    'error.dismiss': '닫기',
  },
};

let current = 'en';

export const getLang = () => current;

export function setLang(lang) {
  if (Object.hasOwn(STRINGS, lang)) current = lang;
}

// The string of a key in the current language, with {name} filled from vars. A key without
// a string is returned as it is, so a missing one shows up on the screen.
export function t(key, vars) {
  const text = Object.hasOwn(STRINGS[current], key) ? STRINGS[current][key] : Object.hasOwn(STRINGS.en, key) ? STRINGS.en[key] : key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(vars, name) ? String(vars[name]) : whole));
}

// The message for an error code of the API; an unknown code gets the general one.
export const errorText = (code) => t(Object.hasOwn(STRINGS.en, `error.${code}`) ? `error.${code}` : 'error.upstream_error');

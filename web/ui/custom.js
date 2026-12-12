// The custom tools of the agent as the screen sees them: the task list, a question for the
// user and a plan that waits for approval. The server names the tools and writes the text
// of each result (web/tools.js); here a call is read and an answer is put together. Pure
// functions.

export const TODO = 'TodoWrite';
export const QUESTION = 'AskUserQuestion';
export const PLAN = 'ExitPlanMode';
// The message the server sends for the user after an approved plan (web/tools.js,
// PLAN_GO_AHEAD): the screen shows the approval under the plan and no row for it.
export const GO_AHEAD = '<system-reminder>\nThe user approved the plan in the page. Plan mode is off: the user wants the plan carried out now, with the commands and file changes it needs.\n</system-reminder>';

const MAX_TODOS = 50;
const MAX_QUESTIONS = 4;
const MAX_OPTIONS = 4;
const STATUSES = ['pending', 'in_progress', 'completed'];
const text = (value) => (typeof value === 'string' ? value : '');

// The task list of a TodoWrite call. A task without text is left out; a status the screen
// does not know counts as pending.
export function todosOf(input) {
  const list = Array.isArray(input?.todos) ? input.todos : [];
  const todos = [];
  for (const item of list) {
    const content = text(item?.content).trim();
    if (!content) continue;
    todos.push({ content, activeForm: text(item.activeForm).trim() || content, status: STATUSES.includes(item.status) ? item.status : 'pending' });
    if (todos.length === MAX_TODOS) break;
  }
  return todos;
}

export const activeTodo = (todos) => todos.find((todo) => todo.status === 'in_progress') ?? null;
export const todoCounts = (todos) => ({ done: todos.filter((todo) => todo.status === 'completed').length, total: todos.length });

// The questions of an AskUserQuestion call: up to four, each with up to four options. The
// dialog adds a free-text choice of its own.
export function questionsOf(input) {
  const list = Array.isArray(input?.questions) ? input.questions : [];
  const questions = [];
  for (const item of list) {
    const question = text(item?.question).trim();
    const options = (Array.isArray(item?.options) ? item.options : [])
      .map((option) => (typeof option === 'string' ? { label: option.trim(), description: '' } : { label: text(option?.label).trim(), description: text(option?.description).trim() }))
      .filter((option) => option.label)
      .slice(0, MAX_OPTIONS);
    if (!question || options.length === 0) continue;
    questions.push({ question, header: text(item.header).trim(), multiSelect: item.multiSelect === true, options });
    if (questions.length === MAX_QUESTIONS) break;
  }
  return questions;
}

// The rows of a question as the dialog lists them: its options, then the free-text choice.
export const OTHER = '\u0000other';
export const optionRows = (question, otherLabel) => [...question.options.map((option) => ({ value: option.label, label: option.label, note: option.description })), { value: OTHER, label: otherLabel, note: '' }];

// The answer of a multi-select question: the labels of the checked options, in the order
// the question lists them, then what the user typed. Empty when nothing was chosen.
export function selectionAnswer(question, checked, other = '') {
  const labels = question.options.filter((option, index) => checked.includes(index)).map((option) => option.label);
  const typed = text(other).trim();
  if (typed) labels.push(typed);
  return labels.join(', ');
}

// The body of POST /api/sessions/:id/custom for a question: `answers` holds one string per
// question, in order; null when the user closed the dialog.
export function answerBody(call, answers) {
  if (!answers) return { toolUseId: call.id, name: call.name, answer: { cancelled: true } };
  const questions = questionsOf(call.input); // the ones the dialog showed, in its order
  return { toolUseId: call.id, name: call.name, answer: { answers: answers.map((answer, index) => ({ question: text(questions[index]?.question), answer })) } };
}

// The same body for a plan: `{ mode }` approves it and goes on in that mode, `{ feedback }`
// sends it back.
export function planBody(call, { mode, feedback } = {}) {
  if (mode) return { toolUseId: call.id, name: call.name, answer: { approve: true, mode } };
  const said = text(feedback).trim();
  return { toolUseId: call.id, name: call.name, answer: said ? { approve: false, feedback: said } : { approve: false } };
}

// The modes a plan can be approved into, in the order the dialog offers them.
export const planChoices = (modes) => ['auto', 'ask', 'bypass'].filter((mode) => modes.includes(mode));

// The answers in the result of a question, as the server wrote them: "question"="answer"
// pairs, each side a JSON string.
const PAIR = /("(?:[^"\\]|\\.)*")=("(?:[^"\\]|\\.)*")/g;
export function parseAnswers(resultText) {
  const answers = [];
  for (const match of text(resultText).matchAll(PAIR)) {
    try {
      answers.push({ question: JSON.parse(match[1]), answer: JSON.parse(match[2]) });
    } catch {
      // not one of the server's pairs
    }
  }
  return answers;
}

// What became of a plan: `result` is the row's `{ text, isError }`, null while it waits.
const FEEDBACK = 'with this feedback: ';
export function planOutcome(result) {
  if (!result) return null;
  if (!result.isError) return { approved: true, feedback: '' };
  const at = text(result.text).indexOf(FEEDBACK);
  return { approved: false, feedback: at < 0 ? '' : result.text.slice(at + FEEDBACK.length) };
}

// A task list is answered by the screen itself; a question and a plan wait for the user.
export const needsUser = (call) => call.name !== TODO;
export const autoAnswers = (custom, sent = []) => custom.filter((call) => !needsUser(call) && !sent.includes(call.id));
export const waitsForUser = (custom, sent = []) => custom.filter((call) => needsUser(call) && !sent.includes(call.id));

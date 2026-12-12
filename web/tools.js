// Custom tools of the agent: calls the web app answers, not the tool runner. The agent
// definition and every session's tool list carry these three; the screen draws each call
// (ui/custom.js) and the server writes the result the agent reads (customResult below).

export const TODO_TOOL = 'TodoWrite';
export const QUESTION_TOOL = 'AskUserQuestion';
export const PLAN_TOOL = 'ExitPlanMode';

export const CUSTOM_TOOLS = [
  {
    type: 'custom',
    name: TODO_TOOL,
    description:
      'Create and update the task list of this conversation. The user sees the list on the screen. Use it for work with three or more steps: write every step before starting, keep exactly one task in_progress while working, and mark a task completed as soon as it is done. Send the whole list each time. Do not use it for a single simple request.',
    input_schema: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          description: 'The whole task list, in order.',
          items: {
            type: 'object',
            properties: {
              content: { type: 'string', description: 'The task in the imperative form, e.g. "성수동 혼잡도 조회".' },
              activeForm: { type: 'string', description: 'The task in the present continuous form shown while it runs, e.g. "성수동 혼잡도 조회 중".' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
            },
            required: ['content', 'activeForm', 'status'],
          },
        },
      },
      required: ['todos'],
    },
  },
  {
    type: 'custom',
    name: QUESTION_TOOL,
    description:
      'Ask the user one to four multiple-choice questions and wait for the answers. Use it when a request is ambiguous and the answer changes what you do, such as which district, period or output format. Each question has two to four options; the screen adds a free-text choice by itself, so do not add an "Other" option. Do not use it for questions you can settle with a tool.',
    input_schema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', description: 'The full question, ending with a question mark.' },
              header: { type: 'string', description: 'A label of at most 12 characters, e.g. "지역".' },
              options: {
                type: 'array',
                minItems: 2,
                maxItems: 4,
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', description: 'The choice, one to five words.' },
                    description: { type: 'string', description: 'What choosing it means.' },
                  },
                  required: ['label', 'description'],
                },
              },
              multiSelect: { type: 'boolean', description: 'True when more than one option may be chosen.' },
            },
            required: ['question', 'header', 'options', 'multiSelect'],
          },
        },
      },
      required: ['questions'],
    },
  },
  {
    type: 'custom',
    name: PLAN_TOOL,
    description:
      'Present your plan to the user and ask for approval to carry it out. Use it only while plan mode is on, after you have finished researching. The plan is Markdown: what you will do, in order, and which files you will create. Do not use it to ask questions; use AskUserQuestion for that.',
    input_schema: {
      type: 'object',
      properties: {
        plan: { type: 'string', description: 'The plan, in Markdown.' },
      },
      required: ['plan'],
    },
  },
];

export const CUSTOM_TOOL_NAMES = CUSTOM_TOOLS.map((tool) => tool.name);

// A block the user did not type, added by the server after the user's text. The screen
// leaves these blocks out of the conversation.
const reminder = (text) => `<system-reminder>\n${text}\n</system-reminder>`;
export const isReminder = (text) => typeof text === 'string' && text.startsWith('<system-reminder>');

export const PLAN_REMINDER = reminder(
  'Plan mode is on. The user wants a plan before anything is changed. Do not run commands and do not write or edit files: those tools are turned off. You may read files, query the Seoul data tools and search the web to research. When the plan is ready, present it with the ExitPlanMode tool and wait for the answer. If something is unclear, ask with AskUserQuestion first.',
);
// What the web app sends as a message of the user right after the result of an approved
// plan. The auto permission policy denies a command that only a tool result allowed
// (`high_risk`, spike 21): it takes the user's word from a message. CMA queues the message
// behind the short reply the result asks for.
export const PLAN_GO_AHEAD = reminder('The user approved the plan in the page. Plan mode is off: the user wants the plan carried out now, with the commands and file changes it needs.');
export const planGoAhead = () => ({ type: 'user.message', content: [{ type: 'text', text: PLAN_GO_AHEAD }] });
// True for the content of that message only: one text block, word for word.
export const isPlanGoAhead = (content) => Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' && content[0].text === PLAN_GO_AHEAD;
export const PLAN_OFF_REMINDER = reminder('Plan mode is off: the user turned it off. Commands and file writes are available again, under the permission mode of the session.');
export const BASH_REMINDER = reminder(
  'The user typed the line above in bash mode (it starts with "!"). Run exactly that command with the bash tool, without the leading "!", and do not change it. Then show its output, and add nothing but a one-line note if it failed.',
);

const textBlock = (text) => ({ type: 'text', text });

// The content of a `user.message`: images first, the text as the user typed it, then the
// reminders this message needs. `images` are `{ mediaType, data }` with base64 data.
export function messageContent({ text, images = [], plan = false, planLeft = false }) {
  const content = images.map((image) => ({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } }));
  content.push(textBlock(text));
  if (plan) content.push(textBlock(PLAN_REMINDER));
  else if (planLeft) content.push(textBlock(PLAN_OFF_REMINDER));
  if (text.startsWith('!')) content.push(textBlock(BASH_REMINDER));
  return content;
}

const MAX_ANSWER = 2_000;
const clip = (value) => Array.from(String(value)).slice(0, MAX_ANSWER).join('');
const result = (text, isError = false) => (isError ? { content: [textBlock(text)], is_error: true } : { content: [textBlock(text)] });

// The result of a custom tool call, as the fields of `user.custom_tool_result`. `answer` is
// what the screen sent for the call:
//   TodoWrite        {}                                   the list is on the screen
//   AskUserQuestion  { answers: [{ question, answer }] }  or { cancelled: true }
//   ExitPlanMode     { approve: true }                    or { approve: false, feedback? }
// Null when the answer does not fit the tool.
export function customResult(name, answer = {}) {
  if (name === TODO_TOOL) return result('Todos have been modified successfully. Keep the list up to date as you work, and go on with the current task.');
  if (name === QUESTION_TOOL) {
    if (answer.cancelled === true) return result('The user closed the question without answering. Do not ask it again: go on with your best judgement, or ask in plain text.', true);
    const answers = Array.isArray(answer.answers) ? answer.answers : [];
    if (answers.length === 0 || answers.length > 4) return null;
    const pairs = [];
    for (const item of answers) {
      if (typeof item?.question !== 'string' || typeof item?.answer !== 'string' || item.answer.trim() === '') return null;
      pairs.push(`${JSON.stringify(clip(item.question))}=${JSON.stringify(clip(item.answer.trim()))}`);
    }
    return result(`User has answered your questions: ${pairs.join(', ')}. You can now continue with the user's answers in mind.`);
  }
  if (name === PLAN_TOOL) {
    if (answer.approve === true) return result('User has approved your plan. Plan mode is off: commands and file writes are available again. Do not start yet and call no tool in this turn: end it with one short line that says only that the plan is approved. The go-ahead of the user is the next message; carry out the plan when it arrives.');
    if (answer.approve !== false) return null;
    const feedback = typeof answer.feedback === 'string' ? clip(answer.feedback.trim()) : '';
    return result(feedback ? `The user did not approve the plan and stays in plan mode. Revise the plan with this feedback: ${feedback}` : 'The user did not approve the plan and stays in plan mode. Do not carry it out. Wait for what the user says next.', true);
  }
  return null;
}

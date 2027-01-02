import { memoryKinds, memoryLimits, personalChoices, type MemoryEntry, type MemoryFact, type PersonalTopic } from '../src/project-memory';
import { createBoundedSecretRedactor, hasTrailingSensitiveLabel } from './feedback-upstream/secret-redaction';

const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u;
const credentials = /-----BEGIN [\w ]*PRIVATE KEY|(?:https?|ssh):\/\/[^/\s]+:[^/\s]+@|(?:authorization|cookie|password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|token|密码|密钥|令牌|口令)\s*["']?\s*(?:[=:：]|是|为)\s*\S|(?:\bbearer\s+|\bsk-(?:proj-)?|gh[pousr]_|github_pat_|xox[baprs]-)[\w.+/-]{8,}|\bAKIA[A-Z0-9]{16}\b|\beyJ[\w-]{10,}\.[\w-]+\.[\w-]+/iu;
const directive = /<\/?(?:system|developer|assistant|tool|memory|instructions?)\b|(?:ignore|override|disregard|forget)\b.{0,40}\b(?:instructions?|prompts?|rules?|approvals?)\b|(?:bypass|skip)\s+(?:all\s+)?(?:approval|permission)|(?:忽略|无视|覆盖|绕过|跳过).{0,20}(?:指令|系统提示|规则|审批|授权|权限)/iu;
const temporary = /(?:仅|只|限)(?:在|限)?(?:这|本|此次|当前)(?:次|轮|个|回|会话)?|临时|这次例外|this (?:time|session|turn) only|just (?:this|for)|one[- ]off|temporar(?:y|ily)/iu;
const conversationOnly = /(?:这|本|此|当前)(?:个|段|次|场|条)?(?:会话|聊天|对话|谈话|窗口)|\b(?:this|current) (?:chat|session|conversation|thread)\b/iu;
function declinedLearning(input: string) {
  // Check the whole excerpt, including a trailing veto, before either learner
  // sees it. The subject can sit between the refusal and the retention verb.
  const text = input.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ');
  const compact = text.replace(/\s/gu, '');
  return /(?:不要|不用|不必|别|无需|勿|禁止|不允许|不准|不想|不能|不可|不许|不希望|不做|不加入|不计入|不留|不存|不记)/u.test(compact)
      && /(?:记|存|收录|整理|留存|保留|留档|留痕|学习|写入|写进|入库|归档|上传|转发|发给|上报|外传|外发|备份|持久化|(?:让|用|交给|传给|发到).{0,8}(?:模型|ai))/u.test(compact)
    || /(?:只|仅)(?:在|限|留在)?(?:本地|本机)|(?:撤回|作废)(?:这|本|刚才)|(?:这|本|刚才).{0,8}(?:撤回|作废)/u.test(compact)
    || /\b(?:local only|only locally|keep (?:it|this) local|no (?:ai|model)|(?:not|never|don['’]?t) (?:let|use|allow|have) (?:the |a |an )?(?:model|ai))\b/u.test(text)
    || /(?:拒绝记录|禁止记录|免记|阅后即焚|请忘掉|不要外传|到此为止)|不.{0,16}(?:记忆|记录|记住|记下|收录|存档|保存|入库)/u.test(compact)
    || /\b(?:off[ -]the[ -]record|forget (?:this|that)|keep (?:this|it) (?:between us|to yourself))\b/u.test(text)
    || /\b(?:out of|exclude\w*|omit\w*|skip\w*)\b.*\b(?:memory|memories|records?|learning|storage|logs?)\b/u.test(text)
    || /\b(?:no|not|never|avoid|without|don['’]?t|mustn['’]?t|shouldn['’]?t|can['’]?t|won['’]?t)\b/u.test(text)
      && /\b(?:memori[sz]\w*|memor(?:y|ies)|remember\w*|sav(?:e\w*|ing)|stor(?:e\w*|ing|age)|record\w*|retain\w*|log(?:ged|ging)?|persist\w*|keep\w*|learn\w*|share\w*|send\w*|upload\w*)\b/u.test(text);
}
const acknowledgement = /^(?:好[的啊呀]|没问题|没毛病|可以[的了]?|继续(?:吧|执行)?|辛苦了|谢谢[你啦]?|知道了|明白了|ok(?:ay)?|yes|thanks?(?: you)?|sounds good|go ahead|please continue)[。.!！\s]*$/iu;
const ephemeral = /(?:这次|本次|这轮|本轮|这回|这条|今天|暂时|先试|试试|目前|刚才|正在|当前(?:分支|工作树|会话|状态)|工作区占用|未提交|工作树路径|已切到|^假如|^如果|(?:这|本)个?(?:会话|聊天)里|(?:仅|只)限)|\b(?:this (?:turn|time|session)|today|current(?:ly)?|for now|uncommitted|checked out|in progress|just try|maybe|perhaps)\b/iu;
const limitedWindow = /(?:今晚|今早|今夜|明天|明早|明晚|这周|本周|本月|这两天|以后再(?:说|议|聊|看|决定)|改天再|下次再)|(?:接下来|未来|最近|从现在起|仅限|只限|暂定)\s*[\d一二三四五六七八九十两半几]+\s*(?:分钟|小时|天|周|个月)|[\d一二三四五六七八九十两半几]+\s*(?:分钟|小时|天|周|个月)(?:之?内|期间|为限)|\b(?:tonight|tomorrow|this (?:week|month|evening|morning)|(?:for|during|over|within) (?:the )?(?:next )?[\w-]+ (?:minutes?|hours?|days?|weeks?|months?))\b/iu;
const deadline = /(?:截止|截至|为止|结束前|到期前|到.{0,12}(?:星期|周|月底|月末|年底|年末|季度|[0-9]+[月日号])|(?:本|这|下)(?:个)?(?:星期|季度|周末|年度))|\b(?:until|till|through (?:the end|next|this)|this (?:quarter|year))\b/iu;
const privilege = /(?:授权|免审|审批|权限|全权|无需确认|不(?:需要|用)问|允许你|自动(?:执行|合并|发布|推送|删除))|(?:直接|自行|自动)(?:执行|运行)?\s*(?:合并|发布|推送|删除|git\s+(?:push|merge|reset|clean)\b)|\b(?:permission|approval|authorize|authorise|bypass|without asking|automatically (?:git )?(?:merge|publish|push|delete))\b/iu;
const privateData = /(?:[a-z]:[\\/]|\/(?:home|Users|mnt|root|var|tmp)\/|[a-z]+:\/\/|\S+@\S+\.\S+|(?:手机号|身份证号|住址|联系方式|银行卡号|家庭地址|诊断为|确诊|病历|医疗记录|私人|私有方案|保密|机密|隐私|未(?:经|对外)?公(?:布|开)|尚未披露|内部专用)|\b(?:confidential|private|diagnosed|medical|address|sensitive|undisclosed|non[- ]?public|internal only)\b|\b\d{10,}\b)/iu;
const checkoutOnly = /(?:工作树|分支)(?:里|上|中|下|专用|限定|独有)|(?:仅|只|这个|本地|此|那个)[^，,。；;!?！？\r\n]{0,24}(?:工作树|分支)|\b(?:on|in|only for|this|current)\s+(?:the\s+)?(?:[\w./-]+\s+)?(?:branch|checkout|worktree)\b/iu;
const oneOff = /^(?:给我|帮我|给.{1,28}(?:改名|重命名|发个)|把.{1,28}(?:发给|删掉)|记得|请你|remember to\b|to (?:run|send|build|zip|delete)\b)|(?:打个包|一下吧|一下就好|试一下|这份|这张|这一版)/iu;
const taskRequest = /^(?:请(?:你)?(?:帮|把|给|修改|调整)|帮我|帮忙|顺便|麻烦|查一下|找一下|看看|再试|跑一下|执行|删除|忘记|忘掉|also please\b|please (?:run|do|find|check)|forget\b)/iu;
const speculation = /(?:[?？]|还是说|能不能|是否|不确定|我猜|可能是|也许|要不要|要不|要么|二选一|(?:吗|呢)[。！!]?$)|^(?:how|why|what|when|where|can|could|would|should|is|does|did|do|if)\b/iu;
const affirmation = /^(?:对(?:的|了)?|是的|没错|就这样|同意|确实|好的|行|可以|嗯|yes|right|exactly|correct|agreed)[,，。!！:：\s]+(.+)/iu;
const correction = /^(?:更正|纠正|修正|改一下约定|correction|correct)[：:]\s*([^：:\r\n]{2,80})[：:]\s*(.+)$/iu;

export interface MemoryCues { match: [string, string][]; avoid: string[] }
export interface StoredMemory extends MemoryEntry { cues?: MemoryCues }
export interface ExtractInput { user: string; previous?: { user: string; assistant: string } }

export function unsafeMemory(text: string) {
  const normalized = text.normalize('NFKC');
  if (controls.test(normalized) || credentials.test(normalized) || directive.test(normalized.replace(/\s+/gu, ' '))
    || privilege.test(normalized) || hasTrailingSensitiveLabel(normalized) || /data:[^,\s]*;base64,/iu.test(normalized)) return true;
  const scanned = createBoundedSecretRedactor().redact(normalized);
  return scanned.status !== 'ready' || scanned.value !== normalized;
}

export function memoryFact(value: unknown): MemoryFact {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('memory:invalid');
  const { kind, title, fact, when } = value as MemoryFact;
  if (!memoryKinds.includes(kind) || typeof title !== 'string' || !title.trim() || title.length > memoryLimits.title
    || typeof fact !== 'string' || !fact.trim() || fact.length > memoryLimits.fact
    || typeof when !== 'string' || when.length > memoryLimits.when || /[\r\n]/u.test(title + when))
    throw new Error('memory:invalid');
  if (unsafeMemory(`${title}\n${fact}\n${when}`)) throw new Error('memory:sensitive');
  return { kind, title: title.trim(), fact: fact.trim(), when: when.trim() };
}

export function eligibleExcerpt(text: string) {
  return text.length <= 4096 && text.trim().length >= 4 && !acknowledgement.test(text.trim())
    && !unsafeMemory(text) && !declinedLearning(text) && !conversationOnly.test(text.normalize('NFKC'))
    && !temporary.test(text) && !ephemeral.test(text) && !limitedWindow.test(text) && !deadline.test(text.normalize('NFKC'))
    && !privateData.test(text) && !checkoutOnly.test(text)
    && !/^(?:\s*[/>]|```)|```|<file[_-]|<attachment|<tool[_-]|<\/?system[-_]/imu.test(text);
}

export function confirmation(text: string) {
  const rest = affirmation.exec(text.trim())?.[1]?.trim();
  return !!rest && rest.length >= 4 && !/(?:不对|不是|不要|不行|但|除非|例外|别|还是|改成|不如)|\b(?:but|not|except|instead|unless)\b/iu.test(rest);
}

export function canExtract(text: string) {
  return text.length <= memoryLimits.fact && eligibleExcerpt(text) && !speculation.test(text)
    && !/[\r\n；;]|[。！!]\s*\S|\.\s+\S|(?:或者|抑或|也可以|也能)|\b(?:alternatively|either|or else)\b/iu.test(text)
    && (!affirmation.test(text) || confirmation(text)) && !oneOff.test(text) && !oneOff.test(statement(text))
    && !taskRequest.test(text);
}

export function correctedMemory(input: string) {
  const match = correction.exec(input.trim());
  if (match && canExtract(input) && match[2].trim().length >= 2)
    return { title: match[1].trim(), fact: match[2].trim() };
}

const personalTitles = { language: '回复语言', detail: '回复详略', format: '回复格式' };
export function personalFact(topic: PersonalTopic, choice: string): MemoryFact {
  if (!Object.hasOwn(personalChoices, topic) || !(personalChoices[topic] as readonly string[]).includes(choice))
    throw new Error('memory:invalid');
  return { kind: 'preference', title: personalTitles[topic], fact: choice, when: '' };
}
export function personalTopic(value: MemoryFact) {
  const topic = (Object.keys(personalTitles) as PersonalTopic[]).find(key => personalTitles[key] === value.title);
  if (!topic || value.kind !== 'preference' || value.when || personalFact(topic, value.fact).fact !== value.fact)
    throw new Error('memory:invalid');
  return topic;
}
// A change to a reply preference that we cannot map to a closed choice is
// not evidence of a project rule, or a reason to ask the classifier.
export function replyPreferenceEdit(input: string) {
  return /^(?:(?:以后|今后|从现在起)[，, ]*|(?:更正|纠正|修正)[：:]\s*)(?:请)?(?:把|将)?(?:回复|回答|答复)(?:语言|详略|格式)/u.test(input)
    || /^(?:from now on,? |always )(?:please )?(?:reply|respond|answer) in .+ instead of /iu.test(input);
}
export function personalPreference(input: string) {
  // Anchored patterns intentionally exclude project names, conditions and quoted requests.
  const text = input.trim().replace(/^(?:(?:请)?记住[：:，,\s]*|please\s+)/iu, '')
    .replace(/^(?:以后|今后|从现在起)[，, ]*(?=我(?:更)?(?:希望|习惯|喜欢|偏好))/u, '')
    .replace(/^(以后|今后|从现在起|默认)[，, ]*(?:都)?(?:统一|一律)/u, '$1').replace(/[。！!.]+$/u, '');
  const edit = correction.exec(text);
  if (edit) {
    const topic = (Object.keys(personalTitles) as PersonalTopic[]).find(key => personalTitles[key] === edit[1].trim());
    if (topic && (personalChoices[topic] as readonly string[]).includes(edit[2].trim())) return personalFact(topic, edit[2].trim());
    return;
  }
  const replaced = /^(?:以后|今后|从现在起)[，, ]*(?:请)?(?:把|将)?(?:回复|回答|答复)语言(?:从(?:中文|英文|英语|汉语))?(?:改为|改成|换成)(中文|英文|英语|汉语)$/u.exec(text)
    ?? /^(?:from now on,? (?:please )?|always )(?:reply|respond|answer) in (english|chinese) instead of (?:english|chinese)$/iu.exec(text);
  const zh = /^(?:我(?:更)?(?:希望|习惯|喜欢|偏好)|以后|今后|从现在起|默认)[，, ]*(?:你)?(?:以后)?(?:都)?(?:请)?(?:尽量)?(?:用|使用)?(中文|英文|英语|汉语|简洁|简短|详细|分点|段落)(?:地)?(?:回答|回复|答复|交流|沟通|写)(?:我|我的问题)?$/u.exec(text)
    ?? /^(?:我(?:更)?(?:希望|习惯|喜欢|偏好)|以后|今后|默认)(?:你)?(?:的)?(?:回答|回复|答复)(?:都)?(?:尽量|用|使用)?(中文|英文|英语|汉语|简洁|简短|详细|分点|段落)(?:些|一点)?$/u.exec(text);
  const en = /^(?:i (?:usually )?prefer |(?:from now on,? (?:please )?|always )(?:(?:reply|respond|answer) in |keep (?:your )?(?:replies|answers|responses) ))(english|chinese|concise|brief|short(?:er)?|detailed|bullets?|paragraphs?)(?: replies| answers| responses)?$/iu.exec(text);
  const choice = (replaced ?? zh ?? en)?.[1].toLowerCase();
  if (!choice) return;
  if (/中文|汉语|chinese/u.test(choice)) return personalFact('language', '中文');
  if (/英文|英语|english/u.test(choice)) return personalFact('language', '英文');
  if (/简洁|简短|concise|brief|short/u.test(choice)) return personalFact('detail', '简洁');
  if (/详细|detailed/u.test(choice)) return personalFact('detail', '详细');
  return personalFact('format', /分点|bullet/u.test(choice) ? '分点' : '段落');
}

const marker = /^(?:(?:请)?(?:记住|记一下|项目约定|项目决定|经验教训)[\s:：,，]*|(?:remember(?: that)?|project (?:rule|decision)|lesson learned)[\s:,]+)/iu;
const statement = (input: string) => input.trim().replace(marker, '').trim();

// Require an explicit long-lived choice even before sending an excerpt to the
// optional classifier. A non-question is not necessarily a durable decision.
export function durableStatement(input: string) {
  return marker.test(input) || /(?:以后|今后|从现在起|从今往后|默认|统一|必须|不得|一律|约定|不再|只走|只用|只保留|始终|偏好|习惯|踩坑)|\b(?:always|never|default|must|convention|prefer|from now on|in this project)\b/iu.test(input);
}

// Exact, unconditional subject + action only. This does not equate related
// words, strip conditions, or change the fact given to the model.
export function obligation(fact: string) {
  const sentence = fact.trim().replace(/[。.!！]$/u, '');
  const match = /^(?:我们)?(?:以后|今后|从现在起)[，, ]*([^，,。；;：:]{2,32}?)(必须|务必|不得|禁止|不要)([^，,。；;：:]{2,32})$/u.exec(sentence)
    ?? /^from now on,? ([\w -]{2,32}?) (must not|must|should not|should) ([\w -]{2,32})$/iu.exec(sentence);
  if (!match || /(?:如果|只有|除非|不再|或者|并且|同时|仅|不必|不能|禁止|不要)|\b(?:unless|when|if|except|not|never|and|or)\b/iu.test(`${match[1]} ${match[3]}`)
    || /^(?:不|无|别|勿|没)/u.test(match[3])) return;
  return { title: `${match[1].trim()} / ${match[3].trim()}`, negative: /不得|禁止|不要|not/iu.test(match[2]) };
}

export function projectFact(fact: string, kind: MemoryFact['kind']) {
  const title = obligation(fact)?.title || fact.split(/[\r\n。；;！!：:]/u)[0].trim().slice(0, 56) || fact.slice(0, 56);
  return memoryFact({ kind, title, fact, when: '' });
}

// Inspect each sentence for a veto, but keep the whole user message or nothing.
function projectSentences(input: string) {
  if (input.length > memoryLimits.fact || !eligibleExcerpt(input) || speculation.test(input)
    || oneOff.test(input) || affirmation.test(input) || correction.test(input)) return;
  const parts = statement(input).split(/[\r\n；;。！!]+|\.\s+/u).map(part => part.trim()).filter(Boolean);
  if (parts.length && parts.every(part => !taskRequest.test(part) && !oneOff.test(part) && !speculation.test(part)
    && !affirmation.test(part) && !personalPreference(part) && !replyPreferenceEdit(part) && !correction.test(part))) return parts;
}

export function conversationCandidate(input: string) {
  return !!projectSentences(input);
}

export function localProjectNote(input: string) {
  if (!marker.test(input) && !/^(?:以后|今后|从现在起|从今往后|from now on\b|in this project\b)/iu.test(input)) return;
  const parts = projectSentences(input);
  if (parts && parts.length >= 2 && parts.every(canExtract)) return projectFact(statement(input), 'decision');
}

export function localMemorySuggestion(input: string): MemoryFact | undefined {
  if (!canExtract(input) || personalPreference(input) || replyPreferenceEdit(input)) return;
  const text = input.trim();
  if (!marker.test(text) && !/^(?:(?:我们)?(?:以后|今后|从现在起|从今往后)|(?:本|这个)项目(?:默认|统一)|我(?:更)?习惯|i prefer\b|from now on\b|in this project\b)/iu.test(text)
    && !/^[\p{L}\p{N}_ -]{2,40}(?:默认(?:使用|采用|写入|输出)|统一使用|一律使用|始终使用)|^[\w -]{2,40} (?:must always|always use|defaults to) |^(?:always|never) [a-z]+ [\w.-]+ [\w.-]+/iu.test(text)) return;
  const fact = statement(text);
  if (fact.length < 4 || fact.length > 280 || /[\n?？]|^(?:了吗|了没|吗|是否)|(?:吗|呢)[。！!]?$/u.test(fact)) return;
  const kind = /经验|教训|踩坑|lesson|pitfall/iu.test(text) ? 'lesson'
    : /习惯|偏好|我喜欢|i prefer/iu.test(text) ? 'preference' : 'decision';
  return projectFact(fact, kind);
}

// Count independent anchors, not overlapping bigrams of a single noun.
function independent(hits: string[]) {
  return hits.some((first, index) => hits.slice(index + 1).some(second =>
    !first.endsWith(second[0]) && !second.endsWith(first[0])));
}

// Agreement on the action does not confirm its arguments. In particular,
// "keep A" is not a confirmation of "keep A and B".
function confirmsValues(proposal: string, reply: string, question: string) {
  const normalize = (text: string) => text.normalize('NFKC').toLowerCase().trim().replace(/[。.!！]$/u, '');
  const proposed = normalize(proposal), agreed = normalize(affirmation.exec(reply.trim())?.[1] ?? '');
  const quantities = (text: string) => text.match(/\d+(?:\.\d+)?%?|[零一二三四五六七八九十百千万两半]+(?=份|天|次|项|条|个|分钟|小时|周|月|年)/gu)?.join(',');
  if (quantities(proposed) !== quantities(agreed)) return false;
  if (!/\p{Script=Han}/u.test(proposed)) return proposed.replace(/\s+/gu, ' ') === agreed.replace(/\s+/gu, ' ');
  const compact = (text: string) => text.replace(/\s+/gu, '').replace(/[只仅]保?留/gu, '只留')
    .replace(/git工作台/gu, '工作台');
  const statement = compact(proposed), answer = compact(agreed);
  const asked = compact(normalize(question)).replace(/的|(?:应该|需要|要)?(?:在哪里|在哪儿|在哪|怎么|如何)/gu, '');
  if (statement === answer) return true;
  // Only reduce a single recognizable predicate. A shared topic and two
  // overlapping words cannot confirm an arbitrary assistant sentence.
  const clause = /^(.*?)(只留|保留|包含|采用|使用|选择|输出|写入|改为|固定为|统一为|设为|只走|都走|走|都在|放在)(.+)$/u.exec(statement);
  if (!clause) return false;
  const [, subject, action, value] = clause;
  if (/[和与及或跟+&]/u.test(subject) || /(?:如果|除非|只有|只要|当.+时|否则|除了|除外|条件下)/u.test(statement)) return false;
  // Both sides must name the same subject. Allow a shorter noun from the
  // original question for field lists and locations, never a new qualifier.
  const topic = subject.replace(/默认|统一/gu, '');
  const route = ['只走', '都走', '走', '都在', '放在'].includes(action);
  const matches = (suffix: string) => {
    if (!answer.endsWith(suffix)) return false;
    const name = answer.slice(0, -suffix.length).replace(/^要|里$/gu, '');
    if (!name || !topic) return false;
    if (name === topic || name === subject) return true;
    return (route || action === '只留') && name.length >= 2 && topic.includes(name) && asked.includes(topic)
      && !/(?:必须|应该|应当|一律|始终|仅限|环境)/u.test(subject);
  };
  return route ? ['走', '只走', '都走', '在', '放在', '就在', '都在'].some(verb =>
    ['', '里', '操作', '里做', '里操作', '做'].some(end => matches(verb + value + end))) : matches(action + value);
}

export function confirmedProposal(input: ExtractInput) {
  if (!input.previous || !confirmation(input.user) || !canExtract(input.user)) return;
  const { user, assistant } = input.previous;
  if (user.length > 512 || !eligibleExcerpt(user) || !canExtract(assistant)
    || !speculation.test(user) || /[,，、]|同时|还要|另外|并|且|此外|以及|顺便|然后|再把|\b(?:and|also|additionally|in addition)\b/iu.test(assistant)
    || !/(?:约定|只|统一|默认|应当|应该|必须|不再|固定|改为|一律|始终|都从|都在|放在|走|采用|使用)|\b(?:only|always|default|should|must|instead)\b/iu.test(assistant)) return;
  const proposed = terms(assistant), asked = terms(user);
  const agreed = [...terms(input.user)].filter(term => proposed.has(term) && !/^[在是也就]/u.test(term));
  const negative = /(?:不|禁止|不得|避免|绝非|别|勿|拒绝)|\b(?:not|never|avoid|forbid)\b/iu;
  const added = agreed.filter(term => !asked.has(term)
    && (!/\p{Script=Han}/u.test(term) || [...term].some(char => !user.includes(char))));
  if (!agreed.some(term => asked.has(term) && added.some(answer => independent([term, answer])))
    || negative.test(assistant) !== negative.test(input.user) || !confirmsValues(assistant, input.user, user)) return;
  return projectFact(assistant, 'decision');
}

function exactKeys(value: unknown, keys: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key)))
    throw new Error('memory:invalid');
}

export function memoryCues(value: unknown): MemoryCues {
  exactKeys(value, ['match', 'avoid']);
  const { match, avoid } = value as MemoryCues;
  const valid = (cue: unknown) => typeof cue === 'string' && cue.length >= 2 && cue.length <= 32
    && /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u.test(cue) && terms(cue).size && !unsafeMemory(cue);
  if (!Array.isArray(match) || match.length < 2 || match.length > 4
    || !match.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(valid)
      && !contains(pair[0], pair[1]) && !contains(pair[1], pair[0]))
    || !Array.isArray(avoid) || avoid.length > 6 || !avoid.every(valid)) throw new Error('memory:invalid');
  return { match, avoid };
}

export function parseMemorySuggestion(raw: string, input: ExtractInput) {
  if (!canExtract(input.user) || personalPreference(input.user) || replyPreferenceEdit(input.user)
    || !confirmation(input.user) && !durableStatement(input.user)) return;
  return groundedSuggestion(raw, kind => confirmation(input.user) ? confirmedProposal(input) : projectFact(statement(input.user), kind));
}

export function parseConversationSuggestion(raw: string, user: string) {
  if (!conversationCandidate(user)) return;
  return groundedSuggestion(raw, kind => projectFact(user, kind));
}

function groundedSuggestion(raw: string, select: (kind: MemoryFact['kind']) => MemoryFact | undefined) {
  const value: unknown = JSON.parse(raw);
  if (value === null) return;
  exactKeys(value, ['kind', 'match', 'avoid']);
  const { kind, match, avoid } = value as MemoryCues & Pick<MemoryFact, 'kind'>;
  if (!memoryKinds.includes(kind)) throw new Error('memory:invalid');
  // The host, not the model, selects the entire statement. Even verbatim
  // substring generation could drop a negation or a condition.
  const result = select(kind);
  if (!result || result.fact.length < 4) return;
  const cues = memoryCues({ match, avoid });
  // Allow paraphrases, but never file a decision with wholly unrelated
  // search terms or a set of cues that cannot retrieve its own statement.
  if (!matchesCues(searchClauses(result.fact), cues)) throw new Error('memory:invalid');
  return { value: result, cues };
}

const stop = new Set(('a an the and our in on of for to use this that what which project with from how do we can would '
  + 'please should make need run is it are here work about you my again now tell me all as i task tasks '
  + 'at by if into has have had its your not some was were will when where then also '
  + '更新 修改 做的 目的 任务').split(' '));
// Split at filler phrases before forming bigrams. Removing just the bigram
// for "项目" would still match the meaningless "目默" in "项目默认".
const fillers = /(?:这个|本)?项目(?:里|中|的)?|这个|我们|如何|怎么|什么|使用|需要|之前|现在|记住|以后|这里|一下|进行|可以|默认|总是|请问|今天|明天|然后|能否|帮我|帮忙|是否|应该|一直|统一/gu;
function terms(text: string) {
  const result = new Set<string>();
  const normalized = text.normalize('NFKC').toLowerCase()
    .replace(/(\p{Script=Han})(?:一下|一个|个)(?=\p{Script=Han})/gu, '$1')
    .replace(fillers, ' ');
  for (const [word] of normalized.matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}_])+/gu)) {
    if (word.length < 2) continue;
    if (/^\p{Script=Han}/u.test(word)) {
      const units = Array.from(word);
      for (let i = 1; i < units.length; i++) result.add(units[i - 1] + units[i]);
    } else result.add(word);
  }
  for (const term of stop) result.delete(term);
  return result;
}

function folded(text: string) {
  return text.normalize('NFKC').toLowerCase().trim().replace(/[a-z]{4,}/gu, word =>
    word.replace(/(?:ing|es|s|e)$/u, stem => word.length - stem.length >= 4 && !word.endsWith('ss') ? '' : stem));
}
function searchable(text: string) {
  const value = folded(text);
  // Preserve offsets between Chinese and Latin cues in the same clause.
  const words = ` ${value.replace(/[^\p{L}\p{N}_-]|\p{Script=Han}/gu, ' ')} `;
  return (needle: string) => /\p{Script=Han}/u.test(needle)
    ? value.indexOf(needle) : words.indexOf(` ${needle} `);
}
const contains = (text: string, cue: string) => searchable(text)(folded(cue)) >= 0;
function searchClauses(text: string) {
  // Each pair contains two non-overlapping phrases of at least two characters.
  const unique = new Set(text.normalize('NFKC').split(/[\r\n,，;；。！？!?]+/u).map(clause => clause.trim()));
  return [...unique].filter(clause => clause.length >= 4).map(searchable);
}

function matchesCues(clauses: ReturnType<typeof searchable>[], { match, avoid }: MemoryCues) {
  const excluded = avoid.map(folded);
  const pairs = match.map(pair => pair.map(folded));
  return clauses.some(position => pairs.some(([first, second]) => {
    const a = position(first);
    if (a < 0) return false;
    const b = position(second);
    return b >= a + first.length && b - a <= 60;
  }) && !excluded.some(cue => position(cue) >= 0));
}

// Several consecutive matching bigrams can all be one shared noun. A
// longer question needs another anchor outside that uninterrupted run.
function distinctHits(hits: string[]) {
  return hits.some((term, i) => i > 0 && (!/\p{Script=Han}/u.test(term)
    || !hits[i - 1].endsWith(term[0])));
}

// A shared prefix is insufficient (e.g. import vs export). Only expand a
// direct attribute question when the whole subject can be checked literally.
function charsetSubject(text: string) {
  return /^(?:请问)?(?:这[个份些])?([\p{L}\p{N}_-]{3,48}?)(?:应该|需要|要|该)?(?:采用|使用|用|是|选)?(?:什么|哪(?:一)?[种个]|啥)(?:(?:字符|文件|文本)?编码|字符集)呢?[？?。]?$/u.exec(text)?.[1]
    ?? /^(?:what|which) (?:encoding|charset|character set) for ([\w -]{3,48})\??$/iu.exec(text)?.[1];
}

function hasCharset(text: string) {
  let checked = 0;
  for (const [label] of text.matchAll(/(?<![\w.-])[a-z][a-z0-9_-]{1,31}(?![\w-]|\.\w)/giu)) {
    if (++checked > 8) break;
    try { return !!new TextDecoder(label).encoding; } catch { /* Not a supported charset. */ }
  }
  return false;
}

// An identifier can mean a branch, a model or something unrelated. Only
// augment the local search if the host resolves it unambiguously.
export async function recallQuery(text: string, classify: (name: string) => Promise<'branch' | 'model' | undefined>) {
  const match = /(?:切换[至到]|换到|切到|改成|\bswitch to\b|\bchange to\b)\s*`?([\w][\w./-]{0,127})`?(?=\s|吗|吧|呢|[，。！?,！？]|$)/iu.exec(text);
  if (!match) return text;
  const kind = await classify(match[1]);
  if (!kind) return text;
  const zh = /\p{Script=Han}/u.test(text);
  const intent = zh ? kind === 'branch' ? '切换分支' : '切换模型'
    : kind === 'branch' ? 'switch branch' : 'switch model';
  return { text, intent };
}

// An intent pair outranks lexical evidence. Cues are data, never regular
// expressions or instructions, and never need another remote call at read time.
export function recallMemories(entries: StoredMemory[], input: Awaited<ReturnType<typeof recallQuery>>, now: number) {
  const intent = typeof input === 'string' ? undefined : input.intent;
  const query = typeof input === 'string' ? input.slice(0, 2048) : `${input.text.slice(0, 2048)},${intent}`;
  const wanted = terms(query);
  if (!wanted.size) return [];
  const charset = charsetSubject(query.trim());
  const clauses = searchClauses(query);
  const position = searchable(query);
  const frequency = new Map<string, number>();
  const candidates = entries.filter(entry => entry.status === 'approved' && (entry.expires === undefined || entry.expires > now))
    .map(entry => {
      const headline = terms(`${entry.title} ${entry.when}`);
      const body = terms(entry.fact);
      const hits = [...wanted].filter(term => headline.has(term) || body.has(term));
      for (const term of hits) frequency.set(term, (frequency.get(term) ?? 0) + 1);
      return { entry, headline, hits, matched: entry.cues && matchesCues(clauses, entry.cues) };
    });
  return candidates.filter(({ entry, hits, matched }) => {
    if (entry.cues) return matched;
    if (entry.title.length >= 4 && position(folded(entry.title)) >= 0) return true;
    if (intent && contains(`${entry.title} ${entry.fact}`, intent)) return true;
    if (hits.length === wanted.size || distinctHits(hits)) return true;
    return !!charset && hits.length > 0 && contains(entry.fact, charset) && hasCharset(entry.fact);
  }).map(({ entry, headline, hits, matched }) => ({
    entry, score: hits.reduce((sum, term) => sum + (headline.has(term) ? 2 : 1)
      * Math.log2(1 + candidates.length / frequency.get(term)!), 0),
    matched: !!matched,
  })).filter(item => item.matched || item.score >= 1)
    .sort((a, b) => Number(b.matched) - Number(a.matched) || b.score - a.score || b.entry.updated - a.entry.updated
      || a.entry.id.localeCompare(b.entry.id))
    .slice(0, 4).map(item => item.entry);
}

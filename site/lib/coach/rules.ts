import {
  coachName,
  fullPass,
  levels,
  modeOf,
  resolveIntent,
  scopeLabel,
  validLevel,
  type CoachOutput,
  type CoachRequestBody,
  type FallbackReason,
  type HintLevel,
} from "./contract.ts";
import { firstQuestion } from "./questions.ts";

export function plain(s?: string) {
  return (s ?? "")
    .replace(/<code>(.*?)<\/code>/gi, "`$1`")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const clip = (text = "", max = 140) => (text.length <= max ? text : text.slice(0, max - 1) + "…");
const mono = (text: string) => "`" + clip(text).replace(/`/g, "'") + "`";

export function direction(req: CoachRequestBody): CoachOutput {
  const en = req.locale === "en";
  const q = firstQuestion(req.problem_id, req.locale);
  return {
    hint_level: "L1",
    source: "curriculum",
    engine: "curriculum",
    title: en ? "One question to start" : "先想一个问题",
    hint:
      q ||
      (en
        ? "Take the smallest example. What changes between the input and the answer?"
        : "先看最小的例子。从输入到答案，哪些东西发生了变化？"),
    next_steps: [
      en
        ? "Try it on the first example before asking for another hint."
        : "先用第一个示例试着回答，再决定要不要下一条线索。",
    ],
    quick_replies: [],
    available_levels: levels,
  };
}

export function shouldUseDirection(req: CoachRequestBody) {
  return (req.hint_level ?? "L1") === "L1" && resolveIntent(req) === "hint" && !!firstQuestion(req.problem_id, req.locale);
}

// Evidence must support an observation. Never attribute the cost of the editorial to the student's code.
function review(req: CoachRequestBody, en: boolean) {
  const lines: string[] = [];
  const { run } = req;
  if (run) {
    const label = scopeLabel(run.scope, en ? "en" : "zh");
    if (fullPass(run))
      lines.push(en ? "All " + run.total + " tests passed on this version." : "这一版已通过全部 " + run.total + " 组测试。");
    else if (run.verdict === "passed" || run.verdict === "failed") {
      lines.push(
        label +
          " · " +
          run.passed +
          "/" +
          run.total +
          (run.scope === "full" ? "" : en ? ". This only covers the selected cases." : "。这里只核对了选中的用例。"),
      );
    } else lines.push(en ? "There is no complete verdict for this version." : "这份代码还没有完整的判题结果。");
  }
  const code = (req.code || "").replace(/^[ \t]*(?:#|\/\/).*$/gm, "");
  const id = Number(req.problem_id);
  const doubleLoop =
    /for\s+(\w+)\s+in\s+range\(len\((\w+)\)\):\s*\n\s+for\s+(\w+)\s+in\s+range\(\s*\1\s*\+\s*1\s*,\s*len\(\2\)\s*\):/.exec(
      code,
    );
  if (id === 1 && doubleLoop) {
    lines.push(
      en
        ? "The inner loop starts at `" +
            doubleLoop[1] +
            " + 1`. Across all iterations you may inspect n(n−1)/2 pairs. With a constant-time comparison that is O(n²) worst-case time. The loop indices use O(1) extra space."
        : "内层从 `" +
            doubleLoop[1] +
            " + 1` 开始，最坏要比较 n(n−1)/2 对下标。若每次比较只做常数次操作，枚举部分耗时 O(n²)，循环下标只占 O(1) 额外空间。",
    );
  } else if (id === 20 && /\bwhile\b/.test(code) && /\.replace\(\s*["']\(\)["']/.test(code)) {
    lines.push(
      en
        ? "Try `(((())))`. Repeated replacement can remove just one pair per scan, rebuilding a shorter string each time. Worst-case time is O(n²), with O(n) temporary space."
        : "试试 `(((())))`。反复替换相邻括号时，每轮可能只去掉一对，还要重新扫描并构造字符串。最坏耗时 O(n²)，临时字符串占 O(n) 空间。",
    );
  } else if (
    id === 1 &&
    /(?:\bdict\(|\{\}|\bnew Map\()/.test(code) &&
    /\btarget\s*-/.test(code) &&
    /(?:\bin\s+\w+|\.has\()/.test(code)
  ) {
    lines.push(
      en
        ? "Your code looks up a complement. If each item is visited once and dictionary operations take constant time on average, this part takes O(n) expected time and up to O(n) space."
        : "代码中有查找补数的操作。若每个元素只访问一次、字典操作平均为常数时间，这部分平均耗时 O(n)，最多保存 O(n) 个记录。",
    );
  } else if (id === 146 && /\bOrderedDict\s*\(/.test(code)) {
    lines.push(
      en
        ? "You use `OrderedDict`. Check whether a successful read refreshes recency and whether inserting at capacity evicts from the opposite end. A lookup alone does not refresh the order."
        : "你用了 `OrderedDict`。检查读取成功后有没有更新最近使用顺序，满容量插入时是否从另一端淘汰。单纯读取不会自动刷新顺序。",
    );
  } else if (id === 146 && /\.prev\b/.test(code) && /\.next\b/.test(code)) {
    lines.push(
      en
        ? "You maintain two links per node. After removing a node, check both neighboring links and the key lookup. Updating a key should not increase the cache size."
        : "每个节点维护前后两条连接。删除节点后，分别核对两侧的连接和键的查找结果。更新已有键时，缓存大小应保持不变。",
    );
  } else if (id === 102 && /\.popleft\(\)/.test(code)) {
    lines.push(
      en
        ? "You remove from the front with `popleft()`. If each node is enqueued and removed once, traversal is O(n). Peak queue space is O(w), where w is maximum width, excluding output."
        : "你用 `popleft()` 从队首取节点。若每个节点只入队、出队各一次，遍历耗时 O(n)。不计结果，队列峰值空间是 O(w)，w 是树的最大宽度。",
    );
  } else if (id === 102 && /\.pop\(\s*0\s*\)/.test(code) && req.language === "python") {
    lines.push(
      en
        ? "If this is a Python list, `pop(0)` moves the remaining elements. Compare a wide tree with a chain of the same size. A wide level can make repeated removal quadratic."
        : "如果这里是 Python 列表，`pop(0)` 要移动后续元素。对比节点数相同的宽树和单链，宽层上的反复移除可能带来平方级开销。",
    );
  } else if (id === 62 && /\bcomb\s*\(/.test(code)) {
    lines.push(
      en
        ? "`comb` counts choices without storing a grid. Explain what you are choosing, and include the cost of computing the binomial coefficient in the analysis."
        : "`comb` 把网格计数变成了选位置。试着解释选的是哪几步，并把计算组合数本身的开销算进去。",
    );
  } else if (id === 62 && /\w+\[[^\]\n]+\]\[[^\]\n]+\]\s*=/.test(code)) {
    lines.push(
      en
        ? "You update cells using two indices. Visiting each cell once costs O(mn) time. If you keep the full grid it also uses O(mn) space. Which earlier rows are still needed?"
        : "你用两个下标更新格子。如果每格只算一次，耗时 O(mn)。保留整张表还要 O(mn) 空间。计算下一行时，之前哪些行还用得上？",
    );
  } else if ((id === 105 || id === 108) && req.language === "python" && /\w+\[[^\]\n]*:[^\]\n]*\]/.test(code)) {
    lines.push(
      en
        ? "Your recursion slices lists. A slice copies elements. Compare how many elements are copied across one level with a version that passes index bounds."
        : "递归里用了列表切片，切片会复制元素。试着统计同一层总共复制多少个元素，再和只传下标边界的版本比较。",
    );
  } else if (req.language === "python" && /\byield\b/.test(code)) {
    lines.push(
      en
        ? "Your generator uses `yield`. Separate the memory held by the suspended call from the size of the results collected by the caller."
        : "代码用 `yield` 逐个产生结果。分析内存时，把暂停的函数保存的状态和调用方收集的结果分开计算。",
    );
  } else if (req.language === "python" && /\b(?:set|Counter|deque|heappushpop)\s*\(/.test(code)) {
    const helper = /\b(set|Counter|deque|heappushpop)\s*\(/.exec(code)![1];
    lines.push(
      en
        ? "You use " +
            mono(helper) +
            ". How many items can be live at once? Count the number and cost of operations on that collection separately."
        : "你用了 " + mono(helper) + "。同时最多要维护多少个元素？再分别数一数对它操作的次数和单次开销。",
    );
  } else {
    const loops = code
      .split("\n")
      .map((s, i) => ({ line: i + 1, text: s.trim() }))
      .filter((x) => /^(?:for|while)\b/.test(x.text));
    if (loops.length) {
      const loc = loops
        .slice(0, 3)
        .map((x) => x.line)
        .join(", ");
      lines.push(
        en
          ? "Count total iterations at line(s) " + loc + ". Which values keep moving forward across passes?"
          : "先数第 " + loc + " 行的循环总共执行多少次。哪些变量跨轮次只向前移动？",
      );
    } else
      lines.push(
        en
          ? "What is the most expensive operation, and how often does it run as the input grows?"
          : "哪一步最耗时？随着输入规模增加，它总共会执行多少次？",
      );
    const ref = req.problem_context?.points?.find((p) => /复杂度|complexity|O\(/i.test(p.t + " " + p.body));
    if (ref && req.hint_level === "L4")
      lines.push((en ? "Reference solution only · " : "仅供对照，题库参考解 · ") + plain(ref.body));
  }
  return lines.join("\n\n");
}

function diagnose(req: CoachRequestBody, en: boolean) {
  const c = req.failed_case;
  const text: string[] = [];
  const code = req.code ?? "";
  const err = c?.error || (req.error_output?.startsWith("期望 ") ? "" : req.error_output) || "";
  const lastAdvice = req.history?.filter((t) => t.role === "assistant").at(-1)?.content;
  const previous = req.history?.filter((t) => t.role === "user").at(-1)?.content || "";
  const lookingAtReturn = /返回值|返回结果|return value/i.test(previous + " " + (lastAdvice ?? ""));
  if (c) {
    const name = c.label || (en ? "Failing case" : "失败用例");
    const results =
      c.expected !== undefined && c.actual !== undefined && !c.error
        ? (en ? "Expected " : "期望 ") + mono(c.expected || "∅") + (en ? ", got " : "，得到 ") + mono(c.actual || "∅")
        : "";
    const input = c.input ? (en ? "Input " : "输入 ") + mono(c.input) : "";
    text.push([name, input, results].filter(Boolean).join(" · "));
  }
  const trace = req.run?.trace;
  if (trace?.length) {
    const event = trace.find((t) => t.event === "exception") ?? trace.filter((t) => t.changes.length).at(-1);
    if (event) {
      const changes = event.changes.map(([k, v]) => mono(k + " = " + v)).join(", ");
      const label =
        event.event === "line"
          ? en
            ? "Before line "
            : "执行前 · 第 "
          : event.event === "return"
            ? en
              ? "Returning at line "
              : "返回时 · 第 "
            : en
              ? "Exception at line "
              : "异常时 · 第 ";
      text.push(label + event.line + (en ? "" : " 行") + (changes ? " · " + changes : ""));
    }
    if (req.run?.truncated) text.push(en ? "Only part of the execution was recorded." : "这里只记录了部分执行过程。");
  }
  const pair = /^\[\s*(\d+)\s*,\s*\1\s*\]$/.exec((c?.actual ?? "").trim());
  const assignThenCheck = /(\w+)\[(\w+)\]\s*=\s*(\w+)\s*\n\s*if\s+[^:\n]+?\bin\s+\1\s*:/.exec(code);
  if (Number(req.problem_id) === 1 && pair && !c?.error) {
    const index = pair[1];
    text.push(
      en
        ? "Both indices are " + index + ". Can the same position be used twice?"
        : "两个下标都是 " + index + "。同一个位置能用两次吗？",
    );
    if (assignThenCheck && req.hint_level !== "L1") {
      const line = code.slice(0, assignThenCheck.index).split("\n").length;
      text.push(
        en
          ? "Line " +
              line +
              " writes to `" +
              assignThenCheck[1] +
              "` before the lookup. Could that lookup find the item you just wrote?"
          : "第 " + line + " 行在查询前就写入了 `" + assignThenCheck[1] + "`。这次查询会不会找到刚刚写进去的自己？",
      );
    }
  } else if (Number(req.problem_id) === 146 && c && !err) {
    text.push(
      en
        ? "Find the first operation that returned a different value. Which key was read most recently just before it? Check whether reading an existing key updates recency."
        : "先找到返回值第一次不同的操作。它之前最后一次成功访问的是哪个键？检查读取已有键时有没有更新最近使用顺序。",
    );
  } else if (Number(req.problem_id) === 62 && c && !err) {
    text.push(
      en
        ? "Try one row, then one column. Does your starting state count the single path along each edge exactly once?"
        : "先试只有一行、只有一列的网格。沿边走到终点的那条路径，在初始状态里各算了几次？",
    );
  } else if (Number(req.problem_id) === 102 && c && !err) {
    text.push(
      en
        ? "Compare the first level whose output differs. Have any children been processed before all nodes on the current level?"
        : "先比较输出第一次不同的那一层。当前层还没处理完时，有没有提前处理了下一层的孩子？",
    );
  } else if (Number(req.problem_id) === 20 && c && !err) {
    text.push(
      en
        ? "At the first closing bracket, which opening bracket is still waiting? Also check whether any opening bracket remains after the final character."
        : "遇到第一个右括号时，哪个左括号在等它？读完最后一个字符后，也要看看是否还有左括号没配对。",
    );
  } else if (/indexerror|index out of|out of bounds|arrayindexoutofbounds|下标越界/i.test(err)) {
    text.push(
      en
        ? "Check the first index outside the array. Is the last valid index the length, or one less?"
        : "出现了下标越界。最后一个合法下标等于长度，还是比长度少一？",
    );
  } else if (/keyerror|nullpointer|attributeerror|nonetype|cannot read propert|nil pointer|undefined/i.test(err)) {
    text.push(
      en
        ? "Which lookup or pointer can be missing before the failing access?"
        : "发生访问错误之前，哪个键或指针可能还不存在？",
    );
  } else if (/超时|timeout|time limit/i.test(err)) {
    text.push(
      en
        ? "Track the loop condition on the smallest failing input. Does every branch make progress?"
        : "在最小的失败输入上跟踪循环条件。每个分支都能推进吗？",
    );
  } else if (req.language === "python" && /\breturn\s+\w+\.sort\(/.test(code)) {
    text.push(
      en
        ? "`list.sort()` modifies a list in place and returns `None`. What does the caller receive?"
        : "`list.sort()` 会原地排序，返回值是 `None`。调用者实际拿到了什么？",
    );
  } else if (err && !err.startsWith("期望 ")) {
    text.push((en ? "Reported error · " : "运行报错 · ") + mono(err.split("\n").filter(Boolean).at(-1) ?? err));
  } else if (c) {
    text.push(
      en
        ? "Find the first step where the state differs from your hand calculation. Which branch ran immediately before it?"
        : "手推这组输入，找到第一次和预期不同的状态。刚才执行的是哪个分支？",
    );
  } else {
    text.push(
      en
        ? "I need a failing run to locate the problem. Run an example, then select its result."
        : "还没有可核对的失败记录。先运行示例，再选中出错的用例。",
    );
  }
  if (c && lastAdvice && lookingAtReturn) {
    text.push(
      en
        ? "Following up on the return value, check which branch returned first and whether it used the expected type."
        : "接着上次讨论的返回值，先确认哪个分支最早返回，再核对它的类型。",
    );
  } else if (c && lastAdvice && /还是|继续|再说|没懂|still|again|another/i.test(req.question ?? "")) {
    text.push(
      en
        ? "Try the same input with one value changed. Which branch changes first?"
        : "换个角度，只改这组输入中的一个值，看看最先发生变化的是哪个分支。",
    );
  }
  return text.join("\n\n");
}

function ioHelp(req: CoachRequestBody, en: boolean) {
  const c = req.failed_case,
    ctx = req.problem_context;
  const exp = c?.expected?.trim().split(/\r?\n/) ?? [];
  const got = c?.actual?.trim().split(/\r?\n/) ?? [];
  if (exp.length > 1 && /^\d+$/.test(exp[0]) && got.length === exp.length - 1 && got.join(" ") === exp.slice(1).join(" ")) {
    return en
      ? "Your first output line should be the element count, " +
          mono(exp[0]) +
          ". Print it on a separate line before " +
          mono(got[0]) +
          "."
      : "第一行缺少元素个数 " + mono(exp[0]) + "。单独输出这一行，再换行输出 " + mono(got[0]) + "。";
  }
  const parts = [
    en
      ? "ACM reads one case from stdin and checks stdout line by line. Remove debug prints."
      : "ACM 每次从标准输入 stdin 读取一组数据，按题目格式检查标准输出。请先去掉调试打印。",
  ];
  if (ctx?.acm_io && (!en || !/[\u4e00-\u9fff]/.test(ctx.acm_io))) parts.push(ctx.acm_io);
  if (ctx?.acm_example) parts.push((en ? "Example output" : "示例输出") + "\n" + ctx.acm_example);
  if (c && (c.expected !== undefined || c.actual !== undefined)) {
    parts.push((en ? "Expected " : "期望 ") + mono(c.expected || "∅") + (en ? ", got " : "，实际 ") + mono(c.actual || "∅"));
  }
  return parts.join("\n\n");
}

export function synthesizeContextCoach(req: CoachRequestBody, reason?: FallbackReason): CoachOutput {
  const locale = req.locale === "en" ? "en" : "zh",
    en = locale === "en";
  const level: HintLevel = validLevel(req.hint_level) ? req.hint_level : "L1";
  const intent = resolveIntent(req);
  const ctx = req.problem_context;
  const problem = req.problem_title || (en ? "Problem " : "题目 ") + (req.problem_id || "");
  const reply = (title: string, hint: string, step: string): CoachOutput => ({
    hint_level: level,
    source: "context_coach",
    engine: "context_coach",
    available_levels: levels,
    title: title + " · " + problem,
    hint,
    next_steps: [step],
    quick_replies: [],
    ...(reason ? { fallback_reason: reason } : {}),
  });
  if (intent === "review")
    return reply(
      en ? "Code review" : "写法点评",
      review(req, en),
      en ? "Try a case that leaves the most work until the end." : "试一个答案最晚出现的例子，数一数操作次数。",
    );
  if (
    intent === "acm_io" ||
    (intent === "debug" &&
      modeOf(req) === "acm" &&
      /标准输出|格式|长度必须|多余内容|输出提前|stdout|output format/i.test(
        req.error_output || req.failed_case?.error || "",
      ))
  ) {
    return reply(
      en ? "ACM input and output" : "ACM 输入输出",
      ioHelp(req, en),
      en ? "Compare the number of lines before rerunning." : "先核对行数，再用这组数据重跑。",
    );
  }
  if (intent === "debug")
    return reply(
      en ? "Case analysis" : "错因诊断",
      diagnose(req, en),
      en ? "Step through the same case after changing one thing." : "一次只改一处，用同一个用例验证。",
    );
  if (level === "L1") {
    const out = direction(req);
    if (intent === "chat")
      return reply(
        coachName[locale],
        (en ? "I can offer a starting point from the question bank." : "我能先根据题库给你一个切入点。") + "\n\n" + out.hint,
        en ? "Select a failing case for a more specific diagnosis." : "选中失败用例后，可以进一步排查。",
      );
    return { ...out, ...(reason ? { fallback_reason: reason } : {}) };
  }
  const hints = (ctx?.hints ?? []).slice(0, level === "L2" ? 1 : 3);
  const notes = level === "L4" ? (ctx?.points ?? []).slice(0, 4) : hints;
  const outline = notes.map((p) => plain(p.t) + " · " + plain(p.body)).join("\n\n");
  const title = en
    ? { L2: "Boundary clue", L3: "Outline", L4: "Reference checklist" }
    : { L2: "边界线索", L3: "解题骨架", L4: "参考核对清单" };
  return reply(
    title[level],
    outline || plain(ctx?.lede) || direction(req).hint,
    en ? "Check it against one small example." : "选一个小例子，手动核对每一步。",
  );
}

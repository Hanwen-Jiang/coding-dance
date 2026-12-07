// node functions/_lib/test/i18n.test.ts: verifies English overlay merging preserves code/marks/demo.build
import assert from "node:assert/strict";

import type { IndexData, ProblemDetail, TopicDetail, TopicSummary } from "../../../lib/types.ts";
import {
  type EnIndexOverlay,
  type EnProblemOverlay,
  type EnTopicOverlay,
  mergeEnIndex,
  mergeEnProblem,
  mergeEnTopic,
  mergeEnTopics,
} from "../i18n.ts";

const enIndex: EnIndexOverlay = {
  topicsMap: { 哈希: "Hashing" },
  topics: ["Hashing"],
  problems: {
    "1": { name: "Two Sum", topic: "Hashing" },
    "49": { name: "Group Anagrams", topic: "Hashing" },
  },
};

const baseIndex: IndexData = {
  topics: ["哈希"],
  problems: [
    {
      id: 1,
      name: "两数之和",
      level: "简单",
      topic: "哈希",
      tier: "P0",
      order: 1,
      planOrder: 1,
      hasSpec: true,
      hasIllustration: false,
    },
  ],
};

const mergedIndex = mergeEnIndex(baseIndex, enIndex);
assert.deepEqual(mergedIndex.topics, ["Hashing"]);
assert.equal(mergedIndex.problems[0].name, "Two Sum");
assert.equal(mergedIndex.problems[0].topic, "Hashing");

const enTopics: TopicSummary[] = [
  {
    slug: "hash-table",
    name: "Hash Tables & Sets",
    kind: "ds",
    order: 2,
    lede: "O(1) average lookup.",
    related: [1, 49],
    sections: [{ key: "count", t: "Hash Map: Counting", demo: true }],
  },
];

const baseTopics: TopicSummary[] = [
  {
    slug: "hash-table",
    name: "哈希表与集合",
    kind: "ds",
    order: 2,
    lede: "平均 O(1)。",
    related: [1, 49],
    sections: [{ key: "count", t: "哈希表：计数", demo: true }],
  },
];

const mergedTopics = mergeEnTopics(baseTopics, enTopics);
assert.equal(mergedTopics[0].name, "Hash Tables & Sets");
assert.equal(mergedTopics[0].sections[0].t, "Hash Map: Counting");

const baseProblem: ProblemDetail = {
  summary: baseIndex.problems[0],
  slug: "two-sum",
  statementHtml: "<p>中文题面</p>",
  spec: {
    id: 1,
    name: "两数之和",
    level: "简单",
    topic: "哈希",
    h1: "边走边记",
    lede: "导语",
    handwritten: false,
    hints: [{ t: "提示1", body: ["内容1"] }],
    points: [{ t: "要点1", body: "注意1" }],
    codes: [
      {
        key: "std",
        t: "标准解法",
        kind: "elegant",
        note: null,
        code: "def twoSum(): pass",
        marks: { init: [1] },
        langs: { python: { code: "def twoSum(): pass", marks: { init: [1] } } },
      },
    ],
    demo: {
      title: "逐步演示",
      legend: [["a", "当前"]],
      presets: [{ label: "示例 1", args: { nums: [2, 7] }, note: "nums=[2,7]" }],
      build: "build(a, snap) {}",
      random: "() => ({ args: {}, note: 'r' })",
      methods: [{ t: "标准解法", note: null, legend: [["a", "当前"]], build: "build(a, snap) {}", code: "std" }],
    },
  },
  illustrationUrl: null,
  prev: null,
  next: { id: 49, name: "字母异位词分组" },
  learn: [{ slug: "hash-table", name: "哈希表与集合", kind: "ds" }],
};

const enProb: EnProblemOverlay = {
  id: 1,
  name: "Two Sum",
  topic: "Hashing",
  excerpt: "Find two numbers adding to target.",
  statementHtml: "<p>English statement</p>",
  h1: "Two Sum: Remember as You Walk",
  lede: "English lede",
  hints: [{ t: "Hint 1", body: ["Content 1"] }],
  points: [{ t: "Point 1", body: "Note 1" }],
  codes: [{ key: "std", t: "Standard Solution", note: null }],
  demo: {
    title: "Step-by-Step Demo",
    legend: [["a", "Current"]],
    presets: [{ label: "Example 1", note: "nums=[2,7]" }],
    methods: [{ t: "Standard Solution", note: null }],
  },
};

const mergedProb = mergeEnProblem(baseProblem, enProb, enIndex, enTopics);
assert.equal(mergedProb.summary.name, "Two Sum");
assert.equal(mergedProb.statementHtml, "<p>English statement</p>");
assert.equal(mergedProb.spec?.codes[0].code, "def twoSum(): pass");
assert.deepEqual(mergedProb.spec?.codes[0].marks, { init: [1] });
assert.equal(mergedProb.spec?.codes[0].t, "Standard Solution");
assert.equal(mergedProb.spec?.demo?.build, "build(a, snap) {}");
assert.deepEqual(mergedProb.spec?.demo?.presets[0].args, { nums: [2, 7] });
assert.equal(mergedProb.spec?.demo?.presets[0].label, "Example 1");
assert.equal(mergedProb.next?.name, "Group Anagrams");
assert.equal(mergedProb.learn?.[0].name, "Hash Tables & Sets");

const baseTopic: TopicDetail = {
  topic: {
    slug: "hash-table",
    name: "哈希表与集合",
    kind: "ds",
    order: 2,
    lede: "中文导语",
    related: [1],
    sections: [
      {
        key: "count",
        t: "计数",
        body: ["<p>中文</p>"],
        points: [{ t: "要点", body: "注意" }],
        codes: [{ key: "count", t: "代码", kind: null, note: null, code: "x = 1" }],
        demo: {
          title: "演示",
          legend: [["a", "元素"]],
          presets: [{ label: "预设1", args: [1], note: "note" }],
          build: "build() {}",
          methods: [{ t: "方法", note: null, legend: [["a", "元素"]], build: "build() {}" }],
        },
      },
    ],
  },
  problems: baseIndex.problems,
  prev: null,
  next: null,
};

const enTopic: EnTopicOverlay = {
  slug: "hash-table",
  name: "Hash Tables & Sets",
  lede: "English topic lede",
  sections: [
    {
      key: "count",
      t: "Counting",
      body: ["<p>English</p>"],
      points: [{ t: "Point", body: "Note" }],
      codes: [{ key: "count", t: "Code", note: null }],
      demo: {
        title: "Demo",
        legend: [["a", "Element"]],
        presets: [{ label: "Preset 1", note: "note" }],
        methods: [{ t: "Method", note: null }],
      },
    },
  ],
};

const mergedTopic = mergeEnTopic(baseTopic, enTopic, enIndex, enTopics);
assert.equal(mergedTopic.topic.name, "Hash Tables & Sets");
assert.equal(mergedTopic.topic.sections[0].t, "Counting");
assert.equal(mergedTopic.topic.sections[0].codes[0].code, "x = 1");
assert.equal(mergedTopic.topic.sections[0].demo?.build, "build() {}");
assert.equal(mergedTopic.problems[0].name, "Two Sum");

console.log("i18n merge tests passed");

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Locale = Literal["zh", "en"]
Level = Literal["L1", "L2", "L3", "L4"]
Intent = Literal["hint", "debug", "review", "acm_io", "chat"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=False, strict=True)


class Turn(Strict):
    role: Literal["assistant", "user"]
    content: str = Field(max_length=600)


class Variable(Strict):
    name: str = Field(max_length=40)
    value: str = Field(max_length=80)


class Frame(Strict):
    step: int = Field(ge=1)
    line: int = Field(ge=1)
    event: Literal["line", "return", "exception"]
    changes: list[Variable] = Field(default_factory=list, max_length=4)


class Run(Strict):
    run_id: str = Field(min_length=1, max_length=64)
    revision: str = Field(min_length=1, max_length=64)
    scope: Literal["full", "quick", "custom", "sample"]
    verdict: Literal["passed", "failed", "cancelled", "incomplete", "unchecked"]
    passed: int = Field(default=0, ge=0)
    total: int = Field(ge=1, le=1000)
    case_id: str = Field(default="", max_length=64)
    trace: list[Frame] = Field(default_factory=list, max_length=4)
    truncated: bool = False

    @model_validator(mode="after")
    def coherent(self):
        if self.passed > self.total or (self.verdict == "passed" and self.passed != self.total):
            raise ValueError("Inconsistent case counts")
        if self.verdict == "failed" and self.passed >= self.total:
            raise ValueError("A failed run needs a failed case")
        if self.trace and (not self.case_id or self.verdict != "failed"):
            raise ValueError("Trace must be attached to a specific failed case")
        return self

    @property
    def full_pass(self) -> bool:
        return self.scope == "full" and self.verdict == "passed" and self.passed == self.total


class FailedCase(Strict):
    label: str = Field(default="", max_length=100)
    input: str = Field(default="", max_length=600)
    expected: str = Field(default="", max_length=600)
    actual: str = Field(default="", max_length=600)
    error: str = Field(default="", max_length=800)


class Request(Strict):
    request_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{8,64}$")
    problem_id: int = Field(gt=0, le=9999)
    locale: Locale = "zh"
    language: str = Field(default="python", pattern=r"^[a-zA-Z0-9+#-]{1,24}$")
    practice_mode: Literal["leetcode", "acm"] = "leetcode"
    hint_level: Level = "L1"
    intent: Intent = "hint"
    question: str = Field(default="", max_length=600)
    code: str = Field(default="", max_length=12000)
    history: list[Turn] = Field(default_factory=list, max_length=4)
    run: Run | None = None
    failed_case: FailedCase | None = None
    subject: str = Field(default="", pattern=r"^(?:[a-f0-9]{64})?$", repr=False)
    user_consented: Literal[True]
    code_truncated: bool = False
    preview_inference: bool = False

    @model_validator(mode="after")
    def only_fresh_evidence(self):
        if self.failed_case and (self.run is None or not self.run.case_id or self.run.verdict != "failed"):
            raise ValueError("A case needs a matching run")
        if (
            self.run
            and self.run.trace
            and (
                not self.failed_case
                or any(frame.line > self.code.count("\n") + 1 for frame in self.run.trace)
            )
        ):
            raise ValueError("Trace line outside submitted code")
        return self


class Reference(Strict):
    label: str
    path: str


class Answer(Strict):
    title: str = Field(min_length=1, max_length=120)
    hint: str = Field(min_length=1, max_length=2200)
    next_steps: list[str] = Field(default_factory=list, max_length=3)
    quick_replies: list[str] = Field(default_factory=list, max_length=3)

    @model_validator(mode="after")
    def useful(self):
        if not self.hint.strip() or not self.title.strip():
            raise ValueError("Empty answer")
        if any(not t.strip() or len(t) > 180 for t in self.next_steps + self.quick_replies):
            raise ValueError("Invalid follow-up")
        return self


class Reply(Answer):
    request_id: str
    engine: Literal["llm", "curriculum", "context_coach"]
    source: Literal["step_model", "step_library", "step_rules"]
    hint_level: Level
    fallback_reason: str = ""
    references: list[Reference] = Field(default_factory=list)
    memory_used: bool = False
    model_remaining: int | None = Field(default=None, ge=0, le=20)


class Search(Strict):
    query: str = Field(min_length=1, max_length=160)
    locale: Locale = "zh"
    limit: int = Field(default=5, ge=1, le=10)
    kind: Literal["topic", "problem", "all"] = "all"


class Submission(Strict):
    problem_id: int = Field(ge=1, le=9999)
    attempt_id: str = Field(default="", max_length=64)
    status: Literal["accepted", "wrong_answer", "runtime_error", "tle", "compile_error"]
    error_type: str = Field(default="", max_length=64)


class History(Strict):
    locale: Locale = "zh"
    user_consented: Literal[True]
    submissions: list[Submission] = Field(max_length=500)


class Evaluation(Strict):
    problem_ids: list[int] = Field(min_length=1, max_length=100)
    locales: list[Locale] = Field(default_factory=lambda: ["zh", "en"], min_length=1, max_length=2)
    scenes: list[Literal["direction", "debug", "review", "acm_io"]] = Field(
        default_factory=lambda: ["direction", "debug", "review", "acm_io"], min_length=1, max_length=4
    )

    @model_validator(mode="after")
    def distinct(self):
        for values in (self.problem_ids, self.locales, self.scenes):
            if len(set(values)) != len(values):
                raise ValueError("A task must be unique within an evaluation")
        return self

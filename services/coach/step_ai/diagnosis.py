"""Explain only the selected failure. Prefer observable deviations over a guessed cause."""

import json
import re

from .catalog import Lesson
from .types import Request


def first_difference(expected: str, actual: str) -> int | None:
    try:
        left, right = json.loads(expected), json.loads(actual)
    except (ValueError, RecursionError):
        return None
    if not (isinstance(left, list) and isinstance(right, list)):
        return None
    for i, (a, b) in enumerate(zip(left, right, strict=False)):
        if a != b or type(a) is not type(b):
            return i
    return min(len(left), len(right)) if len(left) != len(right) else None


def explain(req: Request, lesson: Lesson) -> str:
    en = req.locale == "en"
    case = req.failed_case
    if case is None:
        return (
            "Select a failing case from the current run first."
            if en
            else "请先运行当前代码，再选中失败用例。"
        )
    if case.error:
        error = case.error.lower()
        if re.search("indexerror|out of bounds|index out of|下标越界", error):
            return (
                "At the failing access, what were the index and the actual collection length?"
                if en
                else "在出错的那一步，下标是多少？容器的实际长度又是多少？"
            )
        if re.search(
            "keyerror|nullpointer|attributeerror|nonetype|cannot read propert|nil pointer|undefined", error
        ):
            return (
                "Which key or reference could be missing immediately before this access?"
                if en
                else "访问出错之前，哪个键可能不存在，或者哪个引用可能为空？"
            )
        if re.search("timeout|time limit|超时", error):
            return "Does every branch advance the loop?" if en else "每个分支都会让循环向结束条件推进吗？"
        return (
            "Find the earliest operation in your code mentioned in the error. What inputs reached it?"
            if en
            else "找到报错里最早涉及自己代码的操作。执行到这里时，输入值是什么？"
        )
    if lesson.id == 1 and re.fullmatch(r"\[\s*(\d+)\s*,\s*\1\s*\]", case.actual.strip()):
        intro = "Both indices refer to the same position." if en else "两个下标指向同一位置。"
        previous = any(h.role == "assistant" and intro in h.content for h in req.history)
        if previous:
            return (
                "Leave the target unchanged and reorder the input. Which part of the return value should change with the positions?"
                if en
                else "保持目标值不变，把输入数组的顺序换一下。返回的下标应该随哪些位置一起变化？"
            )
        pair = re.search(r"\breturn\s*(\[\s*(\d+)\s*,\s*\2\s*\])", req.code)
        if pair and re.sub(r"\s+", "", pair[1]) == re.sub(r"\s+", "", case.actual):
            return intro + (
                " Your return expression contains a fixed pair. Which part of it depends on the input?"
                if en
                else "代码里有一处直接返回了固定的一对下标。它们会随输入变化吗？"
            )
        if re.search(r"(\w+)\[[^\n\]]+\]\s*=\s*\w+\s*\n\s*if\s+[^:\n]+?\bin\s+\1\s*:", req.code):
            return intro + (
                " A lookup follows an insertion. Can it find the very item you just stored?"
                if en
                else "有一次查询紧跟在写入之后。它会不会找到了刚刚存进去的自己？"
            )
        return intro + (" Can the same element be used twice?" if en else "同一个元素能用两次吗？")
    if case.actual.strip() in {"null", "None", "undefined"} and case.expected.strip() not in {
        "null",
        "None",
        "undefined",
    }:
        if req.language == "python" and re.search(r"\breturn\s+\w+\.sort\(", req.code):
            return (
                "A list's `sort()` changes it in place and returns `None`. What did the caller receive?"
                if en
                else "列表的 `sort()` 会原地排序并返回 `None`。这次调用实际拿到了什么？"
            )
        return (
            "Does every branch return a value? Trace the branch taken by this input."
            if en
            else "这组输入走到了哪个分支？检查这个分支是否返回了结果。"
        )
    if lesson.id in (146, 102):
        offset = first_difference(case.expected, case.actual)
        if lesson.id == 146:
            where = (
                (
                    f"Output {offset + 1} is the first mismatch. "
                    if en
                    else f"第 {offset + 1} 个输出首次不一致。"
                )
                if offset is not None
                else ""
            )
            return where + (
                "Which key was read most recently just before the mismatch? Does a successful read change its position?"
                if en
                else "差异出现前，最后一次成功访问的是哪个键？读取成功后，它的位置变了吗？"
            )
        where = (
            (f"Level {offset + 1} is the first mismatch. " if en else f"从第 {offset + 1} 层开始不同。")
            if offset is not None
            else ""
        )
        return where + (
            "Did any child get processed before all the nodes of the current level?"
            if en
            else "当前层还没处理完时，有没有提前处理下一层的孩子？"
        )
    if lesson.id == 62:
        return (
            "Try one row, then one column. How often does the initial state count the path along each edge?"
            if en
            else "先试只有一行、只有一列的网格。边上的那条路径在初始状态里各算了几次？"
        )
    if lesson.id == 20:
        return (
            "At the first closing bracket, which opening bracket is waiting? Check for unmatched ones at the end too."
            if en
            else "遇到第一个右括号时，哪个左括号在等它？读完最后一个字符后，还有没配对的左括号吗？"
        )
    return lesson.first

"""Conservative feedback about observable syntax. Never execute a submission."""

import ast
import re

from .types import Request


def _name(expr: ast.expr) -> str:
    if isinstance(expr, ast.Name):
        return expr.id
    return expr.attr if isinstance(expr, ast.Attribute) else ""


def _indices(loop: ast.For) -> tuple[str, list[ast.expr]] | None:
    call = loop.iter
    if not isinstance(call, ast.Call) or _name(call.func) != "range" or not call.args:
        return None
    stop = call.args[-1]
    if isinstance(stop, ast.Call) and _name(stop.func) == "len" and len(stop.args) == 1:
        seq = stop.args[0]
        if isinstance(seq, ast.Name):
            return seq.id, call.args[:-1]
    return None


def _triangular(outer: ast.For) -> bool:
    bounds = _indices(outer)
    if not bounds or bounds[1] or not isinstance(outer.target, ast.Name):
        return False
    for inner in outer.body:
        if not isinstance(inner, ast.For):
            continue
        other = _indices(inner)
        if not other or other[0] != bounds[0] or len(other[1]) != 1:
            continue
        start = other[1][0]
        if (
            isinstance(start, ast.BinOp)
            and isinstance(start.op, ast.Add)
            and isinstance(start.left, ast.Name)
            and start.left.id == outer.target.id
            and isinstance(start.right, ast.Constant)
            and start.right.value == 1
        ):
            return True
    return False


def feedback(req: Request) -> str:
    """Condition performance claims on the operations that the student actually wrote."""
    en = req.locale == "en"
    pid = req.problem_id
    if not req.code.strip():
        return (
            "Write a first attempt so we can review its cost." if en else "先写一版代码，再一起估算它的开销。"
        )
    if req.code_truncated:
        return (
            "Only part of the implementation is available. Count how often the costliest operation runs."
            if en
            else "目前只能看到部分实现。先统计最费时的操作一共执行了多少次。"
        )
    generic = (
        "Count how often the most expensive operation runs. Include temporary storage and call depth."
        if en
        else "先找最耗时的操作，数一数它执行多少次。额外空间还要考虑临时容器和调用深度。"
    )
    if req.language != "python":
        if req.language in ("javascript", "typescript") and re.search(r"\.shift\(\s*\)", req.code):
            return (
                "Check the cost of `shift()` on your array. How many elements might move during repeated removals?"
                if en
                else "检查数组上 `shift()` 的开销。反复移除队首时，后面的元素总共可能移动多少次？"
            )
        return generic
    try:
        tree = ast.parse(req.code, mode="exec")
    except (ValueError, SyntaxError, RecursionError, OverflowError):
        return (
            "I cannot parse this snippet as a complete Python program. Check indentation and the last edited line first."
            if en
            else "这段代码暂时无法按完整的 Python 程序解析。先检查缩进和最近修改的那一行。"
        )
    nodes = list(ast.walk(tree))
    loops = [node for node in nodes if isinstance(node, (ast.For, ast.While))]
    functions = {node.name for node in nodes if isinstance(node, ast.FunctionDef)}
    calls = [node for node in nodes if isinstance(node, ast.Call)]
    names = {_name(call.func) for call in calls}
    attrs = {node.attr for node in nodes if isinstance(node, ast.Attribute)}
    if pid == 1 and any(_triangular(node) for node in loops if isinstance(node, ast.For)):
        return (
            "The inner loop starts one position ahead. You may inspect n(n−1)/2 pairs. With constant work per pair that costs O(n²) time and O(1) space for the indices."
            if en
            else "内层从外层下标的后一位开始，最多检查 n(n−1)/2 对下标。若每对只做常数次操作，枚举耗时 O(n²)，下标占 O(1) 空间。"
        )
    if (
        pid == 1
        and any(isinstance(n, ast.In) for n in nodes)
        and any(isinstance(n, ast.Sub) for n in nodes)
        and ("dict" in names or any(isinstance(n, ast.Dict) for n in nodes))
    ):
        return (
            "If you look up one complement per element and each dictionary operation costs constant time on average, this pass takes O(n) expected time and up to O(n) space."
            if en
            else "如果每个元素只查一次补数，字典操作平均为常数时间，这一趟平均耗时 O(n)，最多保存 O(n) 条记录。"
        )
    if pid == 20 and any(
        isinstance(call, ast.Call)
        and _name(call.func) == "replace"
        and len(call.args) >= 2
        and isinstance(call.args[0], ast.Constant)
        and call.args[0].value in ("()", "[]", "{}")
        and isinstance(call.args[1], ast.Constant)
        and call.args[1].value == ""
        for loop in loops
        if isinstance(loop, ast.While)
        for call in ast.walk(loop)
    ):
        return (
            "Try `(((())))`. If each scan removes just one pair, rebuilding the shorter strings costs O(n²) worst-case time and O(n) temporary space."
            if en
            else "试试 `(((())))`。若每轮只删掉一对括号，反复扫描和重建字符串最坏耗时 O(n²)，临时字符串占 O(n) 空间。"
        )
    if pid == 146 and "OrderedDict" in names:
        return (
            "Check whether every successful read refreshes recency. Looking up a key in `OrderedDict` alone does not move it."
            if en
            else "检查每次读取成功后是否刷新了最近使用顺序。单独查询 `OrderedDict` 不会移动键的位置。"
        )
    if pid == 146 and {"prev", "next"} <= attrs:
        return (
            "Trace the two neighboring links after removing a node. When you update an existing key, does the cache size stay the same?"
            if en
            else "删除节点后，核对左右邻居的两条连接。更新已有键时，缓存大小保持不变了吗？"
        )
    if pid == 102 and "popleft" in names:
        return (
            "With one enqueue and one `popleft()` per node, traversal takes O(n) time. The queue uses O(w) space for maximum width w, excluding output."
            if en
            else "如果每个节点只入队一次、用 `popleft()` 出队一次，遍历耗时 O(n)。不计结果，队列峰值空间为 O(w)，w 是树的最大宽度。"
        )
    if pid == 62 and "comb" in names:
        return (
            "What moves does `comb` choose? Include the cost of evaluating the binomial coefficient."
            if en
            else "`comb` 选的是哪几步？分析时间时要计入计算组合数本身的开销。"
        )
    if pid == 62 and any(
        isinstance(n, ast.Subscript) and isinstance(n.value, ast.Subscript) and isinstance(n.ctx, ast.Store)
        for n in nodes
    ):
        return (
            "Updating each cell once costs O(mn) time. Keeping the entire grid takes O(mn) space. Which earlier rows do you still need?"
            if en
            else "每格只更新一次时耗时 O(mn)。如果保留整张表，还要 O(mn) 空间。计算下一行时，之前哪些行仍然有用？"
        )
    if any(
        _name(c.func) == "pop" and c.args and isinstance(c.args[0], ast.Constant) and c.args[0].value == 0
        for c in calls
    ):
        return (
            "If this is a list, `pop(0)` shifts the remaining elements. Repeated removal from a wide queue can cost O(n²) time."
            if en
            else "如果这里是列表，`pop(0)` 要移动后续元素。队列很宽时，反复移除队首可能耗时 O(n²)。"
        )
    if any(isinstance(n, ast.Slice) for n in nodes):
        return (
            "A list slice copies elements. How many are copied in total? Compare passing index bounds."
            if en
            else "列表切片会复制元素。数一数总共复制了多少个元素，再和只传下标边界的写法比较。"
        )
    if any(isinstance(n, (ast.Yield, ast.YieldFrom)) for n in nodes):
        return (
            "Separate the state retained by `yield` from the memory used when the caller collects the results."
            if en
            else "把 `yield` 暂停时保留的状态和调用方收集全部结果的空间分开计算。"
        )
    if names & functions:
        return (
            "For a recursive call, count both the number of calls and the longest active call chain."
            if en
            else "分析递归时，分别统计调用总次数和同一时刻最深的调用层数。"
        )
    if loops:
        line = min(n.lineno for n in loops)
        return (
            f"At line {line}, count the total iterations. Which values can only move forward?"
            if en
            else f"先数第 {line} 行的循环一共执行多少次。有哪些变量跨轮次只向前移动？"
        )
    return generic

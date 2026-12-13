# 小步的离线评测和 MCP

本目录的 SQLite 只承载开发者本机的索引与回归结果。网站请求、在线检索、账号记忆和多进程评测由 [独立 Step 服务](../../services/coach/README.md) 使用 PostgreSQL 处理。两者共用公开教材，各自拥有独立的数据生命周期。

从仓库根目录运行。默认评测使用仓库内的公开题目、合成错例和真实 Pages 路由，不需要模型、网络、登录或云端密钥。

## 一次性回归

```bash
(cd site && npm run test:coach)
python3 tools/coach/evaluate.py --db /tmp/step-eval.sqlite
```

需要 Node 24 以上、Python 3.12 和含 FTS5 的 SQLite。无 `--db` 时使用内存库。每次执行保留独立的实验 ID、Git 版本、题号、语言、场景、实际引擎、耗时、失败原因与检查结果。表格中每一行是一个合成任务。

| 场景 | 默认条数 | 检查范围 |
| --- | ---: | --- |
| direction | 200 | 100 题 × 中英文，方向首问与共享语料一致，并检查少量提前披露的关键词 |
| diagnose | 10 | 五道重点题 × 两种界面语言，失败证据可见，未误路由到 ACM |
| review | 10 | 同一组题的真实参考实现，只通过示例时不宣称全部通过 |
| acm | 10 | 输出格式说明与实际样例 |
| retrieval_top3 | 200 | 用 100 题的中英文题名检索，检查前三个结果中是否包含正确的页面 |

这些是确定性回归和题名导航指标。检索样本没有验证模糊自然语言同义问法，程序断言也不能代替对教学质量的盲评。检索任务的 duration_ms 存 0，不纳入响应时间分析。

```sql
SELECT run_id, locale, scene, engine, count(*) AS n,
       sum(failures = '') AS ok,
       round(avg(CASE WHEN scene <> 'retrieval_top3' THEN duration_ms END), 2) AS mean_ms
FROM eval_result
GROUP BY run_id, locale, scene, engine
ORDER BY run_id, scene, locale;

SELECT problem_id, locale, scene, failures, reason
FROM eval_result WHERE failures <> '';
```

## 可选的本机预览评测

指定 `--local-preview` 后只允许访问回环地址。此模式会向预览服务提交合成题，若预览绑定付费模型可能产生费用。默认每次 40 个任务，其中 10 个为本地题库首问，其余 30 个预期得到模型回复。`--trials 3` 最多为 120 个任务。每分钟最多发送 25 次。若服务器配置了第二供应商，单个任务可能尝试多个模型。该模式会保存合成回答供人工复核。

```bash
python3 tools/coach/evaluate.py --local-preview http://127.0.0.1:8788 --trials 1 --db /tmp/step-preview.sqlite
```

建议先独立标注以下四项，再比较同一个任务不同配置的结果。第一，是否引用了真实输入、变量或行号。第二，是否解释了导致错误的条件。第三，是否给出下一步可执行的验证动作。第四，是否越过请求档位或把参考实现当作学生实现。留出人工无法确认的类别。

## 可选的只读 MCP 服务

```bash
python3 -m venv tools/coach/.venv
tools/coach/.venv/bin/python -m pip install -r tools/coach/requirements.txt
tools/coach/.venv/bin/python tools/coach/test_mcp.py
tools/coach/.venv/bin/python tools/coach/server.py
```

最后一行启动标准输入输出服务，适用于支持 MCP stdio 的客户端。客户端将 command 设为虚拟环境 Python 的绝对路径，args 仅含 `server.py` 的绝对路径。服务不监听网络端口，不需要设置网站、数据库或云端凭据。它独立于线上聊天，没有自动接入外部模型网关。

| 工具 | 示例参数 | 返回内容 |
| --- | --- | --- |
| `search_curriculum` | `{"query":"层序遍历","locale":"zh","limit":3}` | 题目和基础专题的名称、相对链接和类型 |
| `get_hint` | `{"problem_id":62,"level":1,"locale":"en"}` | 按档位检索的线索。L1 只返回问题，L2 和 L3 逐步展开 |
| `read_example` | `{"problem_id":1,"index":1,"mode":"acm"}` | 对应公开示例的输入和期望输出，只读取公开示例 |

检索使用 SQLite FTS5 和 BM25 排序，标题权重高于正文。中文建立相邻双字索引，英语按词切分。数据只来自版本库中的 100 道题、22 个专题、中英文资源和 `contracts/coach/questions.json`。模型和客户端不能传入文件路径。参见 [MCP Python SDK](https://github.com/modelcontextprotocol/python-sdk) 和 [工具协议](https://modelcontextprotocol.io/specification/latest/server/tools)。

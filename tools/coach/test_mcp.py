"""Test the real MCP handshake and calls over stdio with a fresh server process."""
import asyncio
from pathlib import Path
import sys

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


async def main():
    params = StdioServerParameters(command=sys.executable, args=[str(Path(__file__).with_name("server.py"))])
    async with stdio_client(params) as (reader, writer):
        async with ClientSession(reader, writer) as session:
            await session.initialize()
            tools = (await session.list_tools()).tools
            assert {tool.name for tool in tools} == {"get_hint", "read_example", "search_curriculum"}
            assert all(t.annotations.readOnlyHint for t in tools)
            for query, lang, ref in [("两数之和", "zh", "/p/1/"), ("Binary Search", "en", "/en/learn/binary-search/")]:
                out = await session.call_tool("search_curriculum", {"query": query, "locale": lang})
                assert not out.isError and ref in str(out.structuredContent), out
            hint = await session.call_tool("get_hint", {"problem_id": 62})
            assert not hint.isError and "终点" in hint.content[0].text and "dp[" not in hint.content[0].text
            case = await session.call_tool("read_example", {"problem_id": 1, "mode": "acm"})
            assert not case.isError and case.structuredContent["expected"] == "2\n0 1\n", case
            invalid = await session.call_tool("get_hint", {"problem_id": 99999})
            assert invalid.isError
            print("MCP stdio · 3 read-only tools, bilingual retrieval, L1, ACM and unknown ID checks passed")


if __name__ == "__main__":
    asyncio.run(main())

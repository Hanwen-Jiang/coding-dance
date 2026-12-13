"""Read-only stdio MCP server for CodingDance course content."""
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations

from library import NAMES, get_hint, read_example, search_curriculum

server = FastMCP("CodingDance · " + NAMES["en"])
for tool in (search_curriculum, get_hint, read_example):
    server.add_tool(tool, annotations=ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False))

if __name__ == "__main__":
    server.run(transport="stdio")

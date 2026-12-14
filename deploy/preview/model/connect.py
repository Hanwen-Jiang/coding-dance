"""A fixed-destination TLS forwarder for the private Step preview.

It does not terminate TLS, read model credentials or accept a caller-selected
target. Only the preview tutor pods can reach the port through NetworkPolicy.
"""

import asyncio
import os

HOST = "step-model-preview.codingdance.cn"
SLOTS = asyncio.Semaphore(8)


async def copy(reader, writer):
    while data := await reader.read(16384):
        writer.write(data)
        await writer.drain()


async def serve(reader, writer):
    upstream = None
    try:
        async with asyncio.timeout(12):
            head = await reader.readuntil(b"\r\n\r\n")
            target = head.split(b"\r\n", 1)[0]
            if target != f"CONNECT {HOST}:443 HTTP/1.1".encode():
                writer.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
                await writer.drain()
                return
            async with SLOTS:
                remote, upstream = await asyncio.open_connection(HOST, 443)
                writer.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
                await writer.drain()
                tasks = [
                    asyncio.create_task(copy(reader, upstream)),
                    asyncio.create_task(copy(remote, writer)),
                ]
                try:
                    await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
    except (OSError, TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        pass
    finally:
        writer.close()
        if upstream:
            upstream.close()


async def main():
    if os.environ.get("PREVIEW_NAMESPACE") != "coding-dance-preview":
        raise RuntimeError("This connector is only for the private Step preview")
    server = await asyncio.start_server(serve, "0.0.0.0", 8443, limit=4096)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())

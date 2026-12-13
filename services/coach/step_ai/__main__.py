import argparse
import asyncio
import json

import uvicorn

from .catalog import Catalog
from .config import Settings
from .storage import Store


async def command(name: str, cfg: Settings):
    store = Store(cfg.dsn, Catalog(cfg.root))
    await store.start()
    try:
        if name == "bootstrap":
            await store.bootstrap(cfg.runtime_role)
            print(
                json.dumps(
                    {
                        "catalog": store.catalog.version,
                        "documents": len(store.catalog.docs),
                        "ready": await store.ready(),
                    }
                )
            )
        elif name == "prune":
            await store.prune(cfg.retention_days)
        elif name == "consume":
            from .consumer import consume

            await consume(store, cfg)
    finally:
        await store.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["serve", "bootstrap", "consume", "prune"])
    args = parser.parse_args()
    cfg = Settings.from_env()
    if args.command == "serve":
        from .app import create_app

        uvicorn.run(
            create_app(cfg),
            host=cfg.host,
            port=cfg.http_port,
            access_log=False,
            log_level="info",
            ssl_certfile=cfg.tls_cert or None,
            ssl_keyfile=cfg.tls_key or None,
        )
    else:
        asyncio.run(command(args.command, cfg))


if __name__ == "__main__":
    main()

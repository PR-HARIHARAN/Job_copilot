"""Standalone durable workflow worker process for Render Background Worker deployments.

Usage:
    cd backend
    uv run python -m app.worker
"""

from __future__ import annotations

import logging
import signal
import time

from app.services.run_manager import DurableWorker

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("app.worker")


def main() -> None:
    worker = DurableWorker()
    stopping = False

    def _handle_sig(_signum, _frame):
        nonlocal stopping
        logger.info("Shutdown signal received; stopping durable worker...")
        stopping = True

    signal.signal(signal.SIGINT, _handle_sig)
    signal.signal(signal.SIGTERM, _handle_sig)

    worker.start()
    try:
        while not stopping:
            time.sleep(0.5)
    finally:
        worker.stop(wait_seconds=10.0)


if __name__ == "__main__":
    main()

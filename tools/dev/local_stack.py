"""Process lifecycle helpers for disposable loopback-only development stacks."""

import os
from pathlib import Path
import signal
import socket
import subprocess
import time


ROOT = Path(__file__).resolve().parents[2]


def run(*args, env=None):
    command = [str(arg) for arg in args]
    output = subprocess.run(command, cwd=ROOT, env=env, capture_output=True, text=True, timeout=240)
    if output.returncode:
        raise RuntimeError(f"{command[0]} failed\n{output.stdout[-1800:]}\n{output.stderr[-1800:]}")
    return output.stdout.strip()


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def eventually(check, message: str, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(0.2)
    raise TimeoutError(message)


def stop(proc):
    if proc.poll() is None:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=18)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait(timeout=5)


class Processes:
    def __init__(self, root, stack, env):
        self.root = root
        self.stack = stack
        self.env = env
        self.children = []

    def check(self):
        for proc, logfile in self.children:
            if proc.poll() is not None:
                raise RuntimeError(f"{logfile.stem} stopped unexpectedly\n" + logfile.read_text()[-1300:])

    def launch(self, label, *args, env=None):
        logfile = self.root / (label + ".log")
        stream = self.stack.enter_context(logfile.open("a"))
        proc = subprocess.Popen(
            [str(a) for a in args],
            env=self.env if env is None else env,
            cwd=ROOT,
            start_new_session=True,
            stdout=stream,
            stderr=subprocess.STDOUT,
        )
        self.stack.callback(stop, proc)
        self.children.append((proc, logfile))
        return proc, logfile

    def ready(self, child, number):
        proc, logfile = child

        def check():
            if proc.poll() is not None:
                raise RuntimeError(logfile.read_text()[-1300:])
            try:
                with socket.create_connection(("127.0.0.1", number), timeout=0.2):
                    return True
            except OSError:
                return False

        eventually(check, f"{logfile.stem} did not start")
        return proc

#!/usr/bin/env python3
"""Rehearse authenticated migration and trusted-mode rollback with two real binaries."""

import argparse
import contextlib
import json
import os
import pathlib
import socket
import sqlite3
import subprocess
import time
import urllib.request


def launch(args, environment):
    return subprocess.Popen(
        [str(argument) for argument in args],
        env=environment,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )


def command(args, environment):
    result = subprocess.run(
        [str(argument) for argument in args],
        env=environment,
        capture_output=True,
        text=True,
        timeout=20,
        check=True,
    )
    return result.stdout.strip()


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def trusted_args(binary, directory, port):
    return [
        binary,
        "serve",
        "--listen",
        f"127.0.0.1:{port}",
        "--data-dir",
        directory,
        "--public-url",
        f"http://127.0.0.1:{port}",
        "--preview-origin",
        f"http://localhost:{port}",
    ]


@contextlib.contextmanager
def trusted(binary, directory, environment):
    port = free_port()
    origin = f"http://127.0.0.1:{port}"
    with launch(trusted_args(binary, directory, port), environment) as server:
        try:
            for _ in range(100):
                if server.poll() is not None:
                    raise RuntimeError(f"Trusted server stopped: {server.stdout.read()}")
                try:
                    with urllib.request.urlopen(origin + "/healthz", timeout=1) as health:
                        if health.status == 200:
                            break
                except OSError:
                    time.sleep(0.05)
            else:
                raise RuntimeError("Trusted server timed out")
            yield origin
        finally:
            if server.poll() is None:
                server.terminate()
                try:
                    server.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()


def request(origin, path, method="GET"):
    spec = urllib.request.Request(origin + path, method=method)
    with urllib.request.urlopen(spec, timeout=5) as response:
        return json.load(response)


def stored_snapshot(directory, original=None):
    database = directory / "reviews.sqlite3"
    tables = ["registrations", "revisions", "threads", "replies"]
    snapshot = {}
    with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as connection:
        for table in tables:
            available = tuple(
                row[1] for row in connection.execute(f"PRAGMA table_info({table})")
            )
            columns = available if original is None else original[table]["columns"]
            missing = set(columns) - set(available)
            assert not missing, f"Missing columns in {table}: {sorted(missing)}"
            projection = ", ".join('"' + column.replace('"', '""') + '"' for column in columns)
            rows = connection.execute(f"SELECT {projection} FROM {table} ORDER BY rowid").fetchall()
            snapshot[table] = {"columns": columns, "rows": rows}
    return snapshot


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old_binary", type=pathlib.Path)
    parser.add_argument("new_binary", type=pathlib.Path)
    parser.add_argument("new_run_directory", type=pathlib.Path)
    args = parser.parse_args()
    previous = args.old_binary.resolve()
    current = args.new_binary.resolve()
    run = args.new_run_directory.resolve()
    run.mkdir(mode=0o700)
    data = run / "data"
    rollback = run / "rollback"
    backup = run / "before-auth.sqlite3"
    profile = run / "profile"
    profile.mkdir(mode=0o700)
    environment = {
        key: value for key, value in os.environ.items() if not key.startswith("SCENA_")
    }
    environment["SCENA_PROFILE"] = str(profile)
    environment["SCENA_CONFIG"] = str(run / "config.json")
    base = pathlib.Path(__file__).resolve().parents[1] / "fixtures" / "proposal.html"
    revision_a = run / "a.html"
    revision_b = run / "b.html"
    html = base.read_text()
    revision_a.write_text(html)
    revision_b.write_text(html.replace("Replicate traffic", "Start replicating traffic"))

    with trusted(previous, data, environment) as origin:
        cli = [previous, "--remote", origin]
        published = json.loads(command([*cli, "publish", revision_a, "--json"], environment))
        review = published["review_id"]
        thread_input = [*cli, "threads", "comment", review, "--anchor", "replicate"]
        latest = json.loads(command([*cli, "publish", revision_b, "--review", review, "--json"], environment))
        assert published["revision"] != latest["revision"]
        command([*thread_input, "--body", "Migration keeps this comment"], environment)
        review_path = f"/api/reviews/{review}"
        threads = request(origin, review_path)["threads"]
        thread = threads[0]["thread"]
        command(
            [*cli, "threads", "reply", f"{review}/{thread}", "--body", "Migration keeps this reply"],
            environment,
        )
        lifecycle = f"{review_path}/threads/{thread}/resolve"
        request(origin, lifecycle, method="POST")
        before = stored_snapshot(data)
    assert len(before["revisions"]["rows"]) == 2 and len(before["replies"]["rows"]) == 1

    command(
        [current, "hosted", "migrate", "--data-dir", data, "--organization", "Migration QA",
         "--backup", backup],
        environment,
    )
    assert stored_snapshot(data, before) == before
    with sqlite3.connect(data / "reviews.sqlite3") as connection:
        assert connection.execute("SELECT mode FROM storage_mode").fetchone() == ("authenticated",)
        assert connection.execute("SELECT COUNT(*) FROM hosted_migrated_artifacts").fetchone() == (1,)

    with launch(trusted_args(previous, data, free_port()), environment) as old:
        try:
            output, _ = old.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            old.terminate()
            old.communicate(timeout=5)
            raise AssertionError("The old binary stayed running on migrated storage")
        assert old.returncode != 0 and "authenticated" in output

    command([current, "hosted", "restore", "--data-dir", rollback, "--backup", backup], environment)
    assert stored_snapshot(rollback, before) == before
    with trusted(previous, rollback, environment) as origin:
        restored = request(origin, review_path)
        assert restored["revision"] == latest["revision"]
        assert restored["threads"][0]["replies"][0]["body"] == "Migration keeps this reply"

    print("Migration and rollback passed. Review ID, two revisions, anchors, threads, replies, and attribution preserved.")


if __name__ == "__main__":
    main()

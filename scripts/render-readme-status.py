#!/usr/bin/env python3
"""Render a verified public status preview from an approved, static snapshot."""
import argparse
from datetime import date
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

BEGIN = "<!-- verified-ecosystem-status:start -->"
END = "<!-- verified-ecosystem-status:end -->"
MAX_INPUT = 64 * 1024
MAX_README = 256 * 1024
MAX_BLOCK = 4096
REVISION = re.compile(r"[0-9a-f]{40}")
REPOSITORY = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}")
PLAIN = re.compile(r"[A-Za-z0-9][A-Za-z0-9 .,:!?+()#_-]*")
STATES = {
    "released": ("Released", "release"),
    "verified_local": ("Verified offline or locally", "test"),
    "in_development": ("In development", "tracking"),
    "blocked": ("Blocked", "tracking"),
}
LINK_PATHS = {
    "source": re.compile(r"blob/[0-9a-f]{40}/[A-Za-z0-9_./-]+|commit/[0-9a-f]{40}"),
    "test": re.compile(r"actions/runs/[1-9][0-9]*"),
    "tracking": re.compile(r"(?:issues|pull)/[1-9][0-9]*"),
    "release": re.compile(r"releases/tag/[A-Za-z0-9][A-Za-z0-9_.-]*"),
}


def object_with(value, keys, label):
    if not isinstance(value, dict) or value.keys() != set(keys.split()):
        raise ValueError(f"Invalid {label} fields")
    return value


def plain(value, limit):
    if not isinstance(value, str) or len(value) > limit or not PLAIN.fullmatch(value):
        raise ValueError("Expected bounded plain text")
    return value


def repository(value):
    if not isinstance(value, str) or not REPOSITORY.fullmatch(value):
        raise ValueError("Expected owner/repository")
    return value.casefold()


def day(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Expected a UTC date in YYYY-MM-DD format")
    return date.fromisoformat(value)


def check_link(value, kind, repos):
    if (not isinstance(value, str) or len(value) > 300
            or not re.fullmatch(r"https://github[.]com/[A-Za-z0-9._/-]+", value)):
        raise ValueError("Invalid evidence link")
    u = urlsplit(value)
    parts = u.path.split("/")
    if (u.scheme != "https" or u.netloc != "github.com" or not u.path.startswith("/")
            or u.query or u.fragment or len(parts) < 5
            or any(p in ("", ".", "..") for p in parts[1:])):
        raise ValueError("Evidence must use a direct GitHub resource URL")
    target = repository("/".join(parts[1:3]))
    if target not in repos or not LINK_PATHS[kind].fullmatch("/".join(parts[3:])):
        raise ValueError("Evidence resource is outside the approved public scope")
    return target, parts[3:]


def render_status(snapshot, own_repo, public_repos, as_of, max_age=14):
    snap = object_with(snapshot, "schemaVersion repository observedOn entries ecosystem", "snapshot")
    if type(snap["schemaVersion"]) is not int or snap["schemaVersion"] != 1:
        raise ValueError("Unsupported snapshot schema")
    if repository(snap["repository"]) != repository(own_repo):
        raise ValueError("Snapshot repository differs from the preview target")
    allowed = {repository(n) for n in [own_repo, *public_repos]}
    observed = day(snap["observedOn"])
    evaluation = day(as_of) if as_of is not None else observed
    if evaluation < observed or not 1 <= max_age <= 365:
        raise ValueError("Invalid freshness evaluation")
    if not isinstance(snap["entries"], list) or not 1 <= len(snap["entries"]) <= 12:
        raise ValueError("Expected 1 to 12 status entries")
    if not isinstance(snap["ecosystem"], list) or len(snap["ecosystem"]) > 8:
        raise ValueError("Expected at most 8 ecosystem links")

    entries, seen = [], set()
    for entry in snap["entries"]:
        x = object_with(entry, "id label state summary revision evidence", "entry")
        key = x["id"]
        if not isinstance(key, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,47}", key) or key in seen:
            raise ValueError("Invalid or duplicate entry ID")
        seen.add(key)
        plain(x["label"], 70)
        plain(x["summary"], 230)
        state = x["state"]
        if not isinstance(state, str) or state not in STATES:
            raise ValueError("Unknown status")
        revision = x["revision"]
        if revision is not None and (not isinstance(revision, str) or not REVISION.fullmatch(revision)):
            raise ValueError("Invalid source revision")
        if not isinstance(x["evidence"], list) or not 1 <= len(x["evidence"]) <= 3:
            raise ValueError("Expected 1 to 3 evidence links")
        kinds = {}
        for record in x["evidence"]:
            proof = object_with(record, "role url revision", "evidence")
            role = proof["role"]
            if not isinstance(role, str) or role not in LINK_PATHS or role in kinds:
                raise ValueError("Invalid or duplicate evidence role")
            proof_repo, path = check_link(proof["url"], role, allowed)
            if role == "tracking":
                if proof["revision"] is not None:
                    raise ValueError("A tracking link does not pin a proof revision")
            elif revision is None or proof["revision"] != revision or (
                    role == "source" and path[1] != revision):
                raise ValueError("Evidence source does not match the declared revision")
            kinds[role] = proof_repo
        required = STATES[state][1]
        if required not in kinds or (state in ("released", "verified_local") and
                                     kinds.get("source") != kinds[required]):
            raise ValueError("Status lacks its required same-revision evidence")
        entries.append(x)

    ecosystem, linked = [], set()
    for item in snap["ecosystem"]:
        x = object_with(item, "name repository summary revision url", "ecosystem entry")
        plain(x["name"], 55)
        plain(x["summary"], 160)
        target, path = check_link(x["url"], "source", allowed)
        if target != repository(x["repository"]) or path[1] != x["revision"] or target in linked:
            raise ValueError("Ecosystem link differs from its approved repository or revision")
        linked.add(target)
        ecosystem.append(x)

    evidence_age = (evaluation - observed).days
    return {"schemaVersion": 1, "repository": snap["repository"], "observedOn": observed.isoformat(),
            "asOf": evaluation.isoformat(), "evidenceAgeDays": evidence_age, "stale": evidence_age > max_age,
            "entries": sorted(entries, key=lambda row: row["id"]),
            "ecosystem": sorted(ecosystem, key=lambda row: row["repository"].casefold())}


def render_block(status):
    lines = [BEGIN, "## Verified status", "", f"Evidence observed {status['observedOn']}."]
    if status["stale"]:
        lines.append("This snapshot is stale. Refresh the evidence before relying on it.")
    lines.extend(["", "| Capability | State | Evidence |", "| --- | --- | --- |"])
    for x in status["entries"]:
        links = " · ".join(f"[{e['role']}]({e['url']})" for e in x["evidence"])
        lines.append(f"| {x['label']} | {STATES[x['state']][0]} | {x['summary']} {links} |")
    if status["ecosystem"]:
        lines.extend(["", "### Public ecosystem", ""])
    for x in status["ecosystem"]:
        lines.append(f"- {x['name']}. {x['summary']} [Source]({x['url']})")
    block = "\n".join([*lines, END]) + "\n"
    if len(block.encode()) > MAX_BLOCK:
        raise ValueError("Generated status block exceeds its size budget")
    return block


def replace_block(readme, block):
    lines = readme.splitlines(keepends=True)
    starts = [i for i, line in enumerate(lines) if line.rstrip("\r\n") == BEGIN]
    ends = [i for i, line in enumerate(lines) if line.rstrip("\r\n") == END]
    if len(starts) != 1 or len(ends) != 1 or starts[0] >= ends[0]:
        raise ValueError("Expected one ordered pair of README status markers")
    fence = None
    for i, line in enumerate(lines[:ends[0] + 1]):
        match = re.match(r"^ {0,3}(\x60{3,}|~{3,})(.*)$", line.rstrip("\r\n"))
        if match:
            run, trailing = match.groups()
            if fence is None:
                fence = run
            elif run[0] == fence[0] and len(run) >= len(fence) and not trailing.strip():
                fence = None
        if i in (starts[0], ends[0]) and fence is not None:
            raise ValueError("README status markers must be outside fenced code")
    newline = "\r\n" if lines[starts[0]].endswith("\r\n") else "\n"
    return "".join(lines[:starts[0]]) + block.replace("\n", newline) + "".join(lines[ends[0] + 1:])


def parse_json(raw):
    def unique(pairs):
        output = {}
        for key, value in pairs:
            if key in output:
                raise ValueError("Duplicate JSON keys")
            output[key] = value
        return output

    return json.loads(raw, object_pairs_hook=unique)


def bounded_read(path, limit):
    if path == "-":
        raw = sys.stdin.buffer.read(limit + 1)
    else:
        with Path(path).open("rb") as handle:
            raw = handle.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("Input exceeds its size budget")
    return raw.decode("utf-8")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", required=True)
    parser.add_argument("--public-repository", action="append", default=[])
    parser.add_argument("--snapshot", default="docs/ecosystem-status-input.json")
    parser.add_argument("--as-of")
    parser.add_argument("--max-age-days", type=int, default=14)
    parser.add_argument("--format", choices=("status", "block", "readme"), default="status")
    parser.add_argument("--readme", default="README.md")
    args = parser.parse_args(argv)
    try:
        snapshot = parse_json(bounded_read(args.snapshot, MAX_INPUT))
        status = render_status(snapshot, args.repository, args.public_repository,
                               args.as_of, args.max_age_days)
        block = render_block(status)
        if args.format == "readme":
            result = replace_block(bounded_read(args.readme, MAX_README), block)
        elif args.format == "block":
            result = block
        else:
            result = json.dumps(status, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    sys.stdout.write(result)


if __name__ == "__main__":
    main()

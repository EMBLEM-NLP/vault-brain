"""Read-only preview of a proposed GitHub issue/PR evidence note."""

import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request


def number(value):
    if not re.fullmatch(r"[1-9][0-9]{0,8}", str(value)):
        raise ValueError("expected a positive decimal GitHub number")
    return int(value)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def github_reader(repo, token):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_.-]+", repo):
        raise ValueError("invalid current repository")
    if not token:
        raise ValueError("missing GitHub read token")
    opener = urllib.request.build_opener(NoRedirect())
    base = "https://api.github.com/repos/" + repo

    def read(path, **params):
        url = base + path
        if params:
            url += "?" + urllib.parse.urlencode(params)
        request = urllib.request.Request(url, headers={
            "Authorization": "Bearer " + token,
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "vault-brain-project-evidence-preview",
        }, method="GET")
        try:
            with opener.open(request, timeout=12) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            raise ValueError(f"GitHub read failed (HTTP {error.code}); no evidence generated") from None
        except urllib.error.URLError:
            raise ValueError("GitHub read failed; no evidence generated") from None

    return read


def declared_link(body, issue_number):
    # Only accept an explicit, plain Markdown line, not an incidental mention,
    # paragraph, code example, or quoted previous comment.
    body = re.sub(r"<!--[\s\S]*?(?:-->|$)", "", body or "")
    fence = None
    for line in body.splitlines():
        marker = re.match(r"^ {0,3}(\x60{3,}|~{3,})(.*)$", line)
        if marker:
            chars, rest = marker.groups()
            if fence is None:
                fence = chars
            elif chars[0] == fence[0] and len(chars) >= len(fence) and not rest.strip():
                fence = None
            continue
        if fence is not None:
            continue
        ref = re.fullmatch(r"Refs[ \t]+(#\d+(?:,[ \t]*#\d+)*)(?:\.)?[ \t]*", line, re.I)
        if ref and f"#{issue_number}" in re.findall(r"#\d+", ref[1]):
            return True
        related = re.match(r"Related to (#\d+)\.(?:[ \t]|$)", line, re.I)
        if related and related[1] == f"#{issue_number}":
            return True
    return False


def collect(read, path, key, **params):
    result = []
    for page in range(1, 11):
        payload = read(path, per_page=100, page=page, **params)
        current = payload[key]
        result.extend(current)
        if len(current) < 100 or len(result) >= payload["total_count"]:
            if len(result) != payload["total_count"]:
                raise ValueError("GitHub check listings changed during read; rerun")
            return result
    raise ValueError("GitHub results exceed preview limit; no partial evidence generated")


def api_id(value):
    if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
        raise ValueError('invalid GitHub result ID')
    return value


def label(value):
    return re.sub(r"[^A-Za-z0-9 /.,_():+-]", "_", str(value))[:100] or "unnamed"


def outcome(row):
    return label(row["status"]) + (
        " / " + label(row["conclusion"]) if row.get("conclusion") else ""
    )


def preview(repo, issue_number, pr_number, read):
    issue_number, pr_number = number(issue_number), number(pr_number)
    issue_path, pr_path = f"/issues/{issue_number}", f"/pulls/{pr_number}"
    issue, pr = read(issue_path), read(pr_path)
    web = "https://github.com/" + repo
    if (issue.get("number") != issue_number or "pull_request" in issue
            or issue.get("html_url") != f"{web}/issues/{issue_number}"):
        raise ValueError("input does not identify an issue in the current repository")
    if (pr.get("number") != pr_number or pr.get("base", {}).get("repo", {}).get("full_name") != repo
            or pr.get("html_url") != f"{web}/pull/{pr_number}"):
        raise ValueError("input does not identify a PR targeting the current repository")
    if not declared_link(pr.get("body"), issue_number):
        raise ValueError("PR does not explicitly reference this issue using a supported plain-text cross-reference")
    head = pr.get("head", {}).get("sha", "")
    if not re.fullmatch(r"[0-9a-f]{40}", head):
        raise ValueError("invalid PR head")
    runs = collect(read, "/actions/runs", "workflow_runs", head_sha=head)
    checks = collect(read, f"/commits/{head}/check-runs", "check_runs", filter="latest")
    if any(row.get("head_sha") != head for row in runs + checks):
        raise ValueError("GitHub returned a different head; no evidence generated")
    current = read(pr_path)
    if (current.get("head", {}).get("sha") != head or current.get("draft") != pr.get("draft")
            or current.get("state") != pr.get("state") or current.get("merged") != pr.get("merged")
            or not declared_link(current.get("body"), issue_number)):
        raise ValueError("PR head, state, or issue reference changed during read; rerun")
    state = "merged" if pr.get("merged") else (
        "closed" if pr["state"] == "closed" else ("draft" if pr["draft"] else "ready for review")
    )
    lines = [
        "## Proposed evidence (preview only)",
        "",
        f"Targets: [Issue #{issue_number}]({web}/issues/{issue_number}) and "
        f"[PR #{pr_number}]({web}/pull/{pr_number}).",
        f"Link verified: the PR explicitly references issue #{issue_number}; this is not a closing link.",
        f"PR state: **{state}**. Observed head: [`{head}`]({web}/commit/{head}).",
        "",
        "### Expected workflow evidence",
    ]
    for title, workflow in [("CI", "ci.yml"), ("OKF consumer acceptance", "okf-consumer-gate.yml")]:
        matching = [row for row in runs if str(row.get("path", "")).split("@", 1)[0] == ".github/workflows/" + workflow]
        if matching:
            latest = max(matching, key=lambda row: api_id(row["id"]))
            lines.append(f"- {title}: {outcome(latest)} (latest run ID {api_id(latest['id'])}).")
        else:
            lines.append(f"- {title}: missing for this exact head.")
    lines.extend(["", "### Actions runs at this head"])
    lines.extend(
        f"- [{label(row.get('name'))}]({web}/actions/runs/{api_id(row['id'])}): "
        f"{outcome(row)} (event: {label(row.get('event'))}, attempt {api_id(row.get('run_attempt', 1))})"
        for row in sorted(runs, key=lambda r: api_id(r["id"]), reverse=True)
    )
    if not runs:
        lines.append("- None returned by GitHub Actions for this head.")
    lines.extend(["", "### Latest check runs at this head"])
    lines.extend(
        f"- {label(row.get('name'))}: {outcome(row)} (check {api_id(row['id'])})"
        for row in sorted(checks, key=lambda r: api_id(r["id"]), reverse=True)
    )
    if not checks:
        lines.append("- None returned by the GitHub Checks API for this head.")
    lines.extend(["", "These are observed outcomes, not a required-check or acceptance verdict. "
                  "No issue, PR, or board was updated.", ""])
    return "\n".join(lines)


def main():
    repo = os.environ["GITHUB_REPOSITORY"]
    try:
        output = preview(repo, os.environ["PREVIEW_ISSUE"], os.environ["PREVIEW_PR"],
                         github_reader(repo, os.environ["GH_TOKEN"]))
    except (ValueError, KeyError, TypeError):
        # Do not print untrusted API response data or credentials on errors.
        raise SystemExit("Preview failed: input, linkage, or GitHub evidence could not be verified.") from None
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
        summary.write(output)


if __name__ == "__main__":
    main()


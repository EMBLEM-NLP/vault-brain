"""Regression checks for the public README status preview."""
from copy import deepcopy
import io
import json
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import patch

MODULE = runpy.run_path(str(Path(__file__).with_name("render-readme-status.py")))
REPO = "sample/reader"
TOOL = "sample/tooling"
REVISION = "1" * 40
OTHER_REVISION = "2" * 40
PREFIX = "https://github.com/"
BEGIN = MODULE["BEGIN"]
END = MODULE["END"]


def snapshot():
    return {
        "schemaVersion": 1, "repository": REPO, "observedOn": "2026-12-01",
        "entries": [
            {
                "id": "second", "label": "Offline check", "state": "verified_local",
                "summary": "Sample acceptance passed.", "revision": REVISION,
                "evidence": [
                    {"role": "source", "url": PREFIX + REPO + "/commit/" + REVISION, "revision": REVISION},
                    {"role": "test", "url": PREFIX + REPO + "/actions/runs/42", "revision": REVISION},
                ],
            },
            {
                "id": "first", "label": "Remote canary", "state": "blocked",
                "summary": "Owner scope is pending.", "revision": None,
                "evidence": [{"role": "tracking", "url": PREFIX + REPO + "/issues/8", "revision": None}],
            },
        ],
        "ecosystem": [{
            "name": "Public tooling", "repository": TOOL, "summary": "Read-only tools.",
            "revision": OTHER_REVISION, "url": PREFIX + TOOL + "/blob/" + OTHER_REVISION + "/README.md",
        }],
    }


def render(value=None, as_of="2026-12-01"):
    return MODULE["render_status"](snapshot() if value is None else value, REPO, [TOOL], as_of)


class ReadmeStatusTests(unittest.TestCase):
    def test_cli_outputs_are_deterministic(self):
        def invoke(format_name):
            raw = json.dumps(snapshot()).encode()
            with patch.object(sys, "stdin", io.TextIOWrapper(io.BytesIO(raw))):
                with patch.object(sys, "stdout", io.StringIO()) as out:
                    MODULE["main"](["--repository", REPO, "--public-repository",
                                    TOOL, "--snapshot", "-", "--format", format_name])
                    return out.getvalue()

        one, two = invoke("status"), invoke("status")
        self.assertEqual(one, two)
        self.assertEqual([r["id"] for r in json.loads(one)["entries"]], ["first", "second"])
        block = invoke("block")
        self.assertIn("Verified offline or locally", block)
        self.assertIn("| Remote canary | Blocked |", block)
        self.assertIn("### Public ecosystem", block)

    def test_blocks_require_fresh_proof_link_and_scope(self):
        base = snapshot()
        altered = deepcopy(base)
        altered["entries"][0]["evidence"][1]["revision"] = OTHER_REVISION
        with self.assertRaisesRegex(ValueError, "declared revision"):
            render(altered)
        altered = deepcopy(base)
        altered["entries"][0]["evidence"][1]["url"] = PREFIX + TOOL + "/actions/runs/42"
        with self.assertRaisesRegex(ValueError, "same-revision evidence"):
            render(altered)
        altered = deepcopy(base)
        altered["entries"][0]["state"] = "released"
        with self.assertRaisesRegex(ValueError, "same-revision evidence"):
            render(altered)
        altered["entries"][0]["evidence"][1] = {
            "role": "release", "url": PREFIX + REPO + "/releases/tag/v1.0.0", "revision": REVISION,
        }
        self.assertEqual(render(altered)["entries"][1]["state"], "released")

    def test_private_record_and_link_injection_refuse(self):
        for url in (
            PREFIX + "sample/private-vault/actions/runs/42",
            PREFIX + REPO + "/actions/runs/42?token=fake",
            PREFIX + REPO + "/actions/runs/42\n",
            "https://github.com.evil.invalid/" + REPO + "/actions/runs/42",
            PREFIX + REPO + "/actions/runs/../42",
        ):
            with self.subTest(url=url):
                v = snapshot()
                v["entries"][0]["evidence"][1]["url"] = url
                with self.assertRaises(ValueError):
                    render(v)
        v = snapshot()
        v["entries"][0]["summary"] = "[Private](https://example.invalid)"
        with self.assertRaisesRegex(ValueError, "plain text"):
            render(v)

    def test_scope_and_duplicate_json_are_checked(self):
        v = snapshot()
        v["repository"] = "sample/other"
        with self.assertRaisesRegex(ValueError, "preview target"):
            render(v)
        with self.assertRaisesRegex(ValueError, "Duplicate JSON keys"):
            MODULE["parse_json"]('{"schemaVersion":1,"schemaVersion":1}')

    def test_snapshot_age_is_advisory_and_keeps_evidence_date(self):
        old = render(as_of="2026-12-20")
        self.assertTrue(old["stale"])
        self.assertEqual(old["observedOn"], "2026-12-01")
        self.assertIn("snapshot is stale", MODULE["render_block"](old))
        with self.assertRaisesRegex(ValueError, "freshness"):
            render(as_of="2026-11-30")

    def test_only_the_marked_readme_block_changes(self):
        block = MODULE["render_block"](render())
        source = "# Original\r\n\r\n" + BEGIN + "\r\nold\r\n" + END + "\r\n\r\nKeep this.\r\n"
        result = MODULE["replace_block"](source, block)
        self.assertEqual(result, "# Original\r\n\r\n" + block.replace("\n", "\r\n") + "\r\nKeep this.\r\n")
        for malformed in ("# Missing markers\n", source + BEGIN + "\n", END + "\n" + BEGIN + "\n"):
            with self.subTest(malformed=malformed):
                with self.assertRaisesRegex(ValueError, "ordered pair"):
                    MODULE["replace_block"](malformed, block)

    def test_markers_inside_fenced_examples_remain_untouched(self):
        inside = "~~~markdown\n" + BEGIN + "\nexample\n" + END + "\n~~~\n"
        with self.assertRaisesRegex(ValueError, "outside fenced code"):
            MODULE["replace_block"](inside, MODULE["render_block"](render()))

    def test_block_size_is_bounded(self):
        rows = snapshot()["entries"]
        many = snapshot()
        many["entries"] = [{**rows[0], "id": f"row-{i}", "summary": "X" * 220} for i in range(12)]
        status = render(many)
        self.assertEqual(len(status["entries"]), 12)
        with self.assertRaisesRegex(ValueError, "size budget"):
            MODULE["render_block"](status)


if __name__ == "__main__":
    unittest.main()

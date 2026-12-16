# Experimental PowerShell reference search

This is a read-only MCP option for a vault containing PowerShell reference pages.
It does not change the default ranker, CLI search, or other vault profiles. Add
the following to the vault's existing retrieval settings, not to a shared
production vault:

```yaml
retrieval:
  chunk: by-heading
  section_profile: powershell-reference
```

Import one reference page per cmdlet, retaining the full cmdlet as the note
title and its Markdown parameter headings. Prefer one pinned version. Use MCP
`search_sections` and resolve the returned section ID with `get_note`. For
example, "Read the whole text file as one string, line breaks included" should
resolve to Get-Content's `-Raw` section, not the identical heading on
Select-String.

The opt-in ranking normalizes common documentation vocabulary, scores word
matches in each heading and its prose, and respects an explicitly named cmdlet.
An explicit cmdlet/parameter pair is checked against that cmdlet's documented
parameter headings, not a sibling cmdlet's section. An empty result does not
prove a parameter is invalid on every platform or suggest that the corpus is
complete. Results for underspecified questions are candidates, not answers;
clarify the operation before citing one. Do not execute example commands.

## Pilot acceptance

The comparison used 11 public reference pages at
[PowerShell 7.5 source revision 7807d45](https://github.com/MicrosoftDocs/PowerShell-Docs/tree/7807d45376c932941f7b10b2ca7199785458463d/reference/7.5)
and the real compiled MCP stdio tools. All six development paraphrases improved
from no correct section in the top three to the correct first section. On a
subsequent independent seven-question set, the baseline had zero exact headings
in the top three; the opt-in candidate had six in the top three and three first.
It still missed the headerless-table target, and direction and negative
membership are imperfect first-result decisions. Keep the profile experimental
and do not treat these results as completion of
[#20](https://github.com/EMBLEM-NLP/vault-brain/issues/20).

### Query resolution

The same tool accepts `include_status: true` to return an object instead of the
default array. Clients opting in can distinguish `exact` (a verified heading for
a user-supplied cmdlet and parameter), `ranked` (candidates, not a verified answer),
`clarify`, `source-missing`, `not-documented`, `reference-incomplete`, and
`no-match`. Actual tool errors are still errors, not an empty or absent source.
For `clarify`, show the returned question rather than making an assumption.
No changes are needed for clients using the default array response.

Some opposing operations now bind to a documented parameter before ranking.
An inferred heading remains a ranked candidate even when its anchor exists.
This fixes the original remote-copy direction, negative scalar membership and
header-suppression examples. The next frozen 12-positive set still had only
4 exact first citations and 9 in the top three; two of three outcome controls
passed (unsupported and missing source). The vague third query returned no
hits but did not ask for clarification. Do not enable by default or use the
top-ranked result as an automatic citation.

A separate frozen prototype reached 12/12 on the examples used for tuning but
only 4/12 first citations and 6/12 top three on a new independent set, versus
3/12 and 5/12 at this baseline. Both had three first-result contrast errors.
That prototype was not included. These results do not support merging or
promoting inferred answers to exact.

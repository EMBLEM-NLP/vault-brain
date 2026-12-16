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

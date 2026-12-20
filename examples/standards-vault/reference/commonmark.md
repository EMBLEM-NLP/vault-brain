---
type: Reference
title: "CommonMark code fences"
description: "Fenced commands and code spans"
source_url: "https://spec.commonmark.org/0.31.2/"
source_version: "0.31.2"
---

# CommonMark code fences

## Fenced commands and code spans

A standalone flag like `--sample-only` uses inline code. A multiline command belongs in a fence. A heading-like line inside the fence stays part of the example.

~~~sh
example-tool \
  --sample-only
## Example comment
~~~

[Code block rules](https://spec.commonmark.org/0.31.2/#fenced-code-blocks)

## After the example

The next real heading.

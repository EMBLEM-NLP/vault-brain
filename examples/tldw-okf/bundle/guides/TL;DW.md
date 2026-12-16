---
type: Tutorial
title: "Transcript export review"
description: "Review a transcript export before sharing it."
tags: [transcript, synthetic]
sources:
  - id: transcript
    resource: ../sources/synthetic-transcript.vtt
    title: "Synthetic source transcript"
  - id: plan
    resource: ../sources/reviewed-plan.json
    title: "Reviewed cue plan"
x-tldw-cue-ids: [intro, verify, compare]
---

# TL;DW — Transcript export review

## Verify the amber checksum

At 00:04, the review panel shows an amber checksum. Compare it with the checksum
recorded in the handoff, then verify that the timestamped transcript and cue list
refer to the same export.[^transcript] Use the [export checklist](/reference/Output%20Checklist.md)
and read the [frame evidence](../sources/review-frame.svg).

## Review result

At 00:08, the caption review result requires the cue IDs to remain in timestamp
order.[^plan]

## Review result

At 00:12, the asset review result requires the frame reference to open from the
bundle without a private share link.[^plan]

[^transcript]: Synthetic transcript cues.
[^plan]: Synthetic reviewed handoff.

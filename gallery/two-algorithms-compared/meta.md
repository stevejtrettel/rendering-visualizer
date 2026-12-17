---
title: Two algorithms compared
description: ""
---

Two algorithms render the same room at once, one on each side of the divider. Drag the divider across the picture. Each side's name is followed by how many samples per pixel it has taken so far (for MMLT, mutations per pixel).

"Same samples" keeps the two sides level by samples, so the difference you see is how much each sample is worth. "Same time" lets both run freely on the same number of cores, so the difference is what each gets done in the same seconds.

The algorithms: path tracing; NEE (next event estimation, path tracing with light sampling at every bounce); BDPT (bidirectional path tracing); MMLT (multiplexed Metropolis light transport); ReSTIR.

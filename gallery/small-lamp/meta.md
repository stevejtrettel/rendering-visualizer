---
title: Small lamps, and aiming at the lamp
description: ""
---

One point in the box sends out 100 rays, either by BSDF sampling (directions chosen from the surface, with no regard for the lamp) or by light sampling (each ray sent at a point chosen on the lamp). Shrink the lamp and compare how many arrive. Throw a fresh 100 to see how much each answer changes. Click a pixel in either image to move the point.

The three squares are the brightness of that point as each estimates it: from the BSDF-sampled rays, from the light-sampled rays, and the true value. Beside the first two is how many of the 100 rays reached the lamp; a light-sampled ray can be blocked on the way.

The two pictures at the side are the whole image rendered each way with the same number of paths per pixel: by path tracing, and by NEE (next event estimation), which is path tracing with light sampling at every bounce.

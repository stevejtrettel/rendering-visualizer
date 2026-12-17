---
title: Tracing every pixel at once
description: ""
---

Throw 1024 rays, one through every pixel. They bounce around the box, and only the ones that land on the lamp light their pixel. Throw again and the average fills in. The rays can start at the lamp instead.

The top picture is the pass just thrown, with the number of pixels it lit. The bottom picture is the average of every pass so far, with the number of passes and of pixels that have had any light.

Point at a pixel in either picture, or click to pin it, to see what its ray did in this pass and in how many passes that pixel has had light.

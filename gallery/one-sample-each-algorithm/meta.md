---
title: One sample in each algorithm
description: ""
---

Click a pixel of the image and press "next sample". One sample for that pixel is traced in the room, by whichever algorithm is chosen. The image at the side gets the same number of samples in every pixel, by the same algorithm, so you can see what each one's samples add up to.

Path tracing: one walk from the eye (ochre), bouncing until it lands on the lamp, leaves the box or gives up. Most samples find no light.

NEE (next event estimation): the same walk, and at every bounce a shadow ray is also sent at a point on the lamp (green if it gets there, rust where it is blocked).

BDPT (bidirectional path tracing): a second walk starts at the lamp (blue), and every point of one walk is connected to every point of the other (green, or rust where blocked).

The grid holds this pixel's samples, one square each, with the latest outlined; the single square is their average. Drag to turn the box.

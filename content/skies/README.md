# Outdoor lighting

Two 2K Radiance panoramas from [Poly Haven](https://polyhaven.com/license), released under CC0.

- [Qwantani Late Afternoon (Pure Sky)](https://polyhaven.com/a/qwantani_late_afternoon_puresky) for the dirt bowl, junkyard and plate.
- [Kloofendal 38d Partly Cloudy (Pure Sky)](https://polyhaven.com/a/kloofendal_38d_partly_cloudy_puresky) for daylight.

These are data textures. Each linear RGB channel is encoded as the fourth root of its radiance divided by 8, clamped to 0–1, then packed as 8-bit WebP (quality 97). The shader restores its range. The direct solar peak is represented by a separate directional light at the coordinates of the brightest source pixel, so the probe does not double the sun's energy.

# Surface materials

Six 1K, tileable PBR sets for the derby scene. All source maps were downloaded from the official Poly Haven asset pages and file host, then re-encoded from the site's 1K JPG maps to WebP at quality 90 (Pillow/libwebp, method 6). The downloaded JPG intermediates are not included. Current payload: 5,638,454 bytes (~5.38 MiB, ~5.64 MB decimal).

## Contents and credits

| Folder | Use | Poly Haven asset / creator | Source dimensions |
| --- | --- | --- | --- |
| `dirt/` | Main dry packed dirt track | [Dirt](https://polyhaven.com/a/dirt) — Charlotte Baglioni | 2 m wide |
| `muddy_tracks/` | Damp tire-tracked mud patches | [Muddy Tracks](https://polyhaven.com/a/muddy_tracks) — Amal Kumar | 2.3 m wide |
| `asphalt_01/` | Worn road and paved sections | [Asphalt 01](https://polyhaven.com/a/asphalt_01) — Charlotte Baglioni (photography), Dario Barresi (processing) | 2.1 m tall |
| `rough_concrete/` | Rough concrete barriers / wall surfaces | [Rough Concrete](https://polyhaven.com/a/rough_concrete) — Dimitrios Savva | 1.2 m wide |
| `rock_wall_15/` | Exposed rock / quarry wall dressing | [Rock Wall 15](https://polyhaven.com/a/rock_wall_15) — Dimitrios Savva | 1.9 m wide |
| `sparse_grass/` | Patchy grass and soil verge | [Sparse Grass](https://polyhaven.com/a/sparse_grass) — Amal Kumar | 2 m wide |

Every source asset is marked **CC0** on Poly Haven. Attribution is not required by the license; creator names and the exact source pages are retained here as provenance. [Poly Haven's license/about page](https://polyhaven.com/about-contact) describes the library assets as CC0.

## Map conventions

Each folder contains three 1024×1024 WebP maps:

- `color.webp`: source Diffuse/albedo. Treat as sRGB (`THREE.SRGBColorSpace`).
- `normal.webp`: source `nor_gl` OpenGL tangent-space normal. Treat as a non-color/linear texture (Three.js default `NoColorSpace`; do not flip green).
- `roughness.webp`: source Rough map. Treat as non-color/linear data. No metallic map is supplied; these are dielectric surfaces.

All maps are quality-90 lossy WebP encodes of Poly Haven's 1K JPGs. The original maps are seamless; set `wrapS` and `wrapT` to `THREE.RepeatWrapping` and adjust repeat to match each material's authored physical width and avoid obvious tiling. The textures can repeat beyond their source meter dimensions, but use varied scales and ground decals/geometry to break repetition. No displacement, AO, or Sparse Grass mask maps are included.

The [client surface loader](../../apps/client/src/render/surfaces.ts) resolves the maps through Vite for development and production builds.

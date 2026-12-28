# Camera pictures for tests

One 320x180 picture of four flat blocks: dark grey (24, 24, 24), light grey (230, 230, 230), red (200, 60, 40), and blue (40, 80, 180).

- `key-full-range.h264`, `key-limited-range.h264`: one H.264 High (CABAC, 8x8 transform) key frame, Annex B, with its luma range flagged in the SPS. The X1C and H2D send full range.
- `bed.jpg`: the same as a JPEG, for the fake cameras.

Made with ffmpeg: four `color` sources through `hstack` and `vstack`, `scale=out_range=pc|tv:out_color_matrix=bt601`, then `-c:v libx264 -profile:v high -color_range pc|tv -bsf:v filter_units=remove_types=6`.

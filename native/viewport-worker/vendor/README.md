# openh264-sys2 0.9.11, changed

OpenH264 refuses H.264 above level 5.2, which is 9.4 million pixels. A Mac with a
Retina screen sends more: 4112 × 2658 is 10.9 million. Its frames were dropped, and
the desktop stood still until the server sent it in another way.

What differs from the published crate, in `upstream/codec/decoder/core`:

- `src/au_parser.cpp`: knows levels 6 to 6.2, and takes 6.2 as the highest.
- `inc/dec_golomb.h`: `MAX_MB_SIZE` is that of level 6.2.
- `src/decoder_core.cpp`: `first_mb_in_slice` is checked against it.

`build.rs` builds again when these files change. `Cargo.toml` has no tests, since they are left out. The test
`a_desktop_of_eleven_million_pixels_is_decoded` fails when an update loses this.
Remove the copy once OpenH264 does it by itself.

# ironrdp-dvc 0.11.0, changed

The commit is the one in `Cargo.toml`. In `src/client.rs`, a channel is found by the
type that its `as_any` names, and not by the type that was registered. So
`src/pipeline.rs` can stand in front of IronRDP's graphics pipeline, and the session
still finds the pipeline it asks for when the size changes.

Its `Cargo.toml` names the other crates of IronRDP by that commit. Change it there
too with a new version. The test `the_session_finds_its_own_pipeline` fails when an
update loses this.

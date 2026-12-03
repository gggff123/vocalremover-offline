# Third-party notices

This project is MIT licensed, but it uses and can install third-party software
and model weights. Those components keep their own licenses. This file is a
summary, not legal advice.

## Bundled frontend libraries

These files are vendored under `frontend/vendor/` so the app never needs a CDN.

### WaveSurfer.js 6.6.4

- Project: https://github.com/katspaugh/wavesurfer.js
- License: BSD 3-Clause
- Files: `frontend/vendor/wavesurfer/wavesurfer.min.js`,
  `frontend/vendor/wavesurfer/regions.min.js`,
  `frontend/vendor/wavesurfer/timeline.min.js`
- Copyright (c) 2012-2023, Katspaugh and contributors.

BSD 3-Clause license text:

```text
Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### Lucide 0.468.0

- Project: https://github.com/lucide-icons/lucide
- License: ISC
- Files: `frontend/vendor/lucide/lucide.min.js`
- Copyright (c) 2022, Lucide Contributors.

ISC license text:

```text
Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

## AI separation software

### Demucs 4.0.1

- Project: https://github.com/facebookresearch/demucs
- Code license: MIT
- Used as a normal Python dependency for local inference.

## Pretrained Demucs model weights

**The licensing status of the upstream pretrained weights is unclear.**

The Demucs source repository is MIT licensed, but the published checkpoints
were trained on datasets with their own restrictions. The upstream project has
not provided a clear commercial-use license for the weight files themselves.
This project therefore treats every third-party pretrained checkpoint as
**research-use only** unless you independently verify that the license permits
your use.

This application:

- never bundles or silently downloads weights;
- records the exact model file and checksum that the user chose;
- shows this warning in Model Manager before install and import;
- does not grant any license to third-party weights.

If you need commercial distribution, train or license weights with appropriate
rights, or use a model whose terms you have verified.

## FFmpeg

- Project: https://ffmpeg.org/
- FFmpeg is not bundled in this repository.
- `install.bat` can download a local Windows build into the gitignored `bin/`
  folder, or the user can supply `ffmpeg.exe` / `ffprobe.exe` separately.
- FFmpeg builds are commonly distributed under LGPL or GPL terms depending on
  their configuration. Review the build's license before redistribution.
  The app invokes it as a separate executable.

## Python and JavaScript dependencies

Runtime Python dependencies include Flask, Waitress, NumPy, SciPy, SoundFile,
Librosa, PyTorch, Torchaudio and Demucs. They are installed by `uv` from their
upstream packages and retain their respective licenses. Development uses
pytest. The vendored frontend libraries above are the only JavaScript
dependencies shipped in this repository.

## No warranty

All third-party software and weights are provided "as is", without warranty of
any kind. You are responsible for reviewing the licenses that apply to your
use, distribution or commercial deployment.

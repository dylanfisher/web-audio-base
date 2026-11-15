# Reference sources

Where to look things up about the language, the toolchain and the frameworks this project uses,
and which source answers which kind of question. Open only the source a question needs; don't
read these ahead of time. Local sources first: they match the installed versions, and they don't
cost a web fetch.

Cloned sources live in `tmp/docs/`, which git ignores. Run the commands in
[Getting the clones](#getting-the-clones) once per checkout. If `tmp/docs/` is missing, say so
rather than answering from memory.

## Which source to use

| Question                                                                                     | Source                          | Path                                                                                                                          |
| -------------------------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| How a Web Audio node, `AudioParam` schedule, `OfflineAudioContext` or `AudioWorklet` behaves | MDN, Web Audio subtree          | `tmp/docs/content/files/en-us/web/api/<interface>/`                                                                           |
| The exact Web Audio types the compiler checks against                                        | TypeScript's DOM lib, installed | `node_modules/.pnpm/@typescript+typescript-*/node_modules/@typescript/*/lib/lib.dom.d.ts` (`grep -n 'interface AudioParam '`) |
| A Vitest API, config option or `--changed` behavior                                          | Vitest docs                     | `tmp/docs/vitest/docs/`                                                                                                       |
| A Vite option, `?url` / worker import, or build plugin hook                                  | Vite docs                       | `tmp/docs/vite/docs/`                                                                                                         |
| Why oxlint or oxfmt flagged something in `./scripts/check`                                   | oxc docs, one file per rule     | `tmp/docs/website/src/docs/guide/usage/linter/rules/` and `.../formatter/`                                                    |
| What a library function does in the installed version                                        | The package source              | `node_modules/<pkg>/`                                                                                                         |
| Anything not cloned (React, Tailwind, Base UI, shadcn, Zustand, knip, jscpd)                 | Web, one page at a time         | the project's own docs site                                                                                                   |

Search before reading: `ls` or `grep -ril '<term>'` the folder, then open the one file.

## Getting the clones

Shallow, sparse clones, so only the docs come down.

```sh
mkdir -p tmp/docs && cd tmp/docs
clone() {
  git clone -q --depth 1 --filter=blob:none --sparse "$1" "$(basename "$1" .git)" &&
    git -C "$(basename "$1" .git)" sparse-checkout set "${@:2}"
}
api=files/en-us/web/api
clone https://github.com/mdn/content.git $api/web_audio_api $api/baseaudiocontext \
  $api/audiocontext $api/offlineaudiocontext $api/audioparam $api/audioworkletprocessor \
  $api/audioworkletnode $api/audiobuffer $api/audiobuffersourcenode $api/audionode
clone https://github.com/vitest-dev/vitest.git docs
clone https://github.com/vitejs/vite.git docs
clone https://github.com/oxc-project/website.git src/docs
```

To update them all: `for d in tmp/docs/*/; do git -C "$d" pull -q --depth 1; done`

A new Web Audio interface the project starts using is one more path on the MDN line:
`git -C tmp/docs/content sparse-checkout add files/en-us/web/api/<interface>`.

## Adding a source

Add a row to the table and a line to the clone block in the same change. A source belongs here
when it answers questions this project keeps asking and its license allows the clone.

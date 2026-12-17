# Third-party notices

Jardias is licensed under the Apache License 2.0 (see [`LICENSE`](LICENSE)); its
theoretical papers and preprints are licensed under CC BY-NC-SA 4.0 (see
[`LICENSE-PAPERS.md`](LICENSE-PAPERS.md)). It uses and/or redistributes the
following third-party software. The full texts for the direct dependencies are
in [`LICENSES/`](LICENSES/).

## Bundled or vendored

| Component | Use | License |
|---|---|---|
| KaTeX | math rendering, fonts and CSS in `src/server/static/` | MIT |
| Preact | vendored browser runtime in `src/server/static/vendor/` | MIT |
| micromark / mdast packages | Markdown parsing in `src/server/static/markdown.js` | MIT |
| markdown-it | Markdown-related dependency | MIT |
| turndown / turndown-plugin-gfm | HTML-to-Markdown conversion | MIT |

The bundled Markdown runtime also includes transitive packages from the
micromark/mdast ecosystem; those packages are distributed under their own
MIT-family licenses.

## Runtime dependencies

| Component | License |
|---|---|
| `@deepseek-ai/cordis` | MIT |
| `@deepseek-ai/dsh-fs-patch` | MIT |
| `js-yaml` | MIT |
| `katex` | MIT |
| `markdown-it` | MIT |
| `mdast-util-from-markdown` | MIT |
| `mdast-util-gfm` | MIT |
| `mdast-util-math` | MIT |
| `micromark` | MIT |
| `micromark-extension-gfm` | MIT |
| `micromark-extension-math` | MIT |
| `preact` | MIT |
| `turndown` | MIT |
| `turndown-plugin-gfm` | MIT |

## Development / optional

| Component | License |
|---|---|
| `esbuild` | MIT |
| `typescript` | Apache-2.0 |
| `playwright-core` | Apache-2.0 |

## Fonts

The KaTeX fonts under `src/server/static/fonts/` are redistributed with the
KaTeX license in [`LICENSES/KaTeX.txt`](LICENSES/KaTeX.txt).

If you add or replace a dependency, update this file and the corresponding
license text.

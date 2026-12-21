<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Burkhardt/bitola/main/assets/bitola-badge-dark.svg">
  <img alt="bitola" width="128" src="https://raw.githubusercontent.com/Burkhardt/bitola/main/assets/bitola-badge-red.svg">
</picture>
</p>

# Bitola · `@raikeep/bitola`

[![npm](https://img.shields.io/npm/v/@raikeep/bitola)](https://www.npmjs.com/package/@raikeep/bitola) [![license](https://img.shields.io/npm/l/@raikeep/bitola)](https://github.com/Burkhardt/bitola/blob/main/LICENSE)

Check TypeScript for hand-built ItemTree paths, direct pit access and unsafe ticket coordination in CI, Deno and Monaco.

## Install

The public preview is available with `npm install @raikeep/bitola@bootstrap`.
Use Node.js 22.14 or newer. Once the coordinated release is available, install it with

```sh
npm install @raikeep/bitola@5.0.1
```

Deno can import `npm:@raikeep/bitola@5.0.1`. For the preview use
`npm:@raikeep/bitola@0.0.0-bootstrap.0`.

For a source checkout, build the matching Lastro checkout first and run
`npm install --no-save ../lastro` in Bitola. The CLI uses Lastro for help
and terminal output. Run `bitola check -h` for options or use `-n` to hide
the heading. JSON diagnostics remain suitable for Monaco and CI.

## Check a project

```sh
npx bitola check src
npx bitola check --json --fail-on warning src
```

| Rule | Default severity | Example | Preferred API |
| --- | --- | --- | --- |
| RAI024 | Warning | `itemId.slice(0, 8)` | Lastro’s `deriveTree(itemId).topdir` |
| RAI025 | Error | `Deno.readTextFile("Driver.pit")` | Cava’s read-only `Pit` |
| RAI026 | Error | `Deno.renameSync(tmp, "Master.flag")` | Let Cava handle tickets and in-place persistence |

By default the CLI exits with 0 for clean or warning-only input, 1 for gated
findings and 2 for invocation errors. Enable `--fail-on warning` when the
project is ready to enforce warnings too.

RAI026 applies inside storage providers as well. It checks recognizable
file locks, auxiliary claims and staged replacement of pit and ticket
files. The Deno rule is `bitola/rai026`. The CLI and Monaco return the
same error and source span. No automatic rewrite is safe.

## Check an editor buffer

```sh
printf '%s\n' 'itemId.slice(0, 8)' | npx bitola check --stdin --filename ActivityScript.ts --json
```

The JSON response contains `tool`, `version`, `ok` and `diagnostics`. Use
`line`, `column`, `endLine` and `endColumn` for Monaco markers. Positions
are one-based UTF-16 offsets with an exclusive end. Display `ruleId`,
`message` and `suggestion` alongside each marker.

## Deno lint plugin

Merge this entry into your project's `deno.json`, then run `deno lint`.

```json
{
  "lint": {
    "plugins": ["npm:@raikeep/bitola@5.0.1/plugin"]
  }
}
```

Deno applies its own exit policy. Use the standalone CLI for a gradual rollout.
Static checks can miss dynamically constructed filenames.

---

[RAIkeep](https://github.com/Burkhardt/RAIkeep) · [Lastro](https://github.com/Burkhardt/lastro) · [Cava](https://github.com/Burkhardt/cava-json) · [Report an issue](https://github.com/Burkhardt/bitola/issues) · [Apache 2.0](https://github.com/Burkhardt/bitola/blob/main/LICENSE)

# RmlUi for Visual Studio Code

Edit RmlUi 6.3 documents (`.rml`) and style sheets (`.rcss`) in VS Code. RML resembles XHTML and RCSS is based on CSS. Dedicated **RML** and **RCSS** modes bring highlighting, completion, hover help, formatting, and folding to those files. Ordinary web files keep their standard HTML and CSS tools and suggestions. The extension works offline in the VS Code extension host.

## Get started

Install the extension, then open a `.rml` or `.rcss` file. In a blank RML file, type `rml-document` and accept the snippet to create a document with a linked style sheet. In RCSS, try `.menu { display: flez; }` and use Quick Fix on `flez` to replace it with `flex`. Trigger suggestions after `display:` inside a rule to see the supported values. Hover a property, value, element, or binding for details and a link to the relevant documentation.

If a file still says HTML or CSS in the status bar, check your user and workspace `files.associations` settings for an older mapping. Remove that mapping or set it to the dedicated mode:

```json
{
    "files.associations": {
        "*.rml": "rml",
        "*.rcss": "rcss"
    }
}
```

## Editing support

- **RML** highlights elements, attributes, and data expressions. Suggestions and hovers include tag-specific values and binding families such as `data-class-*`, `data-attr-*`, `data-style-*`, and `data-event-*`. Use the Outline view to navigate markup and Open Link to follow a linked style sheet, template, script, or image.
- **RCSS** suggests properties, shorthands, values, supported at-rules, selectors, and variables declared in the same style sheet. The same property and value help is available in RML `<style>` blocks and `style` attributes.
- **Folding** follows RML elements, RCSS blocks, and `#region` comment markers.
- **Problems and quick fixes** show unknown declarations and at-rules, invalid values where the extension can check them, and a replacement when a nearby supported spelling is unambiguous. For example, `display: grid` will show the values supported by RmlUi 6.3.
- **Format Document** adjusts structural indentation. It preserves mixed RML text and skips embedded scripts, style blocks, and other whitespace-sensitive markup.
- **Emmet** defaults to HTML abbreviations in RML and CSS abbreviations in RCSS. HTML-style abbreviations can emit markup or properties outside the RmlUi catalog. If your own Emmet mappings override the defaults, add `"rml": "html"` and `"rcss": "css"` under `emmet.includeLanguages`.

## RmlUi 6.3 coverage

The catalog was checked against the [RmlUi 6.3 source tag](https://github.com/mikke89/RmlUi/tree/6.3). It covers all 119 registered RCSS properties and shorthands, five at-rules, 22 pseudo-classes, 14 media features, the built-in RML element instancers, and all 32 built-in event names. It includes 6.3 additions such as custom properties and `var()`, `@font-face`, and input placeholders.

The built-in catalog includes `decorator`, `nav-down`, `tab-index`, `font-effect`, `image-color`, `@spritesheet`, and `@decorator`. The RML catalog includes `<rml>`, `<handle>`, tabs and panels, template elements and attributes, `<progress direction>`, and data bindings such as `data-model`, `data-if`, `data-for`, and `data-value`.

The editor does static checks. Rendering, application bindings, plugin behavior, cross-file variable resolution, and complete validation of complex property or selector syntax are handled by your RmlUi application. Formatting cannot see whitespace rules from external style sheets. Large buffers above 500,000 UTF-16 code units keep syntax highlighting while the local editor providers pause.

For RCSS properties registered by your application's C++ code, list the property or shorthand names in workspace settings. Ordinary `--variables` are already recognized.

```json
{
    "rmlui.rcss.customProperties": ["game-accent", "hud-spacing"]
}
```

To disable all RCSS warnings for a workspace, set `rmlui.diagnostics.enabled` to `false`.

## Develop and package

Use desktop VS Code and Node.js 22.12 or later on a supported even-numbered release. From a fresh checkout:

```sh
npm ci
npm test
npm run test:host
```

`npm test` type-checks and runs the unit suite with Vitest. The host check starts a separate VS Code profile and creates disposable sample files. Make sure `code` is on your PATH, or set `RMLUI_VSCODE_PATH` to the VS Code executable. Run `npm run compile` after source edits. The extension uses TypeScript 7 and has no runtime npm dependencies.

Build and install a local VSIX:

```sh
npx --yes @vscode/vsce@4.1.1 package --no-dependencies
code --install-extension rmlui-0.2.0.vsix
```

The reference catalogs live in `data/rml.html-data.json` and `data/rcss.css-data.json`. Check catalog changes against the matching upstream source tag before updating the advertised version.
